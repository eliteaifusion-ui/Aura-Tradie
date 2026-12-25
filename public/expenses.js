import { attachLiveVoiceButton } from './voice.js';
import { getCountryRule, formatCountryMoney, getFiscalYearInfo } from './regions.js';

const EXPENSE_CATEGORIES = [
  'Materials & Parts',
  'Fuel & Vehicle',
  'Tools & Equipment',
  'Subcontractors',
  'Workwear & PPE',
  'Software & Phone',
  'Insurance & Rego',
  'Disposal & Tip Fees',
  'Parking & Tolls',
  'Meals & Crew',
  'Other',
];

const CATEGORY_COLORS = {
  'Materials & Parts': '#f59e0b',
  'Fuel & Vehicle': '#38bdf8',
  'Tools & Equipment': '#a78bfa',
  'Subcontractors': '#34d399',
  'Workwear & PPE': '#fb7185',
  'Software & Phone': '#818cf8',
  'Insurance & Rego': '#60a5fa',
  'Disposal & Tip Fees': '#94a3b8',
  'Parking & Tolls': '#fbbf24',
  'Meals & Crew': '#2dd4bf',
  'Other': '#cbd5e1',
};

function getAuFyInfo(dateStr) {
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  const dt = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date();
  const year = dt.getFullYear();
  const month = dt.getMonth() + 1;
  const startYear = month >= 7 ? year : year - 1;
  const fyLabel = `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
  let quarter = 'Q4';
  if (month >= 7 && month <= 9) quarter = 'Q1';
  else if (month >= 10 && month <= 12) quarter = 'Q2';
  else if (month >= 1 && month <= 3) quarter = 'Q3';
  return { fyLabel, quarter, startYear };
}

function fmtMoney(n) {
  return `$${(Number(n) || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function initExpensesTracker({ getCountry, compressImageFile, showToast, escapeHtml, refreshVault, chooseVaultFolder }) {
  const $ = (id) => document.getElementById(id);
  const activeCountry = () => (typeof getCountry === 'function' ? getCountry() : 'AU') || 'AU';
  const fmtMoney = (n) => formatCountryMoney(n, activeCountry());

  let expenses = [];
  let pendingPhotos = [];
  let editingId = '';
  let activePeriod = 'fy_current';
  let currentFy = getFiscalYearInfo(new Date().toISOString().slice(0, 10), activeCountry());

  function updateFyButtonLabels() {
    const rule = getCountryRule(activeCountry());
    currentFy = getFiscalYearInfo(new Date().toISOString().slice(0, 10), rule.code);
    const prevFyLabel = rule.fyStartMonth === 1
      ? String(currentFy.startYear - 1)
      : `${currentFy.startYear - 1}-${String(currentFy.startYear % 100).padStart(2, '0')}`;
    const btnCur = $('exp-period-fy-cur');
    const btnPrev = $('exp-period-fy-prev');
    if (btnCur) btnCur.textContent = `${rule.fyPrefix} ${currentFy.fyLabel}`;
    if (btnPrev) btnPrev.textContent = `${rule.fyPrefix} ${prevFyLabel}`;
    const qIds = { Q1: 'exp-period-q1', Q2: 'exp-period-q2', Q3: 'exp-period-q3', Q4: 'exp-period-q4' };
    Object.entries(qIds).forEach(([q, id]) => {
      if ($(id) && currentFy.qLabels?.[q]) $(id).textContent = currentFy.qLabels[q];
    });
  }

  function renderPendingThumbs() {
    const box = $('exp-thumbs');
    if (!box) return;
    box.innerHTML = '';
    pendingPhotos.forEach((img, idx) => {
      const card = document.createElement('div');
      card.className = 'thumb-card';
      card.innerHTML = `
        <img src="${img.dataUrl}" alt="${escapeHtml(img.name)}" style="cursor:zoom-in" />
        <button class="thumb-remove" type="button">×</button>
        <div class="thumb-footer"><span class="thumb-label">${escapeHtml(img.name)}</span></div>
      `;
      card.querySelector('img')?.addEventListener('click', () => openReceiptModal(img.dataUrl, img.name));
      card.querySelector('.thumb-remove')?.addEventListener('click', () => {
        pendingPhotos.splice(idx, 1);
        renderPendingThumbs();
      });
      box.appendChild(card);
    });
  }

  function openReceiptModal(src, title = 'Receipt Photo') {
    const modal = $('receipt-zoom-modal');
    const img = $('receipt-zoom-img');
    const t = $('receipt-zoom-title');
    if (!modal || !img || !src) return;
    img.src = src;
    if (t) t.textContent = `🧾 ${title}`;
    modal.dataset.currentSrc = src;
    modal.classList.add('open');
  }

  function autoCalcGstFromTotal() {
    const rule = getCountryRule(activeCountry());
    const hasGst = Boolean($('exp-f-has-gst')?.checked);
    const total = Number($('exp-f-total')?.value || 0);
    const gstInput = $('exp-f-gst');
    if (!gstInput) return;
    if (!hasGst) {
      gstInput.value = '0.00';
      gstInput.disabled = true;
    } else {
      gstInput.disabled = false;
      gstInput.value = total > 0 && rule.defaultExpenseTaxDivisor > 0 ? (total / rule.defaultExpenseTaxDivisor).toFixed(2) : '';
    }
    updateLiveExGstLabel();
  }

  function updateLiveExGstLabel() {
    const lbl = $('exp-f-exgst-preview');
    if (!lbl) return;
    const rule = getCountryRule(activeCountry());
    const total = Math.max(0, Number($('exp-f-total')?.value || 0));
    const hasGst = Boolean($('exp-f-has-gst')?.checked);
    const gst = hasGst ? Math.max(0, Number($('exp-f-gst')?.value || 0)) : 0;
    const ex = Math.max(0, total - gst);
    lbl.textContent = `Ex-${rule.taxName}: ${fmtMoney(ex)} • Est. ${rule.taxName}: ${fmtMoney(gst)}`;
  }

  function resetForm() {
    editingId = '';
    pendingPhotos = [];
    renderPendingThumbs();
    if ($('exp-voice-note')) $('exp-voice-note').value = '';
    if ($('exp-f-supplier')) $('exp-f-supplier').value = '';
    if ($('exp-f-abn')) $('exp-f-abn').value = '';
    if ($('exp-f-date')) $('exp-f-date').value = new Date().toISOString().slice(0, 10);
    if ($('exp-f-ref')) $('exp-f-ref').value = '';
    if ($('exp-f-total')) $('exp-f-total').value = '';
    if ($('exp-f-gst')) { $('exp-f-gst').value = ''; $('exp-f-gst').disabled = false; }
    if ($('exp-f-has-gst')) $('exp-f-has-gst').checked = true;
    if ($('exp-f-tax-inv')) $('exp-f-tax-inv').checked = true;
    if ($('exp-f-category')) $('exp-f-category').value = 'Materials & Parts';
    if ($('exp-f-payment')) $('exp-f-payment').value = 'Business Card';
    if ($('exp-f-job')) $('exp-f-job').value = '';
    if ($('exp-f-notes')) $('exp-f-notes').value = '';
    if ($('exp-scan-warning')) { $('exp-scan-warning').style.display = 'none'; $('exp-scan-warning').textContent = ''; }
    if ($('btn-exp-save')) $('btn-exp-save').textContent = '💾 Save Receipt';
    if ($('btn-exp-cancel-edit')) $('btn-exp-cancel-edit').style.display = 'none';
    if ($('exp-form-heading')) $('exp-form-heading').textContent = '2. Check & Save Receipt Details';
    if ($('exp-save-vault-wrap')) $('exp-save-vault-wrap').style.display = 'flex';
    updateLiveExGstLabel();
  }

  function populateFormForEdit(item) {
    editingId = item.id;
    pendingPhotos = [];
    renderPendingThumbs();
    if ($('exp-f-supplier')) $('exp-f-supplier').value = item.supplier || '';
    if ($('exp-f-abn')) $('exp-f-abn').value = item.supplierAbn || '';
    if ($('exp-f-date')) $('exp-f-date').value = item.date || new Date().toISOString().slice(0, 10);
    if ($('exp-f-ref')) $('exp-f-ref').value = item.invoiceRef || '';
    if ($('exp-f-total')) $('exp-f-total').value = Number(item.totalIncGst || 0).toFixed(2);
    if ($('exp-f-has-gst')) $('exp-f-has-gst').checked = item.hasGst !== false;
    if ($('exp-f-gst')) {
      $('exp-f-gst').disabled = item.hasGst === false;
      $('exp-f-gst').value = item.hasGst === false ? '0.00' : Number(item.gstAmount || 0).toFixed(2);
    }
    if ($('exp-f-tax-inv')) $('exp-f-tax-inv').checked = item.isTaxInvoice !== false;
    if ($('exp-f-category')) $('exp-f-category').value = item.category || 'Materials & Parts';
    if ($('exp-f-payment')) $('exp-f-payment').value = item.paymentMethod || 'Business Card';
    if ($('exp-f-job')) $('exp-f-job').value = item.jobTag || '';
    if ($('exp-f-notes')) $('exp-f-notes').value = item.notes || '';
    if ($('btn-exp-save')) $('btn-exp-save').textContent = '💾 Update Receipt';
    if ($('btn-exp-cancel-edit')) $('btn-exp-cancel-edit').style.display = 'inline-flex';
    if ($('exp-form-heading')) $('exp-form-heading').textContent = `Editing: ${item.supplier || 'Receipt'}`;
    if ($('exp-save-vault-wrap')) $('exp-save-vault-wrap').style.display = 'none';
    updateLiveExGstLabel();
    $('exp-f-supplier')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('exp-f-supplier')?.focus();
  }

  function getFilteredExpenses() {
    const rule = getCountryRule(activeCountry());
    const prevFyLabel = rule.fyStartMonth === 1
      ? String(currentFy.startYear - 1)
      : `${currentFy.startYear - 1}-${String(currentFy.startYear % 100).padStart(2, '0')}`;
    const cat = $('exp-cat-filter')?.value || 'all';
    const q = ($('exp-search')?.value || '').trim().toLowerCase();

    return expenses.filter((it) => {
      if (cat !== 'all' && it.category !== cat) return false;
      const fy = getFiscalYearInfo(it.date, rule.code);
      if (activePeriod === 'fy_current' && fy.fyLabel !== currentFy.fyLabel) return false;
      if (activePeriod === 'fy_prev' && fy.fyLabel !== prevFyLabel) return false;
      if (['q1', 'q2', 'q3', 'q4'].includes(activePeriod)) {
        if (fy.fyLabel !== currentFy.fyLabel || fy.quarter.toLowerCase() !== activePeriod) return false;
      }
      if (!q) return true;
      const hay = `${it.supplier || ''} ${it.supplierAbn || ''} ${it.invoiceRef || ''} ${it.category || ''} ${it.jobTag || ''} ${it.notes || ''} ${(it.lineItems || []).join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }

  function renderExpenses() {
    const filtered = getFilteredExpenses();
    const totalInc = filtered.reduce((s, x) => s + (Number(x.totalIncGst) || 0), 0);
    const totalGst = filtered.reduce((s, x) => s + (x.hasGst !== false ? (Number(x.gstAmount) || 0) : 0), 0);
    const totalEx = filtered.reduce((s, x) => s + (Number(x.exGst) || 0), 0);
    const rule = getCountryRule(activeCountry());
    const missingTaxInv = filtered.filter((x) => x.hasGst !== false && Number(x.totalIncGst) >= rule.receiptTaxThreshold && x.isTaxInvoice === false).length;

    if ($('exp-kpi-total')) $('exp-kpi-total').textContent = fmtMoney(totalInc);
    if ($('exp-kpi-gst')) $('exp-kpi-gst').textContent = fmtMoney(totalGst);
    if ($('exp-kpi-exgst')) $('exp-kpi-exgst').textContent = fmtMoney(totalEx);
    if ($('exp-kpi-count')) $('exp-kpi-count').textContent = String(filtered.length);

    const warnBar = $('exp-tax-inv-alert');
    if (warnBar) {
      if (missingTaxInv > 0) {
        warnBar.style.display = 'block';
        warnBar.textContent = `⚠️ ${missingTaxInv} receipt(s) are missing valid tax receipt details. ${rule.receiptThresholdNote}`;
      } else {
        warnBar.style.display = 'none';
      }
    }

    // Category breakdown bars
    const catBox = $('exp-cat-breakdown');
    if (catBox) {
      if (!filtered.length) {
        catBox.innerHTML = '';
        catBox.style.display = 'none';
      } else {
        const totalsByCat = {};
        filtered.forEach((it) => {
          const c = it.category || 'Other';
          totalsByCat[c] = (totalsByCat[c] || 0) + (Number(it.totalIncGst) || 0);
        });
        const sortedCats = Object.entries(totalsByCat).sort((a, b) => b[1] - a[1]);
        catBox.style.display = 'grid';
        catBox.innerHTML = sortedCats.map(([c, amt]) => {
          const pct = totalInc > 0 ? Math.max(4, Math.round((amt / totalInc) * 100)) : 0;
          const col = CATEGORY_COLORS[c] || '#f59e0b';
          return `
            <div style="display:grid; gap:4px">
              <div style="display:flex; justify-content:space-between; font-size:12px">
                <span>${escapeHtml(c)}</span>
                <strong>${fmtMoney(amt)} <span style="color:var(--text-dim); font-weight:500">(${pct}%)</span></strong>
              </div>
              <div style="height:6px; border-radius:99px; background:rgba(255,255,255,0.08); overflow:hidden">
                <div style="height:100%; width:${pct}%; background:${col}; border-radius:99px"></div>
              </div>
            </div>
          `;
        }).join('');
      }
    }

    // Ledger list
    const listBox = $('exp-ledger-list');
    if (!listBox) return;
    if (!filtered.length) {
      listBox.innerHTML = `
        <div class="card empty-state">
          <div style="font-size:38px">🧤</div>
          <h3 style="color:var(--text)">${expenses.length ? 'No receipts in this filter' : 'No receipts saved yet'}</h3>
          <p>${expenses.length ? 'Switch period/quarter above or clear your search.' : 'Snap a faded Bunnings, Reece, BP, or supplier receipt from your glovebox above — AI extracts Supplier, ABN, Total & GST for your accountant CSV summary.'}</p>
        </div>
      `;
      return;
    }

    const wrap = document.createElement('div');
    wrap.style.display = 'grid';
    wrap.style.gap = '10px';
    const expBulkBar = document.createElement('div');
    expBulkBar.className = 'bulk-bar';
    expBulkBar.style.marginBottom = '0';
    expBulkBar.innerHTML = `
      <label class="bulk-select-label"><input type="checkbox" class="bulk-cb" id="exp-select-all" /> Select All (<span id="exp-sel-count">0</span>/${filtered.length})</label>
      <button class="btn btn-danger btn-sm" type="button" id="exp-bulk-del" disabled>🗑️ Delete Selected</button>
    `;
    wrap.appendChild(expBulkBar);

    filtered.forEach((it) => {
      const fy = getFiscalYearInfo(it.date, activeCountry());
      const col = CATEGORY_COLORS[it.category] || '#f59e0b';
      const photo = it.receiptPhotos?.[0];
      const needsTaxInv = it.hasGst !== false && Number(it.totalIncGst) >= 82.5 && it.isTaxInvoice === false;

      const card = document.createElement('div');
      card.className = 'card';
      card.style.padding = '13px 15px';
      card.innerHTML = `
        <div style="display:flex; gap:12px; align-items:flex-start; flex-wrap:wrap">
          <input type="checkbox" class="bulk-cb exp-select-cb" data-id="${escapeHtml(it.id)}" aria-label="Select receipt" style="margin-top:4px" />
          ${photo?.url ? `
            <button type="button" class="exp-photo-thumb-btn" style="padding:0; border:1px solid var(--border-strong); border-radius:9px; overflow:hidden; width:62px; height:76px; flex-shrink:0; cursor:zoom-in; background:#0f172a" title="Click to zoom receipt photo">
              <img src="${escapeHtml(photo.url)}" alt="Receipt" style="width:100%; height:100%; object-fit:cover; display:block" loading="lazy" />
            </button>
          ` : `
            <div style="width:62px; height:76px; border-radius:9px; border:1px dashed var(--border-strong); display:grid; place-items:center; flex-shrink:0; color:var(--text-dim); font-size:20px" title="Manual entry (no photo)">🧾</div>
          `}
          <div style="flex:1; min-width:200px">
            <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap">
              <strong style="font-size:15px">${escapeHtml(it.supplier || 'Receipt')}</strong>
              <span class="step-tag" style="color:${col}; border-color:${col}44">${escapeHtml(it.category || 'Other')}</span>
              <span class="step-tag">${escapeHtml(fy.quarter)} · FY ${escapeHtml(fy.fyLabel)}</span>
              ${it.hasGst === false ? '<span class="step-tag" style="color:#94a3b8">GST-Free</span>' : ''}
              ${needsTaxInv ? '<span class="step-tag" style="color:#fca5a5; border-color:rgba(248,113,113,0.45)">⚠️ No Tax Inv</span>' : ''}
            </div>
            <div style="font-size:12px; color:var(--text-muted); margin-top:4px">
              📅 ${escapeHtml(it.date || '')}${it.invoiceRef ? ` • #${escapeHtml(it.invoiceRef)}` : ''}${it.supplierAbn ? ` • ABN ${escapeHtml(it.supplierAbn)}` : ''}${it.paymentMethod ? ` • ${escapeHtml(it.paymentMethod)}` : ''}${it.jobTag ? ` • Job: ${escapeHtml(it.jobTag)}` : ''}
            </div>
            ${it.notes ? `<div style="font-size:12.5px; color:#cbd5e1; margin-top:5px">${escapeHtml(it.notes)}</div>` : ''}
          </div>
          <div style="text-align:right; min-width:130px; display:grid; gap:4px; justify-items:end">
            <div style="font-size:18px; font-weight:900; color:#f8fafc">${fmtMoney(it.totalIncGst)}</div>
            <div style="font-size:11.5px; color:#6ee7b7; font-weight:700">GST: ${fmtMoney(it.hasGst === false ? 0 : it.gstAmount)}</div>
            <div style="font-size:11px; color:var(--text-dim)">Ex-GST: ${fmtMoney(it.exGst)}</div>
            <div style="display:flex; gap:5px; margin-top:4px; flex-wrap:wrap; justify-content:flex-end">
              <button class="btn ${it.vaultItemId ? 'btn-secondary' : 'btn-purple'} btn-sm exp-vault-btn" type="button" title="Save or move this receipt into a Job Vault folder">${it.vaultItemId ? '📁 Vault Folder' : '🔐 Save to Vault'}</button>
              <button class="btn btn-secondary btn-sm exp-edit-btn" type="button">✏️ Edit</button>
              <button class="btn btn-danger btn-sm exp-del-btn" type="button" title="Move receipt to Recycle Bin">🗑️</button>
            </div>
          </div>
        </div>
      `;

      card.querySelector('.exp-photo-thumb-btn')?.addEventListener('click', () => {
        openReceiptModal(photo.url, `${it.supplier || 'Receipt'} (${it.date || ''})`);
      });
      card.querySelector('.exp-vault-btn')?.addEventListener('click', async () => {
        const picked = chooseVaultFolder
          ? await chooseVaultFolder({ title: `🔐 Save "${it.supplier || 'Receipt'}" to Folder`, currentFolderId: it.vaultFolderId || '' })
          : { folderId: '', folderName: 'Job Vault' };
        if (!picked) return;
        const r = await fetch(`/api/expenses/${encodeURIComponent(it.id)}/save-to-vault`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ folderId: picked.folderId }),
        });
        const d = await r.json();
        if (r.ok && d.ok) {
          it.vaultItemId = d.expense.vaultItemId;
          it.vaultFolderId = d.expense.vaultFolderId;
          renderExpenses();
          refreshVault?.();
          showToast(`🔐 Saved receipt into "${picked.folderName}"!`);
        } else {
          showToast(d.error || 'Could not save receipt to Vault');
        }
      });
      card.querySelector('.exp-edit-btn')?.addEventListener('click', () => populateFormForEdit(it));
      card.querySelector('.exp-del-btn')?.addEventListener('click', async () => {
        if (!confirm(`Move receipt "${it.supplier || 'Receipt'} (${fmtMoney(it.totalIncGst)})" to the Recycle Bin?\n\nYou can restore it anytime from the Recycle Bin.`)) return;
        const r = await fetch(`/api/expenses/${encodeURIComponent(it.id)}`, { method: 'DELETE' });
        if (r.ok) {
          expenses = expenses.filter((x) => x.id !== it.id);
          renderExpenses();
          window.__refreshRecycleBin?.();
          showToast('🗑️ Receipt moved to Recycle Bin (restore anytime)');
        }
      });

      wrap.appendChild(card);
    });

    listBox.innerHTML = '';
    listBox.appendChild(wrap);

    const eAll = wrap.querySelector('#exp-select-all');
    const eCnt = wrap.querySelector('#exp-sel-count');
    const eDel = wrap.querySelector('#exp-bulk-del');
    const eCbs = () => Array.from(wrap.querySelectorAll('.exp-select-cb'));
    const syncExpBulk = () => {
      const cbs = eCbs();
      const sel = cbs.filter((cb) => cb.checked);
      cbs.forEach((cb) => cb.closest('.card')?.classList.toggle('bulk-selected', cb.checked));
      if (eCnt) eCnt.textContent = String(sel.length);
      if (eAll) eAll.checked = cbs.length > 0 && sel.length === cbs.length;
      if (eDel) {
        eDel.disabled = sel.length === 0;
        eDel.textContent = sel.length ? `🗑️ Delete Selected (${sel.length})` : '🗑️ Delete Selected';
      }
    };
    eAll?.addEventListener('change', () => {
      eCbs().forEach((cb) => { cb.checked = eAll.checked; });
      syncExpBulk();
    });
    eCbs().forEach((cb) => cb.addEventListener('change', syncExpBulk));
    eDel?.addEventListener('click', async () => {
      const ids = eCbs().filter((cb) => cb.checked).map((cb) => cb.dataset.id).filter(Boolean);
      if (!ids.length) return;
      if (!confirm(`Move ${ids.length} selected receipt(s) to the Recycle Bin?\n\nYou can restore them anytime from the Recycle Bin.`)) return;
      eDel.disabled = true;
      eDel.textContent = 'Deleting...';
      const deletedSet = new Set();
      for (const id of ids) {
        const r = await fetch(`/api/expenses/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (r.ok) deletedSet.add(id);
      }
      expenses = expenses.filter((x) => !deletedSet.has(x.id));
      renderExpenses();
      window.__refreshRecycleBin?.();
      showToast(`🗑️ Moved ${deletedSet.size} receipt(s) to Recycle Bin!`);
    });
  }

  async function refreshExpenses() {
    try {
      const res = await fetch('/api/expenses');
      const data = await res.json();
      if (res.ok && data.ok) {
        expenses = Array.isArray(data.items) ? data.items : [];
        if (data.currentFy?.fyLabel) currentFy = data.currentFy;
        updateFyButtonLabels();
        renderExpenses();
      }
    } catch { /* ignore */ }
  }

  async function addReceiptFiles(files) {
    if (!files?.length) return;
    let added = 0;
    for (const f of Array.from(files)) {
      if (!f.type.startsWith('image/')) continue;
      const dataUrl = await compressImageFile(f, 1600, 0.88);
      pendingPhotos.push({ name: f.name || 'receipt.jpg', dataUrl });
      added++;
    }
    if (added) {
      renderPendingThumbs();
      showToast(`📸 Added ${added} receipt photo(s) — click ⚡ Scan Receipt!`);
    }
  }

  async function scanPendingReceipt() {
    const btn = $('btn-exp-scan');
    const voiceNote = ($('exp-voice-note')?.value || '').trim();
    if (!pendingPhotos.length && !voiceNote) {
      showToast('Snap or upload a receipt photo (or add a voice note) first.');
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Reading Receipt...'; }
    try {
      const res = await fetch('/api/expenses/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ images: pendingPhotos, voiceNote }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Could not scan receipt');
      const r = data.receipt || {};
      if ($('exp-f-supplier')) $('exp-f-supplier').value = r.supplier || '';
      if ($('exp-f-abn')) $('exp-f-abn').value = r.supplierAbn || '';
      if ($('exp-f-date')) $('exp-f-date').value = r.date || new Date().toISOString().slice(0, 10);
      if ($('exp-f-ref')) $('exp-f-ref').value = r.invoiceRef || '';
      if ($('exp-f-total')) $('exp-f-total').value = r.totalIncGst > 0 ? Number(r.totalIncGst).toFixed(2) : '';
      if ($('exp-f-has-gst')) $('exp-f-has-gst').checked = r.hasGst !== false;
      if ($('exp-f-gst')) {
        $('exp-f-gst').disabled = r.hasGst === false;
        $('exp-f-gst').value = r.hasGst === false ? '0.00' : (r.gstAmount > 0 ? Number(r.gstAmount).toFixed(2) : '');
      }
      if ($('exp-f-tax-inv')) $('exp-f-tax-inv').checked = r.isTaxInvoice !== false;
      if ($('exp-f-category') && EXPENSE_CATEGORIES.includes(r.category)) $('exp-f-category').value = r.category;
      if ($('exp-f-payment')) $('exp-f-payment').value = r.paymentMethod || 'Business Card';
      if ($('exp-f-job')) $('exp-f-job').value = r.jobTag || '';
      if ($('exp-f-notes')) {
        $('exp-f-notes').value = r.notes || (Array.isArray(r.lineItems) ? r.lineItems.join(', ') : '');
      }
      const warn = $('exp-scan-warning');
      if (warn) {
        if (r.confidenceNote) {
          warn.style.display = 'block';
          warn.textContent = `ℹ️ Please double-check: ${r.confidenceNote}`;
        } else {
          warn.style.display = 'none';
        }
      }
      updateLiveExGstLabel();
      showToast('✅ Receipt read! Check the numbers & click 💾 Save Receipt.');
    } catch (err) {
      showToast(`Scan error: ${err.message}`);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '⚡ Scan Receipt with AI'; }
    }
  }

  async function saveExpense() {
    const supplier = ($('exp-f-supplier')?.value || '').trim();
    const total = Number($('exp-f-total')?.value || 0);
    if (!supplier) {
      showToast('Enter the supplier / store name first.');
      $('exp-f-supplier')?.focus();
      return;
    }
    if (!Number.isFinite(total) || total <= 0) {
      showToast('Enter a valid total amount ($ AUD).');
      $('exp-f-total')?.focus();
      return;
    }
    const btn = $('btn-exp-save');
    const origText = btn?.textContent || '💾 Save Receipt';
    if (btn) { btn.disabled = true; btn.textContent = '💾 Saving...'; }
    try {
      const payload = {
        supplier,
        supplierAbn: ($('exp-f-abn')?.value || '').trim(),
        date: $('exp-f-date')?.value || new Date().toISOString().slice(0, 10),
        invoiceRef: ($('exp-f-ref')?.value || '').trim(),
        totalIncGst: total,
        hasGst: Boolean($('exp-f-has-gst')?.checked),
        gstAmount: $('exp-f-has-gst')?.checked ? ($('exp-f-gst')?.value || '') : 0,
        isTaxInvoice: Boolean($('exp-f-tax-inv')?.checked),
        category: $('exp-f-category')?.value || 'Materials & Parts',
        paymentMethod: $('exp-f-payment')?.value || 'Business Card',
        jobTag: ($('exp-f-job')?.value || '').trim(),
        notes: ($('exp-f-notes')?.value || '').trim(),
      };

      if (editingId) {
        const res = await fetch(`/api/expenses/${encodeURIComponent(editingId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Could not update receipt');
        expenses = expenses.map((x) => (x.id === editingId ? data.expense : x));
        resetForm();
        renderExpenses();
        showToast('✅ Receipt updated!');
      } else {
        const saveToVault = Boolean($('exp-f-save-vault')?.checked);
        let folderId = '';
        let folderName = 'Job Vault';
        if (saveToVault && chooseVaultFolder) {
          const picked = await chooseVaultFolder({ title: `🔐 Pick Vault Folder for "${supplier}" Receipt` });
          if (!picked) {
            if (btn) { btn.disabled = false; btn.textContent = origText; }
            return;
          }
          folderId = picked.folderId;
          folderName = picked.folderName || 'Job Vault';
        }
        const res = await fetch('/api/expenses', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, receiptPhotos: pendingPhotos, saveToVault, folderId }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Could not save receipt');
        expenses.unshift(data.expense);
        resetForm();
        renderExpenses();
        if (saveToVault) refreshVault?.();
        showToast(
          saveToVault
            ? `✅ Saved ${supplier} (${fmtMoney(data.expense.totalIncGst)}) to GST Summary + "${folderName}"!`
            : `✅ Saved ${supplier} (${fmtMoney(data.expense.totalIncGst)} • Est. GST ${fmtMoney(data.expense.gstAmount)}) to Receipt Summary!`
        );
      }
    } catch (err) {
      showToast(`Save error: ${err.message}`);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = origText; }
    }
  }

  function exportBasCsv() {
    const cat = $('exp-cat-filter')?.value || 'all';
    const url = `/api/expenses/export-csv?period=${encodeURIComponent(activePeriod)}&fy=${encodeURIComponent(currentFy.fyLabel)}&category=${encodeURIComponent(cat)}`;
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
    const rule = getCountryRule(activeCountry());
    showToast(`📊 Downloaded Receipt & ${rule.taxName} Summary CSV!`);
  }

  // Wire UI Events
  const dropzone = $('exp-dropzone');
  const fileInput = $('exp-file-input');
  const camInput = $('exp-cam-input');
  $('btn-exp-cam')?.addEventListener('click', () => {
    const isMob = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
    if (!isMob && window.__openWebcamCapture && fileInput) {
      window.__openWebcamCapture(fileInput, fileInput);
    } else {
      camInput?.click();
    }
  });
  $('btn-exp-upload')?.addEventListener('click', () => fileInput?.click());
  camInput?.addEventListener('change', (e) => { addReceiptFiles(e.target.files); e.target.value = ''; });
  fileInput?.addEventListener('change', (e) => { addReceiptFiles(e.target.files); e.target.value = ''; });
  if (dropzone) {
    ['dragenter', 'dragover'].forEach((ev) => dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.add('dragover'); }));
    ['dragleave', 'drop'].forEach((ev) => dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.remove('dragover'); }));
    dropzone.addEventListener('drop', (e) => addReceiptFiles(e.dataTransfer?.files));
  }

  attachLiveVoiceButton({
    buttonEl: $('btn-exp-mic'),
    inputEl: $('exp-voice-note'),
    statusEl: $('exp-mic-status'),
    idleLabel: '🎤',
    showToast,
  });

  $('btn-exp-scan')?.addEventListener('click', scanPendingReceipt);
  $('btn-exp-save')?.addEventListener('click', saveExpense);
  $('btn-exp-cancel-edit')?.addEventListener('click', resetForm);
  $('btn-exp-export-csv')?.addEventListener('click', exportBasCsv);
  $('btn-exp-refresh')?.addEventListener('click', async () => {
    await refreshExpenses();
    const rule = getCountryRule(activeCountry());
    showToast(`Receipts & ${rule.taxName} summary refreshed`);
  });

  $('exp-f-total')?.addEventListener('input', autoCalcGstFromTotal);
  $('exp-f-has-gst')?.addEventListener('change', autoCalcGstFromTotal);
  $('exp-f-gst')?.addEventListener('input', updateLiveExGstLabel);
  $('exp-cat-filter')?.addEventListener('change', renderExpenses);
  $('exp-search')?.addEventListener('input', renderExpenses);

  document.querySelectorAll('#exp-period-tabs [data-period]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activePeriod = btn.dataset.period;
      document.querySelectorAll('#exp-period-tabs [data-period]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      renderExpenses();
    });
  });

  // Receipt Zoom Modal
  $('receipt-zoom-close')?.addEventListener('click', () => $('receipt-zoom-modal')?.classList.remove('open'));
  $('receipt-zoom-done')?.addEventListener('click', () => $('receipt-zoom-modal')?.classList.remove('open'));
  $('receipt-zoom-modal')?.addEventListener('click', (e) => {
    if (e.target === $('receipt-zoom-modal')) $('receipt-zoom-modal')?.classList.remove('open');
  });
  $('receipt-zoom-dl')?.addEventListener('click', () => {
    const src = $('receipt-zoom-modal')?.dataset.currentSrc;
    if (!src) return;
    const a = document.createElement('a');
    a.href = src;
    a.download = 'AuraTradie-Receipt.jpg';
    a.click();
  });

  resetForm();
  updateFyButtonLabels();

  return {
    refreshExpenses,
    refreshCountryUi() {
      updateFyButtonLabels();
      updateLiveExGstLabel();
      renderExpenses();
    },
  };
}
