// Reusable live multi-address autocomplete strictly for tradie Address inputs.
// Queries /api/address/suggest (free Photon + Nominatim proxy scoped to AU / US).

const MIN_QUERY_LEN = 3;
const DEBOUNCE_MS = 260;

export function attachAddressAutocomplete(inputEl, options = {}) {
  if (!inputEl || inputEl.dataset.addrAcAttached === '1') return;
  inputEl.dataset.addrAcAttached = '1';
  inputEl.setAttribute('autocomplete', 'off');

  const getCountry = typeof options.getCountry === 'function' ? options.getCountry : () => 'AU';
  const splitSuburbEl = options.splitSuburbEl || null;
  const onSelect = typeof options.onSelect === 'function' ? options.onSelect : null;

  let menuEl = null;
  let debounceTimer = null;
  let abortCtrl = null;
  let blurTimer = null;
  let items = [];
  let activeIdx = -1;
  let lastQuery = '';

  function closeMenu() {
    activeIdx = -1;
    items = [];
    if (menuEl && menuEl.parentNode) {
      menuEl.parentNode.removeChild(menuEl);
    }
    menuEl = null;
    window.removeEventListener('scroll', handleReposition, true);
    window.removeEventListener('resize', handleReposition);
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
    const width = Math.max(260, Math.min(rect.width, window.innerWidth - 16));
    let left = rect.left;
    if (left + width > window.innerWidth - 8) {
      left = Math.max(8, window.innerWidth - width - 8);
    }
    const spaceBelow = window.innerHeight - rect.bottom - 10;
    const estimatedHeight = Math.min(280, Math.max(52, items.length * 50 + 8));

    menuEl.style.width = `${Math.round(width)}px`;
    menuEl.style.left = `${Math.round(left)}px`;
    if (spaceBelow < estimatedHeight && rect.top > spaceBelow) {
      menuEl.style.top = 'auto';
      menuEl.style.bottom = `${Math.round(window.innerHeight - rect.top + 4)}px`;
    } else {
      menuEl.style.bottom = 'auto';
      menuEl.style.top = `${Math.round(rect.bottom + 4)}px`;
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

  function selectItem(item) {
    if (!item) return;
    if (blurTimer) {
      clearTimeout(blurTimer);
      blurTimer = null;
    }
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

  function renderSuggestions(list) {
    items = Array.isArray(list) ? list : [];
    activeIdx = -1;
    if (!items.length || !document.body.contains(inputEl)) {
      closeMenu();
      return;
    }
    if (!menuEl) {
      menuEl = document.createElement('div');
      menuEl.className = 'addr-ac-menu';
      menuEl.setAttribute('role', 'listbox');
      document.body.appendChild(menuEl);
      window.addEventListener('scroll', handleReposition, true);
      window.addEventListener('resize', handleReposition);
    }
    menuEl.innerHTML = '';

    items.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'addr-ac-item';
      btn.setAttribute('role', 'option');

      const pin = document.createElement('span');
      pin.className = 'addr-ac-pin';
      pin.textContent = '📍';

      const textWrap = document.createElement('span');
      textWrap.className = 'addr-ac-text';

      const main = document.createElement('span');
      main.className = 'addr-ac-main';
      main.textContent = item.street || item.full || '';
      textWrap.appendChild(main);

      if (item.street && item.suburb) {
        const sub = document.createElement('span');
        sub.className = 'addr-ac-sub';
        sub.textContent = item.suburb;
        textWrap.appendChild(sub);
      }

      btn.appendChild(pin);
      btn.appendChild(textWrap);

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

      menuEl.appendChild(btn);
    });

    positionMenu();
  }

  async function fetchSuggestions(query) {
    if (abortCtrl) {
      abortCtrl.abort();
      abortCtrl = null;
    }
    const q = String(query || '').trim();
    if (q.length < MIN_QUERY_LEN) {
      closeMenu();
      return;
    }
    const country = String(getCountry() || 'AU').toUpperCase() === 'US' ? 'US' : 'AU';
    abortCtrl = new AbortController();
    const myCtrl = abortCtrl;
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
      renderSuggestions(data?.suggestions || []);
    } catch (err) {
      if (err?.name !== 'AbortError') closeMenu();
    } finally {
      if (abortCtrl === myCtrl) abortCtrl = null;
    }
  }

  inputEl.addEventListener('input', () => {
    const q = inputEl.value.trim();
    if (q === lastQuery) return;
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
    blurTimer = setTimeout(() => closeMenu(), 120);
  });
}
