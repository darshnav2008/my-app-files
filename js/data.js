/**
 * Dual-mode data adapter:
 *   1. Supabase Cloud Mode (when STORE_CONFIG.supabaseUrl & supabaseAnonKey are set)
 *      - Uses real Supabase Auth (email + password) with app_metadata.role === 'admin'
 *      - Reads/writes Postgres tables with strict RLS
 *      - Uploads icons and installers to Supabase Storage
 *   2. Local Preview Mode (when config keys are empty)
 *      - Runs immediately with zero setup using localStorage + IndexedDB blobs
 *      - Pre-seeded with real Parchi app metadata & SHA-256 hashes
 *      - Allows testing create/edit/upload/publish/delete immediately on this device
 */
(function (global) {
  'use strict';

  const cfg = global.STORE_CONFIG || {};
  const isCloudMode = Boolean(
    cfg.supabaseUrl &&
    cfg.supabaseAnonKey &&
    /^https:\/\//.test(cfg.supabaseUrl)
  );

  const LOCAL_STORAGE_KEY = 'vaultapps_local_store_v2';
  const IDB_NAME = 'vaultapps_blobs_v1';
  const IDB_STORE = 'files';

  // Real SHA-256 digests, sizes, icon, and LIVE GitHub Releases URLs from darshnav2008/my-app-files
  const DEFAULT_LOCAL_APPS = [
    {
      id: 'app-parchi',
      slug: 'parchi',
      name: 'Parchi',
      tagline: 'Fast, clean personal notes synced across phone and Mac.',
      description:
        'Parchi is a lightweight personal notes app built for speed and instant cross-device sync. Write thoughts, checklists, and quick reminders without clutter or ads.',
      category: 'Productivity',
      keywords: ['notes', 'parchi', 'synced', 'memo', 'todo', 'writing', 'text', 'checklist'],
      icon_url: 'assets/parchi-icon.png',
      accent_color: '#36332e',
      status: 'published',
      featured: true,
      verified_label: '',
      created_at: '2026-12-29T05:30:00Z',
      updated_at: '2026-12-29T16:07:00Z',
      releases: [
        {
          id: 'rel-parchi-android-1',
          app_id: 'app-parchi',
          platform: 'android',
          version: '1.0.0',
          build_number: 1,
          file_name: 'parchi-android-v1.0.0-Parchi-Android.apk',
          download_url: 'https://github.com/darshnav2008/my-app-files/releases/download/parchi-v1.0.0/parchi-android-v1.0.0-Parchi-Android.apk',
          size_bytes: 26069380,
          sha256: '2848676e303c1ede5672a28f3dca62a02815f9df4d0372b786c6fa01884ac4b3',
          release_notes: 'Initial Android release with real-time synced notes and clean dark mode.',
          min_os: 'Android 8.0+',
          is_latest: true,
          released_at: '2026-12-29T16:07:00Z',
        },
        {
          id: 'rel-parchi-macos-1',
          app_id: 'app-parchi',
          platform: 'macos',
          version: '1.0.0',
          build_number: 1,
          file_name: 'parchi-macos-v1.0.0-Parchi.dmg',
          download_url: 'https://github.com/darshnav2008/my-app-files/releases/download/parchi-v1.0.0/parchi-macos-v1.0.0-Parchi.dmg',
          size_bytes: 3754514,
          sha256: '8abf56e118edf170d18ca39bcf4ccd1430f632f86f8edcdec6acdf7d791c7b6a',
          release_notes: 'Initial macOS desktop release with instant sync and keyboard shortcuts.',
          min_os: 'macOS 12+',
          is_latest: true,
          released_at: '2026-12-29T16:07:00Z',
        },
      ],
    },
  ];

  // ---------------- Utilities ----------------
  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function detectUserPlatform() {
    const ua = (navigator.userAgent || '').toLowerCase();
    const plat = (navigator.platform || '').toLowerCase();
    if (ua.includes('android')) return 'android';
    if (plat.includes('mac') || ua.includes('mac os')) return 'macos';
    if (plat.includes('win') || ua.includes('windows')) return 'windows';
    return 'android';
  }

  function slugify(name) {
    return String(name || '')
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'app';
  }

  function inferPlatformFromFileName(fileName) {
    const lower = String(fileName || '').toLowerCase();
    if (lower.endsWith('.apk') || lower.endsWith('.aab')) return 'android';
    if (lower.endsWith('.dmg') || lower.endsWith('.pkg')) return 'macos';
    if (lower.endsWith('.exe') || lower.endsWith('.msi') || lower.endsWith('.msix')) return 'windows';
    return null;
  }

  async function computeSha256(file) {
    const buf = await file.arrayBuffer();
    const hashBuf = await crypto.subtle.digest('SHA-256', buf);
    const bytes = new Uint8Array(hashBuf);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  }

  function generateUuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return 'id-' + Math.random().toString(36).slice(2) + '-' + Date.now().toString(36);
  }

  // ---------------- IndexedDB for Local Uploaded Blobs ----------------
  function openIdb() {
    return new Promise((resolve, reject) => {
      if (!global.indexedDB) {
        reject(new Error('IndexedDB unavailable'));
        return;
      }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function saveLocalBlob(key, blob) {
    const db = await openIdb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(blob, key);
      tx.oncomplete = () => resolve(`idb://${key}`);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function getLocalBlobUrl(uri) {
    if (!uri || !uri.startsWith('idb://')) return uri;
    const key = uri.slice(6);
    try {
      const db = await openIdb();
      const blob = await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      return blob ? URL.createObjectURL(blob) : '';
    } catch {
      return '';
    }
  }

  async function resolveAppUrls(apps) {
    const out = [];
    for (const app of apps) {
      const iconUrl = app.icon_url && app.icon_url.startsWith('idb://')
        ? await getLocalBlobUrl(app.icon_url)
        : app.icon_url;
      const releases = [];
      for (const rel of app.releases || []) {
        const dlUrl = rel.download_url && rel.download_url.startsWith('idb://')
          ? await getLocalBlobUrl(rel.download_url)
          : rel.download_url;
        releases.push({ ...rel, resolved_url: dlUrl });
      }
      out.push({ ...app, resolved_icon_url: iconUrl, releases });
    }
    return out;
  }

  // ---------------- Local Storage Helpers ----------------
  function readLocalApps() {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (!raw) {
        localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(DEFAULT_LOCAL_APPS));
        return structuredClone(DEFAULT_LOCAL_APPS);
      }
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return structuredClone(DEFAULT_LOCAL_APPS);
    }
  }

  function writeLocalApps(apps) {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(apps));
  }

  // ---------------- Supabase Client (lazy loaded from official CDN only in Cloud Mode) ----------------
  let supabaseClient = null;
  async function getSupabase() {
    if (!isCloudMode) return null;
    if (supabaseClient) return supabaseClient;
    if (!global.supabase || !global.supabase.createClient) {
      throw new Error('Supabase SDK failed to load. Check your internet connection.');
    }
    supabaseClient = global.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
      },
    });
    return supabaseClient;
  }

  function groupReleases(apps, releases) {
    const byApp = new Map();
    for (const r of releases || []) {
      if (!byApp.has(r.app_id)) byApp.set(r.app_id, []);
      byApp.get(r.app_id).push(r);
    }
    return (apps || []).map((app) => {
      const list = (byApp.get(app.id) || []).sort((a, b) => b.build_number - a.build_number);
      return {
        ...app,
        releases: list.filter((r) => r.is_latest !== false),
        all_releases: list,
      };
    });
  }

  // ---------------- Public Storefront API ----------------
  async function fetchPublishedApps() {
    if (!isCloudMode) {
      const apps = readLocalApps().filter((a) => a.status === 'published');
      return resolveAppUrls(apps);
    }
    const sb = await getSupabase();
    const { data: apps, error: appErr } = await sb
      .from('store_apps')
      .select('*')
      .eq('status', 'published')
      .order('featured', { ascending: false })
      .order('updated_at', { ascending: false });
    if (appErr) throw appErr;

    const { data: releases, error: relErr } = await sb
      .from('store_releases')
      .select('*')
      .eq('is_latest', true)
      .order('build_number', { ascending: false });
    if (relErr) throw relErr;

    return resolveAppUrls(groupReleases(apps, releases));
  }

  // ---------------- Owner Auth API ----------------
  async function getSession() {
    if (!isCloudMode) {
      const signedIn = sessionStorage.getItem('vaultapps_local_admin') === '1';
      return signedIn
        ? { user: { email: 'owner@local-preview', app_metadata: { role: 'admin' } }, local: true }
        : null;
    }
    const sb = await getSupabase();
    const { data, error } = await sb.auth.getSession();
    if (error) throw error;
    return data.session;
  }

  async function signIn(email, password) {
    if (!isCloudMode) {
      sessionStorage.setItem('vaultapps_local_admin', '1');
      return { user: { email: email || 'owner@local-preview', app_metadata: { role: 'admin' } }, local: true };
    }
    const sb = await getSupabase();
    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
    const role = data.user?.app_metadata?.role;
    if (role !== 'admin') {
      await sb.auth.signOut();
      throw new Error('This account does not have owner admin privileges.');
    }
    return data.session;
  }

  async function signOut() {
    if (!isCloudMode) {
      sessionStorage.removeItem('vaultapps_local_admin');
      return;
    }
    const sb = await getSupabase();
    await sb.auth.signOut();
  }

  // ---------------- Admin CRUD API ----------------
  async function fetchAllAppsForAdmin() {
    if (!isCloudMode) {
      return resolveAppUrls(readLocalApps());
    }
    const sb = await getSupabase();
    const { data: apps, error: appErr } = await sb
      .from('store_apps')
      .select('*')
      .order('updated_at', { ascending: false });
    if (appErr) throw appErr;

    const { data: releases, error: relErr } = await sb
      .from('store_releases')
      .select('*')
      .order('build_number', { ascending: false });
    if (relErr) throw relErr;

    return resolveAppUrls(groupReleases(apps, releases));
  }

  async function uploadIcon(file, slug) {
    const ext = (file.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '');
    const safePath = `${slug}/${Date.now()}.${ext}`;
    if (!isCloudMode) {
      return saveLocalBlob(`icon_${safePath}`, file);
    }
    const sb = await getSupabase();
    const { error } = await sb.storage
      .from(cfg.iconBucket || 'app-icons')
      .upload(safePath, file, { upsert: true, contentType: file.type || 'image/png' });
    if (error) throw error;
    const { data } = sb.storage.from(cfg.iconBucket || 'app-icons').getPublicUrl(safePath);
    return data.publicUrl;
  }

  const isR2Enabled = Boolean(isCloudMode && cfg.enableR2Uploads);
  const R2_SINGLE_LIMIT = 64 * 1024 * 1024; // 64 MB
  const R2_PART_SIZE = 16 * 1024 * 1024; // 16 MB chunks (safe for 2-5 GB+ files in mobile/desktop browsers)

  async function callR2Function(body) {
    const sb = await getSupabase();
    const { data: sessionData } = await sb.auth.getSession();
    const accessToken = sessionData?.session?.access_token;
    if (!accessToken) throw new Error('Please sign in again before uploading.');
    const fnUrl = (cfg.r2UploadFunctionUrl || `${cfg.supabaseUrl.replace(/\/+$/, '')}/functions/v1/r2-upload`);
    const resp = await fetch(fnUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
        apikey: cfg.supabaseAnonKey,
      },
      body: JSON.stringify(body),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(json.error || `Upload server error (HTTP ${resp.status})`);
    }
    return json;
  }

  function putWithProgress(url, blob, contentType, onChunkProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', url, true);
      if (contentType) xhr.setRequestHeader('Content-Type', contentType);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onChunkProgress) onChunkProgress(e.loaded);
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve({ etag: xhr.getResponseHeader('ETag') || '' });
        } else {
          reject(new Error(`R2 PUT failed (HTTP ${xhr.status})`));
        }
      };
      xhr.onerror = () => reject(new Error('Network error during R2 upload. Check bucket CORS policy.'));
      xhr.ontimeout = () => reject(new Error('Upload chunk timed out.'));
      xhr.send(blob);
    });
  }

  async function uploadBinaryToR2(file, slug, platform, version, onProgress) {
    const contentType = file.type || 'application/octet-stream';
    if (file.size <= R2_SINGLE_LIMIT) {
      const init = await callR2Function({
        action: 'sign-single',
        fileName: file.name,
        slug,
        platform,
        version,
      });
      await putWithProgress(init.uploadUrl, file, contentType, (loaded) => {
        if (onProgress) onProgress(Math.round((loaded / file.size) * 100), loaded, file.size);
      });
      if (onProgress) onProgress(100, file.size, file.size);
      return { url: init.publicUrl, fileName: file.name, sizeBytes: file.size };
    }

    // Large file (up to 5 GB - 5 TiB): 16 MB chunked multipart upload (never loads whole file into RAM)
    const init = await callR2Function({
      action: 'init',
      fileName: file.name,
      slug,
      platform,
      version,
      contentType,
    });
    const { uploadId, objectKey, publicUrl } = init;
    const totalParts = Math.ceil(file.size / R2_PART_SIZE);
    const parts = [];
    let uploadedBefore = 0;

    try {
      for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
        const start = (partNumber - 1) * R2_PART_SIZE;
        const end = Math.min(start + R2_PART_SIZE, file.size);
        const chunk = file.slice(start, end);

        let lastErr = null;
        let etag = '';
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            const signed = await callR2Function({
              action: 'sign-part',
              objectKey,
              uploadId,
              partNumber,
            });
            const res = await putWithProgress(signed.uploadUrl, chunk, contentType, (chunkLoaded) => {
              if (onProgress) {
                const totalLoaded = Math.min(file.size, uploadedBefore + chunkLoaded);
                onProgress(Math.round((totalLoaded / file.size) * 100), totalLoaded, file.size);
              }
            });
            etag = res.etag;
            if (!etag) {
              throw new Error('Missing ETag header from R2. Ensure CORS ExposeHeaders includes "ETag".');
            }
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            if (attempt < 3) {
              await new Promise((r) => setTimeout(r, attempt * 1000));
            }
          }
        }
        if (lastErr) throw lastErr;

        parts.push({ partNumber, etag });
        uploadedBefore += chunk.size;
        if (onProgress) {
          onProgress(Math.round((uploadedBefore / file.size) * 100), uploadedBefore, file.size);
        }
      }

      await callR2Function({ action: 'complete', objectKey, uploadId, parts });
      return { url: publicUrl, fileName: file.name, sizeBytes: file.size };
    } catch (err) {
      callR2Function({ action: 'abort', objectKey, uploadId }).catch(() => {});
      throw err;
    }
  }

  async function checkLocalGitHubStatus() {
    if (location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
      return { enabled: false };
    }
    try {
      const resp = await fetch('/api/github-status', { cache: 'no-store' });
      if (!resp.ok) return { enabled: false };
      return await resp.json();
    } catch {
      return { enabled: false };
    }
  }

  function uploadBinaryToLocalGitHub(file, slug, platform, version, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/github-upload', true);
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
      xhr.setRequestHeader('X-App-Slug', encodeURIComponent(slug));
      xhr.setRequestHeader('X-Platform', encodeURIComponent(platform));
      xhr.setRequestHeader('X-Version', encodeURIComponent(version));
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) {
          // Local stream is phase 1 (0-70%), remote GitHub upload completes to 100%
          const pct = Math.min(85, Math.round((e.loaded / e.total) * 85));
          onProgress(pct, e.loaded, e.total);
        }
      };
      xhr.onload = () => {
        let json = {};
        try { json = JSON.parse(xhr.responseText || '{}'); } catch {}
        if (xhr.status >= 200 && xhr.status < 300 && json.url) {
          if (onProgress) onProgress(100, file.size, file.size);
          resolve({
            url: json.url,
            fileName: json.fileName || file.name,
            sizeBytes: json.sizeBytes || file.size,
            sha256: json.sha256 || '',
          });
        } else {
          reject(new Error(json.error || `GitHub upload failed (HTTP ${xhr.status})`));
        }
      };
      xhr.onerror = () => reject(new Error('Could not reach local_server.py for GitHub upload.'));
      xhr.send(file);
    });
  }

  async function uploadBinary(file, slug, platform, version, onProgress) {
    const cleanName = file.name.replace(/[^a-zA-Z0-9._-]+/g, '-');
    const safePath = `${slug}/${platform}/v${version}-${Date.now()}-${cleanName}`;

    // 1. If running locally via local_server.py with store_web/.env configured,
    //    auto-upload directly to your ONE public GitHub Releases repo (up to 2 GiB, ₹0 forever!).
    const ghStatus = await checkLocalGitHubStatus();
    if (ghStatus.enabled) {
      return uploadBinaryToLocalGitHub(file, slug, platform, version, onProgress);
    }

    if (!isCloudMode) {
      const uri = await saveLocalBlob(`bin_${safePath}`, file);
      if (onProgress) onProgress(100, file.size, file.size);
      return { url: uri, fileName: file.name, sizeBytes: file.size };
    }
    if (isR2Enabled) {
      return uploadBinaryToR2(file, slug, platform, version, onProgress);
    }
    if (file.size > 50 * 1024 * 1024) {
      throw new Error(
        'File > 50 MB: Start local_server.py with store_web/.env (GitHub Releases, ₹0 up to 2 GB/file), enable Cloudflare R2, or paste an external HTTPS URL.'
      );
    }
    const sb = await getSupabase();
    const { error } = await sb.storage
      .from(cfg.binaryBucket || 'app-binaries')
      .upload(safePath, file, { upsert: true, contentType: file.type || 'application/octet-stream' });
    if (error) throw error;
    if (onProgress) onProgress(100, file.size, file.size);
    const { data } = sb.storage.from(cfg.binaryBucket || 'app-binaries').getPublicUrl(safePath);
    return { url: data.publicUrl, fileName: file.name, sizeBytes: file.size };
  }

  async function saveApp(payload) {
    const now = new Date().toISOString();
    const cleanSlug = slugify(payload.slug || payload.name);
    const keywords = Array.isArray(payload.keywords)
      ? payload.keywords
      : String(payload.keywords || '')
          .split(',')
          .map((k) => k.trim().toLowerCase())
          .filter(Boolean);

    const record = {
      slug: cleanSlug,
      name: String(payload.name || '').trim(),
      tagline: String(payload.tagline || '').trim(),
      description: String(payload.description || '').trim(),
      category: String(payload.category || 'Utility').trim(),
      keywords,
      icon_url: String(payload.icon_url || '').trim(),
      accent_color: /^#[0-9a-fA-F]{6}$/.test(payload.accent_color || '')
        ? payload.accent_color
        : '#7c6cff',
      status: ['draft', 'published', 'archived'].includes(payload.status) ? payload.status : 'draft',
      featured: Boolean(payload.featured),
      verified_label: String(payload.verified_label || cfg.defaultVerifiedText || 'No virus · SHA-256 verified').trim(),
    };

    if (!isCloudMode) {
      const apps = readLocalApps();
      if (payload.id) {
        const idx = apps.findIndex((a) => a.id === payload.id);
        if (idx === -1) throw new Error('App not found.');
        apps[idx] = { ...apps[idx], ...record, updated_at: now };
        writeLocalApps(apps);
        return apps[idx];
      }
      if (apps.some((a) => a.slug === cleanSlug)) {
        throw new Error(`Slug "${cleanSlug}" is already used. Pick a unique name or slug.`);
      }
      const created = {
        id: generateUuid(),
        ...record,
        created_at: now,
        updated_at: now,
        releases: [],
      };
      apps.unshift(created);
      writeLocalApps(apps);
      return created;
    }

    const sb = await getSupabase();
    if (payload.id) {
      const { data, error } = await sb
        .from('store_apps')
        .update(record)
        .eq('id', payload.id)
        .select('*')
        .single();
      if (error) throw error;
      return data;
    }
    const { data, error } = await sb
      .from('store_apps')
      .insert(record)
      .select('*')
      .single();
    if (error) throw error;
    return data;
  }

  async function saveRelease(appId, rel) {
    const now = new Date().toISOString();
    const record = {
      app_id: appId,
      platform: rel.platform,
      version: String(rel.version || '1.0.0').trim(),
      build_number: Math.max(1, parseInt(rel.build_number, 10) || 1),
      file_name: String(rel.file_name || '').trim(),
      download_url: String(rel.download_url || '').trim(),
      size_bytes: Math.max(1, parseInt(rel.size_bytes, 10) || 1),
      sha256: String(rel.sha256 || '').trim().toLowerCase(),
      release_notes: String(rel.release_notes || '').trim(),
      min_os: String(rel.min_os || '').trim(),
      is_latest: true,
      released_at: now,
    };

    if (record.sha256 && !/^[a-f0-9]{64}$/.test(record.sha256)) {
      throw new Error('SHA-256 hash must be empty or a 64-character lowercase hex string.');
    }
    if (!record.download_url) {
      throw new Error('Upload a file or paste a valid HTTPS download URL.');
    }

    if (!isCloudMode) {
      const apps = readLocalApps();
      const idx = apps.findIndex((a) => a.id === appId);
      if (idx === -1) throw new Error('App not found.');
      const list = apps[idx].releases || [];
      // Replace current latest for same platform (keep unique build_number check)
      const filtered = list.filter((r) => r.platform !== record.platform);
      filtered.push({ id: generateUuid(), ...record });
      apps[idx].releases = filtered;
      apps[idx].updated_at = now;
      writeLocalApps(apps);
      return record;
    }

    if (!record.download_url.startsWith('https://')) {
      throw new Error('Download URL must start with https:// in Cloud Mode.');
    }

    const sb = await getSupabase();
    // Demote previous latest release for same app + platform first
    const { error: demoteErr } = await sb
      .from('store_releases')
      .update({ is_latest: false })
      .eq('app_id', appId)
      .eq('platform', record.platform)
      .eq('is_latest', true);
    if (demoteErr) throw demoteErr;

    const { data, error } = await sb
      .from('store_releases')
      .insert(record)
      .select('*')
      .single();
    if (error) throw error;
    return data;
  }

  async function deleteRelease(appId, releaseId) {
    if (!isCloudMode) {
      const apps = readLocalApps();
      const idx = apps.findIndex((a) => a.id === appId);
      if (idx === -1) return;
      apps[idx].releases = (apps[idx].releases || []).filter((r) => r.id !== releaseId);
      apps[idx].updated_at = new Date().toISOString();
      writeLocalApps(apps);
      return;
    }
    const sb = await getSupabase();
    const { error } = await sb.from('store_releases').delete().eq('id', releaseId);
    if (error) throw error;
  }

  async function deleteApp(appId) {
    if (!isCloudMode) {
      const apps = readLocalApps().filter((a) => a.id !== appId);
      writeLocalApps(apps);
      return;
    }
    const sb = await getSupabase();
    const { error } = await sb.from('store_apps').delete().eq('id', appId);
    if (error) throw error;
  }

  async function resetLocalDemo() {
    if (isCloudMode) return;
    writeLocalApps(structuredClone(DEFAULT_LOCAL_APPS));
  }

  global.StoreData = {
    isCloudMode,
    isR2Enabled,
    checkLocalGitHubStatus,
    formatBytes,
    detectUserPlatform,
    slugify,
    inferPlatformFromFileName,
    computeSha256,
    fetchPublishedApps,
    getSession,
    signIn,
    signOut,
    fetchAllAppsForAdmin,
    uploadIcon,
    uploadBinary,
    saveApp,
    saveRelease,
    deleteRelease,
    deleteApp,
    resetLocalDemo,
  };
})(window);
