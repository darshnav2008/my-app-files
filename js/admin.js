/**
 * Simple Classic Owner Manage Controller
 * Matches the minimal old-web style while keeping full upload, edit, publish, delete & SHA-256 hashing.
 */
(function () {
  'use strict';

  const cfg = window.STORE_CONFIG || {};
  const platMeta = window.PLATFORM_META;
  const fuzzy = window.FuzzySearch;
  const data = window.StoreData;
  const extractor = window.FileExtractor;

  let allApps = [];
  let pendingIconFile = null;
  let pendingBinaryFile = null;
  let smartQueue = {
    targetAppId: '__new__',
    appName: '',
    keywords: '',
    status: 'published',
    iconDataUrl: '',
    iconFile: null,
    iconSourceNote: '',
    slots: { android: null, macos: null, windows: null },
  };

  const els = {
    logoutBtn: document.getElementById('logoutBtn'),
    loginView: document.getElementById('loginView'),
    studioView: document.getElementById('studioView'),
    loginBanner: document.getElementById('loginBanner'),
    loginForm: document.getElementById('loginForm'),
    loginEmail: document.getElementById('loginEmail'),
    loginPassword: document.getElementById('loginPassword'),
    loginSubmitBtn: document.getElementById('loginSubmitBtn'),
    studioBanner: document.getElementById('studioBanner'),
    signedInEmail: document.getElementById('signedInEmail'),
    newAppBtn: document.getElementById('newAppBtn'),
    resetDemoBtn: document.getElementById('resetDemoBtn'),
    adminAppsList: document.getElementById('adminAppsList'),
    smartDropzone: document.getElementById('smartDropzone'),
    smartFileInput: document.getElementById('smartFileInput'),
    smartQueueArea: document.getElementById('smartQueueArea'),
    appModal: document.getElementById('appModal'),
    appModalPanel: document.getElementById('appModalPanel'),
    releaseModal: document.getElementById('releaseModal'),
    releaseModalPanel: document.getElementById('releaseModalPanel'),
    toastContainer: document.getElementById('toastContainer'),
  };

  function showToast(message, type = 'ok') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    els.toastContainer.appendChild(el);
    setTimeout(() => el.remove(), 2500);
  }

  function renderIcon(app) {
    const color = /^#[0-9a-fA-F]{6}$/.test(app.accent_color || '') ? app.accent_color : '#333333';
    const letter = fuzzy.escapeHtml((app.name || 'A').charAt(0).toUpperCase());
    if (app.resolved_icon_url) {
      return `<div class="app-icon" style="background:${color}"><img src="${fuzzy.escapeHtml(app.resolved_icon_url)}" alt="" /></div>`;
    }
    return `<div class="app-icon" style="background:${color}">${letter}</div>`;
  }

  function renderModeBanners() {
    if (data.isCloudMode) {
      els.loginBanner.innerHTML = '';
      els.studioBanner.innerHTML = '';
    } else {
      els.loginBanner.innerHTML = '';
      els.studioBanner.innerHTML = '';
      els.resetDemoBtn.style.display = 'inline-flex';
      els.loginEmail.value = 'owner@local';
      els.loginPassword.value = 'local-preview';
    }
  }

  async function refreshStudio(session) {
    els.loginView.style.display = 'none';
    els.studioView.style.display = 'block';
    els.logoutBtn.style.display = 'inline';
    els.signedInEmail.textContent = `Logged in: ${session?.user?.email || 'owner'}`;

    allApps = await data.fetchAllAppsForAdmin();

    if (!allApps.length) {
      els.adminAppsList.innerHTML = `<div class="empty-box">No apps yet. Click "+ New app".</div>`;
      return;
    }

    els.adminAppsList.innerHTML = allApps.map((app) => {
      const plats = (app.releases || []).map((r) => platMeta[r.platform]?.label || r.platform).join(', ') || 'no files';
      const toggleLabel = app.status === 'published' ? 'Unpublish' : 'Publish';
      return `
        <div class="app-row">
          <div class="app-info">
            ${renderIcon(app)}
            <div style="min-width:0">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                <span class="app-name">${fuzzy.escapeHtml(app.name)}</span>
                <span class="status-tag ${fuzzy.escapeHtml(app.status)}">${fuzzy.escapeHtml(app.status)}</span>
              </div>
              <div class="app-platform-label">${fuzzy.escapeHtml(plats)}</div>
            </div>
          </div>
          <div class="download-actions">
            <button class="dl-btn dl-btn-secondary js-toggle" data-id="${fuzzy.escapeHtml(app.id)}" type="button">${toggleLabel}</button>
            <button class="dl-btn js-files" data-id="${fuzzy.escapeHtml(app.id)}" type="button">Files (${app.releases?.length || 0})</button>
            <button class="dl-btn dl-btn-secondary js-edit" data-id="${fuzzy.escapeHtml(app.id)}" type="button">Edit</button>
            <button class="dl-btn dl-btn-danger js-del" data-id="${fuzzy.escapeHtml(app.id)}" type="button">Delete</button>
          </div>
        </div>
      `;
    }).join('');

    els.adminAppsList.querySelectorAll('.js-toggle').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const app = allApps.find((a) => a.id === btn.dataset.id);
        if (!app) return;
        const nextStatus = app.status === 'published' ? 'draft' : 'published';
        try {
          await data.saveApp({ ...app, status: nextStatus });
          showToast(`${app.name}: ${nextStatus}`);
          await refreshStudio(session);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    els.adminAppsList.querySelectorAll('.js-edit').forEach((btn) => {
      btn.addEventListener('click', () => {
        const app = allApps.find((a) => a.id === btn.dataset.id);
        if (app) openAppModal(app, session);
      });
    });

    els.adminAppsList.querySelectorAll('.js-files').forEach((btn) => {
      btn.addEventListener('click', () => {
        const app = allApps.find((a) => a.id === btn.dataset.id);
        if (app) openReleaseModal(app, session);
      });
    });

    els.adminAppsList.querySelectorAll('.js-del').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const app = allApps.find((a) => a.id === btn.dataset.id);
        if (!app || !confirm(`Delete "${app.name}"?`)) return;
        try {
          await data.deleteApp(app.id);
          showToast(`Deleted ${app.name}`);
          await refreshStudio(session);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  function closeModal(backdrop) {
    backdrop.classList.remove('open');
  }

  function openAppModal(app, session) {
    pendingIconFile = null;
    const isEdit = Boolean(app);
    const a = app || {
      name: '',
      slug: '',
      category: 'Utility',
      keywords: [],
      accent_color: '#333333',
      status: 'draft',
      icon_url: '',
      tagline: '',
      description: '',
      featured: false,
      verified_label: 'no virus',
    };

    els.appModalPanel.innerHTML = `
      <div class="modal-head">
        <h2>${isEdit ? `Edit ${fuzzy.escapeHtml(a.name)}` : 'New App'}</h2>
        <button class="text-btn" type="button" id="closeAppModal">close</button>
      </div>
      <form id="appForm">
        <div class="grid-2">
          <div class="field">
            <label for="appName">App Name *</label>
            <input class="input" id="appName" value="${fuzzy.escapeHtml(a.name)}" required />
          </div>
          <div class="field">
            <label for="appSlug">Slug</label>
            <input class="input" id="appSlug" value="${fuzzy.escapeHtml(a.slug)}" placeholder="auto" />
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label for="appStatus">Status</label>
            <select class="select" id="appStatus">
              <option value="draft" ${a.status === 'draft' ? 'selected' : ''}>Draft (hidden)</option>
              <option value="published" ${a.status === 'published' ? 'selected' : ''}>Published (public)</option>
              <option value="archived" ${a.status === 'archived' ? 'selected' : ''}>Archived</option>
            </select>
          </div>
          <div class="field">
            <label for="appAccent">Fallback Icon Color</label>
            <input class="input" id="appAccent" type="color" value="${fuzzy.escapeHtml(a.accent_color || '#333333')}" style="height:38px;padding:3px" />
          </div>
        </div>
        <div class="field">
          <label for="appKeywords">Search Keywords (comma separated, helps fuzzy search)</label>
          <input class="input" id="appKeywords" value="${fuzzy.escapeHtml((a.keywords || []).join(', '))}" placeholder="notes, memo, todo" />
        </div>
        <div class="field">
          <label>Icon (PNG / JPG / WebP)</label>
          <div class="dropzone" id="iconDropzone">
            <span id="iconDropText">${a.resolved_icon_url ? 'Click or drop to replace icon' : 'Click or drop icon image'}</span>
            <input type="file" id="iconFileInput" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden />
          </div>
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">
          <button class="dl-btn dl-btn-secondary" type="button" id="cancelAppModal">Cancel</button>
          <button class="dl-btn" type="submit" id="saveAppBtn">${isEdit ? 'Save' : 'Create'}</button>
        </div>
      </form>
    `;

    els.appModal.classList.add('open');
    const close = () => closeModal(els.appModal);
    document.getElementById('closeAppModal').addEventListener('click', close);
    document.getElementById('cancelAppModal').addEventListener('click', close);

    const nameInput = document.getElementById('appName');
    const slugInput = document.getElementById('appSlug');
    if (!isEdit) {
      nameInput.addEventListener('input', () => {
        slugInput.value = data.slugify(nameInput.value);
      });
    }

    const dz = document.getElementById('iconDropzone');
    const fi = document.getElementById('iconFileInput');
    const dt = document.getElementById('iconDropText');
    dz.addEventListener('click', () => fi.click());
    fi.addEventListener('change', () => {
      if (fi.files[0]) {
        pendingIconFile = fi.files[0];
        dt.textContent = `Selected: ${pendingIconFile.name}`;
      }
    });
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('dragover');
      if (e.dataTransfer.files[0]) {
        pendingIconFile = e.dataTransfer.files[0];
        dt.textContent = `Selected: ${pendingIconFile.name}`;
      }
    });

    document.getElementById('appForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const saveBtn = document.getElementById('saveAppBtn');
      saveBtn.disabled = true;
      try {
        const slug = data.slugify(slugInput.value || nameInput.value);
        let iconUrl = a.icon_url || '';
        if (pendingIconFile) {
          iconUrl = await data.uploadIcon(pendingIconFile, slug);
        }
        await data.saveApp({
          id: isEdit ? a.id : undefined,
          name: nameInput.value,
          slug,
          category: a.category || 'Utility',
          tagline: a.tagline || '',
          description: a.description || '',
          featured: Boolean(a.featured),
          verified_label: 'no virus',
          keywords: document.getElementById('appKeywords').value,
          accent_color: document.getElementById('appAccent').value,
          status: document.getElementById('appStatus').value,
          icon_url: iconUrl,
        });
        showToast(isEdit ? 'Saved.' : 'App created.');
        close();
        await refreshStudio(session);
      } catch (err) {
        showToast(err.message, 'error');
        saveBtn.disabled = false;
      }
    });
  }

  function openReleaseModal(app, session) {
    pendingBinaryFile = null;
    const rowsHtml = (app.releases || []).map((r) => {
      const m = platMeta[r.platform] || { label: r.platform };
      return `
        <div class="app-row" style="padding:10px 12px">
          <div>
            <strong>${m.label}</strong>
            <span class="app-platform-label"> · ${fuzzy.escapeHtml(r.file_name)}</span>
          </div>
          <button class="dl-btn dl-btn-danger js-del-rel" data-rel-id="${fuzzy.escapeHtml(r.id)}" type="button">Remove</button>
        </div>
      `;
    }).join('') || `<div class="empty-box" style="padding:14px">No files yet.</div>`;

    els.releaseModalPanel.innerHTML = `
      <div class="modal-head">
        <h2>${fuzzy.escapeHtml(app.name)} — Download Files</h2>
        <button class="text-btn" type="button" id="closeRelModal">close</button>
      </div>

      <div class="app-list" style="margin-bottom:14px">${rowsHtml}</div>

      <form id="releaseForm">
        <div class="dropzone" id="binDropzone" style="margin-bottom:12px">
          <span id="binDropText">Drop .apk, .dmg, .exe, or .msi file here (or click)</span>
          <input type="file" id="binFileInput" accept=".apk,.aab,.dmg,.pkg,.exe,.msi,.msix" hidden />
        </div>
        <div class="grid-2">
          <div class="field">
            <label for="relPlatform">Platform *</label>
            <select class="select" id="relPlatform" required>
              <option value="android">Android (.apk)</option>
              <option value="macos">macOS (.dmg)</option>
              <option value="windows">Windows (.exe / .msi)</option>
            </select>
          </div>
          <div class="field">
            <label for="relVersion">Version *</label>
            <input class="input" id="relVersion" value="1.0.0" required />
          </div>
        </div>
        <div class="field">
          <label for="relUrl">Or paste external HTTPS link (optional)</label>
          <input class="input" id="relUrl" placeholder="https://github.com/..." />
        </div>
        <div class="grid-2">
          <div class="field">
            <label for="relFileName">File Name *</label>
            <input class="input" id="relFileName" required />
          </div>
          <div class="field">
            <label for="relSize">Size (bytes) *</label>
            <input class="input" id="relSize" type="number" min="1" required />
          </div>
        </div>
        <div class="field">
          <label for="relSha">SHA-256 (optional for 200 MB+ files; auto-filled for smaller files)</label>
          <input class="input" id="relSha" style="font-family:var(--mono);font-size:12px" />
        </div>
        <div id="relProgressWrap" style="display:none;margin-bottom:10px">
          <div class="upload-progress-text" id="relProgressText">Uploading...</div>
          <div class="upload-progress-track"><div class="upload-progress-bar" id="relProgressBar"></div></div>
        </div>
        <button class="dl-btn" type="submit" id="saveRelBtn">Save file</button>
      </form>
    `;

    els.releaseModal.classList.add('open');
    const close = () => closeModal(els.releaseModal);
    document.getElementById('closeRelModal').addEventListener('click', close);

    els.releaseModalPanel.querySelectorAll('.js-del-rel').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Remove this file?')) return;
        try {
          await data.deleteRelease(app.id, btn.dataset.relId);
          await refreshStudio(session);
          const refreshed = allApps.find((a) => a.id === app.id);
          if (refreshed) openReleaseModal(refreshed, session);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    const dz = document.getElementById('binDropzone');
    const fi = document.getElementById('binFileInput');
    const dt = document.getElementById('binDropText');

    async function handleFile(file) {
      if (!file) return;
      pendingBinaryFile = file;
      dt.textContent = `Hashing ${file.name}...`;
      document.getElementById('relFileName').value = file.name;
      document.getElementById('relSize').value = String(file.size);
      const inferred = data.inferPlatformFromFileName(file.name);
      if (inferred) document.getElementById('relPlatform').value = inferred;
      if (file.size > 200 * 1024 * 1024) {
        document.getElementById('relSha').value = '';
        dt.textContent = `Ready (large file): ${file.name} (${data.formatBytes(file.size)})`;
        return;
      }
      try {
        const hash = await data.computeSha256(file);
        document.getElementById('relSha').value = hash;
        dt.textContent = `Ready: ${file.name} (${data.formatBytes(file.size)})`;
      } catch (err) {
        showToast(err.message, 'error');
      }
    }

    dz.addEventListener('click', () => fi.click());
    fi.addEventListener('change', () => handleFile(fi.files[0]));
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('dragover');
      handleFile(e.dataTransfer.files[0]);
    });

    document.getElementById('releaseForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const saveBtn = document.getElementById('saveRelBtn');
      saveBtn.disabled = true;
      try {
        const platform = document.getElementById('relPlatform').value;
        const version = document.getElementById('relVersion').value.trim();
        let url = document.getElementById('relUrl').value.trim();
        let fileName = document.getElementById('relFileName').value.trim();
        let sizeBytes = parseInt(document.getElementById('relSize').value, 10);

        if (pendingBinaryFile) {
          const rw = document.getElementById('relProgressWrap');
          const rt = document.getElementById('relProgressText');
          const rb = document.getElementById('relProgressBar');
          if (rw) rw.style.display = 'block';
          const uploaded = await data.uploadBinary(
            pendingBinaryFile,
            app.slug,
            platform,
            version,
            (pct, loaded, total) => {
              if (rb) rb.style.width = `${pct}%`;
              if (rt) rt.textContent = `Uploading ${pendingBinaryFile.name} — ${pct}% (${data.formatBytes(loaded)} / ${data.formatBytes(total)})`;
            }
          );
          url = uploaded.url;
          fileName = uploaded.fileName;
          sizeBytes = uploaded.sizeBytes;
          if (uploaded.sha256) document.getElementById('relSha').value = uploaded.sha256;
        }

        const existing = (app.releases || []).find((r) => r.platform === platform);
        await data.saveRelease(app.id, {
          platform,
          version,
          build_number: existing ? (existing.build_number || 1) + 1 : 1,
          file_name: fileName,
          download_url: url,
          size_bytes: sizeBytes,
          sha256: document.getElementById('relSha').value.trim(),
          min_os: '',
          release_notes: '',
        });

        showToast('File saved.');
        await refreshStudio(session);
        const refreshed = allApps.find((a) => a.id === app.id);
        if (refreshed) openReleaseModal(refreshed, session);
      } catch (err) {
        showToast(err.message, 'error');
        saveBtn.disabled = false;
      }
    });
  }

  function resetSmartQueue() {
    smartQueue = {
      targetAppId: '__new__',
      appName: '',
      keywords: '',
      status: 'published',
      iconDataUrl: '',
      iconFile: null,
      iconSourceNote: '',
      slots: { android: null, macos: null, windows: null },
    };
    els.smartQueueArea.style.display = 'none';
    els.smartQueueArea.innerHTML = '';
    els.smartFileInput.value = '';
  }

  function renderSmartQueue() {
    const filledCount = Object.values(smartQueue.slots).filter(Boolean).length;
    if (!filledCount) {
      els.smartQueueArea.style.display = 'none';
      return;
    }
    els.smartQueueArea.style.display = 'block';

    const appOptions = [
      `<option value="__new__" ${smartQueue.targetAppId === '__new__' ? 'selected' : ''}>+ Create new app</option>`,
      ...allApps.map(
        (a) => `<option value="${fuzzy.escapeHtml(a.id)}" ${smartQueue.targetAppId === a.id ? 'selected' : ''}>Add/update: ${fuzzy.escapeHtml(a.name)}</option>`
      ),
    ].join('');

    const iconInner = smartQueue.iconDataUrl
      ? `<img src="${fuzzy.escapeHtml(smartQueue.iconDataUrl)}" alt="extracted icon" />`
      : fuzzy.escapeHtml((smartQueue.appName || 'A').charAt(0).toUpperCase());

    const slotOrder = ['android', 'macos', 'windows'];
    const slotsHtml = slotOrder.map((plat) => {
      const item = smartQueue.slots[plat];
      const label = platMeta[plat]?.label || plat;
      if (!item) {
        return `
          <div class="slot-row">
            <span class="slot-plat">${label}</span>
            <span class="slot-file">-- drop file anytime --</span>
          </div>
        `;
      }
      return `
        <div class="slot-row filled">
          <span class="slot-plat">${label}</span>
          <span class="slot-file" title="${fuzzy.escapeHtml(item.fileName)}">${fuzzy.escapeHtml(item.fileName)} · v${fuzzy.escapeHtml(item.version)}</span>
          <button class="text-btn js-rm-slot" data-plat="${plat}" type="button">[x]</button>
        </div>
      `;
    }).join('');

    els.smartQueueArea.innerHTML = `
      <div class="smart-preview-head">
        <div class="smart-icon-box" id="smartIconPreview">${iconInner}</div>
        <div style="flex:1;min-width:0">
          <div style="font-family:var(--mono);font-size:12.5px;font-weight:700">
            ${smartQueue.iconDataUrl ? fuzzy.escapeHtml(smartQueue.iconSourceNote || 'Icon extracted!') : 'No raster icon found in dropped file(s)'}
          </div>
          <div style="margin-top:4px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">
            <label class="text-btn" style="cursor:pointer">
              [choose icon]
              <input type="file" id="smartManualIcon" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden />
            </label>
          </div>
        </div>
      </div>

      <div class="grid-2">
        <div class="field">
          <label for="smartTargetApp">Save into</label>
          <select class="select" id="smartTargetApp">${appOptions}</select>
        </div>
        <div class="field">
          <label for="smartAppName">App Name</label>
          <input class="input" id="smartAppName" value="${fuzzy.escapeHtml(smartQueue.appName)}" placeholder="App name" />
        </div>
      </div>

      <div class="grid-2">
        <div class="field">
          <label for="smartKeywords">Search keywords (optional)</label>
          <input class="input" id="smartKeywords" value="${fuzzy.escapeHtml(smartQueue.keywords)}" placeholder="notes, tool, game" />
        </div>
        <div class="field">
          <label for="smartStatus">Visibility</label>
          <select class="select" id="smartStatus">
            <option value="published" ${smartQueue.status === 'published' ? 'selected' : ''}>Publish live</option>
            <option value="draft" ${smartQueue.status === 'draft' ? 'selected' : ''}>Save as draft</option>
          </select>
        </div>
      </div>

      <div class="slot-list">${slotsHtml}</div>

      <div id="smartProgressWrap" style="display:none;margin-bottom:10px">
        <div class="upload-progress-text" id="smartProgressText">Preparing upload...</div>
        <div class="upload-progress-track"><div class="upload-progress-bar" id="smartProgressBar"></div></div>
      </div>

      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="dl-btn" type="button" id="smartUploadCommitBtn" style="flex:1">
          Upload &amp; Save (${filledCount} ${filledCount === 1 ? 'file' : 'files'})
        </button>
        <button class="dl-btn dl-btn-secondary" type="button" id="smartClearBtn">Clear</button>
      </div>
    `;

    document.getElementById('smartTargetApp').addEventListener('change', (e) => {
      smartQueue.targetAppId = e.target.value;
      if (smartQueue.targetAppId !== '__new__') {
        const existing = allApps.find((a) => a.id === smartQueue.targetAppId);
        if (existing) smartQueue.appName = existing.name;
      }
      renderSmartQueue();
    });

    document.getElementById('smartAppName').addEventListener('input', (e) => {
      smartQueue.appName = e.target.value;
    });
    document.getElementById('smartKeywords').addEventListener('input', (e) => {
      smartQueue.keywords = e.target.value;
    });
    document.getElementById('smartStatus').addEventListener('change', (e) => {
      smartQueue.status = e.target.value;
    });

    document.getElementById('smartManualIcon').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      smartQueue.iconFile = file;
      smartQueue.iconDataUrl = URL.createObjectURL(file);
      smartQueue.iconSourceNote = `Custom icon: ${file.name}`;
      renderSmartQueue();
    });

    els.smartQueueArea.querySelectorAll('.js-rm-slot').forEach((btn) => {
      btn.addEventListener('click', () => {
        smartQueue.slots[btn.dataset.plat] = null;
        renderSmartQueue();
      });
    });

    document.getElementById('smartClearBtn').addEventListener('click', resetSmartQueue);

    document.getElementById('smartUploadCommitBtn').addEventListener('click', async () => {
      const btn = document.getElementById('smartUploadCommitBtn');
      btn.disabled = true;
      btn.textContent = 'Uploading...';
      try {
        const name = (smartQueue.appName || '').trim() || 'My App';
        const slug = data.slugify(name);
        let appRecord;

        if (smartQueue.targetAppId !== '__new__') {
          appRecord = allApps.find((a) => a.id === smartQueue.targetAppId);
          if (!appRecord) throw new Error('Selected app not found.');
          let iconUrl = appRecord.icon_url || '';
          if (smartQueue.iconFile && !iconUrl) {
            iconUrl = await data.uploadIcon(smartQueue.iconFile, appRecord.slug);
          } else if (smartQueue.iconFile && smartQueue.iconSourceNote.startsWith('Custom icon:')) {
            iconUrl = await data.uploadIcon(smartQueue.iconFile, appRecord.slug);
          }
          appRecord = await data.saveApp({
            ...appRecord,
            icon_url: iconUrl,
            status: smartQueue.status,
          });
        } else {
          let iconUrl = '';
          if (smartQueue.iconFile) {
            iconUrl = await data.uploadIcon(smartQueue.iconFile, slug);
          }
          appRecord = await data.saveApp({
            name,
            slug,
            category: 'Utility',
            tagline: '',
            description: '',
            keywords: smartQueue.keywords,
            accent_color: '#2b3540',
            status: smartQueue.status,
            featured: false,
            verified_label: 'no virus',
            icon_url: iconUrl,
          });
        }

        const progressWrap = document.getElementById('smartProgressWrap');
        const progressText = document.getElementById('smartProgressText');
        const progressBar = document.getElementById('smartProgressBar');
        const latestExisting = (allApps.find((a) => a.id === appRecord.id)?.releases) || [];
        for (const plat of ['android', 'macos', 'windows']) {
          const item = smartQueue.slots[plat];
          if (!item) continue;
          if (progressWrap) progressWrap.style.display = 'block';
          const uploaded = await data.uploadBinary(
            item.file,
            appRecord.slug || slug,
            plat,
            item.version,
            (pct, loaded, total) => {
              if (progressBar) progressBar.style.width = `${pct}%`;
              if (progressText) {
                progressText.textContent = `Uploading ${item.fileName} — ${pct}% (${data.formatBytes(loaded)} / ${data.formatBytes(total)})`;
              }
            }
          );
          const prev = latestExisting.find((r) => r.platform === plat);
          const nextBuild = prev ? Math.max((prev.build_number || 1) + 1, item.buildNumber || 1) : (item.buildNumber || 1);
          await data.saveRelease(appRecord.id, {
            platform: plat,
            version: item.version || '1.0.0',
            build_number: nextBuild,
            file_name: uploaded.fileName,
            download_url: uploaded.url,
            size_bytes: uploaded.sizeBytes,
            sha256: uploaded.sha256 || item.sha256 || '',
            min_os: item.minOs || '',
            release_notes: '',
          });
        }

        showToast(`Saved ${name}!`);
        resetSmartQueue();
        const session = await data.getSession();
        await refreshStudio(session);
      } catch (err) {
        showToast(err.message || 'Upload failed', 'error');
        btn.disabled = false;
        btn.textContent = 'Upload & Save';
      }
    });
  }

  async function handleSmartDropFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    showToast(`Inspecting ${files.length} file${files.length === 1 ? '' : 's'}...`);

    for (const file of files) {
      try {
        const info = await extractor.inspectFile(file);
        if (!info.platform) {
          showToast(`Skipped unknown file: ${file.name}`, 'error');
          continue;
        }
        smartQueue.slots[info.platform] = info;

        if (!smartQueue.appName && info.appName) {
          smartQueue.appName = info.appName;
          const guessedSlug = data.slugify(info.appName);
          const match = allApps.find((a) => a.slug === guessedSlug || a.name.toLowerCase() === info.appName.toLowerCase());
          if (match) smartQueue.targetAppId = match.id;
        }

        // Prefer icons snatched from DMG/APK/EXE (first crisp one wins unless user manually replaces)
        if (info.iconDataUrl && !smartQueue.iconSourceNote.startsWith('Custom icon:')) {
          const better = !smartQueue.iconDataUrl || (info.platform === 'macos' && info.source === 'local_server');
          if (better) {
            smartQueue.iconDataUrl = info.iconDataUrl;
            smartQueue.iconFile = info.iconFile;
            smartQueue.iconSourceNote = `Icon snatched from ${info.fileName} (${platMeta[info.platform]?.label})`;
          }
        }
      } catch (err) {
        showToast(`Could not read ${file.name}: ${err.message}`, 'error');
      }
    }
    renderSmartQueue();
  }

  function bindEvents() {
    els.smartDropzone.addEventListener('click', () => els.smartFileInput.click());
    els.smartFileInput.addEventListener('change', () => handleSmartDropFiles(els.smartFileInput.files));
    els.smartDropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      els.smartDropzone.classList.add('dragover');
    });
    els.smartDropzone.addEventListener('dragleave', () => {
      els.smartDropzone.classList.remove('dragover');
    });
    els.smartDropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      els.smartDropzone.classList.remove('dragover');
      handleSmartDropFiles(e.dataTransfer.files);
    });

    els.loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      els.loginSubmitBtn.disabled = true;
      try {
        const session = await data.signIn(els.loginEmail.value.trim(), els.loginPassword.value);
        await refreshStudio(session);
      } catch (err) {
        showToast(err.message || 'Sign in failed.', 'error');
      } finally {
        els.loginSubmitBtn.disabled = false;
      }
    });

    els.logoutBtn.addEventListener('click', async () => {
      await data.signOut();
      els.studioView.style.display = 'none';
      els.logoutBtn.style.display = 'none';
      els.loginView.style.display = 'block';
    });

    els.newAppBtn.addEventListener('click', async () => {
      const session = await data.getSession();
      openAppModal(null, session);
    });

    els.resetDemoBtn.addEventListener('click', async () => {
      if (!confirm('Reset demo apps?')) return;
      await data.resetLocalDemo();
      const session = await data.getSession();
      await refreshStudio(session);
    });

    els.appModal.addEventListener('click', (e) => {
      if (e.target === els.appModal) closeModal(els.appModal);
    });
    els.releaseModal.addEventListener('click', (e) => {
      if (e.target === els.releaseModal) closeModal(els.releaseModal);
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeModal(els.appModal);
        closeModal(els.releaseModal);
      }
    });
  }

  async function boot() {
    document.title = `Manage — ${cfg.storeName || 'VaultApps'}`;
    renderModeBanners();
    bindEvents();
    const session = await data.getSession();
    if (session) await refreshStudio(session);
  }

  boot();
})();
