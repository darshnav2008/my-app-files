/**
 * Early-2000s Dark Minimal Storefront Controller (Mobile-First)
 * Shows only: App Icon, App Name, Platform, Download button, and tiny "no virus".
 * Includes typo-tolerant fuzzy search.
 */
(function () {
  'use strict';

  const cfg = window.STORE_CONFIG || {};
  const icons = window.StoreIcons;
  const platMeta = window.PLATFORM_META;
  const fuzzy = window.FuzzySearch;
  const data = window.StoreData;

  const state = {
    apps: [],
    platform: 'all',
    query: '',
  };

  const els = {
    brandName: document.getElementById('brandName'),
    footerBrand: document.getElementById('footerBrand'),
    searchInput: document.getElementById('searchInput'),
    searchClear: document.getElementById('searchClear'),
    searchSuggestion: document.getElementById('searchSuggestion'),
    platformTabs: document.getElementById('platformTabs'),
    resultsCount: document.getElementById('resultsCount'),
    appsList: document.getElementById('appsList'),
    toastContainer: document.getElementById('toastContainer'),
  };

  function showToast(message, type = 'ok') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    els.toastContainer.appendChild(el);
    setTimeout(() => el.remove(), 2200);
  }

  function renderIcon(app) {
    const color = /^#[0-9a-fA-F]{6}$/.test(app.accent_color || '') ? app.accent_color : '#2b3540';
    const letter = fuzzy.escapeHtml((app.name || 'A').charAt(0).toUpperCase());
    if (app.resolved_icon_url) {
      return `<div class="app-icon" style="background:${color}"><img src="${fuzzy.escapeHtml(app.resolved_icon_url)}" alt="${fuzzy.escapeHtml(app.name)}" /></div>`;
    }
    return `<div class="app-icon" style="background:${color}">${letter}</div>`;
  }

  function renderList() {
    let filtered = state.apps;
    if (state.platform !== 'all') {
      filtered = filtered.filter((app) => (app.releases || []).some((r) => r.platform === state.platform));
    }

    const { results, suggestion } = fuzzy.searchApps(filtered, state.query);
    els.searchClear.style.display = state.query ? 'inline-flex' : 'none';

    if (suggestion) {
      els.searchSuggestion.innerHTML =
        `did you mean: <button class="suggestion-link" type="button" id="applySuggestion">${fuzzy.escapeHtml(suggestion)}</button>?`;
      const btn = document.getElementById('applySuggestion');
      if (btn) {
        btn.addEventListener('click', () => {
          state.query = suggestion;
          els.searchInput.value = suggestion;
          renderList();
        });
      }
    } else {
      els.searchSuggestion.innerHTML = '';
    }

    els.resultsCount.textContent = results.length === 1 ? '1 file' : `${results.length} files`;

    if (!results.length) {
      els.appsList.innerHTML = `<div class="empty-box">-- no apps found --</div>`;
      return;
    }

    els.appsList.innerHTML = results.map(({ app }, index) => {
      const releases = (app.releases || []).filter((r) =>
        state.platform === 'all' ? true : r.platform === state.platform
      );
      const nameHtml = state.query ? fuzzy.highlightMatch(app.name, state.query) : fuzzy.escapeHtml(app.name);
      const platformsText = releases.map((r) => platMeta[r.platform]?.label || r.platform).join(' / ') || '-';

      const buttonsHtml = releases.length
        ? releases.map((r) => {
            const pm = platMeta[r.platform] || { label: r.platform, iconKey: 'download' };
            return `
              <a class="dl-btn" href="${fuzzy.escapeHtml(r.resolved_url || '#')}" download="${fuzzy.escapeHtml(r.file_name || '')}" data-name="${fuzzy.escapeHtml(app.name)} (${fuzzy.escapeHtml(pm.label)})">
                ${icons[pm.iconKey] || ''}
                <span>Download ${fuzzy.escapeHtml(pm.label)}</span>
              </a>
            `;
          }).join('')
        : `<span class="app-platform-label">no file</span>`;

      return `
        <div class="app-row" style="animation-delay:${Math.min(index * 45, 240)}ms">
          <div class="app-info">
            ${renderIcon(app)}
            <div style="min-width:0">
              <div class="app-name">${nameHtml}</div>
              <div class="app-platform-label">${fuzzy.escapeHtml(platformsText)}</div>
            </div>
          </div>
          <div class="download-actions">${buttonsHtml}</div>
        </div>
      `;
    }).join('');

    els.appsList.querySelectorAll('a.dl-btn').forEach((link) => {
      link.addEventListener('click', (e) => {
        if (link.getAttribute('href') === '#') {
          e.preventDefault();
          showToast('file unavailable', 'error');
          return;
        }
        showToast(`downloading ${link.dataset.name}...`);
      });
    });
  }

  function bindEvents() {
    els.searchInput.addEventListener('input', () => {
      state.query = els.searchInput.value;
      renderList();
    });

    els.searchClear.addEventListener('click', () => {
      state.query = '';
      els.searchInput.value = '';
      els.searchInput.focus();
      renderList();
    });

    els.platformTabs.querySelectorAll('.filter-link').forEach((btn) => {
      btn.addEventListener('click', () => {
        els.platformTabs.querySelectorAll('.filter-link').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.platform = btn.dataset.platform;
        renderList();
      });
    });

    window.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        els.searchInput.focus();
      }
    });
  }

  async function boot() {
    const storeName = cfg.storeName || 'VaultApps';
    document.title = storeName;
    els.brandName.textContent = storeName;
    els.footerBrand.textContent = storeName;
    bindEvents();

    try {
      state.apps = await data.fetchPublishedApps();
      renderList();
    } catch (err) {
      els.appsList.innerHTML = `<div class="empty-box">error: ${fuzzy.escapeHtml(err.message)}</div>`;
    }
  }

  boot();
})();
