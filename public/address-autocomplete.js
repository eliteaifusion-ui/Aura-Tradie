// Google-Maps-grade live multi-address autocomplete strictly for tradie Address inputs.
// Queries /api/address/suggest (Recent Jobs + Esri ArcGIS rooftop + Photon + Nominatim fallback, $0 API keys).

const MIN_QUERY_LEN = 3;
const DEBOUNCE_MS = 160;
const LOADING_DELAY_MS = 180;

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function appendHighlightedText(parentEl, text, query) {
  const src = String(text || '');
  const tokens = Array.from(
    new Set(
      String(query || '')
        .trim()
        .split(/[\s,]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 1),
    ),
  ).sort((a, b) => b.length - a.length);

  if (!tokens.length || !src) {
    parentEl.textContent = src;
    return;
  }
  const re = new RegExp(`(${tokens.map(escapeRegex).join('|')})`, 'gi');
  const parts = src.split(re);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (i % 2 === 1) {
      const hl = document.createElement('span');
      hl.className = 'addr-ac-hl';
      hl.textContent = part;
      parentEl.appendChild(hl);
    } else {
      parentEl.appendChild(document.createTextNode(part));
    }
  }
}

export function attachAddressAutocomplete(inputEl, options = {}) {
  if (!inputEl || inputEl.dataset.addrAcAttached === '1') return;
  inputEl.dataset.addrAcAttached = '1';
  inputEl.setAttribute('autocomplete', 'off');

  const getCountry = typeof options.getCountry === 'function' ? options.getCountry : () => 'AU';
  const splitSuburbEl = options.splitSuburbEl || null;
  const onSelect = typeof options.onSelect === 'function' ? options.onSelect : null;

  let menuEl = null;
  let debounceTimer = null;
  let loadingTimer = null;
  let abortCtrl = null;
  let blurTimer = null;
  let items = [];
  let activeIdx = -1;
  let lastQuery = '';
  let justSelected = false;

  function clearLoadingTimer() {
    if (loadingTimer) {
      clearTimeout(loadingTimer);
      loadingTimer = null;
    }
  }

  function closeMenu() {
    clearLoadingTimer();
    activeIdx = -1;
    items = [];
    if (menuEl && menuEl.parentNode) {
      menuEl.parentNode.removeChild(menuEl);
    }
    menuEl = null;
    window.removeEventListener('scroll', handleReposition, true);
    window.removeEventListener('resize', handleReposition);
  }

  function ensureMenu() {
    if (!menuEl) {
      menuEl = document.createElement('div');
      menuEl.className = 'addr-ac-menu';
      menuEl.setAttribute('role', 'listbox');
      document.body.appendChild(menuEl);
      window.addEventListener('scroll', handleReposition, true);
      window.addEventListener('resize', handleReposition);
    }
    return menuEl;
  }

  function handleReposition() {
    if (!menuEl || !document.body.contains(inputEl)) {
      closeMenu();
      return;
    }
    positionMenu();
  }

  function positionMenu() {
    if (!menuEl) return;
    const rect = inputEl.getBoundingClientRect();
    const width = Math.max(280, Math.min(Math.max(rect.width, 320), window.innerWidth - 16));
    let left = rect.left;
    if (left + width > window.innerWidth - 8) {
      left = Math.max(8, window.innerWidth - width - 8);
    }
    const spaceBelow = window.innerHeight - rect.bottom - 10;
    const estimatedHeight = Math.min(340, Math.max(54, items.length * 52 + 10));

    menuEl.style.width = `${Math.round(width)}px`;
    menuEl.style.left = `${Math.round(left)}px`;
    if (spaceBelow < estimatedHeight && rect.top > spaceBelow) {
      menuEl.style.top = 'auto';
      menuEl.style.bottom = `${Math.round(window.innerHeight - rect.top + 5)}px`;
    } else {
      menuEl.style.bottom = 'auto';
      menuEl.style.top = `${Math.round(rect.bottom + 5)}px`;
    }
  }

  function highlightActive() {
    if (!menuEl) return;
    const btns = menuEl.querySelectorAll('.addr-ac-item');
    btns.forEach((b, idx) => {
      b.classList.toggle('active', idx === activeIdx);
      if (idx === activeIdx) b.scrollIntoView({ block: 'nearest' });
    });
  }

  function showLoading() {
    if (!document.body.contains(inputEl) || document.activeElement !== inputEl) return;
    const el = ensureMenu();
    el.innerHTML = '';
    const row = document.createElement('div');
    row.className = 'addr-ac-loading';
    const dot = document.createElement('span');
    dot.className = 'addr-ac-dot';
    const txt = document.createElement('span');
    txt.textContent = 'Searching addresses...';
    row.appendChild(dot);
    row.appendChild(txt);
    el.appendChild(row);
    positionMenu();
  }

  function selectItem(item) {
    if (!item) return;
    clearLoadingTimer();
    if (blurTimer) {
      clearTimeout(blurTimer);
      blurTimer = null;
    }
    justSelected = true;
    if (splitSuburbEl) {
      inputEl.value = item.street || item.full || '';
      if (item.suburb) {
        splitSuburbEl.value = item.suburb;
        splitSuburbEl.dispatchEvent(new Event('input', { bubbles: true }));
        splitSuburbEl.dispatchEvent(new Event('change', { bubbles: true }));
      }
    } else {
      inputEl.value = item.full || item.street || '';
    }
    lastQuery = inputEl.value.trim();
    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    inputEl.dispatchEvent(new Event('change', { bubbles: true }));
    closeMenu();
    if (onSelect) onSelect(item);
  }

  function renderSuggestions(list, query) {
    clearLoadingTimer();
    items = Array.isArray(list) ? list : [];
    activeIdx = -1;
    if (!items.length || !document.body.contains(inputEl)) {
      closeMenu();
      return;
    }
    const el = ensureMenu();
    el.innerHTML = '';

    items.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'addr-ac-item';
      btn.setAttribute('role', 'option');

      const pin = document.createElement('span');
      pin.className = 'addr-ac-pin';
      pin.textContent = item.isRecent ? '🕒' : '📍';

      const textWrap = document.createElement('span');
      textWrap.className = 'addr-ac-text';

      const mainRow = document.createElement('span');
      mainRow.className = 'addr-ac-main-row';

      const main = document.createElement('span');
      main.className = 'addr-ac-main';
      appendHighlightedText(main, item.street || item.full || '', query);
      mainRow.appendChild(main);

      if (item.isRecent) {
        const badge = document.createElement('span');
        badge.className = 'addr-ac-badge';
        badge.textContent = 'Recent';
        mainRow.appendChild(badge);
      }

      textWrap.appendChild(mainRow);

      if (item.street && item.suburb) {
        const sub = document.createElement('span');
        sub.className = 'addr-ac-sub';
        appendHighlightedText(sub, item.suburb, query);
        textWrap.appendChild(sub);
      }

      const cue = document.createElement('span');
      cue.className = 'addr-ac-enter';
      cue.textContent = '↳';

      btn.appendChild(pin);
      btn.appendChild(textWrap);
      btn.appendChild(cue);

      const pick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        selectItem(item);
      };
      btn.addEventListener('pointerdown', pick);
      btn.addEventListener('mousedown', pick);
      btn.addEventListener('mouseenter', () => {
        activeIdx = idx;
        highlightActive();
      });

      el.appendChild(btn);
    });

    positionMenu();
  }

  async function fetchSuggestions(query) {
    if (abortCtrl) {
      abortCtrl.abort();
      abortCtrl = null;
    }
    clearLoadingTimer();
    const q = String(query || '').trim();
    if (q.length < MIN_QUERY_LEN) {
      closeMenu();
      return;
    }
    const country = String(getCountry() || 'AU').toUpperCase() === 'US' ? 'US' : 'AU';
    abortCtrl = new AbortController();
    const myCtrl = abortCtrl;
    loadingTimer = setTimeout(() => {
      if (abortCtrl === myCtrl && !items.length) showLoading();
    }, LOADING_DELAY_MS);
    try {
      const res = await fetch(
        `/api/address/suggest?q=${encodeURIComponent(q)}&country=${encodeURIComponent(country)}`,
        { signal: myCtrl.signal },
      );
      if (!res.ok) {
        closeMenu();
        return;
      }
      const data = await res.json();
      if (abortCtrl !== myCtrl) return;
      if (document.activeElement !== inputEl) {
        closeMenu();
        return;
      }
      renderSuggestions(data?.suggestions || [], q);
    } catch (err) {
      clearLoadingTimer();
      if (err?.name !== 'AbortError') closeMenu();
    } finally {
      if (abortCtrl === myCtrl) abortCtrl = null;
    }
  }

  inputEl.addEventListener('input', () => {
    const q = inputEl.value.trim();
    if (q === lastQuery) return;
    justSelected = false;
    lastQuery = q;
    if (debounceTimer) clearTimeout(debounceTimer);
    if (q.length < MIN_QUERY_LEN) {
      if (abortCtrl) abortCtrl.abort();
      closeMenu();
      return;
    }
    debounceTimer = setTimeout(() => {
      fetchSuggestions(q);
    }, DEBOUNCE_MS);
  });

  inputEl.addEventListener('focus', () => {
    const q = inputEl.value.trim();
    if (!justSelected && q.length >= MIN_QUERY_LEN && !menuEl) {
      fetchSuggestions(q);
    }
  });

  inputEl.addEventListener('keydown', (e) => {
    if (!menuEl || !items.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIdx = (activeIdx + 1) % items.length;
      highlightActive();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIdx = activeIdx <= 0 ? items.length - 1 : activeIdx - 1;
      highlightActive();
    } else if (e.key === 'Enter' && activeIdx >= 0) {
      e.preventDefault();
      selectItem(items[activeIdx]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeMenu();
    }
  });

  inputEl.addEventListener('blur', () => {
    if (blurTimer) clearTimeout(blurTimer);
    blurTimer = setTimeout(() => closeMenu(), 140);
  });
}
