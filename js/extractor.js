/**
 * Smart File Detector & Icon Extractor
 * - Auto-detects Android (.apk/.aab), macOS (.dmg/.pkg), Windows (.exe/.msi/.msix)
 * - Infers clean shared app name from filenames so 3 dropped files group into 1 app
 * - Computes real SHA-256 checksum
 * - Extracts REAL app icon:
 *     1. Uses local helper endpoint POST /api/extract when running via local_server.py
 *        (extracts real .icns from DMG via macOS hdiutil+sips, PNG/WebP from APK, icons from EXE)
 *     2. Automatically falls back to pure-JS in-browser extraction when deployed statically:
 *        - Pure-JS ZIP reader + DecompressionStream('deflate-raw') for APK PNG/WebP icons
 *        - Pure-JS PE32/PE32+ RT_ICON parser for Windows EXE icons
 */
(function (global) {
  'use strict';

  function detectPlatformFromFile(fileName, headerBytes) {
    const lower = String(fileName || '').toLowerCase();
    if (lower.endsWith('.apk') || lower.endsWith('.aab')) return 'android';
    if (lower.endsWith('.dmg') || lower.endsWith('.pkg')) return 'macos';
    if (lower.endsWith('.exe') || lower.endsWith('.msi') || lower.endsWith('.msix')) return 'windows';
    if (headerBytes && headerBytes.length >= 2 && headerBytes[0] === 0x4d && headerBytes[1] === 0x5a) {
      return 'windows';
    }
    return null;
  }

  function inferAppName(fileName) {
    let base = String(fileName || '')
      .replace(/\.(apk|aab|dmg|pkg|exe|msi|msix|zip)$/i, '');
    base = base
      .replace(/[-_. ]*(android|macos|mac|osx|darwin|windows|win64|win32|win|x64|x86_64|arm64|universal|setup|installer|portable|release|signed|unsigned)+/gi, ' ')
      .replace(/[-_. ]*v?\d+(\.\d+)*([-_.]b\d+)?$/i, '')
      .replace(/[-_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return base || 'My App';
  }

  function inferVersion(fileName) {
    const m = String(fileName || '').match(/v?(\d+\.\d+(?:\.\d+)?)/i);
    return m ? m[1] : '1.0.0';
  }

  function arrayBufferToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function dataUrlToFile(dataUrl, fileName) {
    const [meta, b64] = String(dataUrl).split(',');
    const mimeMatch = meta.match(/data:([^;]+)/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/png';
    const raw = atob(b64);
    const arr = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    const ext = mime.includes('webp') ? 'webp' : mime.includes('icon') ? 'ico' : 'png';
    const safeName = fileName || `icon.${ext}`;
    return new File([arr], safeName, { type: mime });
  }

  // ---------------- Pure-JS APK ZIP Icon Extractor ----------------
  async function inflateRaw(compressedBytes) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('DecompressionStream unavailable');
    }
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    writer.write(compressedBytes);
    writer.close();
    const res = new Response(ds.readable);
    return new Uint8Array(await res.arrayBuffer());
  }

  async function extractApkIconInBrowser(arrayBuffer) {
    const view = new DataView(arrayBuffer);
    const bytes = new Uint8Array(arrayBuffer);
    const dec = new TextDecoder('utf-8');

    // Locate End of Central Directory (EOCD) signature 0x06054b50
    const searchStart = Math.max(0, bytes.length - 65557);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= searchStart; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd === -1) return '';

    const cdCount = view.getUint16(eocd + 10, true);
    const cdOffset = view.getUint32(eocd + 16, true);
    const densityScore = { xxxhdpi: 600, xxhdpi: 500, xhdpi: 400, hdpi: 300, mdpi: 200, nodpi: 150 };

    let pos = cdOffset;
    let best = null;
    for (let i = 0; i < cdCount && pos + 46 <= bytes.length; i++) {
      if (view.getUint32(pos, true) !== 0x02014b50) break;
      const method = view.getUint16(pos + 10, true);
      const compSize = view.getUint32(pos + 20, true);
      const uncompSize = view.getUint32(pos + 24, true);
      const nameLen = view.getUint16(pos + 28, true);
      const extraLen = view.getUint16(pos + 30, true);
      const commentLen = view.getUint16(pos + 32, true);
      const localOffset = view.getUint32(pos + 42, true);
      const name = dec.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
      pos += 46 + nameLen + extraLen + commentLen;

      const lower = name.toLowerCase();
      if (!lower.startsWith('res/') || (!lower.endsWith('.png') && !lower.endsWith('.webp'))) continue;
      if (
        lower.includes('notification') ||
        lower.includes('notify_') ||
        lower.includes('common_google') ||
        lower.includes('.9.png') ||
        lower.includes('abc_')
      ) {
        continue;
      }

      let score = 0;
      if (lower.includes('ic_launcher')) score += 1000;
      else if (lower.includes('app_icon') || lower.includes('/icon') || lower.includes('logo')) score += 500;
      else continue;

      if (lower.includes('mipmap')) score += 200;
      if (lower.includes('foreground')) score -= 100;
      if (lower.includes('background')) score -= 400;
      for (const [key, val] of Object.entries(densityScore)) {
        if (lower.includes(key)) {
          score += val;
          break;
        }
      }
      score += Math.min(Math.floor(uncompSize / 1024), 150);

      if (!best || score > best.score) {
        best = { name, method, compSize, localOffset, score };
      }
    }

    if (!best) return '';
    if (view.getUint32(best.localOffset, true) !== 0x04034b50) return '';
    const lhNameLen = view.getUint16(best.localOffset + 26, true);
    const lhExtraLen = view.getUint16(best.localOffset + 28, true);
    const dataStart = best.localOffset + 30 + lhNameLen + lhExtraLen;
    const compData = bytes.subarray(dataStart, dataStart + best.compSize);

    let raw;
    if (best.method === 0) raw = compData;
    else if (best.method === 8) raw = await inflateRaw(compData);
    else return '';

    const mime = best.name.toLowerCase().endsWith('.webp') ? 'image/webp' : 'image/png';
    return `data:${mime};base64,${arrayBufferToBase64(raw)}`;
  }

  // ---------------- Pure-JS Windows EXE PE Icon Extractor ----------------
  function extractExeIconInBrowser(arrayBuffer) {
    try {
      const view = new DataView(arrayBuffer);
      const bytes = new Uint8Array(arrayBuffer);
      if (bytes.length < 64 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return '';
      const peOff = view.getUint32(0x3c, true);
      if (peOff + 24 > bytes.length || view.getUint32(peOff, true) !== 0x00004550) return '';

      const numSections = view.getUint16(peOff + 6, true);
      const optSize = view.getUint16(peOff + 20, true);
      const optOff = peOff + 24;
      const magic = view.getUint16(optOff, true);
      const ddOff = magic === 0x10b ? optOff + 96 : magic === 0x20b ? optOff + 112 : -1;
      if (ddOff === -1) return '';

      const rsrcRva = view.getUint32(ddOff + 16, true);
      const rsrcSize = view.getUint32(ddOff + 20, true);
      if (!rsrcRva || !rsrcSize) return '';

      const sections = [];
      const secStart = optOff + optSize;
      for (let i = 0; i < numSections; i++) {
        const s = secStart + i * 40;
        const vSize = view.getUint32(s + 8, true);
        const vAddr = view.getUint32(s + 12, true);
        const rawSize = view.getUint32(s + 16, true);
        const rawPtr = view.getUint32(s + 20, true);
        sections.push({ vAddr, span: Math.max(vSize, rawSize), rawPtr });
      }

      const rvaToOff = (rva) => {
        for (const sec of sections) {
          if (rva >= sec.vAddr && rva < sec.vAddr + sec.span) {
            return sec.rawPtr + (rva - sec.vAddr);
          }
        }
        return -1;
      };

      const rsrcOff = rvaToOff(rsrcRva);
      if (rsrcOff < 0) return '';

      const readEntries = (dirOff) => {
        if (dirOff + 16 > bytes.length) return [];
        const named = view.getUint16(dirOff + 12, true);
        const ids = view.getUint16(dirOff + 14, true);
        const out = [];
        for (let i = 0; i < named + ids; i++) {
          const e = dirOff + 16 + i * 8;
          if (e + 8 > bytes.length) break;
          const id = view.getUint32(e, true);
          const off = view.getUint32(e + 4, true);
          out.push({ id, off: off & 0x7fffffff, isDir: Boolean(off & 0x80000000) });
        }
        return out;
      };

      const iconBlobs = [];
      for (const typeEntry of readEntries(rsrcOff)) {
        if (!typeEntry.isDir || typeEntry.id !== 3) continue; // RT_ICON
        for (const idEntry of readEntries(rsrcOff + typeEntry.off)) {
          if (!idEntry.isDir) continue;
          for (const langEntry of readEntries(rsrcOff + idEntry.off)) {
            if (langEntry.isDir) continue;
            const de = rsrcOff + langEntry.off;
            if (de + 8 > bytes.length) continue;
            const itemRva = view.getUint32(de, true);
            const itemSize = view.getUint32(de + 4, true);
            const itemOff = rvaToOff(itemRva);
            if (itemOff >= 0 && itemOff + itemSize <= bytes.length) {
              iconBlobs.push(bytes.subarray(itemOff, itemOff + itemSize));
            }
          }
        }
      }
      if (!iconBlobs.length) return '';

      const pngs = iconBlobs.filter(
        (b) => b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
      );
      if (pngs.length) {
        const bestPng = pngs.reduce((a, b) => (b.length > a.length ? b : a));
        return `data:image/png;base64,${arrayBufferToBase64(bestPng)}`;
      }

      const bestDib = iconBlobs.reduce((a, b) => (b.length > a.length ? b : a));
      if (bestDib.length >= 40) {
        const dibView = new DataView(bestDib.buffer, bestDib.byteOffset, bestDib.byteLength);
        const w = dibView.getUint32(4, true);
        const h = Math.floor(dibView.getUint32(8, true) / 2);
        const icoBuf = new Uint8Array(22 + bestDib.length);
        const iv = new DataView(icoBuf.buffer);
        iv.setUint16(0, 0, true);
        iv.setUint16(2, 1, true);
        iv.setUint16(4, 1, true);
        icoBuf[6] = w >= 256 ? 0 : Math.max(1, w);
        icoBuf[7] = h >= 256 ? 0 : Math.max(1, h);
        iv.setUint16(10, 1, true);
        iv.setUint16(12, 32, true);
        iv.setUint32(14, bestDib.length, true);
        iv.setUint32(18, 22, true);
        icoBuf.set(bestDib, 22);
        return `data:image/x-icon;base64,${arrayBufferToBase64(icoBuf)}`;
      }
    } catch {
      return '';
    }
    return '';
  }

  // ---------------- Main Unified Inspector ----------------
  async function inspectFile(file) {
    // 1. Try local helper server first (unlocks full native macOS DMG .icns extraction!)
    if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
      try {
        const resp = await fetch('/api/extract', {
          method: 'POST',
          headers: { 'X-File-Name': encodeURIComponent(file.name) },
          body: file,
        });
        if (resp.ok) {
          const json = await resp.json();
          if (json && json.platform && json.platform !== 'unknown') {
            return {
              file,
              fileName: json.fileName || file.name,
              platform: json.platform,
              appName: json.appName || inferAppName(file.name),
              version: json.version || inferVersion(file.name),
              buildNumber: json.buildNumber || 1,
              sizeBytes: json.sizeBytes || file.size,
              sha256: json.sha256,
              minOs: json.minOs || '',
              iconDataUrl: json.iconDataUrl || '',
              iconFile: json.iconDataUrl ? dataUrlToFile(json.iconDataUrl, `${inferAppName(file.name)}-icon.png`) : null,
              source: 'local_server',
            };
          }
        }
      } catch {
        // Silently fall back to pure-JS in-browser extractor
      }
    }

    // 2. Pure-JS browser fallback (works on static hosting too!)
    // Guard browser RAM for very large files (2-5 GB installers): only read header + skip full in-RAM hashing/extraction.
    const LARGE_FILE_THRESHOLD = 200 * 1024 * 1024; // 200 MB
    if (file.size > LARGE_FILE_THRESHOLD) {
      const headerBuf = await file.slice(0, 16).arrayBuffer();
      const header = new Uint8Array(headerBuf);
      const platform = detectPlatformFromFile(file.name, header);
      return {
        file,
        fileName: file.name,
        platform,
        appName: inferAppName(file.name),
        version: inferVersion(file.name),
        buildNumber: 1,
        sizeBytes: file.size,
        sha256: '',
        minOs: '',
        iconDataUrl: '',
        iconFile: null,
        source: 'browser_large',
        needsExternalStorage: true,
      };
    }

    const buf = await file.arrayBuffer();
    const header = new Uint8Array(buf, 0, Math.min(16, buf.byteLength));
    const platform = detectPlatformFromFile(file.name, header);
    const hashBuf = await crypto.subtle.digest('SHA-256', buf);
    const sha256 = Array.from(new Uint8Array(hashBuf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

    let iconDataUrl = '';
    if (platform === 'android' && file.name.toLowerCase().endsWith('.apk')) {
      try {
        iconDataUrl = await extractApkIconInBrowser(buf);
      } catch {
        iconDataUrl = '';
      }
    } else if (platform === 'windows' && file.name.toLowerCase().endsWith('.exe')) {
      iconDataUrl = extractExeIconInBrowser(buf);
    }

    return {
      file,
      fileName: file.name,
      platform,
      appName: inferAppName(file.name),
      version: inferVersion(file.name),
      buildNumber: 1,
      sizeBytes: file.size,
      sha256,
      minOs: '',
      iconDataUrl,
      iconFile: iconDataUrl ? dataUrlToFile(iconDataUrl, `${inferAppName(file.name)}-icon.png`) : null,
      source: 'browser',
    };
  }

  global.FileExtractor = {
    detectPlatformFromFile,
    inferAppName,
    inferVersion,
    inspectFile,
    dataUrlToFile,
  };
})(window);
