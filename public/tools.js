import { buildSupplierUrl, getSuppliersForTrade, renderSupplierBuyChipsHtml } from './suppliers.js';
import { attachLiveVoiceButton } from './voice.js';
import { getCountryRule, formatCountryMoney, normalizeCountry } from './regions.js';
import { attachAddressAutocomplete } from './address-autocomplete.js';

// Modular Desktop Controller for Trade Power Tools:
// 1. Single "Can't Resist" Quotes (Job List + Live Editor)
// 2. Morning Crew Run Sheets & Wholesaler Pick-List
// 3. Blueprint / Scope -> Material Takeoff & Wastage Calculator
// 4. 15-Second "While You're Here" Variation Sign-Off (with live /v/:id approval tracking)
// 5. Customer Link + Active Links Manager + Incoming Requests
// 6. Overdue Invoice Chaser
// 7. Branded Invoice Creator
// 8. Smart Trade Parts & Suppliers Hub (Reece, Tradelink, Bunnings, Total Tools & more)

export function initTradeTools({ getAiConfig, getProfile, getCurrentJob, setBusinessName, setLogoDataUrl, openLogoLightbox, compressImageFile, showToast, escapeHtml, switchTab, loadIntoJobReport, refreshVault, chooseVaultFolder, openVaultFolder, openCalendarDate, refreshCalendar }) {
  const $ = (id) => document.getElementById(id);

  const toolFiles = {
    agent: [],
    quote: [],
    invoice: [],
    supply: [],
    cleaner: [],
    runsheet: [],
    takeoff: [],
    variationPhoto: '',
  };

  let customSuppliers = [];
  let supplyTradeFilter = 'All Trades';
  if ($('sup-trade-filter')) $('sup-trade-filter').value = supplyTradeFilter;

  function activeSupplyTrade() {
    return supplyTradeFilter === 'All Trades' ? (getProfile().tradeType || 'All Trades') : supplyTradeFilter;
  }

  function buyChips(query, bestSupplier = '', max = 4, overrideTrade = null) {
    return renderSupplierBuyChipsHtml(query, {
      tradeType: overrideTrade || getProfile().tradeType,
      customSuppliers,
      bestSupplier,
      max,
      country: getProfile().country || 'AU',
    });
  }

  let currentVarId = '';

  function renderMiniThumbs(boxId, list) {
    const box = $(boxId);
    if (!box) return;
    box.innerHTML = '';
    list.forEach((img, idx) => {
      const card = document.createElement('div');
      card.className = 'thumb-card';
      card.innerHTML = `
        <img src="${img.dataUrl}" alt="${escapeHtml(img.name)}" />
        <button class="thumb-remove" type="button">×</button>
        <div class="thumb-footer"><span class="thumb-label">${escapeHtml(img.name)}</span></div>
      `;
      card.querySelector('.thumb-remove').addEventListener('click', () => {
        list.splice(idx, 1);
        renderMiniThumbs(boxId, list);
      });
      box.appendChild(card);
    });
  }

  function wireFileZone(zoneId, inputId, btnId, listKey, thumbsId) {
    const zone = $(zoneId);
    const input = $(inputId);
    const btn = $(btnId);
    if (!zone || !input || !btn) return;

    const addFiles = async (files) => {
      if (!files?.length) return;
      for (const f of Array.from(files)) {
        if (!f.type.startsWith('image/')) continue;
        const dataUrl = await compressImageFile(f);
        toolFiles[listKey].push({ name: f.name || 'image.jpg', dataUrl });
      }
      renderMiniThumbs(thumbsId, toolFiles[listKey]);
      showToast(`Added ${files.length} image(s)`);
    };

    btn.addEventListener('click', () => input.click());
    input.addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
    ['dragenter', 'dragover'].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add('dragover'); }));
    ['dragleave', 'drop'].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.remove('dragover'); }));
    zone.addEventListener('drop', (e) => addFiles(e.dataTransfer?.files));
  }

  // =========================================================================
  // 1. SINGLE "CAN'T RESIST" QUOTE ENGINE (CHECKLIST + LIVE EDITOR)
  // =========================================================================
  // Start with 2 clean editable boxes right away so tradies can type straight in!
  let quoteScopeItems = [
    { task: '', price: '' },
    { task: '', price: '' },
  ];
  let activeQuote = null;

  wireFileZone('q-dropzone', 'q-file-input', 'q-file-btn', 'quote', 'q-thumbs');
  attachLiveVoiceButton({
    buttonEl: $('btn-q-mic'),
    inputEl: $('q-note'),
    statusEl: $('q-mic-status'),
    showToast,
  });
  document.querySelectorAll('#q-bonus-chips [data-qbonus]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const inp = $('q-bonus');
      if (inp) {
        inp.value = chip.dataset.qbonus || '';
        inp.focus();
      }
    });
  });

  function syncQuoteListTotal() {
    const totalEl = $('q-list-total');
    if (!totalEl) return;
    const filled = quoteScopeItems.filter((it) => String(it.task || '').trim());
    const sum = filled.reduce((s, it) => s + (Number(it.price) > 0 ? Number(it.price) : 0), 0);
    totalEl.textContent = sum > 0
      ? `Total: $${sum.toFixed(2)} ex GST ($${(sum * 1.1).toFixed(2)} inc)`
      : filled.length
        ? `${filled.length} item(s)`
        : '';
  }

  function renderQuoteScopeList() {
    const box = $('q-scope-list');
    if (!box) return;
    box.innerHTML = quoteScopeItems.map((it, i) => `
      <div style="display:flex; align-items:center; gap:6px; background:var(--surface-2); border:1px solid var(--border); border-radius:9px; padding:6px 8px">
        <span style="color:var(--accent); font-weight:800; font-size:12px; min-width:18px">${i + 1}.</span>
        <input type="text" class="field-input q-box-task" data-idx="${i}" value="${escapeHtml(it.task || '')}" style="flex:1; min-width:130px; padding:7px 9px; font-size:13px" />
        <input type="number" step="1" min="0" class="field-input q-box-price" data-idx="${i}" value="${it.price !== '' && it.price !== null && it.price !== undefined ? escapeHtml(String(it.price)) : ''}" placeholder="$ (opt)" style="width:92px; padding:7px 8px; font-size:12.5px; text-align:right" />
        <button class="btn btn-ghost btn-sm q-del-scope-item" type="button" data-idx="${i}" style="padding:5px 7px; min-height:auto; color:#fca5a5" title="Delete this box">🗑️</button>
      </div>
    `).join('');

    box.querySelectorAll('.q-box-task').forEach((inp) => {
      inp.addEventListener('input', () => {
        quoteScopeItems[Number(inp.dataset.idx)].task = inp.value;
        syncQuoteListTotal();
      });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const idx = Number(inp.dataset.idx);
          if (idx === quoteScopeItems.length - 1) {
            addQuoteScopeItem();
          } else {
            box.querySelector(`.q-box-task[data-idx="${idx + 1}"]`)?.focus();
          }
        }
      });
    });
    box.querySelectorAll('.q-box-price').forEach((inp) => {
      inp.addEventListener('input', () => {
        const raw = inp.value.trim();
        quoteScopeItems[Number(inp.dataset.idx)].price = raw !== '' ? Math.max(0, Number(raw) || 0) : '';
        syncQuoteListTotal();
      });
    });
    box.querySelectorAll('.q-del-scope-item').forEach((b) => {
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.idx);
        if (quoteScopeItems.length <= 1) {
          quoteScopeItems[0] = { task: '', price: '' };
        } else {
          quoteScopeItems.splice(idx, 1);
        }
        renderQuoteScopeList();
      });
    });
    syncQuoteListTotal();
  }

  function addQuoteScopeItem() {
    quoteScopeItems.push({ task: '', price: '' });
    renderQuoteScopeList();
    const inputs = $('q-scope-list')?.querySelectorAll('.q-box-task');
    if (inputs?.length) inputs[inputs.length - 1].focus();
  }

  $('btn-q-add-item')?.addEventListener('click', addQuoteScopeItem);
  renderQuoteScopeList();

  function calcIncGstLabel(priceExGst, providedInc) {
    const n = Number(String(priceExGst || '').replace(/[^0-9.]/g, '')) || 0;
    if (n > 0) {
      return `$${(n * 1.1).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    return providedInc || '';
  }

  function formatExGstInput(val) {
    const s = String(val || '').trim();
    if (!s) return '$0.00';
    const n = Number(s.replace(/[^0-9.]/g, ''));
    if (Number.isFinite(n) && n > 0) {
      return `$${n.toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    return s;
  }

  $('btn-run-quote')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const inquiryNote = $('q-note').value.trim();
    const filledItems = quoteScopeItems.filter((it) => String(it.task || '').trim());
    if (!inquiryNote && !filledItems.length && !toolFiles.quote.length) {
      showToast('Type at least one job in a box above first!');
      $('q-scope-list')?.querySelector('.q-box-task')?.focus();
      return;
    }
    btn.disabled = true;
    btn.textContent = '⏳ Crafting Can\'t-Resist Quote...';
    try {
      const res = await fetch('/api/tools/quote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...getAiConfig(),
          inquiryNote,
          scopeItems: filledItems,
          images: toolFiles.quote,
          profile: getProfile(),
          audience: $('q-audience').value,
          tone: $('q-tone')?.value || 'warm_closer',
          targetPrice: ($('q-target-price')?.value || '').trim(),
          bonusOffer: ($('q-bonus')?.value || '').trim(),
          availability: ($('q-availability')?.value || '').trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Quote generation failed');
      renderQuoteOutput(data.quote);
      showToast('🔥 Your Can\'t-Resist Quote is ready — click any word or price to edit!');
    } catch (err) {
      showToast(`Quote error: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '🔥 Turn Into a Can\'t-Resist Quote';
    }
  });

  function renderQuoteOutput(qInput) {
    const q = structuredClone(qInput || {});
    q.heroPitch = q.heroPitch || q.summary || '';
    q.whyUs = Array.isArray(q.whyUs) ? q.whyUs : [];
    q.inclusions = Array.isArray(q.inclusions) ? q.inclusions : [];
    q.exclusions = Array.isArray(q.exclusions) ? q.exclusions : [];
    q.clientEmail = q.clientEmail || { subject: '', body: '' };
    q.taxRate = Number.isFinite(Number(q.taxRate)) ? Number(q.taxRate) : 10;

    // Gracefully support any older Vault quote that had tiers[]
    if (!Array.isArray(q.lineItems) || !q.lineItems.length) {
      if (Array.isArray(q.tiers) && q.tiers.length) {
        const picked = q.tiers[1] || q.tiers[0];
        const parsed = Number(String(picked.priceExGst || '').replace(/[^0-9.]/g, '')) || 0;
        q.estimatedTime = q.estimatedTime || picked.estimatedTime || '';
        q.warranty = q.warranty || picked.warranty || '';
        q.lineItems = [{
          description: [picked.headline, ...(picked.bullets || [])].filter(Boolean).join(' — ') || q.jobTitle || 'Quoted Trade Work',
          qty: 1,
          unitPrice: parsed,
        }];
      } else {
        q.lineItems = [{ description: q.jobTitle || 'Trade Services', qty: 1, unitPrice: 0 }];
      }
    }
    q.lineItems = q.lineItems.map((li) => ({
      description: String(li?.description || '').trim(),
      qty: Math.max(0, Number(li?.qty ?? 1) || 1),
      unitPrice: Math.max(0, Number(li?.unitPrice ?? 0) || 0),
    }));
    activeQuote = q;

    const out = $('q-output');
    const p = getProfile();
    const accent = p.accentColor || '#d97706';
    const fmt = (n) => `$${(Number(n) || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

    const calcQuoteTotals = () => {
      const subtotal = q.lineItems.reduce((s, li) => s + (Number(li.qty) || 0) * (Number(li.unitPrice) || 0), 0);
      const gst = subtotal * ((Number(q.taxRate) || 0) / 100);
      return { subtotal, gst, total: subtotal + gst };
    };

    const syncQuoteTotalsUi = () => {
      const t = calcQuoteTotals();
      if ($('q-tot-sub')) $('q-tot-sub').textContent = fmt(t.subtotal);
      if ($('q-tot-gst')) $('q-tot-gst').textContent = fmt(t.gst);
      if ($('q-tot-inc')) $('q-tot-inc').textContent = fmt(t.total);
    };

    const renderQuoteLinesEditor = () => {
      const tbody = $('q-lines-tbody');
      if (!tbody) return;
      tbody.innerHTML = q.lineItems.map((li, i) => `
        <tr>
          <td style="padding:6px 4px">
            <input type="text" class="field-input q-li-desc" data-li="${i}" value="${escapeHtml(li.description)}" placeholder="Item / scope description" style="font-size:12.5px; padding:6px 8px" />
          </td>
          <td style="padding:6px 4px; width:72px">
            <input type="number" step="0.5" min="0" class="field-input q-li-qty" data-li="${i}" value="${li.qty}" style="font-size:12.5px; padding:6px 7px; text-align:right" />
          </td>
          <td style="padding:6px 4px; width:112px">
            <input type="number" step="0.01" min="0" class="field-input q-li-price" data-li="${i}" value="${Number(li.unitPrice).toFixed(2)}" style="font-size:12.5px; padding:6px 7px; text-align:right" />
          </td>
          <td class="q-li-rowtotal" data-li="${i}" style="padding:6px 6px; width:100px; text-align:right; font-weight:700; color:#f8fafc; font-size:12.5px; white-space:nowrap">${fmt(li.qty * li.unitPrice)}</td>
          <td style="padding:6px 2px; width:34px; text-align:center">
            <button class="btn btn-ghost btn-sm q-li-del" data-li="${i}" type="button" style="padding:2px 6px; min-height:auto" title="Remove row">×</button>
          </td>
        </tr>
      `).join('');

      tbody.querySelectorAll('.q-li-desc').forEach((inp) => inp.addEventListener('input', () => {
        q.lineItems[Number(inp.dataset.li)].description = inp.value;
      }));
      tbody.querySelectorAll('.q-li-qty').forEach((inp) => inp.addEventListener('input', () => {
        const i = Number(inp.dataset.li);
        q.lineItems[i].qty = Math.max(0, Number(inp.value) || 0);
        const rt = tbody.querySelector(`.q-li-rowtotal[data-li="${i}"]`);
        if (rt) rt.textContent = fmt(q.lineItems[i].qty * q.lineItems[i].unitPrice);
        syncQuoteTotalsUi();
      }));
      tbody.querySelectorAll('.q-li-price').forEach((inp) => inp.addEventListener('input', () => {
        const i = Number(inp.dataset.li);
        q.lineItems[i].unitPrice = Math.max(0, Number(inp.value) || 0);
        const rt = tbody.querySelector(`.q-li-rowtotal[data-li="${i}"]`);
        if (rt) rt.textContent = fmt(q.lineItems[i].qty * q.lineItems[i].unitPrice);
        syncQuoteTotalsUi();
      }));
      tbody.querySelectorAll('.q-li-del').forEach((btn) => btn.addEventListener('click', () => {
        if (q.lineItems.length <= 1) {
          q.lineItems[0] = { description: '', qty: 1, unitPrice: 0 };
        } else {
          q.lineItems.splice(Number(btn.dataset.li), 1);
        }
        renderQuoteLinesEditor();
        syncQuoteTotalsUi();
      }));
      syncQuoteTotalsUi();
    };

    const convertQuoteToInvoice = () => {
      const today = new Date().toISOString().slice(0, 10);
      const due = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
      const invNo = `INV-${Date.now().toString().slice(-4)}`;
      if ($('inv-client')) $('inv-client').value = q.clientName || '';
      if ($('inv-address')) $('inv-address').value = q.propertyAddress || '';
      if ($('inv-notes')) $('inv-notes').value = q.heroPitch || q.jobTitle || '';
      renderInvoiceOutput({
        invoiceNumber: invNo,
        issueDate: today,
        dueDate: due,
        paymentTerms: 'Net 7 Days',
        clientName: q.clientName || '',
        clientEmail: q.clientContact && q.clientContact.includes('@') ? q.clientContact : '',
        propertyAddress: q.propertyAddress || '',
        jobTitle: q.jobTitle || 'Trade Services',
        workDescription: q.heroPitch || '',
        taxRate: Number(q.taxRate ?? 10),
        lineItems: q.lineItems.filter((li) => li.description || li.unitPrice > 0).map((li) => ({
          description: li.description || 'Trade Work',
          qty: Number(li.qty) || 1,
          unitPrice: Number(li.unitPrice) || 0,
        })),
        payment: getInvoicePaymentObj(),
        paymentDetails: formatPaymentSummaryText(getInvoicePaymentObj(), invNo),
        notes: `Converted from Quote ${q.quoteRef || ''}. Please use ${invNo} as your payment reference.`,
      });
      switchTab('invoices');
      showToast(`🧾 Converted Quote ${q.quoteRef || ''} straight into Invoice ${invNo}!`);
    };

    out.innerHTML = `
      <!-- LIVE AI EDIT BAR -->
      <div class="card no-print" style="margin-bottom:12px; padding:10px 14px; display:flex; gap:8px; align-items:center; flex-wrap:wrap; border:1px solid rgba(167,139,250,0.4)">
        <input type="text" id="q-refine-input" class="field-input" style="flex:1; min-width:210px" placeholder='✨ Ask AI to edit this quote (e.g. "add gutter clean $120", "drop total to $890", "make it friendlier")...' />
        <button class="btn btn-purple btn-sm" type="button" id="btn-q-refine">✨ AI Edit Quote</button>
        <span style="font-size:11px; color:var(--text-dim)">Click ANY text, item or price below to edit directly!</span>
      </div>

      <div class="card" style="margin-bottom:14px; padding:0; overflow:hidden; border:1px solid rgba(245,158,11,0.35)">
        <!-- BRANDED QUOTE BANNER (BLOCK LAYOUT — NEVER SQUISHED, NORMAL TEXT SIZE) -->
        <div style="background:linear-gradient(135deg,#0f172a 0%,#1e293b 100%); padding:16px 18px; border-bottom:4px solid ${escapeHtml(accent)}; display:block">
          <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:10px">
            ${p.logoDataUrl ? `<img src="${p.logoDataUrl}" alt="Logo" style="width:42px; height:42px; object-fit:contain; border-radius:8px; background:#fff; padding:3px; flex:0 0 42px" />` : ''}
            <span class="step-tag" style="background:rgba(245,158,11,0.2); color:#fde68a; border-color:rgba(245,158,11,0.45); font-size:11.5px; white-space:nowrap">${escapeHtml(q.quoteRef || 'QUOTE')}</span>
            <span style="font-size:12px; color:#94a3b8">Valid <span contenteditable="true" class="editable" id="q-ed-valid" style="color:#fff; padding:0 2px">${escapeHtml(String(q.validDays || 14))}</span> days • ${escapeHtml(q.date || '')}</span>
            <span style="font-size:12px; color:#cbd5e1">• ⏱️ <span contenteditable="true" class="editable" id="q-ed-time">${escapeHtml(q.estimatedTime || 'TBC')}</span></span>
            <span style="font-size:12px; color:#cbd5e1">• 🛡️ <span contenteditable="true" class="editable" id="q-ed-war">${escapeHtml(q.warranty || 'Workmanship Guarantee')}</span></span>
          </div>
          <h2 contenteditable="true" class="editable" id="q-ed-title" style="display:block; width:100%; margin:0 0 6px; font-size:16px; font-weight:700; color:#fff; line-height:1.4; white-space:normal">${escapeHtml(q.jobTitle || 'Your Custom Quote')}</h2>
          <div style="display:block; width:100%; font-size:12.5px; color:#cbd5e1; line-height:1.45; margin-bottom:12px">Prepared for <strong contenteditable="true" class="editable" id="q-ed-client" style="color:#fff">${escapeHtml(q.clientName || 'Valued Client')}</strong> • <span contenteditable="true" class="editable" id="q-ed-address">${escapeHtml(q.propertyAddress || 'To be confirmed')}</span></div>
          <div style="display:flex; gap:6px; flex-wrap:wrap; padding-top:10px; border-top:1px solid rgba(255,255,255,0.12)">
            <button class="btn btn-primary btn-sm" type="button" id="q-copy-sms-top">💬 Copy SMS Quote</button>
            <button class="btn btn-secondary btn-sm" type="button" id="q-copy-full">📋 Copy Full Quote</button>
            <button class="btn btn-secondary btn-sm" type="button" id="q-to-invoice">🧾 Convert to Invoice</button>
            <button class="btn btn-success btn-sm" type="button" id="q-send-gmail">📧 Send via Gmail</button>
            <button class="btn btn-purple btn-sm" type="button" id="q-save-vault">🔐 Save to Vault</button>
            <button class="btn btn-secondary btn-sm" type="button" id="q-print-btn">🖨️ Save Quote PDF</button>
          </div>
        </div>

        <div style="padding:16px 18px; display:block">
          <!-- HERO PITCH + COST OF WAITING + BONUS -->
          <div style="display:grid; gap:9px; margin-bottom:14px">
            <p contenteditable="true" class="editable" id="q-ed-pitch" style="margin:0; font-size:13.5px; color:#f1f5f9; line-height:1.55">${escapeHtml(q.heroPitch)}</p>
            <div style="background:rgba(245,158,11,0.09); border-left:3px solid #f59e0b; padding:9px 13px; border-radius:0 8px 8px 0; font-size:12.5px; color:#fde68a">
              <strong>⏱️ Why sort this sooner rather than later:</strong> <span contenteditable="true" class="editable" id="q-ed-wait">${escapeHtml(q.costOfWaiting || '')}</span>
            </div>
            <div style="background:rgba(16,185,129,0.12); border:1px solid rgba(16,185,129,0.38); padding:9px 13px; border-radius:10px; font-size:12.5px; color:#6ee7b7; font-weight:700">
              🎁 <span contenteditable="true" class="editable" id="q-ed-bonus">${escapeHtml(q.bonusBanner || 'Fixed-Price Protection — Any extra work is approved with you first.')}</span>
            </div>
          </div>

          <!-- LIVE EDITABLE ITEMIZED QUOTE TABLE -->
          <div style="background:var(--surface-2); border:1px solid var(--border-strong); border-radius:12px; padding:12px 14px; margin-bottom:14px">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px; flex-wrap:wrap">
              <strong style="font-size:14px">📋 Itemized Scope &amp; Pricing (ex GST)</strong>
              <button class="btn btn-secondary btn-sm" type="button" id="btn-q-add-line">➕ Add Line Item</button>
            </div>
            <div style="overflow-x:auto">
              <table style="width:100%; border-collapse:collapse; min-width:480px">
                <thead>
                  <tr style="border-bottom:1px solid var(--border); font-size:11px; color:var(--text-dim); text-transform:uppercase">
                    <th style="text-align:left; padding:5px 4px">Description</th>
                    <th style="text-align:right; padding:5px 4px; width:72px">Qty</th>
                    <th style="text-align:right; padding:5px 4px; width:112px">Unit $</th>
                    <th style="text-align:right; padding:5px 6px; width:100px">Amount</th>
                    <th style="width:34px"></th>
                  </tr>
                </thead>
                <tbody id="q-lines-tbody"></tbody>
              </table>
            </div>
            <div style="display:flex; justify-content:flex-end; margin-top:12px; padding-top:10px; border-top:1px solid var(--border)">
              <div style="min-width:250px; display:grid; gap:6px; font-size:13px">
                <div style="display:flex; justify-content:space-between; color:var(--text-muted)">
                  <span>Subtotal (ex GST)</span>
                  <strong id="q-tot-sub" style="color:#f8fafc">$0.00</strong>
                </div>
                <div style="display:flex; justify-content:space-between; align-items:center; color:var(--text-muted)">
                  <span>GST (<input type="number" id="q-ed-tax" min="0" max="30" step="0.5" value="${q.taxRate}" style="width:46px; background:var(--surface); border:1px solid var(--border); color:#f8fafc; border-radius:4px; padding:1px 4px; text-align:right; font-size:12px" />%)</span>
                  <strong id="q-tot-gst" style="color:#6ee7b7">$0.00</strong>
                </div>
                <div style="display:flex; justify-content:space-between; font-size:15.5px; padding-top:6px; border-top:1px solid var(--border-strong); color:#fbbf24">
                  <strong>TOTAL (inc GST)</strong>
                  <strong id="q-tot-inc">$0.00</strong>
                </div>
              </div>
            </div>
          </div>

          <!-- WHY CHOOSE US TRUST STRIP -->
          ${q.whyUs.length ? `
            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(175px, 1fr)); gap:10px; margin-bottom:14px">
              ${q.whyUs.slice(0, 4).map((w, wi) => `
                <div class="kv-card" style="padding:10px 12px">
                  <div style="font-weight:800; font-size:12.5px; color:#f8fafc; margin-bottom:3px">${escapeHtml(w.icon || '✅')} <span contenteditable="true" class="editable q-ed-why-title" data-wi="${wi}">${escapeHtml(w.title || '')}</span></div>
                  <div contenteditable="true" class="editable q-ed-why-detail" data-wi="${wi}" style="font-size:11.5px; color:var(--text-muted); line-height:1.4">${escapeHtml(w.detail || '')}</div>
                </div>
              `).join('')}
            </div>
          ` : ''}

          <!-- GUARANTEE & NEXT STEP CTA -->
          <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(240px, 1fr)); gap:12px; margin-bottom:14px">
            <div style="background:rgba(56,189,248,0.08); border:1px solid rgba(56,189,248,0.35); border-radius:10px; padding:12px 14px">
              <div style="font-weight:800; font-size:13px; color:#7dd3fc; margin-bottom:4px">🛡️ <span contenteditable="true" class="editable" id="q-ed-guar-title">${escapeHtml(q.guaranteeTitle || 'Our Workmanship Guarantee')}</span></div>
              <div contenteditable="true" class="editable" id="q-ed-guar-text" style="font-size:12.5px; color:#e2e8f0; line-height:1.45">${escapeHtml(q.guaranteeText || 'Fixed-price transparency, spotless clean-up, and solid workmanship backing.')}</div>
            </div>
            <div style="background:rgba(245,158,11,0.1); border:1px solid rgba(245,158,11,0.4); border-radius:10px; padding:12px 14px; display:flex; flex-direction:column; justify-content:center">
              <div style="font-weight:800; font-size:13px; color:#fbbf24; margin-bottom:4px">👉 Ready to Go Ahead?</div>
              <div contenteditable="true" class="editable" id="q-ed-cta" style="font-size:12.5px; color:#f8fafc; line-height:1.45">${escapeHtml(q.nextStepCta || 'Simply reply YES to approve this quote and we will lock in your spot.')}</div>
            </div>
          </div>

          <!-- SCOPE PROTECTION (EDITABLE) -->
          <div class="capture-grid" style="display:grid; grid-template-columns:1fr 1fr; gap:12px">
            <div class="kv-card">
              <small>✅ Included (1 per line)</small>
              <textarea class="field-textarea" id="q-ed-inclusions" style="min-height:76px; font-size:12px; margin-top:6px; padding:7px 9px">${escapeHtml(q.inclusions.join('\n'))}</textarea>
            </div>
            <div class="kv-card">
              <small>🛡️ Clear Exclusions (1 per line)</small>
              <textarea class="field-textarea" id="q-ed-exclusions" style="min-height:76px; font-size:12px; margin-top:6px; padding:7px 9px">${escapeHtml(q.exclusions.join('\n'))}</textarea>
            </div>
          </div>
        </div>
      </div>

      <!-- 📱 SMS-FIRST CAN'T-RESIST QUOTE PACK (EDITABLE + 1-TAP COPY & TEXT!) -->
      <div class="card" style="display:grid; gap:12px; margin-bottom:14px; border:1px solid rgba(245,158,11,0.42)">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; flex-wrap:wrap; gap:8px">
          <div>
            <h3 class="card-title" style="margin:0; font-size:15.5px">📱 Ready-to-Paste SMS Quotes</h3>
            <div style="font-size:12px; color:var(--text-muted); margin-top:2px">Built to win the <strong>YES</strong> straight from your ute — copy &amp; paste into Messages or WhatsApp, or edit any word.</div>
          </div>
          <button class="btn btn-secondary btn-sm" type="button" id="btn-q-sync-sms" title="Refresh SMS messages with your latest edited items &amp; price">🔄 Update SMS from My Edits</button>
        </div>

        <div style="background:rgba(245,158,11,0.08); border:1px solid rgba(245,158,11,0.38); border-radius:10px; padding:12px 14px; display:grid; gap:8px">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px">
            <strong style="font-size:13px; color:#fbbf24">🔥 Main Can't-Resist SMS Quote <span id="q-sms-main-chars" style="font-weight:500; font-size:11px; color:var(--text-muted); margin-left:4px"></span></strong>
            <div style="display:flex; gap:6px; flex-wrap:wrap">
              <button class="btn btn-primary btn-sm" type="button" id="q-copy-sms">📋 Copy SMS</button>
              <a class="btn btn-success btn-sm" id="q-open-sms-main" href="#">💬 Open in Messages</a>
            </div>
          </div>
          <textarea class="field-textarea" id="q-ed-sms" style="min-height:165px; font-size:13px; line-height:1.5; padding:10px 12px">${escapeHtml(q.clientSms || '')}</textarea>
        </div>

        <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:10px">
          <div class="kv-card" style="display:grid; gap:7px">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap">
              <small style="font-weight:800; color:#7dd3fc">⚡ Short "Fast Text" SMS <span id="q-sms-quick-chars" style="font-weight:500; color:var(--text-dim)"></span></small>
              <div style="display:flex; gap:4px">
                <button class="btn btn-secondary btn-sm" type="button" id="q-copy-quick-sms">📋 Copy</button>
                <a class="btn btn-ghost btn-sm" id="q-open-sms-quick" href="#">💬 Text</a>
              </div>
            </div>
            <textarea class="field-textarea" id="q-ed-quick-sms" style="min-height:110px; font-size:12.5px; line-height:1.45; padding:8px 10px">${escapeHtml(q.quickSms || '')}</textarea>
          </div>
          <div class="kv-card" style="display:grid; gap:7px">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap">
              <small style="font-weight:800; color:#c4b5fd">⏰ 48-Hr Follow-Up SMS <span id="q-sms-fu-chars" style="font-weight:500; color:var(--text-dim)"></span></small>
              <div style="display:flex; gap:4px">
                <button class="btn btn-secondary btn-sm" type="button" id="q-copy-followup">📋 Copy</button>
                <a class="btn btn-ghost btn-sm" id="q-open-sms-fu" href="#">💬 Text</a>
              </div>
            </div>
            <textarea class="field-textarea" id="q-ed-followup" style="min-height:110px; font-size:12.5px; line-height:1.45; padding:8px 10px">${escapeHtml(q.followUpSms || '')}</textarea>
          </div>
        </div>
      </div>

      <!-- EMAIL VERSION -->
      <div class="card" style="display:grid; gap:10px">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px">
          <h3 class="card-title" style="margin:0; font-size:14.5px">✉️ Email Version (Optional)</h3>
          <button class="btn btn-secondary btn-sm" type="button" id="q-copy-email">📋 Copy Email</button>
        </div>
        <div class="form-group">
          <label>Email Subject</label>
          <input type="text" class="field-input" id="q-ed-email-subj" value="${escapeHtml(q.clientEmail.subject || '')}" />
        </div>
        <div class="form-group">
          <label>Email Body</label>
          <textarea class="field-textarea" id="q-ed-email-body" style="min-height:125px">${escapeHtml(q.clientEmail.body || '')}</textarea>
        </div>
      </div>
    `;

    renderQuoteLinesEditor();
    $('btn-q-add-line')?.addEventListener('click', () => {
      q.lineItems.push({ description: '', qty: 1, unitPrice: 0 });
      renderQuoteLinesEditor();
      const descs = out.querySelectorAll('.q-li-desc');
      descs[descs.length - 1]?.focus();
    });
    $('q-ed-tax')?.addEventListener('input', (e) => {
      q.taxRate = Math.max(0, Math.min(30, Number(e.target.value) || 0));
      syncQuoteTotalsUi();
    });

    $('q-ed-title')?.addEventListener('input', (e) => { q.jobTitle = e.target.textContent.trim(); });
    $('q-ed-client')?.addEventListener('input', (e) => { q.clientName = e.target.textContent.trim(); });
    $('q-ed-address')?.addEventListener('input', (e) => { q.propertyAddress = e.target.textContent.trim(); });
    $('q-ed-valid')?.addEventListener('input', (e) => { q.validDays = Number(e.target.textContent.replace(/[^0-9]/g, '')) || 14; });
    $('q-ed-time')?.addEventListener('input', (e) => { q.estimatedTime = e.target.textContent.trim(); });
    $('q-ed-war')?.addEventListener('input', (e) => { q.warranty = e.target.textContent.trim(); });
    $('q-ed-pitch')?.addEventListener('input', (e) => { q.heroPitch = e.target.textContent.trim(); });
    $('q-ed-wait')?.addEventListener('input', (e) => { q.costOfWaiting = e.target.textContent.trim(); });
    $('q-ed-bonus')?.addEventListener('input', (e) => { q.bonusBanner = e.target.textContent.trim(); });
    $('q-ed-guar-title')?.addEventListener('input', (e) => { q.guaranteeTitle = e.target.textContent.trim(); });
    $('q-ed-guar-text')?.addEventListener('input', (e) => { q.guaranteeText = e.target.textContent.trim(); });
    $('q-ed-cta')?.addEventListener('input', (e) => { q.nextStepCta = e.target.textContent.trim(); });
    $('q-ed-inclusions')?.addEventListener('input', (e) => { q.inclusions = e.target.value.split('\n').map((s) => s.trim()).filter(Boolean); });
    $('q-ed-exclusions')?.addEventListener('input', (e) => { q.exclusions = e.target.value.split('\n').map((s) => s.trim()).filter(Boolean); });
    $('q-ed-email-subj')?.addEventListener('input', (e) => { q.clientEmail.subject = e.target.value; });
    $('q-ed-email-body')?.addEventListener('input', (e) => { q.clientEmail.body = e.target.value; });
    const buildSmsFromQuote = () => {
      const totals = calcQuoteTotals();
      const firstName = String(q.clientName || '').split(/\s+/)[0] || 'there';
      const itemsLines = q.lineItems
        .filter((li) => String(li.description || '').trim())
        .map((li) => `✓ ${li.description}${li.unitPrice > 0 ? ` (${fmt(li.qty * li.unitPrice)})` : ''}`);
      const signOff = [p.businessName, p.phone].filter(Boolean).join(' · ');
      const mainSms = [
        `Hi ${firstName === 'Valued' ? 'there' : firstName}, here's your fixed-price quote for ${q.jobTitle || 'your job'}:`,
        '',
        ...itemsLines,
        '',
        `Total: ${fmt(totals.subtotal)} ex GST (${fmt(totals.total)} inc GST)`,
        q.bonusBanner ? `✓ ${q.bonusBanner}` : '',
        q.warranty ? `✓ Backed by our ${q.warranty}` : '',
        '',
        q.nextStepCta || 'Reply YES to lock it in 👍',
        signOff ? `— ${signOff}` : '',
      ].filter((x) => x !== null && x !== undefined).join('\n').replace(/\n{3,}/g, '\n\n').trim();

      const quickSms = [
        `Hi ${firstName === 'Valued' ? 'there' : firstName}, quote for ${q.jobTitle || 'your job'} is ${fmt(totals.total)} inc GST (${fmt(totals.subtotal)} ex GST)${q.warranty ? ` — includes ${q.warranty}` : ''}.`,
        'Zero hidden extras & spotless clean-up.',
        `Reply YES to lock it in${signOff ? ` — ${signOff}` : ' 👍'}`,
      ].join('\n');

      const followUpSms = q.followUpSms || `Hi ${firstName === 'Valued' ? 'there' : firstName}, just checking in on your quote for ${q.jobTitle || 'your job'} (${fmt(totals.total)} inc GST). Any questions at all, or want me to save a spot before next week fills up?${signOff ? ` — ${signOff}` : ''}`;
      return { mainSms, quickSms, followUpSms };
    };

    const syncSmsMetaAndLinks = () => {
      const mVal = q.clientSms || '';
      const qVal = q.quickSms || '';
      const fVal = q.followUpSms || '';
      if ($('q-sms-main-chars')) $('q-sms-main-chars').textContent = `(${mVal.length} chars)`;
      if ($('q-sms-quick-chars')) $('q-sms-quick-chars').textContent = `(${qVal.length} chars)`;
      if ($('q-sms-fu-chars')) $('q-sms-fu-chars').textContent = `(${fVal.length} chars)`;
      const smsHref = (txt) => `sms:?&body=${encodeURIComponent(txt)}`;
      if ($('q-open-sms-main')) $('q-open-sms-main').href = smsHref(mVal);
      if ($('q-open-sms-quick')) $('q-open-sms-quick').href = smsHref(qVal);
      if ($('q-open-sms-fu')) $('q-open-sms-fu').href = smsHref(fVal);
    };

    // Auto-populate quickSms / clientSms on older Vault quotes if blank
    if (!q.quickSms || !q.clientSms || !q.followUpSms) {
      const built = buildSmsFromQuote();
      if (!q.clientSms) { q.clientSms = built.mainSms; if ($('q-ed-sms')) $('q-ed-sms').value = q.clientSms; }
      if (!q.quickSms) { q.quickSms = built.quickSms; if ($('q-ed-quick-sms')) $('q-ed-quick-sms').value = q.quickSms; }
      if (!q.followUpSms) { q.followUpSms = built.followUpSms; if ($('q-ed-followup')) $('q-ed-followup').value = q.followUpSms; }
    }
    syncSmsMetaAndLinks();

    $('q-ed-sms')?.addEventListener('input', (e) => { q.clientSms = e.target.value; syncSmsMetaAndLinks(); });
    $('q-ed-quick-sms')?.addEventListener('input', (e) => { q.quickSms = e.target.value; syncSmsMetaAndLinks(); });
    $('q-ed-followup')?.addEventListener('input', (e) => { q.followUpSms = e.target.value; syncSmsMetaAndLinks(); });
    $('btn-q-sync-sms')?.addEventListener('click', () => {
      const built = buildSmsFromQuote();
      q.clientSms = built.mainSms;
      q.quickSms = built.quickSms;
      q.followUpSms = built.followUpSms;
      if ($('q-ed-sms')) $('q-ed-sms').value = q.clientSms;
      if ($('q-ed-quick-sms')) $('q-ed-quick-sms').value = q.quickSms;
      if ($('q-ed-followup')) $('q-ed-followup').value = q.followUpSms;
      syncSmsMetaAndLinks();
      showToast('🔄 Updated all 3 SMS quotes with your latest edits & total!');
    });
    out.querySelectorAll('.q-ed-why-title').forEach((el) => el.addEventListener('input', () => { q.whyUs[Number(el.dataset.wi)].title = el.textContent.trim(); }));
    out.querySelectorAll('.q-ed-why-detail').forEach((el) => el.addEventListener('input', () => { q.whyUs[Number(el.dataset.wi)].detail = el.textContent.trim(); }));

    // Live AI Edit / Refine Quote button
    const runAiQuoteRefine = async () => {
      const instruction = ($('q-refine-input')?.value || '').trim();
      if (!instruction) {
        $('q-refine-input')?.focus();
        return;
      }
      const btn = $('btn-q-refine');
      if (btn) { btn.disabled = true; btn.textContent = '✨ Updating...'; }
      try {
        const res = await fetch('/api/tools/quote', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ existingQuote: q, instruction, profile: getProfile() }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Could not edit quote');
        renderQuoteOutput(data.quote);
        showToast('✨ Quote updated with your edits!');
      } catch (err) {
        showToast(`Edit error: ${err.message}`);
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '✨ AI Edit Quote'; }
      }
    };
    $('btn-q-refine')?.addEventListener('click', runAiQuoteRefine);
    $('q-refine-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); runAiQuoteRefine(); }
    });

    $('q-copy-full')?.addEventListener('click', async () => {
      const totals = calcQuoteTotals();
      const lines = [
        `${p.businessName || 'QUOTE'}${q.quoteRef ? ` — ${q.quoteRef}` : ''}`,
        [p.tradeType, p.phone, p.email, p.license].filter(Boolean).join(' • '),
        '',
        q.jobTitle || 'Quote',
        `Prepared for: ${q.clientName || 'Valued Client'}${q.propertyAddress ? ` (${q.propertyAddress})` : ''}`,
        `Valid: ${q.validDays || 14} days${q.estimatedTime ? ` • Est. Time: ${q.estimatedTime}` : ''}${q.warranty ? ` • ${q.warranty}` : ''}`,
        '',
        q.heroPitch || '',
        q.bonusBanner ? `\n${q.bonusBanner}` : '',
        '',
        'SCOPE & PRICING (AUD):',
        ...q.lineItems.map((li, i) => `${i + 1}. ${li.description || 'Trade Work'} — ${li.qty} x ${fmt(li.unitPrice)} = ${fmt(li.qty * li.unitPrice)} ex GST`),
        '',
        `Subtotal (ex GST): ${fmt(totals.subtotal)}`,
        `GST (${Number(q.taxRate ?? 10)}%): ${fmt(totals.gst)}`,
        `TOTAL (inc GST): ${fmt(totals.total)}`,
        '',
        ...(q.inclusions?.length ? ['Included:', ...q.inclusions.map((x) => `• ${x}`), ''] : []),
        ...(q.exclusions?.length ? ['Exclusions:', ...q.exclusions.map((x) => `• ${x}`), ''] : []),
        q.guaranteeText ? `${q.guaranteeTitle || 'Guarantee'}: ${q.guaranteeText}\n` : '',
        q.nextStepCta || 'Reply YES to approve this quote and lock in your booking.',
      ].filter((x) => x !== null && x !== undefined).join('\n').replace(/\n{3,}/g, '\n\n').trim();
      await navigator.clipboard.writeText(lines);
      showToast('📋 Full quote copied — paste straight into SMS, WhatsApp, or Email!');
    });

    $('q-to-invoice')?.addEventListener('click', convertQuoteToInvoice);
    $('q-send-gmail')?.addEventListener('click', async (e) => {
      const to = prompt('Enter client email address to send this quote via Gmail:', '');
      if (!to || !to.trim()) return;
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = '📧 Sending...';
      try {
        const res = await fetch('/api/gmail/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            to: to.trim(),
            subject: q.clientEmail?.subject || `Quote ${q.quoteRef} — ${q.jobTitle}`,
            text: q.clientEmail?.body || '',
            profile: getProfile(),
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Gmail send failed');
        showToast(data.via === 'resend' ? '📧 Quote sent via SnapTrades!' : `📧 Quote sent via Gmail (${data.from || ''})!`);
      } catch (err) {
        showToast(err.message);
        if (err.message.toLowerCase().includes('not connected')) switchTab('settings');
      } finally {
        btn.disabled = false;
        btn.textContent = '📧 Send via Gmail';
      }
    });
    $('q-save-vault')?.addEventListener('click', async () => {
      const picked = await chooseVaultFolder?.({ title: '🔐 Save Quote to Folder' });
      if (!picked) return;
      const totals = calcQuoteTotals();
      const res = await fetch('/api/vault/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: `quote-${(q.quoteRef || Date.now().toString(36)).toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`,
          kind: 'quote',
          folderId: picked.folderId,
          title: q.jobTitle || 'Quote',
          ref: q.quoteRef || 'QUOTE',
          clientName: q.clientName || '',
          address: q.propertyAddress || '',
          amount: `${fmt(totals.total)} inc GST`,
          status: 'Quote Saved',
          sitePhotos: toolFiles.quote,
          summary: q.heroPitch,
          report: q,
        }),
      });
      if (res.ok) {
        refreshVault?.();
        showToast(`🔐 Quote saved into "${picked.folderName}"!`);
      }
    });
    $('q-copy-email')?.addEventListener('click', async () => {
      await navigator.clipboard.writeText(`Subject: ${q.clientEmail?.subject}\n\n${q.clientEmail?.body}`);
      showToast('📋 Quote email copied!');
    });
    const copyMainSms = async () => {
      await navigator.clipboard.writeText(q.clientSms || '');
      showToast('💬 Can\'t-Resist SMS Quote copied — paste straight into Messages!');
    };
    $('q-copy-sms')?.addEventListener('click', copyMainSms);
    $('q-copy-sms-top')?.addEventListener('click', copyMainSms);
    $('q-copy-quick-sms')?.addEventListener('click', async () => {
      await navigator.clipboard.writeText(q.quickSms || '');
      showToast('⚡ Short Fast-Text SMS copied!');
    });
    $('q-copy-followup')?.addEventListener('click', async () => {
      await navigator.clipboard.writeText(q.followUpSms || '');
      showToast('⏰ 48-Hr follow-up SMS copied!');
    });
    $('q-print-btn')?.addEventListener('click', () => {
      const totals = calcQuoteTotals();
      const w = window.open('', '_blank', 'width=940,height=980');
      w.document.write(`<!DOCTYPE html><html><head><title>Quote ${escapeHtml(q.quoteRef || '')}</title>
        <style>
          *{box-sizing:border-box}
          body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;padding:24px;color:#0f172a;max-width:860px;margin:0 auto}
          .head{background:#0f172a;color:#fff;padding:22px 26px;border-bottom:6px solid ${escapeHtml(accent)};display:flex;justify-content:space-between;align-items:center;border-radius:12px 12px 0 0;gap:16px}
          .brand-wrap{display:flex;align-items:center;gap:14px}
          .logo{width:64px;height:64px;object-fit:contain;background:#fff;border-radius:10px;padding:4px}
          .pitch{padding:18px 22px;background:#f8fafc;border:1px solid #e2e8f0;border-top:none;margin-bottom:16px;border-radius:0 0 12px 12px}
          .pitch h2{margin:0 0 6px;font-size:21px;color:#0f172a}
          .pitch p{margin:0;font-size:13.5px;color:#334155;line-height:1.55}
          .wait{margin-top:10px;padding:8px 12px;background:#fffbeb;border-left:4px solid #f59e0b;font-size:12px;color:#92400e;border-radius:0 6px 6px 0}
          .bonus{margin-top:10px;padding:8px 12px;background:#ecfdf5;border:1px solid #6ee7b7;font-size:12.5px;color:#065f46;font-weight:700;border-radius:8px}
          table{width:100%;border-collapse:collapse;margin:16px 0;font-size:13px}
          th{background:#f1f5f9;text-align:left;padding:10px 12px;font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:#475569;border-bottom:2px solid #cbd5e1}
          td{padding:10px 12px;border-bottom:1px solid #e2e8f0;vertical-align:top}
          .num{text-align:right;white-space:nowrap}
          .totals{width:280px;margin-left:auto;font-size:13.5px;margin-top:4px;margin-bottom:16px}
          .totals div{display:flex;justify-content:space-between;padding:5px 0}
          .grand{border-top:2px solid #0f172a;font-size:18px;font-weight:900;color:#0f172a;padding-top:8px!important;margin-top:4px}
          .why{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:14px 0}
          .why-card{border:1px solid #e2e8f0;border-radius:8px;padding:10px;font-size:11.5px;background:#f8fafc}
          .guar{background:#eff6ff;border:1.5px solid #93c5fd;border-radius:10px;padding:12px 16px;margin:12px 0;font-size:12.5px;color:#1e3a8a}
          .inc-exc{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:12px 0;font-size:11.5px}
          .box{border:1px solid #e2e8f0;border-radius:8px;padding:10px 14px}
          .sign{margin-top:18px;border:1.5px dashed #94a3b8;border-radius:10px;padding:14px 18px;font-size:12.5px;display:flex;justify-content:space-between;align-items:flex-end;gap:18px}
          .sigline{border-bottom:1px solid #0f172a;width:210px;height:26px}
          @media print{body{padding:0}}
        </style></head><body>
        <div class="head">
          <div class="brand-wrap">
            ${p.logoDataUrl ? `<img class="logo" src="${p.logoDataUrl}" alt="Logo" />` : ''}
            <div>
              <h1 style="margin:0;font-size:22px">${escapeHtml(p.businessName || 'Trade Quote')}</h1>
              <div style="font-size:12px;color:#cbd5e1;margin-top:3px">${escapeHtml([p.tradeType, p.phone, p.email, p.license].filter(Boolean).join(' • '))}</div>
            </div>
          </div>
          <div style="text-align:right;font-size:12px">
            <strong style="font-size:14px">${escapeHtml(q.quoteRef || 'QUOTE')}</strong><br/>
            Issued: ${escapeHtml(q.date || '')}<br/>
            Valid: ${q.validDays || 14} Days
          </div>
        </div>
        <div class="pitch">
          <div style="font-size:11.5px;color:#64748b;margin-bottom:4px">Prepared for <strong>${escapeHtml(q.clientName || 'Valued Client')}</strong> • ${escapeHtml(q.propertyAddress || 'To be confirmed')}${q.estimatedTime ? ` • Est. ${escapeHtml(q.estimatedTime)}` : ''}${q.warranty ? ` • ${escapeHtml(q.warranty)}` : ''}</div>
          <h2>${escapeHtml(q.jobTitle || '')}</h2>
          <p>${escapeHtml(q.heroPitch)}</p>
          ${q.costOfWaiting ? `<div class="wait"><strong>Why act sooner:</strong> ${escapeHtml(q.costOfWaiting)}</div>` : ''}
          ${q.bonusBanner ? `<div class="bonus">🎁 ${escapeHtml(q.bonusBanner)}</div>` : ''}
        </div>
        <table>
          <thead><tr><th>Description of Work</th><th class="num">Qty</th><th class="num">Unit Price (ex GST)</th><th class="num">Amount (ex GST)</th></tr></thead>
          <tbody>
            ${q.lineItems.map((li) => `<tr><td>${escapeHtml(li.description || '')}</td><td class="num">${li.qty}</td><td class="num">${fmt(li.unitPrice)}</td><td class="num"><strong>${fmt(li.qty * li.unitPrice)}</strong></td></tr>`).join('')}
          </tbody>
        </table>
        <div class="totals">
          <div><span>Subtotal (ex GST)</span><strong>${fmt(totals.subtotal)}</strong></div>
          <div><span>GST (${Number(q.taxRate ?? 10)}%)</span><strong>${fmt(totals.gst)}</strong></div>
          <div class="grand"><span>TOTAL (inc GST)</span><span>${fmt(totals.total)}</span></div>
        </div>
        ${q.whyUs.length ? `<div class="why">${q.whyUs.slice(0, 4).map((x) => `<div class="why-card"><strong>${escapeHtml(x.icon || '✅')} ${escapeHtml(x.title || '')}</strong><div style="color:#475569;margin-top:3px">${escapeHtml(x.detail || '')}</div></div>`).join('')}</div>` : ''}
        ${q.guaranteeText ? `<div class="guar"><strong>🛡️ ${escapeHtml(q.guaranteeTitle || 'Workmanship Guarantee')}:</strong> ${escapeHtml(q.guaranteeText)}</div>` : ''}
        <div class="inc-exc">
          <div class="box"><strong>✅ Included</strong><ul style="margin:5px 0 0;padding-left:16px">${q.inclusions.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>
          <div class="box"><strong>🛡️ Clear Exclusions</strong><ul style="margin:5px 0 0;padding-left:16px">${q.exclusions.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>
        </div>
        <div class="sign">
          <div><strong>To Accept &amp; Lock In Your Booking:</strong><br/>${escapeHtml(q.nextStepCta || 'Sign below or reply YES to approve this quote and lock in your spot.')}</div>
          <div><div class="sigline"></div><div style="font-size:11px;color:#64748b;margin-top:3px">Client Signature &amp; Date</div></div>
        </div>
        <script>setTimeout(()=>window.print(),180)</script></body></html>`);
      w.document.close();
    });
  }

  // =========================================================================
  // 2. MORNING CREW RUN SHEETS & MASTER WHOLESALER PICK-LIST
  // =========================================================================
  wireFileZone('rs-dropzone', 'rs-file-input', 'rs-file-btn', 'runsheet', 'rs-thumbs');

  $('btn-run-runsheet')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const notes = $('rs-notes').value.trim();
    if (!notes && !toolFiles.runsheet.length) {
      showToast('Drop tomorrow’s work orders or paste job addresses first.');
      return;
    }
    btn.disabled = true;
    btn.textContent = '⏳ Routing Crews & Building Pick-List...';
    try {
      const res = await fetch('/api/tools/runsheet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...getAiConfig(),
          crews: $('rs-crews').value.trim() || 'Van 1 (Lead Tech)',
          date: $('rs-date').value,
          notes,
          images: toolFiles.runsheet,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Run sheet failed');
      renderRunsheetOutput(data.runsheet);
      showToast('🚐 Morning Crew Run Sheets & Wholesaler Pick-List ready!');
    } catch (err) {
      showToast(`Run sheet error: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '⚡ Generate Morning Run Sheets & Pick-List';
    }
  });

  function renderRunsheetOutput(rs) {
    const out = $('rs-output');
    const pickTxt = (rs.masterPickList || []).map((m) => `• ${m.totalQty} × ${m.item} (${m.forJobs || 'Jobs'})`).join('\n');
    out.innerHTML = `
      <div class="card" style="margin-bottom:14px">
        <div class="card-header">
          <div>
            <h2 class="card-title">📦 Master Morning Wholesaler Pick-List (${escapeHtml(rs.runDate)})</h2>
            <p class="card-desc">${escapeHtml(rs.dispatchSummary)}</p>
          </div>
          <div style="display:flex; gap:6px; flex-wrap:wrap">
            <button class="btn btn-purple btn-sm" type="button" id="rs-save-vault">🔐 Save to Vault</button>
            <button class="btn btn-primary btn-sm" type="button" id="rs-copy-pick">📋 Copy Pick-List</button>
          </div>
        </div>
        <table class="dark-table">
          <thead><tr><th>Material / Part</th><th>Total Qty</th><th>For Jobs</th><th>Buy Online (Live Stock)</th></tr></thead>
          <tbody>
            ${(rs.masterPickList || []).map((m) => `<tr><td>${escapeHtml(m.item)}</td><td><strong>${escapeHtml(m.totalQty)}</strong></td><td>${escapeHtml(m.forJobs)}</td><td><div class="supplier-chip-bar">${buyChips(m.item, m.supplierHint, 3)}</div></td></tr>`).join('')}
          </tbody>
        </table>
      </div>
      ${(rs.crewSheets || []).map((c, ci) => `
        <div class="card" style="margin-bottom:14px">
          <div class="card-header">
            <h2 class="card-title">🚐 ${escapeHtml(c.crewName)} — ${(c.stops || []).length} Stop(s)</h2>
            <button class="btn btn-success btn-sm rs-copy-crew" type="button" data-ci="${ci}">💬 Copy SMS / WhatsApp Brief</button>
          </div>
          <div class="pane-stack">
            ${(c.stops || []).map((s) => `
              <div class="kv-card">
                <div style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap">
                  <strong>#${s.order} • ${escapeHtml(s.address)} (${escapeHtml(s.suburb || '')})</strong>
                  <span class="step-tag">${escapeHtml(s.timeWindow)} • ${escapeHtml(s.workOrderRef || '')}</span>
                </div>
                <div style="font-size:12.5px; color:#7dd3fc; margin-top:4px">🔑 Access / Contact: ${escapeHtml(s.contactAndAccess)}</div>
                <div style="font-size:13px; margin-top:4px">${escapeHtml(s.scope)}</div>
                <div style="font-size:12px; color:#fde68a; margin-top:4px">⚠️ Watch-outs: ${escapeHtml(s.watchOuts || 'None')}</div>
                ${(s.partsNeeded || []).length ? `<div style="font-size:12px; color:var(--text-muted); margin-top:4px">🧰 Parts: ${s.partsNeeded.map(escapeHtml).join(', ')}</div>` : ''}
              </div>
            `).join('')}
          </div>
        </div>
      `).join('')}
    `;
    $('rs-save-vault')?.addEventListener('click', async () => {
      const picked = await chooseVaultFolder?.({ title: '🔐 Save Crew Run Sheet to Folder' });
      if (!picked) return;
      const res = await fetch('/api/vault/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: `runsheet-${(rs.runDate || Date.now().toString(36)).replace(/[^a-z0-9-]+/g, '-')}-${Date.now().toString(36).slice(-3)}`,
          kind: 'runsheet',
          folderId: picked.folderId,
          title: `Crew Run Sheet (${rs.runDate || 'Morning'})`,
          ref: 'RUNSHEET',
          status: `${(rs.crewSheets || []).length} Van(s)`,
          summary: rs.dispatchSummary || pickTxt,
          report: rs,
        }),
      });
      if (res.ok) {
        refreshVault?.();
        showToast(`🔐 Run Sheet saved into "${picked.folderName}"!`);
      }
    });
    $('rs-copy-pick')?.addEventListener('click', async () => {
      await navigator.clipboard.writeText(`Morning Pick-List (${rs.runDate}):\n${pickTxt}`);
      showToast('Master Pick-List copied!');
    });
    out.querySelectorAll('.rs-copy-crew').forEach((b) => {
      b.addEventListener('click', async () => {
        const crew = rs.crewSheets[Number(b.dataset.ci)];
        await navigator.clipboard.writeText(crew.smsBrief || '');
        showToast(`Copied morning brief for ${crew.crewName}!`);
      });
    });
  }

  // =========================================================================
  // 3. MATERIAL TAKEOFF & WASTAGE CALCULATOR
  // =========================================================================
  wireFileZone('to-dropzone', 'to-file-input', 'to-file-btn', 'takeoff', 'to-thumbs');

  $('btn-run-takeoff')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const scope = $('to-scope').value.trim();
    if (!scope && !toolFiles.takeoff.length) {
      showToast('Upload a plan/sketch photo or enter room/fence dimensions first.');
      return;
    }
    btn.disabled = true;
    btn.textContent = '⏳ Calculating Takeoff & Wastage...';
    try {
      const res = await fetch('/api/tools/takeoff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...getAiConfig(),
          tradeType: getProfile().tradeType,
          scope,
          wastagePct: Number($('to-wastage').value || 10),
          supplier: $('to-supplier').value.trim() || 'Trade Desk',
          images: toolFiles.takeoff,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Takeoff failed');
      renderTakeoffOutput(data.takeoff);
      showToast('📐 Material Takeoff & Supplier Order Sheet ready!');
    } catch (err) {
      showToast(`Takeoff error: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '⚡ Calculate Material Takeoff + Wastage Order';
    }
  });

  function renderTakeoffOutput(t) {
    const out = $('to-output');
    out.innerHTML = `
      <div class="card" style="margin-bottom:14px">
        <div class="card-header">
          <div>
            <h2 class="card-title">📐 ${escapeHtml(t.projectTitle)} <span class="step-tag">+${t.wastagePct}% Wastage</span></h2>
            <p class="card-desc">${escapeHtml(t.measurementSummary)}</p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap">
            <button class="btn btn-purple btn-sm" type="button" id="to-save-vault">🔐 Save to Vault</button>
            <button class="btn btn-primary btn-sm" type="button" id="to-copy-order">📋 Copy Supplier Order</button>
            <button class="btn btn-secondary btn-sm" type="button" id="to-dl-csv">⬇️ CSV</button>
          </div>
        </div>
        ${(t.assumptionsToVerify || []).map((a) => `<div class="alert-box">🔍 <strong>Verify Before Ordering:</strong> ${escapeHtml(a)}</div>`).join('')}
        <table class="dark-table">
          <thead><tr><th>Primary Material</th><th>Net</th><th>Order (+Wastage)</th><th>Unit</th><th>Buy Online</th></tr></thead>
          <tbody>
            ${(t.primaryMaterials || []).map((m) => `<tr><td>${escapeHtml(m.item)}${m.notes ? `<div style="font-size:11px; color:var(--text-muted)">${escapeHtml(m.notes)}</div>` : ''}</td><td>${escapeHtml(m.netQty)}</td><td><strong style="color:#6ee7b7">${escapeHtml(m.withWastageQty)}</strong></td><td>${escapeHtml(m.unit)}</td><td><div class="supplier-chip-bar">${buyChips(m.item, $('to-supplier')?.value || '', 3)}</div></td></tr>`).join('')}
          </tbody>
        </table>
      </div>
      <div class="card" style="margin-bottom:14px">
        <h3 class="card-title" style="margin-bottom:8px">⚠️ Commonly Forgotten Consumables (1-Click Buy Links)</h3>
        <div class="kv-grid">
          ${(t.forgottenConsumables || []).map((c) => `<div class="kv-card"><small>Qty: ${escapeHtml(c.qty)}</small><strong>${escapeHtml(c.item)}</strong><div style="font-size:11.5px; color:var(--text-muted); margin-top:3px">${escapeHtml(c.whyNeeded)}</div><div class="supplier-chip-bar" style="margin-top:7px">${buyChips(c.item, '', 2)}</div></div>`).join('')}
        </div>
      </div>
      <div class="card">
        <h3 class="card-title" style="margin-bottom:8px">📨 Ready-to-Text Trade Desk Order</h3>
        <textarea class="field-textarea" style="min-height:130px" readonly>${escapeHtml(t.supplierOrderText || '')}</textarea>
      </div>
    `;
    $('to-save-vault')?.addEventListener('click', async () => {
      const picked = await chooseVaultFolder?.({ title: '🔐 Save Material Takeoff to Folder' });
      if (!picked) return;
      const res = await fetch('/api/vault/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: `takeoff-${Date.now().toString(36)}`,
          kind: 'takeoff',
          folderId: picked.folderId,
          title: t.projectTitle || 'Material Takeoff',
          ref: 'TAKEOFF',
          status: `+${t.wastagePct || 10}% Wastage`,
          sitePhotos: toolFiles.takeoff,
          summary: t.measurementSummary || '',
          report: t,
        }),
      });
      if (res.ok) {
        refreshVault?.();
        showToast(`🔐 Material Takeoff saved into "${picked.folderName}"!`);
      }
    });
    $('to-copy-order')?.addEventListener('click', async () => {
      await navigator.clipboard.writeText(t.supplierOrderText || '');
      showToast('Supplier order copied!');
    });
    $('to-dl-csv')?.addEventListener('click', () => {
      const blob = new Blob([t.orderCsv || ''], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `Takeoff-${Date.now()}.csv`; a.click(); URL.revokeObjectURL(url);
    });
  }

  // =========================================================================
  // 4. 15-SECOND "WHILE YOU'RE HERE..." VARIATION PROTECTOR + LIVE /v/:id LINK
  // =========================================================================
  $('var-photo-btn')?.addEventListener('click', () => $('var-photo-input').click());
  $('var-photo-input')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    toolFiles.variationPhoto = await compressImageFile(f);
    $('var-photo-name').textContent = `📷 Attached: ${f.name}`;
    e.target.value = '';
  });

  $('btn-run-variation')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const extraWork = $('var-work').value.trim();
    if (!extraWork) { showToast('Describe the extra work requested on site first.'); return; }
    btn.disabled = true;
    btn.textContent = '⏳ Creating Live Variation Approval Link...';
    try {
      const res = await fetch('/api/tools/variation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...getAiConfig(),
          clientName: $('var-client').value.trim(),
          propertyAddress: $('var-address').value.trim(),
          extraWork,
          extraPrice: $('var-price').value.trim(),
          scheduleImpact: $('var-schedule').value.trim(),
          photoDataUrl: toolFiles.variationPhoto,
          profile: getProfile(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Variation failed');
      currentVarId = data.varId;
      renderVariationOutput(data);
      refreshVault?.();
      showToast('✍️ Variation Approval Link ready & saved to Vault!');
    } catch (err) {
      showToast(`Variation error: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '⚡ Generate Variation & Live 1-Tap Approval Link';
    }
  });

  function renderVariationOutput(data) {
    const v = data.variation;
    const out = $('var-output');
    out.innerHTML = `
      <div class="card" style="margin-bottom:14px; border-color:rgba(16,185,129,0.45)">
        <div class="card-header">
          <div>
            <h2 class="card-title">✍️ ${escapeHtml(v.title)} <span class="step-tag">${escapeHtml(v.variationRef)}</span></h2>
            <p class="card-desc">Extra Agreed Cost: <strong style="color:#fbbf24">${escapeHtml(v.extraPrice)}</strong> • ${escapeHtml(v.scheduleImpact)}</p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap">
            <span class="receipt-pill" id="var-live-status">⏳ Awaiting client click</span>
            <button class="btn btn-ghost btn-sm" type="button" id="var-check-status">🔄 Check Approval</button>
            <a class="btn btn-purple btn-sm" href="${escapeHtml(data.approvalUrl)}" target="_blank">↗️ Open Approval Page</a>
          </div>
        </div>
        <p style="font-size:13.5px; margin:0 0 10px">${escapeHtml(v.scopeDescription)}</p>
        <div style="font-size:12.5px; color:#7dd3fc; margin-bottom:12px">🔗 Live Client Approval Link: <strong>${escapeHtml(data.approvalUrl)}</strong></div>
        <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px">
          <button class="btn btn-purple btn-sm" type="button" id="var-save-vault">🔐 Save to Folder</button>
          <button class="btn btn-primary btn-sm" type="button" id="var-copy-sms">📋 Copy Approval SMS</button>
          <button class="btn btn-secondary btn-sm" type="button" id="var-copy-email">✉️ Copy Approval Email</button>
        </div>
        <textarea class="field-textarea" style="min-height:110px" readonly>${escapeHtml(v.approvalSms)}</textarea>
      </div>
    `;
    $('var-save-vault')?.addEventListener('click', async () => {
      const picked = await chooseVaultFolder?.({ title: '🔐 Save Variation Link to Folder' });
      if (!picked) return;
      const r = await fetch(`/api/vault/${encodeURIComponent(data.varId)}/folder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderId: picked.folderId }),
      });
      if (r.ok) {
        refreshVault?.();
        showToast(`🔐 Variation filed into "${picked.folderName}"!`);
      }
    });
    $('var-copy-sms')?.addEventListener('click', async () => {
      await navigator.clipboard.writeText(v.approvalSms);
      showToast('Approval SMS + link copied!');
    });
    $('var-copy-email')?.addEventListener('click', async () => {
      await navigator.clipboard.writeText(`Subject: ${v.approvalEmail?.subject}\n\n${v.approvalEmail?.body}\n\nApprove in 1 click: ${data.approvalUrl}`);
      showToast('Approval email copied!');
    });
    $('var-check-status')?.addEventListener('click', async () => {
      const r = await fetch(`/api/variation/${encodeURIComponent(currentVarId)}/status`);
      const st = await r.json();
      const pill = $('var-live-status');
      if (st.approvedAt) {
        pill.className = 'receipt-pill approved';
        pill.textContent = `✅ Approved by ${st.approvedBy} (${new Date(st.approvedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`;
        showToast(`✅ Approved by ${st.approvedBy}!`);
      } else if (st.declinedAt) {
        pill.className = 'receipt-pill';
        pill.textContent = '❌ Declined by client';
      } else {
        showToast('Still awaiting client click.');
      }
    });
  }

  // =========================================================================
  // 5. CUSTOMER REQUEST LINK + ACTIVE LINKS MANAGER (DELETE) + INCOMING LEADS
  // =========================================================================
  let cachedLeads = [];

  async function refreshCustomerLinks() {
    const box = $('intake-links-list');
    if (!box) return;
    try {
      const res = await fetch('/api/intake/links');
      const data = await res.json();
      const links = data.links || [];
      const bizNameNow = getMcBusinessName();
      const bizSlugNow = slugifyBizClient(bizNameNow);
      const mcLink = links.find((l) => (l.isMissedCall || l.customerName === 'Missed Call Auto-Reply') && (!bizSlugNow || l.slug === bizSlugNow));
      const currentStillValid = Boolean(
        currentMcUrl &&
        links.some((l) => l.url === currentMcUrl && (!bizSlugNow || l.slug === bizSlugNow) && (l.isMissedCall || l.customerName === 'Missed Call Auto-Reply'))
      );
      if (!currentStillValid) {
        if (mcLink?.url) {
          try { localStorage.setItem(MC_LINK_STORAGE, mcLink.url); } catch { /* ignore */ }
          renderMissedCallBox(mcLink.url);
        } else {
          try { localStorage.removeItem(MC_LINK_STORAGE); } catch { /* ignore */ }
          renderMissedCallBox('');
        }
      }
      if (!links.length) {
        box.innerHTML = `<div style="font-size:12.5px; color:var(--text-muted); padding:6px 2px">No active customer links yet. Click <strong>🔗 Generate Link</strong> above to create one.</div>`;
        return;
      }
      const bulkBarHtml = `
        <div class="bulk-bar" style="margin-bottom:6px">
          <label class="bulk-select-label"><input type="checkbox" class="bulk-cb" id="links-select-all" /> Select All (<span id="links-sel-count">0</span>/${links.length})</label>
          <button class="btn btn-danger btn-sm" type="button" id="links-bulk-del" disabled>🗑️ Delete Selected</button>
        </div>`;
      box.innerHTML = bulkBarHtml + links.map((lnk) => {
        const subCount = (lnk.submissions || []).length;
        const photoCount = (lnk.submissions || []).reduce((s, x) => s + (x.photos?.length || 0), 0);
        const badge = subCount
          ? `<span style="color:#6ee7b7; font-size:11.5px; font-weight:700">✓ ${subCount} submission${subCount === 1 ? '' : 's'} • ${photoCount} photo${photoCount === 1 ? '' : 's'}</span>`
          : `<span style="color:#fbbf24; font-size:11.5px; font-weight:700">⏳ Awaiting customer</span>`;
        return `
          <div class="history-card" style="padding:12px 14px">
            <div style="min-width:0; flex:1; display:flex; align-items:flex-start; gap:10px">
              <input type="checkbox" class="bulk-cb lnk-select-cb" data-id="${escapeHtml(lnk.linkId)}" data-url="${escapeHtml(lnk.url)}" aria-label="Select link" style="margin-top:3px" />
              <div style="min-width:0; flex:1">
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap">
                  <strong>${escapeHtml(lnk.customerName || (lnk.isMissedCall ? '📞 Missed-Call Auto-Reply Link' : lnk.businessName || lnk.linkId))}</strong>
                  <span class="step-tag">${escapeHtml(lnk.businessName || lnk.slug)}</span>
                  ${badge}
                </div>
                <div class="history-meta" style="word-break:break-all; margin-top:4px">
                  🔗 <a href="${escapeHtml(lnk.url)}" target="_blank" style="color:#7dd3fc">${escapeHtml(lnk.url)}</a>
                </div>
              </div>
            </div>
            <div style="display:flex; gap:6px; flex-wrap:wrap; flex-shrink:0">
              <button class="btn btn-secondary btn-sm lnk-copy-btn" type="button" data-url="${escapeHtml(lnk.url)}">📋 Copy</button>
              <a class="btn btn-ghost btn-sm" href="${escapeHtml(lnk.url)}" target="_blank">↗️ Open</a>
              <button class="btn btn-danger btn-sm lnk-del-btn" type="button" data-id="${escapeHtml(lnk.linkId)}">🗑️ Delete Link</button>
            </div>
          </div>`;
      }).join('');

      const lAll = box.querySelector('#links-select-all');
      const lCnt = box.querySelector('#links-sel-count');
      const lDel = box.querySelector('#links-bulk-del');
      const lCbs = () => Array.from(box.querySelectorAll('.lnk-select-cb'));
      const syncLinksBulk = () => {
        const cbs = lCbs();
        const sel = cbs.filter((cb) => cb.checked);
        cbs.forEach((cb) => cb.closest('.history-card')?.classList.toggle('bulk-selected', cb.checked));
        if (lCnt) lCnt.textContent = String(sel.length);
        if (lAll) lAll.checked = cbs.length > 0 && sel.length === cbs.length;
        if (lDel) {
          lDel.disabled = sel.length === 0;
          lDel.textContent = sel.length ? `🗑️ Delete Selected (${sel.length})` : '🗑️ Delete Selected';
        }
      };
      lAll?.addEventListener('change', () => {
        lCbs().forEach((cb) => { cb.checked = lAll.checked; });
        syncLinksBulk();
      });
      lCbs().forEach((cb) => cb.addEventListener('change', syncLinksBulk));
      lDel?.addEventListener('click', async () => {
        const ids = lCbs().filter((cb) => cb.checked).map((cb) => cb.dataset.id).filter(Boolean);
        if (!ids.length) return;
        if (!confirm(`Move ${ids.length} selected customer link(s) to the Recycle Bin?\n\nYou can restore them anytime.`)) return;
        lDel.disabled = true;
        lDel.textContent = 'Deleting...';
        let removed = 0;
        for (const id of ids) {
          const r = await fetch(`/api/intake/links/${encodeURIComponent(id)}`, { method: 'DELETE' });
          if (r.ok) {
            removed++;
            if ($('in-link-url')?.textContent?.includes(id)) $('in-link-box').style.display = 'none';
            if (currentMcUrl && currentMcUrl.includes(id)) {
              try { localStorage.removeItem(MC_LINK_STORAGE); } catch { /* ignore */ }
              renderMissedCallBox('');
            }
          }
        }
        await refreshCustomerLinks();
        await refreshIntakeLeads();
        refreshVault?.();
        window.__refreshRecycleBin?.();
        showToast(`🗑️ Moved ${removed} customer link(s) to Recycle Bin!`);
      });

      box.querySelectorAll('.lnk-copy-btn').forEach((b) => {
        b.addEventListener('click', async () => {
          await navigator.clipboard.writeText(b.dataset.url || '');
          showToast('Customer link copied!');
        });
      });
      box.querySelectorAll('.lnk-del-btn').forEach((b) => {
        b.addEventListener('click', async () => {
          const id = b.dataset.id;
          const r = await fetch(`/api/intake/links/${encodeURIComponent(id)}`, { method: 'DELETE' });
          if (r.ok) {
            if ($('in-link-url')?.textContent?.includes(id)) {
              $('in-link-box').style.display = 'none';
            }
            if (currentMcUrl && currentMcUrl.includes(id)) {
              try { localStorage.removeItem(MC_LINK_STORAGE); } catch { /* ignore */ }
              renderMissedCallBox('');
            }
            await refreshCustomerLinks();
            await refreshIntakeLeads();
            refreshVault?.();
            window.__refreshRecycleBin?.();
            showToast('🗑️ Customer link moved to Recycle Bin (restore anytime)');
          }
        });
      });
    } catch { /* ignore */ }
  }

  // Missed-Call Text-Back → Customer Photo Link (Free 1-tap iPhone/Android reply)
  const MC_LINK_STORAGE = 'snaptrades_mc_link';
  const MC_VARIANT_STORAGE = 'snaptrades_mc_variant';
  let mcVariantIndex = 0;
  try {
    const savedVar = parseInt(localStorage.getItem(MC_VARIANT_STORAGE) || '0', 10);
    if (Number.isFinite(savedVar) && savedVar >= 0) mcVariantIndex = savedVar;
  } catch { mcVariantIndex = 0; }

  function slugifyBizClient(name) {
    return String(name || '')
      .trim()
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(/&/g, 'and')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
  }

  function getMcBusinessName() {
    return ($('mc-business-name')?.value || $('in-business-name')?.value || getProfile().businessName || '').trim();
  }

  function urlMatchesBizSlug(url, bizName) {
    const slug = slugifyBizClient(bizName);
    if (!url || !slug) return false;
    return String(url).toLowerCase().includes(`/${slug}/request/`);
  }

  let currentMcUrl = '';
  try {
    const savedMc = localStorage.getItem(MC_LINK_STORAGE) || '';
    const initBiz = getMcBusinessName();
    if (savedMc && (!initBiz || urlMatchesBizSlug(savedMc, initBiz))) {
      currentMcUrl = savedMc;
    } else if (savedMc) {
      localStorage.removeItem(MC_LINK_STORAGE);
    }
  } catch { currentMcUrl = ''; }

  const mcBizInput = $('mc-business-name');
  if (mcBizInput) {
    mcBizInput.value = getProfile().businessName || '';
    mcBizInput.addEventListener('input', () => {
      const val = mcBizInput.value.trim();
      if ($('in-business-name') && $('in-business-name').value !== mcBizInput.value) {
        $('in-business-name').value = mcBizInput.value;
      }
      setBusinessName?.(val);
      if (currentMcUrl && !urlMatchesBizSlug(currentMcUrl, val)) {
        try { localStorage.removeItem(MC_LINK_STORAGE); } catch { /* ignore */ }
        renderMissedCallBox('');
      }
    });
  }

  function getMissedCallVariants(url) {
    const p = getProfile();
    const isUS = normalizeCountry(p.country || 'AU') === 'US';
    const tech = String(p.techName || $('set-tech-name')?.value || '').trim();
    const biz = getMcBusinessName();
    const who = tech && biz ? `${tech} from ${biz}` : (tech || biz || '');
    const intro = who ? `Hey, it's ${who}!` : 'Hey!';
    if (isUS) {
      return [
        `${intro} Sorry I missed your call, I'm on a job right now. Tap here to send a quick photo & your address and I'll get back to you fast: ${url}`,
        `${who ? `Hi, ${who} here — sorry` : 'Hi! Sorry'} I missed your call while on a job. Drop a quick photo & your address here so I can get you an estimate faster as soon as I'm free: ${url}`,
        `${intro} Can't grab the phone right now, I'm mid-job. Send over a quick photo & what you need done here and I'll call you right back: ${url}`,
        `Sorry I missed you${who ? ` — ${who} here!` : '!'} Send a quick photo & your address via this link and I'll get right back to you once I wrap up: ${url}`,
        `${intro} Hands are full on a service call right now. Tap this link to send a couple of photos & your ZIP so I can get back to you ASAP: ${url}`,
        `Hey! ${who ? `${who} here — sorry` : 'Sorry'} I couldn't answer. Drop a quick photo & job details in here and I'll be in touch shortly with pricing or availability: ${url}`,
      ];
    }
    return [
      `${intro} Sorry I missed your call, I'm on the tools right now. Tap here to send a quick photo & your suburb and I'll get back to you fast: ${url}`,
      `${who ? `Hi, ${who} here — sorry` : 'Hi! Sorry'} I missed your call while on a job. Drop a quick photo & your suburb here so I can quote you faster as soon as I'm free: ${url}`,
      `${intro} Can't grab the phone right now, I'm mid-job. Send through a quick photo & what you need done here and I'll call you right back: ${url}`,
      `Sorry I missed you${who ? ` — ${who} here!` : '!'} Send a quick photo & your suburb via this link and I'll get straight back to you once I wash up: ${url}`,
      `${intro} Hands are full on site right now. Tap this link to flick through a couple of photos & your suburb so I can get back to you ASAP: ${url}`,
      `Hey! ${who ? `${who} here — sorry` : 'Sorry'} I couldn't answer. Pop a quick photo & job details in here and I'll be in touch shortly with a rough idea or time to swing by: ${url}`,
    ];
  }

  function buildMissedCallSms(url, variantIdx = mcVariantIndex) {
    const variants = getMissedCallVariants(url);
    return variants[((variantIdx % variants.length) + variants.length) % variants.length];
  }

  function renderMissedCallBox(url = currentMcUrl) {
    currentMcUrl = url || '';
    const row = $('mc-link-row');
    const a = $('mc-link-url');
    const ta = $('mc-sms-text');
    if (currentMcUrl) {
      if (row) row.style.display = 'block';
      if (a) { a.href = currentMcUrl; a.textContent = currentMcUrl; }
      if (ta) ta.value = buildMissedCallSms(currentMcUrl);
    } else {
      if (row) row.style.display = 'none';
      if (a) { a.href = '#'; a.textContent = ''; }
      if (ta) ta.value = '';
    }
  }

  renderMissedCallBox(currentMcUrl);

  $('mc-tab-iphone')?.addEventListener('click', () => {
    $('mc-tab-iphone')?.classList.add('active');
    $('mc-tab-android')?.classList.remove('active');
    if ($('mc-guide-iphone')) $('mc-guide-iphone').style.display = 'block';
    if ($('mc-guide-android')) $('mc-guide-android').style.display = 'none';
  });
  $('mc-tab-android')?.addEventListener('click', () => {
    $('mc-tab-android')?.classList.add('active');
    $('mc-tab-iphone')?.classList.remove('active');
    if ($('mc-guide-android')) $('mc-guide-android').style.display = 'block';
    if ($('mc-guide-iphone')) $('mc-guide-iphone').style.display = 'none';
  });

  $('btn-mc-gen-link')?.addEventListener('click', async (e) => {
    const p = getProfile();
    const businessName = getMcBusinessName();
    if (!businessName) {
      showToast('Enter your Business Name first — it must appear on your Missed-Call link!');
      ($('mc-business-name') || $('in-business-name'))?.focus();
      return;
    }
    if ($('mc-business-name')) $('mc-business-name').value = businessName;
    if ($('in-business-name')) $('in-business-name').value = businessName;
    setBusinessName?.(businessName);
    const btn = e.currentTarget;
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Generating...';
    try {
      const res = await fetch('/api/intake/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          businessName,
          isMissedCall: true,
          customerName: '',
          tradeType: p.tradeType || 'General Trade',
          accentColor: p.accentColor || '#d97706',
          logoDataUrl: p.logoDataUrl || '',
          priceBands: $('in-bands')?.value || '',
          minBudget: Number($('in-min-budget')?.value || 0),
        }),
      });
      const data = await res.json();
      const genUrl = data.intakeUrl || data.url || '';
      if (!res.ok || !data.ok || !genUrl) throw new Error(data.error || 'Could not generate link.');
      try { localStorage.setItem(MC_LINK_STORAGE, genUrl); } catch { /* ignore */ }
      renderMissedCallBox(genUrl);
      await refreshCustomerLinks();
      await navigator.clipboard.writeText($('mc-sms-text')?.value || '').catch(() => {});
      showToast('📞 Missed-call link ready & auto-reply text copied!');
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });

  $('btn-mc-regen')?.addEventListener('click', () => {
    if (!currentMcUrl) {
      showToast('Click "Generate Missed-Call Link" first.');
      return;
    }
    const variants = getMissedCallVariants(currentMcUrl);
    mcVariantIndex = (mcVariantIndex + 1) % variants.length;
    try { localStorage.setItem(MC_VARIANT_STORAGE, String(mcVariantIndex)); } catch { /* ignore */ }
    renderMissedCallBox(currentMcUrl);
    showToast(`🔄 Message style ${mcVariantIndex + 1} of ${variants.length} ready — tap Copy Text or regenerate again!`);
  });

  $('btn-mc-copy')?.addEventListener('click', async () => {
    const txt = $('mc-sms-text')?.value.trim() || '';
    if (!txt) {
      showToast('Click "Generate Missed-Call Link" first.');
      return;
    }
    await navigator.clipboard.writeText(txt);
    showToast('📋 Missed-call text copied! Paste into iPhone or Android quick reply.');
  });

  $('btn-refresh-links')?.addEventListener('click', () => { refreshCustomerLinks(); showToast('Refreshed active links'); });
  refreshCustomerLinks();

  async function refreshIntakeLeads() {
    const list = $('intake-leads-list');
    if (!list) return;
    try {
      const res = await fetch('/api/intake/leads');
      const data = await res.json();
      const leads = data.leads || [];
      cachedLeads = leads;

      const lBadge = $('leads-badge');
      if (lBadge) {
        lBadge.textContent = String(leads.length);
        lBadge.style.display = leads.length ? 'inline-block' : 'none';
      }

      if (!leads.length) {
        list.innerHTML = `<div class="card empty-state">No customer photo requests yet. Click <strong>🔗 Generate Customer Link</strong> above, send it via SMS/WhatsApp (or open it yourself to test), and submissions will land right here with their photos!</div>`;
        return;
      }

      const leadsBulkBarHtml = `
        <div class="bulk-bar" style="margin-bottom:6px">
          <label class="bulk-select-label"><input type="checkbox" class="bulk-cb" id="leads-select-all" /> Select All (<span id="leads-sel-count">0</span>/${leads.length})</label>
          <button class="btn btn-danger btn-sm" type="button" id="leads-bulk-del" disabled>🗑️ Delete Selected</button>
        </div>`;
      list.innerHTML = leadsBulkBarHtml + leads.map((l, idx) => {
        const a = l.aiAssessment || {};
        const q = a.qualification || 'Needs Tradie Check';
        const isLow = q.toLowerCase().includes('tire-kicker') || q.toLowerCase().includes('low');
        const statusBadge = l.status === 'approved_by_tradie'
          ? '<span class="receipt-pill approved">✅ Approved by Tradie</span>'
          : l.status === 'declined_by_tradie'
            ? '<span class="receipt-pill">🚫 Passed</span>'
            : '<span class="receipt-pill" style="border-color:rgba(245,158,11,0.6); color:#fbbf24">⏸️ Awaiting Your Approval — Nothing Sent Yet</span>';

        const thumbsHtml = (l.photos || []).length
          ? `<div class="thumb-grid" style="margin-top:10px">${l.photos.map((p) => { const src = p.url || p.dataUrl; return `<div class="thumb-card"><a href="${src}" target="_blank" title="Click to open full photo"><img src="${src}" alt="Customer photo" style="height:105px" /></a></div>`; }).join('')}</div>`
          : '';

        const checksHtml = (a.questionsForTradieToConfirm || []).length
          ? `<div style="margin-top:8px; font-size:12.5px; color:#fde68a"><strong>❓ AI Asks You Before Proceeding:</strong><ul style="margin:4px 0 0; padding-left:18px">${a.questionsForTradieToConfirm.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}</ul></div>`
          : '';

        const ballpark = a.privateBallparkForTradie || a.ballparkRange || '';
        const draftReply = a.draftReplyForApproval || a.customerMessage || '';

        return `
          <div class="card" style="border-color:${isLow ? 'rgba(239,68,68,0.45)' : 'rgba(245,158,11,0.45)'}">
            <div class="card-header" style="margin-bottom:8px">
              <div style="display:flex; align-items:flex-start; gap:10px; min-width:0; flex:1">
                <input type="checkbox" class="bulk-cb lead-select-cb" data-id="${escapeHtml(l.id)}" aria-label="Select submission" style="margin-top:4px" />
                <div style="min-width:0; flex:1">
                  <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap">
                    <strong style="font-size:15.5px">${escapeHtml(l.name)} — ${escapeHtml(l.suburb || 'Address TBC')}</strong>
                    <span class="step-tag" style="color:${isLow ? '#fca5a5' : '#6ee7b7'}">${escapeHtml(q)}</span>
                    ${statusBadge}
                  </div>
                  <div class="history-meta">📞 ${escapeHtml(l.contact || 'No contact')} • 🗓️ ${escapeHtml(l.preferredSlot)} • 💰 Customer Budget: ${escapeHtml(l.budget || 'Not stated')} • 📸 ${l.photoCount || 0} photo(s)${l.linkUrl ? ` • 🔗 <a href="${escapeHtml(l.linkUrl)}" target="_blank" style="color:#7dd3fc">Open Saved Link</a>` : ''}</div>
                </div>
              </div>
              <div style="text-align:right">
                <div style="font-size:10.5px; text-transform:uppercase; color:var(--text-muted); font-weight:800">Private AI Estimate (Tradie Only)</div>
                <strong style="color:#fbbf24; font-size:15px">${escapeHtml(ballpark || 'Review photos')}</strong>
              </div>
            </div>

            <div class="kv-card" style="margin-bottom:10px">
              <small>📝 What the Customer Wrote (Exact Words)</small>
              <div style="font-size:13.5px; margin-top:4px; white-space:pre-wrap">${escapeHtml(l.description)}</div>
              ${thumbsHtml}
            </div>

            <div class="kv-card" style="margin-bottom:10px; border-color:rgba(167,139,250,0.4)">
              <small>🧠 Private AI Assessment (Only You See This)</small>
              <div style="font-size:13px; margin-top:4px">${escapeHtml(a.tradieBrief || '')}</div>
              ${checksHtml}
            </div>

            <div class="form-group" style="margin-bottom:10px">
              <label>✉️ Draft Reply (Edit &amp; Approve — Nothing Is Sent Until You Decide)</label>
              <textarea class="field-textarea lead-reply-box" id="lead-reply-${idx}" style="min-height:74px">${escapeHtml(draftReply)}</textarea>
            </div>

            <div style="display:flex; gap:8px; flex-wrap:wrap">
              <button class="btn btn-success btn-sm lead-approve-copy" data-idx="${idx}" type="button">✅ Approve &amp; Copy Reply</button>
              <button class="btn btn-primary btn-sm lead-to-quote" data-idx="${idx}" type="button">💰 Create Quote</button>
              <button class="btn btn-purple btn-sm lead-to-calendar" data-idx="${idx}" type="button">📅 Book Job</button>
              <button class="btn btn-secondary btn-sm lead-to-invoice" data-idx="${idx}" type="button">🧾 Invoice</button>
              <button class="btn btn-secondary btn-sm lead-to-report" data-idx="${idx}" type="button">📋 Job Report</button>
              <button class="btn btn-ghost btn-sm lead-decline-copy" data-idx="${idx}" type="button">🚫 Polite Pass</button>
              <button class="btn btn-danger btn-sm lead-delete-btn" data-id="${escapeHtml(l.id)}" type="button">🗑️ Delete</button>
            </div>
          </div>
        `;
      }).join('');

      const markLeadStatus = async (lead, status) => {
        await fetch('/api/intake/leads/status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: lead.id, status }),
        });
      };

      list.querySelectorAll('.lead-approve-copy').forEach((b) => {
        b.addEventListener('click', async () => {
          const idx = Number(b.dataset.idx);
          const l = cachedLeads[idx];
          if (!l) return;
          const text = $(`lead-reply-${idx}`).value.trim();
          await navigator.clipboard.writeText(text);
          await markLeadStatus(l, 'approved_by_tradie');
          refreshIntakeLeads();
          showToast(`✅ Approved & copied reply for ${l.name} to send!`);
        });
      });

      list.querySelectorAll('.lead-decline-copy').forEach((b) => {
        b.addEventListener('click', async () => {
          const l = cachedLeads[Number(b.dataset.idx)];
          if (!l) return;
          const decline = l.aiAssessment?.politeDeclineDraft || `Hi ${l.name}, thanks for sending those photos through! Unfortunately we're fully booked for this type of job right now, wishing you all the best getting it sorted.`;
          await navigator.clipboard.writeText(decline);
          await markLeadStatus(l, 'declined_by_tradie');
          refreshIntakeLeads();
          showToast(`🚫 Marked Passed & copied polite decline for ${l.name}.`);
        });
      });

      list.querySelectorAll('.lead-to-quote').forEach((b) => {
        b.addEventListener('click', async () => {
          const l = cachedLeads[Number(b.dataset.idx)];
          if (!l) return;
          await markLeadStatus(l, 'approved_by_tradie');
          toolFiles.quote = (l.photos || []).map((p) => ({ ...p }));
          renderMiniThumbs('q-thumbs', toolFiles.quote);
          $('q-note').value = `Client: ${l.name} (${l.contact || 'no contact'})\nAddress/Suburb: ${l.suburb || 'TBC'}\nCustomer request: ${l.description}${l.budget ? `\nBudget mentioned: ${l.budget}` : ''}`;
          switchTab('quotes');
          showToast(`💰 Approved & loaded ${l.name}'s ${toolFiles.quote.length} photo(s) into 30s Quote Builder!`);
        });
      });

      list.querySelectorAll('.lead-to-calendar').forEach((b) => {
        b.addEventListener('click', () => {
          const l = cachedLeads[Number(b.dataset.idx)];
          if (!l) return;
          const aiInput = $('cal-ai-input');
          if (aiInput) {
            aiInput.value = `Book ${l.name} (${l.contact || ''}) at ${l.suburb || 'TBC'} — ${l.description}`;
          }
          switchTab('calendar');
          aiInput?.focus();
          showToast(`📅 Loaded ${l.name} into AI Smart Scheduler — add day/time & click AI Book Job!`);
        });
      });

      list.querySelectorAll('.lead-to-invoice').forEach((b) => {
        b.addEventListener('click', () => {
          const l = cachedLeads[Number(b.dataset.idx)];
          if (!l) return;
          if ($('inv-client')) $('inv-client').value = l.name || '';
          if ($('inv-address')) $('inv-address').value = l.suburb || '';
          if ($('inv-notes')) $('inv-notes').value = l.description || '';
          switchTab('invoices');
          showToast(`🧾 Loaded ${l.name} straight into Invoice Creator!`);
        });
      });

      list.querySelectorAll('.lead-to-report').forEach((b) => {
        b.addEventListener('click', () => {
          const l = cachedLeads[Number(b.dataset.idx)];
          if (!l) return;
          loadIntoJobReport({
            photos: (l.photos || []).map((p) => ({ name: p.name, dataUrl: p.dataUrl, tag: 'Before' })),
            note: `Client: ${l.name} (${l.contact || ''}) at ${l.suburb || ''}. Requested work: ${l.description}`,
          });
          switchTab('workspace');
          showToast(`🖥️ Loaded ${l.name}'s photos as Before shots in Job Report!`);
        });
      });

      list.querySelectorAll('.lead-delete-btn').forEach((b) => {
        b.addEventListener('click', async () => {
          const id = b.dataset.id;
          const r = await fetch(`/api/intake/leads/${encodeURIComponent(id)}`, { method: 'DELETE' });
          if (r.ok) {
            await refreshIntakeLeads();
            window.__refreshRecycleBin?.();
            showToast('🗑️ Customer submission moved to Recycle Bin (restore anytime)');
          }
        });
      });

      const ldAll = list.querySelector('#leads-select-all');
      const ldCnt = list.querySelector('#leads-sel-count');
      const ldDel = list.querySelector('#leads-bulk-del');
      const ldCbs = () => Array.from(list.querySelectorAll('.lead-select-cb'));
      const syncLeadsBulk = () => {
        const cbs = ldCbs();
        const sel = cbs.filter((cb) => cb.checked);
        cbs.forEach((cb) => cb.closest('.card')?.classList.toggle('bulk-selected', cb.checked));
        if (ldCnt) ldCnt.textContent = String(sel.length);
        if (ldAll) ldAll.checked = cbs.length > 0 && sel.length === cbs.length;
        if (ldDel) {
          ldDel.disabled = sel.length === 0;
          ldDel.textContent = sel.length ? `🗑️ Delete Selected (${sel.length})` : '🗑️ Delete Selected';
        }
      };
      ldAll?.addEventListener('change', () => {
        ldCbs().forEach((cb) => { cb.checked = ldAll.checked; });
        syncLeadsBulk();
      });
      ldCbs().forEach((cb) => cb.addEventListener('change', syncLeadsBulk));
      ldDel?.addEventListener('click', async () => {
        const ids = ldCbs().filter((cb) => cb.checked).map((cb) => cb.dataset.id).filter(Boolean);
        if (!ids.length) return;
        if (!confirm(`Move ${ids.length} selected submission(s) to the Recycle Bin?\n\nYou can restore them anytime.`)) return;
        ldDel.disabled = true;
        ldDel.textContent = 'Deleting...';
        let removed = 0;
        for (const id of ids) {
          const r = await fetch(`/api/intake/leads/${encodeURIComponent(id)}`, { method: 'DELETE' });
          if (r.ok) removed++;
        }
        await refreshIntakeLeads();
        window.__refreshRecycleBin?.();
        showToast(`🗑️ Moved ${removed} submission(s) to Recycle Bin!`);
      });
    } catch { /* ignore */ }
  }

  const inBizInput = $('in-business-name');
  if (inBizInput) {
    inBizInput.value = getProfile().businessName || '';
    inBizInput.addEventListener('input', () => {
      const val = inBizInput.value.trim();
      if ($('mc-business-name') && $('mc-business-name').value !== inBizInput.value) {
        $('mc-business-name').value = inBizInput.value;
      }
      setBusinessName?.(val);
      if (currentMcUrl && !urlMatchesBizSlug(currentMcUrl, val)) {
        try { localStorage.removeItem(MC_LINK_STORAGE); } catch { /* ignore */ }
        renderMissedCallBox('');
      }
    });
  }

  $('btn-publish-intake')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const p = getProfile();
    const businessName = (inBizInput?.value || p.businessName || '').trim();
    if (!businessName) {
      showToast('Enter your Business Name first so it appears in your link!');
      inBizInput?.focus();
      return;
    }
    setBusinessName?.(businessName);
    const origText = btn?.textContent || '🔗 Generate Link';
    if (btn) {
      btn.disabled = true;
      btn.textContent = '⏳ Generating...';
    }
    try {
      const res = await fetch('/api/intake/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          businessName,
          tradeType: p.tradeType,
          accentColor: p.accentColor,
          logoDataUrl: p.logoDataUrl || '',
          customerName: $('in-customer-name')?.value.trim() || '',
          priceBands: $('in-bands')?.value.trim() || '',
          minBudget: Number($('in-min-budget')?.value || 200),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `Could not generate link (${res.status})`);
      }
      if ($('in-link-box')) $('in-link-box').style.display = 'block';
      if ($('in-link-url')) {
        $('in-link-url').href = data.intakeUrl;
        $('in-link-url').textContent = data.intakeUrl;
      }
      if ($('in-whatsapp-btn')) $('in-whatsapp-btn').href = data.whatsappUrl;
      if ($('in-sms-preview')) $('in-sms-preview').value = data.smsInvite;
      if ($('in-copy-sms')) {
        $('in-copy-sms').onclick = async () => {
          await navigator.clipboard.writeText(data.smsInvite);
          showToast('📋 Ready-to-send SMS message copied!');
        };
      }
      if ($('in-copy-link')) {
        $('in-copy-link').onclick = async () => {
          await navigator.clipboard.writeText(data.intakeUrl);
          showToast('🔗 Customer link copied!');
        };
      }
      const saveVaultBtn = $('in-save-vault');
      if (saveVaultBtn) {
        saveVaultBtn.textContent = '🔐 Save to Folder';
        saveVaultBtn.onclick = async () => {
          const picked = await chooseVaultFolder?.({ title: '🔐 Save Customer Link to Folder' });
          if (!picked) return;
          await fetch('/api/vault/save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: data.vaultId || data.linkId,
              kind: 'customer_link',
              folderId: picked.folderId,
              title: $('in-customer-name')?.value.trim()
                ? `${$('in-customer-name').value.trim()} — Customer Job Link`
                : `${businessName} — Customer Job Link`,
              ref: (data.linkId || data.slug || '').toUpperCase(),
              clientName: $('in-customer-name')?.value.trim() || 'Awaiting Customer',
              status: 'Saved in Vault',
              sentLinks: [{ label: 'Customer Job Link (Photos & Details Inside)', url: data.intakeUrl }],
              summary: 'Customer photos & details stay saved inside this link.',
            }),
          });
          refreshVault?.();
          saveVaultBtn.textContent = `📁 Saved: ${picked.folderName}`;
          showToast(`🔐 Customer link saved into "${picked.folderName}"!`);
        };
      }
      refreshCustomerLinks();
      refreshVault?.();
      showToast(`🔗 New unique link created (${data.linkId}) & saved to Vault!`);
    } catch (err) {
      showToast(`⚠️ ${err.message || 'Server not reachable — make sure you are on snaptrades.io or the server is running.'}`);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }
  });

  $('btn-refresh-leads')?.addEventListener('click', () => { refreshCustomerLinks(); refreshIntakeLeads(); refreshVault?.(); showToast('Refreshed links, requests & Vault'); });
  refreshIntakeLeads();

  // =========================================================================
  // 7. BRANDED INVOICE CREATOR (AI Auto-Fill + Manual Line Editor + PDF + Vault)
  // =========================================================================
  wireFileZone('inv-dropzone', 'inv-file-input', 'inv-file-btn', 'invoice', 'inv-thumbs');
  if ($('inv-date') && !$('inv-date').value) $('inv-date').value = new Date().toISOString().slice(0, 10);

  let selectedPayMethod = getProfile().paymentMethod || 'both';
  let activeInvoice = null;

  function applyPayMethodVisibility(method) {
    const isUS = normalizeCountry(getProfile().country || 'AU') === 'US';
    selectedPayMethod = method || (isUS ? 'payid' : 'both');
    if (isUS && (selectedPayMethod === 'both' || selectedPayMethod === 'bank')) {
      selectedPayMethod = 'payid';
    }
    document.querySelectorAll('#inv-pay-method-pills [data-paymethod]').forEach((b) => {
      b.classList.toggle('active', b.dataset.paymethod === selectedPayMethod);
    });
    const bankBox = $('inv-bank-fields');
    const payidBox = $('inv-payid-field');
    if (bankBox) bankBox.style.display = !isUS && (selectedPayMethod === 'bank' || selectedPayMethod === 'both') ? 'grid' : 'none';
    if (payidBox) payidBox.style.display = selectedPayMethod === 'payid' || selectedPayMethod === 'both' ? 'flex' : 'none';
  }

  function syncInvoicePaymentFromProfile() {
    const p = getProfile();
    const rule = getCountryRule(p.country || 'AU');
    const isUS = rule.code === 'US';
    if (isUS) {
      if ($('inv-acc-name')) $('inv-acc-name').value = '';
      if ($('inv-bsb')) $('inv-bsb').value = '';
      if ($('inv-acc-num')) $('inv-acc-num').value = '';
    } else {
      if ($('inv-acc-name') && !$('inv-acc-name').value) $('inv-acc-name').value = p.bankAccountName || p.businessName || '';
      if ($('inv-bsb') && !$('inv-bsb').value) $('inv-bsb').value = p.bankBsb || '';
      if ($('inv-acc-num') && !$('inv-acc-num').value) $('inv-acc-num').value = p.bankAccountNumber || '';
    }
    if ($('inv-payid') && !$('inv-payid').value) $('inv-payid').value = p.payId || '';
    if ($('inv-tax-rate') && !activeInvoice) $('inv-tax-rate').value = String(rule.defaultTaxRate);
    const nextPm = isUS ? (p.paymentMethod === 'cash' ? 'cash' : 'payid') : (p.paymentMethod || selectedPayMethod || 'both');
    applyPayMethodVisibility(nextPm);
  }

  document.querySelectorAll('#inv-pay-method-pills [data-paymethod]').forEach((btn) => {
    btn.addEventListener('click', () => applyPayMethodVisibility(btn.dataset.paymethod));
  });
  syncInvoicePaymentFromProfile();

  function getInvoicePaymentObj() {
    const p = getProfile();
    if (normalizeCountry(p.country || 'AU') === 'US') {
      return {
        method: selectedPayMethod === 'cash' ? 'cash' : 'payid',
        accountName: '',
        bsb: '',
        accountNumber: '',
        payId: ($('inv-payid')?.value || p.payId || '').trim(),
      };
    }
    return {
      method: selectedPayMethod,
      accountName: ($('inv-acc-name')?.value || p.bankAccountName || p.businessName || '').trim(),
      bsb: ($('inv-bsb')?.value || p.bankBsb || '').trim(),
      accountNumber: ($('inv-acc-num')?.value || p.bankAccountNumber || '').trim(),
      payId: ($('inv-payid')?.value || p.payId || '').trim(),
    };
  }

  function formatPaymentSummaryText(pay, invNo, countryCode) {
    if (!pay) return '';
    const rule = getCountryRule(countryCode || getProfile().country || 'AU');
    const isUS = rule.code === 'US';
    const m = pay.method || (isUS ? 'payid' : 'both');
    const parts = [];
    if (isUS) {
      if (m === 'cash') {
        parts.push(`Payment Method: ${rule.cashLabel}`);
      } else if (pay.payId) {
        parts.push(`${rule.instantPayLabel}: ${pay.payId}`);
      }
    } else if (m === 'cash') {
      parts.push('Payment Method: Cash / EFTPOS on Site');
    } else {
      if (m === 'bank' || m === 'both') {
        const b = [
          pay.accountName ? `Account Name: ${pay.accountName}` : '',
          pay.bsb ? `BSB: ${pay.bsb}` : '',
          pay.accountNumber ? `Account No: ${pay.accountNumber}` : '',
        ].filter(Boolean).join(' | ');
        if (b) parts.push(`Bank Transfer — ${b}`);
      }
      if ((m === 'payid' || m === 'both') && pay.payId) {
        parts.push(`PayID: ${pay.payId}`);
      }
    }
    if (invNo) parts.push(`Reference: ${invNo}`);
    return parts.join('\n');
  }

  function renderPaymentPrintBox(inv) {
    const pay = inv.payment || {};
    const rule = getCountryRule(inv.country || getProfile().country || 'AU');
    const isUS = rule.code === 'US';
    const m = pay.method || (isUS ? 'payid' : 'both');
    const quickPayHtml = inv.payUrl
      ? `<div style="background:#ecfdf5;border:1.5px solid #10b981;border-radius:10px;padding:12px 14px;margin-bottom:12px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
          <div><div style="font-size:11px;text-transform:uppercase;font-weight:800;color:#065f46">Quick Pay Online</div><div style="font-size:12.5px;color:#064e3b">Pay securely by Card, Apple Pay, or Google Pay</div></div>
          <a href="${escapeHtml(inv.payUrl)}" target="_blank" style="background:#16a34a;color:#ffffff;font-weight:800;font-size:13.5px;padding:10px 18px;border-radius:8px;text-decoration:none;display:inline-block">Pay Now ${formatCountryMoney(inv.total, rule.code)}</a>
        </div>`
      : '';
    if (isUS) {
      if (m === 'cash') {
        return `${quickPayHtml}<div class="pay"><strong>Payment Method:</strong> ${escapeHtml(rule.cashLabel)}<br/><small>Reference: <strong>${escapeHtml(inv.invoiceNumber)}</strong></small></div>`;
      }
      if (pay.payId) {
        return `${quickPayHtml}<div class="pay">
          <div style="font-size:11px;text-transform:uppercase;font-weight:800;color:#92400e;margin-bottom:6px">How to Pay</div>
          <div><strong>⚡ ${escapeHtml(rule.instantPayLabel)}</strong><div style="margin-top:4px;line-height:1.5"><strong>${escapeHtml(pay.payId)}</strong></div></div>
          <div style="margin-top:8px;padding-top:6px;border-top:1px solid #fcd34d;font-size:12px">Please use Invoice <strong>${escapeHtml(inv.invoiceNumber)}</strong> as your payment reference.</div>
        </div>`;
      }
      return quickPayHtml;
    }
    if (m === 'cash') {
      return `${quickPayHtml}<div class="pay"><strong>Payment Method:</strong> Cash or EFTPOS / Card on Site<br/><small>Reference: <strong>${escapeHtml(inv.invoiceNumber)}</strong></small></div>`;
    }
    const showBank = (m === 'bank' || m === 'both') && (pay.accountName || pay.bsb || pay.accountNumber);
    const showPayId = (m === 'payid' || m === 'both') && pay.payId;
    if (!showBank && !showPayId && inv.paymentDetails) {
      return `${quickPayHtml}<div class="pay"><strong>Payment Details:</strong> ${escapeHtml(inv.paymentDetails)}<br/><small>Reference: <strong>${escapeHtml(inv.invoiceNumber)}</strong></small></div>`;
    }
    if (!showBank && !showPayId) return quickPayHtml;
    return `${quickPayHtml}<div class="pay">
      <div style="font-size:11px;text-transform:uppercase;font-weight:800;color:#92400e;margin-bottom:6px">How to Pay</div>
      <div style="display:grid;grid-template-columns:${showBank && showPayId ? '1fr 1fr' : '1fr'};gap:12px">
        ${showBank ? `<div><strong>🏦 Bank Transfer (EFT)</strong><div style="margin-top:4px;line-height:1.5">${pay.accountName ? `Account Name: <strong>${escapeHtml(pay.accountName)}</strong><br/>` : ''}${pay.bsb ? `BSB: <strong>${escapeHtml(pay.bsb)}</strong><br/>` : ''}${pay.accountNumber ? `Account No: <strong>${escapeHtml(pay.accountNumber)}</strong>` : ''}</div></div>` : ''}
        ${showPayId ? `<div><strong>⚡ PayID (Instant Transfer)</strong><div style="margin-top:4px;line-height:1.5">PayID: <strong>${escapeHtml(pay.payId)}</strong></div></div>` : ''}
      </div>
      <div style="margin-top:8px;padding-top:6px;border-top:1px solid #fcd34d;font-size:12px">Please use Invoice <strong>${escapeHtml(inv.invoiceNumber)}</strong> as your payment reference.</div>
    </div>`;
  }

  function calcInvoiceTotals(inv) {
    const subtotal = (inv.lineItems || []).reduce((s, li) => s + (Number(li.qty) || 0) * (Number(li.unitPrice) || 0), 0);
    const taxRate = Math.max(0, Number(inv.taxRate ?? 10) || 0);
    const taxAmount = Number(((subtotal * taxRate) / 100).toFixed(2));
    const total = Number((subtotal + taxAmount).toFixed(2));
    inv.subtotal = Number(subtotal.toFixed(2));
    inv.taxAmount = taxAmount;
    inv.total = total;
    return inv;
  }

  function buildInvoicePrintHtml(inv) {
    const p = getProfile();
    const accent = p.accentColor || '#d97706';
    const money = (n) => `$${Number(n || 0).toFixed(2)}`;
    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" /><title>Invoice ${escapeHtml(inv.invoiceNumber)}</title>
<style>
  body{margin:24px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#111827}
  .sheet{max-width:800px;margin:0 auto;background:#fff;border-radius:10px;overflow:hidden;border:1px solid #e2e8f0}
  .head{background:#111827;color:#fff;padding:24px 28px;display:flex;justify-content:space-between;align-items:center;border-bottom:5px solid ${escapeHtml(accent)}}
  .biz-wrap{display:flex;align-items:center;gap:14px}.logo{width:48px;height:48px;object-fit:contain;border-radius:6px;background:rgba(255,255,255,0.08);padding:3px}
  .body{padding:26px 28px}.meta{display:grid;grid-template-columns:1fr 1fr;gap:12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:14px;margin-bottom:20px;font-size:13.5px}
  .meta small{display:block;font-size:10px;text-transform:uppercase;color:#64748b;font-weight:800;margin-bottom:2px}
  table{width:100%;border-collapse:collapse;font-size:13.5px;margin-bottom:16px}
  th{background:#f1f5f9;text-align:left;padding:9px 10px;border:1px solid #e2e8f0;font-size:11px;text-transform:uppercase;color:#475569}
  td{padding:9px 10px;border:1px solid #e2e8f0}
  .num{text-align:right;white-space:nowrap}
  .totals{margin-left:auto;width:280px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px 14px;font-size:13.5px}
  .trow{display:flex;justify-content:space-between;padding:3px 0}.trow.grand{border-top:2px solid #cbd5e1;margin-top:6px;padding-top:8px;font-size:17px;font-weight:900}
  .pay{margin-top:18px;background:#fffbeb;border:1.5px solid #f59e0b;border-radius:8px;padding:12px 14px;font-size:13px}
  .notes{margin-top:14px;font-size:12.5px;color:#475569}
  @media print{body{margin:0;background:#fff}.sheet{border:none;border-radius:0}.head,.pay{-webkit-print-color-adjust:exact;print-color-adjust:exact}}
</style></head><body>
<div class="sheet">
  <div class="head">
    <div class="biz-wrap">
      ${p.logoDataUrl ? `<img class="logo" src="${p.logoDataUrl}" alt="Logo" />` : ''}
      <div><div style="font-size:20px;font-weight:800">${escapeHtml(p.businessName || 'Trade Services')}</div><div style="font-size:12px;color:#cbd5e1;margin-top:2px">${escapeHtml([p.tradeType, p.license, p.phone, p.email].filter(Boolean).join(' • '))}</div></div>
    </div>
    <div style="text-align:right">
      <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.1em;color:#fbbf24;font-weight:800">Tax Invoice</div>
      <div style="font-size:19px;font-weight:800;font-family:monospace">${escapeHtml(inv.invoiceNumber)}</div>
      <div style="font-size:12px;color:#cbd5e1;margin-top:2px">Due: ${escapeHtml(inv.dueDate)}</div>
    </div>
  </div>
  <div class="body">
    <h2 style="margin:0 0 14px;font-size:19px">${escapeHtml(inv.jobTitle || 'Trade Services Invoice')}</h2>
    <div class="meta">
      <div><small>Bill To</small><strong>${escapeHtml(inv.clientName || 'Client')}</strong>${inv.clientEmail ? `<div style="font-size:12.5px;color:#475569">${escapeHtml(inv.clientEmail)}</div>` : ''}</div>
      <div><small>Property / Job Site</small><strong>${escapeHtml(inv.propertyAddress || '—')}</strong></div>
      <div><small>Issue Date</small><strong>${escapeHtml(inv.issueDate)}</strong></div>
      <div><small>Due Date</small><strong>${escapeHtml(inv.dueDate)}</strong></div>
    </div>
    ${inv.workDescription ? `<div style="background:#f8fafc;border-left:4px solid ${escapeHtml(accent)};border-radius:6px;padding:12px 14px;margin-bottom:18px"><div style="font-size:10.5px;text-transform:uppercase;color:#64748b;font-weight:800;margin-bottom:4px">Work Completed</div><div style="font-size:13.5px;line-height:1.55;color:#1e293b;white-space:pre-wrap">${escapeHtml(inv.workDescription)}</div></div>` : ''}
    <table>
      <thead><tr><th>Description</th><th class="num" style="width:70px">Qty</th><th class="num" style="width:110px">Unit Price</th><th class="num" style="width:115px">Line Total</th></tr></thead>
      <tbody>
        ${(inv.lineItems || []).map((li) => `<tr><td>${escapeHtml(li.description)}</td><td class="num">${escapeHtml(li.qty)}</td><td class="num">${money(li.unitPrice)}</td><td class="num"><strong>${money((Number(li.qty) || 0) * (Number(li.unitPrice) || 0))}</strong></td></tr>`).join('')}
      </tbody>
    </table>
    <div class="totals">
      <div class="trow"><span>Subtotal</span><strong>${money(inv.subtotal)}</strong></div>
      <div class="trow"><span>Tax / GST (${inv.taxRate || 0}%)</span><strong>${money(inv.taxAmount)}</strong></div>
      <div class="trow grand"><span>Total Due</span><span>${money(inv.total)}</span></div>
    </div>
    ${renderPaymentPrintBox(inv)}
    ${inv.notes ? `<div class="notes">${escapeHtml(inv.notes)}</div>` : ''}
  </div>
</div>
</body></html>`;
  }

  function renderInvoiceOutput(inv) {
    if (!inv.payment) {
      inv.payment = getInvoicePaymentObj();
    }
    activeInvoice = calcInvoiceTotals(inv);
    const out = $('inv-output');
    if (!out) return;
    const p = getProfile();
    const invRule = getCountryRule(inv.country || p.country || 'AU');
    const isUS = normalizeCountry(p.country || invRule.code || 'AU') === 'US';
    const money = (n) => formatCountryMoney(n, invRule.code);
    const pay = inv.payment;
    const pm = pay.method || 'both';

    out.innerHTML = `
      <div class="output-toolbar no-print" style="margin-bottom:12px">
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap">
          <span class="step-tag">${escapeHtml(inv.invoiceNumber)}</span>
          <strong style="color:#6ee7b7; font-size:15px" id="inv-top-total">${money(inv.total)}</strong>
          <span style="font-size:12px; color:var(--text-muted)">(incl. ${inv.taxRate || 0}% tax)</span>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap">
          <button class="btn btn-success btn-sm" type="button" id="inv-download-pdf">⬇️ Download Invoice PDF</button>
          <button class="btn btn-primary btn-sm" type="button" id="inv-create-paylink" style="background:#f59e0b; color:#11161c">💳 ${inv.payUrl ? 'Pay Link Ready' : 'Create Pay Now Link'}</button>
          <button class="btn btn-success btn-sm" type="button" id="inv-push-xero" style="background:#0ea5e9; color:#06202e${isUS ? '; display:none' : ''}">💚 Push Draft to Xero</button>
          <button class="btn btn-success btn-sm" type="button" id="inv-push-qbo" style="background:#2ca01c; color:#ffffff${isUS ? '' : '; display:none'}">🟢 Push to QuickBooks</button>
          <button class="btn btn-primary btn-sm" type="button" id="inv-send-gmail">📧 Preview &amp; Send Gmail</button>
          <button class="btn btn-purple btn-sm" type="button" id="inv-save-vault">🔐 Save to Vault</button>
          <button class="btn btn-secondary btn-sm" type="button" id="inv-copy-email">📋 Copy Email</button>
          <button class="btn btn-secondary btn-sm" type="button" id="inv-copy-sms">💬 Copy SMS</button>
          <button class="btn btn-ghost btn-sm" type="button" id="inv-to-chaser">💸 Chase</button>
        </div>
      </div>

      <div id="inv-paylink-banner" class="kv-card no-print" style="display:${inv.payUrl ? 'flex' : 'none'}; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; margin-bottom:12px; border-color:rgba(245,158,11,0.5); padding:10px 14px">
        <div style="min-width:0; flex:1; word-break:break-all; font-size:12.5px">
          <strong>💳 Pay Now Link:</strong> <a id="inv-paylink-href" href="${escapeHtml(inv.payUrl || '#')}" target="_blank" style="color:#fde68a; font-weight:700">${escapeHtml(inv.payUrl || '')}</a>
          <span class="receipt-pill ${inv.payStatus === 'paid' ? 'approved' : ''}" id="inv-paylink-status" style="margin-left:8px">${inv.payStatus === 'paid' ? '✅ PAID' : '⏳ Unpaid'}</span>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap">
          <button class="btn btn-secondary btn-sm" type="button" id="inv-copy-paylink">📋 Copy Pay Link</button>
          <a class="btn btn-ghost btn-sm" id="inv-open-paylink" href="${escapeHtml(inv.payUrl || '#')}" target="_blank">↗️ Open</a>
          <button class="btn btn-ghost btn-sm" type="button" id="inv-check-paid">🔄 Check Paid</button>
        </div>
      </div>

      <article class="report-sheet" style="margin-bottom:14px">
        <div class="report-banner" style="border-bottom-color:${escapeHtml(p.accentColor || '#d97706')}">
          <div class="report-biz-wrap">
            ${p.logoDataUrl ? `<img class="report-logo" src="${p.logoDataUrl}" alt="Logo" />` : ''}
            <div>
              <div class="report-biz-name">${escapeHtml(p.businessName || 'Set Business Name in Profile')}</div>
              <div class="report-biz-meta">${escapeHtml([p.tradeType, p.license, p.phone, p.email].filter(Boolean).join(' • '))}</div>
            </div>
          </div>
          <div class="report-doc-tag">
            <div class="doc-type">${escapeHtml(invRule.invoiceDocTitle)}</div>
            <div class="doc-ref">${escapeHtml(inv.invoiceNumber)}</div>
            <div class="doc-status" style="background:#92400e; color:#fef3c7">Due ${escapeHtml(inv.dueDate)}</div>
          </div>
        </div>

        <div class="report-body">
          <input class="inv-input-cell" id="inv-ed-title" value="${escapeHtml(inv.jobTitle)}" style="font-size:17px; font-weight:800; margin-bottom:12px" />
          <div class="meta-grid">
            <div class="meta-item"><label>Bill To</label><input class="inv-input-cell" id="inv-ed-client" value="${escapeHtml(inv.clientName)}" /></div>
            <div class="meta-item"><label>Client Email</label><input class="inv-input-cell" id="inv-ed-email" value="${escapeHtml(inv.clientEmail)}" /></div>
            <div class="meta-item"><label>Property Address</label><input class="inv-input-cell" id="inv-ed-address" value="${escapeHtml(inv.propertyAddress)}" /></div>
            <div class="meta-item"><label>Issue / Due Date</label><div style="display:flex; gap:6px"><input type="date" class="inv-input-cell" id="inv-ed-issue" value="${escapeHtml(inv.issueDate)}" /><input type="date" class="inv-input-cell" id="inv-ed-due" value="${escapeHtml(inv.dueDate)}" /></div></div>
          </div>

          <div style="margin-bottom:14px">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:5px">
              <strong style="font-size:11.5px; text-transform:uppercase; color:#475569">Work Completed (Shown on Invoice)</strong>
              <button class="btn btn-purple btn-sm" type="button" id="inv-ed-ai-polish" style="padding:4px 10px; font-size:11.5px">✨ Make Professional (AI)</button>
            </div>
            <textarea class="inv-input-cell" id="inv-ed-workdesc" rows="3" placeholder="Describe roughly what you did and click ✨ Make Professional (AI) to turn it into polished invoice wording...">${escapeHtml(inv.workDescription || '')}</textarea>
          </div>

          <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:8px">
            <strong style="font-size:12px; text-transform:uppercase; color:#475569">Invoice Line Items</strong>
            <button class="btn btn-secondary btn-sm" type="button" id="inv-add-line" style="background:#111827; color:#fff; border-color:#111827">➕ Add Line</button>
          </div>

          <table class="materials-table">
            <thead>
              <tr>
                <th>Description</th>
                <th style="width:76px">Qty</th>
                <th style="width:110px">Unit ($)</th>
                <th style="width:95px; text-align:right">Total</th>
                <th style="width:36px"></th>
              </tr>
            </thead>
            <tbody id="inv-lines-tbody"></tbody>
          </table>

          <div class="inv-totals-box">
            <div class="inv-totals-row"><span>Subtotal</span><strong id="inv-sub-val">${money(inv.subtotal)}</strong></div>
            <div class="inv-totals-row">
              <span>${escapeHtml(invRule.taxName)} (<input type="number" id="inv-ed-tax" value="${inv.taxRate}" min="0" max="30" step="0.5" style="width:62px; min-height:38px; border:1px solid #cbd5e1; border-radius:6px; padding:4px 6px; font-size:14px; font-weight:700" />%)</span>
              <strong id="inv-tax-val">${money(inv.taxAmount)}</strong>
            </div>
            <div class="inv-totals-row grand"><span>Total Due</span><span id="inv-grand-val">${money(inv.total)}</span></div>
          </div>

          <div id="inv-sheet-paynow-box" style="margin-top:16px"></div>

          <div class="upsell-pdf-box" style="margin-top:12px">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:10px">
              <strong style="font-size:11.5px; text-transform:uppercase; color:#92400e">Payment Details on Invoice</strong>
              <select id="inv-ed-paymethod" class="inv-input-cell" style="width:auto; font-weight:700">
                ${isUS
                  ? `<option value="payid" ${pm !== 'cash' ? 'selected' : ''}>⚡ ${escapeHtml(invRule.instantPayLabel)}</option>
                     <option value="cash" ${pm === 'cash' ? 'selected' : ''}>💵 ${escapeHtml(invRule.cashLabel)}</option>`
                  : `<option value="both" ${pm === 'both' ? 'selected' : ''}>🏦⚡ ${escapeHtml(invRule.payBothLabel)}</option>
                     <option value="bank" ${pm === 'bank' ? 'selected' : ''}>🏦 ${escapeHtml(invRule.payBankLabel)}</option>
                     <option value="payid" ${pm === 'payid' ? 'selected' : ''}>⚡ ${escapeHtml(invRule.instantPayLabel)}</option>
                     <option value="cash" ${pm === 'cash' ? 'selected' : ''}>💵 ${escapeHtml(invRule.cashLabel)}</option>`}
              </select>
            </div>
            <div id="inv-ed-bank-wrap" style="display:${!isUS && (pm === 'bank' || pm === 'both') ? 'grid' : 'none'}; grid-template-columns:repeat(3, minmax(0, 1fr)); gap:8px; margin-bottom:8px">
              <div><small style="display:block; font-size:10px; font-weight:800; color:#78350f">ACCOUNT NAME</small><input class="inv-input-cell" id="inv-ed-acc-name" value="${escapeHtml(pay.accountName || '')}" placeholder="Account Name" /></div>
              <div><small style="display:block; font-size:10px; font-weight:800; color:#78350f">BSB</small><input class="inv-input-cell" id="inv-ed-bsb" value="${escapeHtml(pay.bsb || '')}" placeholder="062-000" /></div>
              <div><small style="display:block; font-size:10px; font-weight:800; color:#78350f">ACCOUNT NUMBER</small><input class="inv-input-cell" id="inv-ed-acc-num" value="${escapeHtml(pay.accountNumber || '')}" placeholder="1234 5678" /></div>
            </div>
            <div id="inv-ed-payid-wrap" style="display:${(isUS ? pm !== 'cash' : (pm === 'payid' || pm === 'both')) ? 'block' : 'none'}">
              <small style="display:block; font-size:10px; font-weight:800; color:#78350f">${escapeHtml(isUS ? 'ZELLE / VENMO / CASH APP' : 'PAYID (PHONE / EMAIL / ABN)')}</small>
              <input class="inv-input-cell" id="inv-ed-payid" value="${escapeHtml(pay.payId || '')}" placeholder="${escapeHtml(invRule.instantPayPlaceholder)}" />
            </div>
            <div id="inv-ed-cash-wrap" style="display:${pm === 'cash' ? 'block' : 'none'}; font-size:13px; color:#78350f; font-weight:700">
              💵 Payable via ${escapeHtml(invRule.cashLabel)}.
            </div>
          </div>

          <div style="margin-top:12px">
            <label style="display:block; font-size:11px; font-weight:800; text-transform:uppercase; color:#64748b; margin-bottom:4px">Invoice Notes</label>
            <input class="inv-input-cell" id="inv-ed-notes" value="${escapeHtml(inv.notes)}" />
          </div>
        </div>
      </article>

      <div class="card">
        <h3 class="card-title" style="margin-bottom:8px">✉️ Ready-to-Send Invoice Email</h3>
        <div style="font-size:12.5px; color:var(--text-muted); margin-bottom:6px"><strong>Subject:</strong> ${escapeHtml(inv.clientEmailDraft?.subject || '')}</div>
        <textarea id="inv-email-draft" class="field-textarea" style="min-height:115px">${escapeHtml(inv.clientEmailDraft?.body || '')}</textarea>
      </div>
    `;

    const syncTotalsUi = () => {
      calcInvoiceTotals(activeInvoice);
      $('inv-sub-val').textContent = money(activeInvoice.subtotal);
      $('inv-tax-val').textContent = money(activeInvoice.taxAmount);
      $('inv-grand-val').textContent = money(activeInvoice.total);
      $('inv-top-total').textContent = money(activeInvoice.total);
    };

    const renderLines = () => {
      const tbody = $('inv-lines-tbody');
      tbody.innerHTML = '';
      activeInvoice.lineItems.forEach((li, idx) => {
        const tr = document.createElement('tr');
        const lineTotal = (Number(li.qty) || 0) * (Number(li.unitPrice) || 0);
        tr.innerHTML = `
          <td><input class="inv-input-cell li-desc" value="${escapeHtml(li.description)}" /></td>
          <td><input class="inv-input-cell li-qty" type="number" step="0.25" min="0" value="${escapeHtml(li.qty)}" /></td>
          <td><input class="inv-input-cell li-price" type="number" step="0.01" min="0" value="${escapeHtml(li.unitPrice)}" /></td>
          <td style="text-align:right; font-weight:700" class="li-total">${money(lineTotal)}</td>
          <td style="text-align:center"><button type="button" class="li-del" style="background:none; border:none; color:#dc2626; font-weight:900; font-size:16px; cursor:pointer" title="Remove line">×</button></td>
        `;
        tr.querySelector('.li-desc').addEventListener('input', (e) => { li.description = e.target.value; });
        const onNum = () => {
          li.qty = Math.max(0, Number(tr.querySelector('.li-qty').value) || 0);
          li.unitPrice = Math.max(0, Number(tr.querySelector('.li-price').value) || 0);
          tr.querySelector('.li-total').textContent = money(li.qty * li.unitPrice);
          syncTotalsUi();
        };
        tr.querySelector('.li-qty').addEventListener('input', onNum);
        tr.querySelector('.li-price').addEventListener('input', onNum);
        tr.querySelector('.li-del').addEventListener('click', () => {
          activeInvoice.lineItems.splice(idx, 1);
          renderLines();
          syncTotalsUi();
        });
        tbody.appendChild(tr);
      });
    };

    renderLines();

    $('inv-add-line').addEventListener('click', () => {
      activeInvoice.lineItems.push({ description: 'Additional Item / Labour', qty: 1, unitPrice: 0 });
      renderLines();
      syncTotalsUi();
    });
    $('inv-ed-title').addEventListener('input', (e) => { activeInvoice.jobTitle = e.target.value; });
    $('inv-ed-workdesc').addEventListener('input', (e) => { activeInvoice.workDescription = e.target.value; });
    $('inv-ed-ai-polish').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const rawDesc = ($('inv-ed-workdesc').value || $('inv-notes')?.value || '').trim();
      if (!rawDesc && !activeInvoice.lineItems.length) {
        showToast('Type a rough description of what you did first.');
        $('inv-ed-workdesc').focus();
        return;
      }
      btn.disabled = true;
      btn.textContent = '✨ Polishing...';
      try {
        const res = await fetch('/api/tools/invoice/polish', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...getAiConfig(),
            description: rawDesc,
            jobTitle: activeInvoice.jobTitle,
            lineItems: activeInvoice.lineItems,
            profile: getProfile(),
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Could not polish description');
        if (data.jobTitle) {
          activeInvoice.jobTitle = data.jobTitle;
          $('inv-ed-title').value = data.jobTitle;
        }
        if (data.workDescription) {
          activeInvoice.workDescription = data.workDescription;
          $('inv-ed-workdesc').value = data.workDescription;
        }
        if (Array.isArray(data.lineItemDescriptions) && data.lineItemDescriptions.length) {
          activeInvoice.lineItems.forEach((li, i) => {
            if (data.lineItemDescriptions[i]) li.description = data.lineItemDescriptions[i];
          });
          renderLines();
        }
        showToast('✨ Rewrote invoice description & line items professionally!');
      } catch (err) {
        showToast(`Error: ${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = '✨ Make Professional (AI)';
      }
    });
    $('inv-ed-client').addEventListener('input', (e) => { activeInvoice.clientName = e.target.value; });
    $('inv-ed-email').addEventListener('input', (e) => { activeInvoice.clientEmail = e.target.value; });
    $('inv-ed-address').addEventListener('input', (e) => { activeInvoice.propertyAddress = e.target.value; });
    attachAddressAutocomplete($('inv-ed-address'), {
      getCountry: () => normalizeCountry(getProfile().country || 'AU'),
    });
    $('inv-ed-issue').addEventListener('change', (e) => { activeInvoice.issueDate = e.target.value; });
    $('inv-ed-due').addEventListener('change', (e) => { activeInvoice.dueDate = e.target.value; });
    $('inv-ed-paymethod').addEventListener('change', (e) => {
      const m = e.target.value;
      activeInvoice.payment.method = isUS && (m === 'both' || m === 'bank') ? 'payid' : m;
      const eff = activeInvoice.payment.method;
      $('inv-ed-bank-wrap').style.display = !isUS && (eff === 'bank' || eff === 'both') ? 'grid' : 'none';
      $('inv-ed-payid-wrap').style.display = (isUS ? eff !== 'cash' : (eff === 'payid' || eff === 'both')) ? 'block' : 'none';
      $('inv-ed-cash-wrap').style.display = eff === 'cash' ? 'block' : 'none';
      activeInvoice.paymentDetails = formatPaymentSummaryText(activeInvoice.payment, activeInvoice.invoiceNumber, invRule.code);
    });
    $('inv-ed-acc-name').addEventListener('input', (e) => { activeInvoice.payment.accountName = e.target.value; activeInvoice.paymentDetails = formatPaymentSummaryText(activeInvoice.payment, activeInvoice.invoiceNumber, invRule.code); });
    $('inv-ed-bsb').addEventListener('input', (e) => { activeInvoice.payment.bsb = e.target.value; activeInvoice.paymentDetails = formatPaymentSummaryText(activeInvoice.payment, activeInvoice.invoiceNumber, invRule.code); });
    $('inv-ed-acc-num').addEventListener('input', (e) => { activeInvoice.payment.accountNumber = e.target.value; activeInvoice.paymentDetails = formatPaymentSummaryText(activeInvoice.payment, activeInvoice.invoiceNumber, invRule.code); });
    $('inv-ed-payid').addEventListener('input', (e) => { activeInvoice.payment.payId = e.target.value; activeInvoice.paymentDetails = formatPaymentSummaryText(activeInvoice.payment, activeInvoice.invoiceNumber, invRule.code); });
    $('inv-ed-notes').addEventListener('input', (e) => { activeInvoice.notes = e.target.value; });
    $('inv-ed-tax').addEventListener('input', (e) => { activeInvoice.taxRate = Math.max(0, Number(e.target.value) || 0); syncTotalsUi(); });

    $('inv-download-pdf').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = '⬇️ Preparing PDF...';
      try {
        calcInvoiceTotals(activeInvoice);
        const res = await fetch('/api/tools/invoice/pdf', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ invoice: activeInvoice, profile: getProfile() }),
        });
        if (!res.ok) throw new Error('Could not generate PDF');
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Invoice-${(activeInvoice.invoiceNumber || 'INV').replace(/[^a-zA-Z0-9-_]/g, '_')}.pdf`;
        a.click();
        URL.revokeObjectURL(url);
        showToast('⬇️ Invoice PDF downloaded!');
      } catch (err) {
        showToast(`Download error: ${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = '⬇️ Download Invoice PDF';
      }
    });

    const renderSheetPayNowBox = () => {
      const box = $('inv-sheet-paynow-box');
      if (!box) return;
      if (activeInvoice.payUrl) {
        const isPaid = activeInvoice.payStatus === 'paid';
        box.innerHTML = `
          <div style="background:#ecfdf5; border:1.5px solid #10b981; border-radius:10px; padding:12px 14px; display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap">
            <div>
              <div style="font-size:11px; text-transform:uppercase; font-weight:800; color:#065f46; letter-spacing:0.04em">💳 Quick Pay Online ${isPaid ? '— ✅ PAID' : ''}</div>
              <div style="font-size:12.5px; color:#064e3b; margin-top:2px">Customer pays instantly by Card, Apple Pay, or Google Pay (clickable button on PDF too).</div>
            </div>
            <a href="${escapeHtml(activeInvoice.payUrl)}" target="_blank" style="background:${isPaid ? '#065f46' : '#16a34a'}; color:#ffffff; font-weight:800; font-size:13.5px; padding:10px 18px; border-radius:8px; text-decoration:none; white-space:nowrap">${isPaid ? '✅ Paid Receipt' : `💳 Pay Now ${money(activeInvoice.total)}`}</a>
          </div>`;
      } else {
        box.innerHTML = `
          <div class="no-print" style="background:#f8fafc; border:1.5px dashed #cbd5e1; border-radius:10px; padding:10px 14px; display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap">
            <span style="font-size:12.5px; color:#334155; font-weight:600">💳 Want a clickable <strong>Pay Now (Card / Apple Pay)</strong> button directly on this invoice &amp; PDF?</span>
            <button type="button" id="inv-sheet-add-paynow" style="background:#16a34a; color:#ffffff; border:none; border-radius:8px; padding:8px 14px; font-weight:800; font-size:12.5px; cursor:pointer; white-space:nowrap">💳 Add Quick Pay Button</button>
          </div>`;
        $('inv-sheet-add-paynow')?.addEventListener('click', (e) => attachPayLinkToInvoice(e.currentTarget, false));
      }
    };

    const attachPayLinkToInvoice = async (btn = null, silent = false) => {
      if (btn) {
        btn.disabled = true;
        btn.textContent = '⏳ Creating Link...';
      }
      try {
        calcInvoiceTotals(activeInvoice);
        const res = await fetch('/api/pay-links/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ invoice: activeInvoice, profile: getProfile() }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          if (data.code === 'PAYOUTS_NOT_CONNECTED') {
            if (!silent) {
              showToast('Connect Card & Apple Pay in Business Profile first (takes 2 min)');
              switchTab('settings');
            }
            return;
          }
          throw new Error(data.error || 'Could not create Pay Now link.');
        }
        activeInvoice.payId = data.payId;
        activeInvoice.payUrl = data.payUrl;
        activeInvoice.payStatus = data.status || 'unpaid';
        const payLine = `Pay online in 1 tap (Card / Apple Pay): ${data.payUrl}`;
        activeInvoice.clientEmailDraft = activeInvoice.clientEmailDraft || { subject: `Invoice ${activeInvoice.invoiceNumber}`, body: '' };
        if (!String(activeInvoice.clientEmailDraft.body || '').includes(data.payUrl)) {
          activeInvoice.clientEmailDraft.body = `${String(activeInvoice.clientEmailDraft.body || '').trim()}\n\n${payLine}`.trim();
          if ($('inv-email-draft')) $('inv-email-draft').value = activeInvoice.clientEmailDraft.body;
        }
        if (!String(activeInvoice.clientSmsDraft || '').includes(data.payUrl)) {
          activeInvoice.clientSmsDraft = `${String(activeInvoice.clientSmsDraft || '').trim()}\n${payLine}`.trim();
        }
        if ($('inv-paylink-banner')) $('inv-paylink-banner').style.display = 'flex';
        if ($('inv-paylink-href')) { $('inv-paylink-href').href = data.payUrl; $('inv-paylink-href').textContent = data.payUrl; }
        if ($('inv-open-paylink')) $('inv-open-paylink').href = data.payUrl;
        if ($('inv-paylink-status')) {
          $('inv-paylink-status').className = 'receipt-pill';
          $('inv-paylink-status').textContent = '⏳ Unpaid';
        }
        if ($('inv-create-paylink')) $('inv-create-paylink').textContent = '💳 Pay Link Ready';
        renderSheetPayNowBox();
        if (!silent) {
          await navigator.clipboard.writeText(data.payUrl).catch(() => {});
          showToast('💳 Quick Pay button added to invoice, PDF, email & SMS (link copied)!');
        }
      } catch (err) {
        if (!silent) showToast(err.message);
        if (btn) btn.textContent = activeInvoice.payUrl ? '💳 Pay Link Ready' : '💳 Create Pay Now Link';
      } finally {
        if (btn) btn.disabled = false;
      }
    };

    renderSheetPayNowBox();
    if (window.__payoutsConnected && !activeInvoice.payUrl && !activeInvoice._autoPayTried && Number(activeInvoice.total) >= 1) {
      activeInvoice._autoPayTried = true;
      attachPayLinkToInvoice(null, true);
    }

    $('inv-create-paylink')?.addEventListener('click', (e) => attachPayLinkToInvoice(e.currentTarget, false));

    $('inv-copy-paylink')?.addEventListener('click', async () => {
      if (!activeInvoice?.payUrl) return;
      await navigator.clipboard.writeText(activeInvoice.payUrl);
      showToast('💳 Pay Now link copied!');
    });

    $('inv-check-paid')?.addEventListener('click', async () => {
      if (!activeInvoice?.payId) return;
      try {
        const res = await fetch(`/api/pay-links/${encodeURIComponent(activeInvoice.payId)}/status`);
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Could not check payment status.');
        activeInvoice.payStatus = data.status;
        const pill = $('inv-paylink-status');
        if (data.status === 'paid') {
          if (pill) { pill.className = 'receipt-pill approved'; pill.textContent = '✅ PAID'; }
          renderSheetPayNowBox();
          showToast(`✅ Invoice ${activeInvoice.invoiceNumber} is PAID!`);
        } else {
          if (pill) { pill.className = 'receipt-pill'; pill.textContent = '⏳ Unpaid'; }
          renderSheetPayNowBox();
          showToast('Still awaiting customer payment.');
        }
      } catch (err) {
        showToast(err.message);
      }
    });

    $('inv-push-xero').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = '⏳ Pushing to Xero...';
      try {
        calcInvoiceTotals(activeInvoice);
        const res = await fetch('/api/xero/invoice', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ invoice: activeInvoice }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Could not push to Xero');
        showToast(`💚 Pushed ${data.invoiceNumber || activeInvoice.invoiceNumber} to Xero as Draft Invoice!`);
      } catch (err) {
        showToast(err.message);
        if (err.message.toLowerCase().includes('not connected')) switchTab('settings');
      } finally {
        btn.disabled = false;
        btn.textContent = '💚 Push to Xero';
      }
    });

    $('inv-push-qbo')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = '⏳ Pushing to QuickBooks...';
      try {
        calcInvoiceTotals(activeInvoice);
        const res = await fetch('/api/qbo/invoice', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ invoice: activeInvoice }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Could not push to QuickBooks');
        showToast(`🟢 Pushed ${data.invoiceNumber || activeInvoice.invoiceNumber} to QuickBooks Online (unsent for review)!`);
      } catch (err) {
        showToast(err.message);
        if (err.message.toLowerCase().includes('not connected')) switchTab('settings');
      } finally {
        btn.disabled = false;
        btn.textContent = '🟢 Push to QuickBooks';
      }
    });

    $('inv-send-gmail').addEventListener('click', async (e) => {
      calcInvoiceTotals(activeInvoice);
      let to = (activeInvoice.clientEmail || '').trim();
      if (!to) {
        to = prompt('Enter client email address to send this Invoice + PDF via Gmail:', '') || '';
      }
      if (!to.trim()) return;
      activeInvoice.clientEmail = to.trim();
      if ($('inv-ed-email')) $('inv-ed-email').value = to.trim();
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = '📧 Sending...';
      try {
        const subj = activeInvoice.clientEmailDraft?.subject || `Invoice ${activeInvoice.invoiceNumber} — ${activeInvoice.jobTitle}`;
        const bodyTxt = $('inv-email-draft')?.value || activeInvoice.clientEmailDraft?.body || '';
        const res = await fetch('/api/gmail/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            to: to.trim(),
            subject: subj,
            text: bodyTxt,
            invoice: activeInvoice,
            profile: getProfile(),
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Gmail send failed');
        showToast(data.via === 'resend' ? '📧 Sent Invoice PDF via SnapTrades!' : `📧 Sent Invoice PDF via Gmail (${data.from || ''})!`);
      } catch (err) {
        showToast(err.message);
        if (err.message.toLowerCase().includes('not connected')) switchTab('settings');
      } finally {
        btn.disabled = false;
        btn.textContent = '📧 Send Gmail + PDF';
      }
    });

    $('inv-save-vault').addEventListener('click', async () => {
      const picked = await chooseVaultFolder?.({ title: '🔐 Save Invoice to Folder' });
      if (!picked) return;
      const id = `inv-${(activeInvoice.invoiceNumber || Date.now().toString(36)).toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`;
      const res = await fetch('/api/vault/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id,
          kind: 'invoice',
          folderId: picked.folderId,
          title: `${activeInvoice.invoiceNumber} — ${activeInvoice.jobTitle}`,
          ref: activeInvoice.invoiceNumber,
          clientName: activeInvoice.clientName,
          address: activeInvoice.propertyAddress,
          amount: money(activeInvoice.total),
          status: `Invoice (${money(activeInvoice.total)})`,
          paperworkImages: toolFiles.invoice,
          summary: `${activeInvoice.lineItems.length} line item(s) • Due ${activeInvoice.dueDate}`,
          report: activeInvoice,
        }),
      });
      if (res.ok) {
        refreshVault?.();
        showToast(`🔐 Invoice saved into "${picked.folderName}"!`);
      }
    });

    $('inv-copy-email').addEventListener('click', async () => {
      const subj = activeInvoice.clientEmailDraft?.subject || `Invoice ${activeInvoice.invoiceNumber}`;
      const bodyTxt = $('inv-email-draft').value;
      await navigator.clipboard.writeText(`Subject: ${subj}\n\n${bodyTxt}`);
      showToast('Invoice email copied!');
    });

    $('inv-copy-sms').addEventListener('click', async () => {
      const sms = activeInvoice.clientSmsDraft || `Hi ${activeInvoice.clientName || 'there'}, Invoice ${activeInvoice.invoiceNumber} for ${money(activeInvoice.total)} is due ${activeInvoice.dueDate}.`;
      await navigator.clipboard.writeText(sms);
      showToast('Invoice SMS copied!');
    });

    $('inv-to-chaser').addEventListener('click', () => {
      $('ch-client').value = activeInvoice.clientName || '';
      $('ch-inv').value = activeInvoice.invoiceNumber || '';
      $('ch-amount').value = money(activeInvoice.total);
      $('ch-job').value = activeInvoice.jobTitle || '';
      switchTab('chaser');
      showToast('Loaded invoice into Overdue Chaser!');
    });
  }

  $('btn-inv-polish-notes')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const raw = ($('inv-notes')?.value || '').trim();
    if (!raw) {
      showToast('Type a rough description of what you did first.');
      $('inv-notes')?.focus();
      return;
    }
    btn.disabled = true;
    btn.textContent = '✨ Polishing...';
    try {
      const res = await fetch('/api/tools/invoice/polish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...getAiConfig(), description: raw, profile: getProfile() }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Polish failed');
      $('inv-notes').value = data.workDescription || raw;
      if (activeInvoice) {
        activeInvoice.workDescription = data.workDescription || raw;
        if ($('inv-ed-workdesc')) $('inv-ed-workdesc').value = activeInvoice.workDescription;
        if (data.jobTitle && $('inv-ed-title')) {
          activeInvoice.jobTitle = data.jobTitle;
          $('inv-ed-title').value = data.jobTitle;
        }
      }
      showToast('✨ Polished your job description professionally!');
    } catch (err) {
      showToast(`Error: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '✨ Polish with AI';
    }
  });

  $('btn-run-invoice')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const notes = $('inv-notes').value.trim();
    if (!notes && !toolFiles.invoice.length) {
      showToast('Drop a receipt/job card or enter rough job notes first (or click Blank).');
      return;
    }
    btn.disabled = true;
    btn.textContent = '⏳ Building Invoice...';
    try {
      const res = await fetch('/api/tools/invoice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...getAiConfig(),
          notes,
          images: toolFiles.invoice,
          profile: getProfile(),
          clientName: $('inv-client').value.trim(),
          clientEmail: $('inv-email').value.trim(),
          propertyAddress: $('inv-address').value.trim(),
          invoiceNumber: $('inv-number').value.trim(),
          issueDate: $('inv-date').value || new Date().toISOString().slice(0, 10),
          dueDays: Number($('inv-due-days').value || 7),
          taxRate: Number($('inv-tax-rate').value ?? 10),
          payment: getInvoicePaymentObj(),
          paymentDetails: formatPaymentSummaryText(getInvoicePaymentObj(), $('inv-number').value.trim()),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Invoice creation failed');
      data.invoice.payment = getInvoicePaymentObj();
      renderInvoiceOutput(data.invoice);
      showToast('🧾 Branded Invoice ready — edit any line or download PDF!');
    } catch (err) {
      showToast(`Invoice error: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '⚡ Build Invoice with AI';
    }
  });

  $('btn-blank-invoice')?.addEventListener('click', () => {
    const p = getProfile();
    const issue = $('inv-date').value || new Date().toISOString().slice(0, 10);
    const dueDays = Number($('inv-due-days').value || 7);
    const dueDt = new Date(issue + 'T00:00:00');
    dueDt.setDate(dueDt.getDate() + dueDays);
    const invNo = $('inv-number').value.trim() || `INV-${Date.now().toString().slice(-5)}`;
    renderInvoiceOutput({
      invoiceNumber: invNo,
      jobTitle: $('inv-notes').value.trim().slice(0, 70) || 'Trade Services Completed',
      workDescription: $('inv-notes').value.trim(),
      clientName: $('inv-client').value.trim(),
      clientEmail: $('inv-email').value.trim(),
      propertyAddress: $('inv-address').value.trim(),
      issueDate: issue,
      dueDate: dueDt.toISOString().slice(0, 10),
      taxRate: Number($('inv-tax-rate').value ?? 10),
      lineItems: [
        { description: 'Service Callout & Attendance', qty: 1, unitPrice: Number(p.calloutFee ?? 95) },
        { description: 'Trade Labour', qty: 1, unitPrice: Number(p.hourlyRate ?? 125) },
      ],
      payment: getInvoicePaymentObj(),
      paymentDetails: formatPaymentSummaryText(getInvoicePaymentObj(), invNo),
      notes: `Please use ${invNo} as your payment reference. Thank you for your business!`,
      clientEmailDraft: {
        subject: `Invoice ${invNo} — ${p.businessName || 'Trade Services'}`,
        body: `Hi ${$('inv-client').value.trim() || 'there'},\n\nPlease find attached Invoice ${invNo} for completed trade works.\n\n${formatPaymentSummaryText(getInvoicePaymentObj(), invNo)}\n\nThank you for your business,\n${p.businessName || ''}`,
      },
      clientSmsDraft: `Hi ${$('inv-client').value.trim() || 'there'}, Invoice ${invNo} from ${p.businessName || 'our team'} is ready.`,
    });
    showToast('Blank invoice ready — edit lines directly!');
  });

  $('btn-inv-from-job')?.addEventListener('click', () => {
    const job = getCurrentJob?.();
    if (!job?.report) {
      showToast('Open or generate a Job Report first, then click Fill From Job Report.');
      return;
    }
    const r = job.report;
    const pa = r.profitAudit || {};
    const p = getProfile();
    const issue = new Date().toISOString().slice(0, 10);
    const dueDt = new Date();
    dueDt.setDate(dueDt.getDate() + (Number($('inv-due-days').value) || 7));
    const invNo = `INV-${(r.workOrderRef || Date.now().toString().slice(-5)).replace(/[^a-zA-Z0-9-]/g, '')}`;

    const lines = [];
    if (Number(pa.calloutFee) > 0) lines.push({ description: 'Service Callout & Attendance', qty: 1, unitPrice: Number(pa.calloutFee) });
    if (Number(pa.laborHours) > 0 && Number(pa.hourlyRate) > 0) {
      lines.push({ description: `Trade Labour (${pa.laborHours} hrs)`, qty: Number(pa.laborHours), unitPrice: Number(pa.hourlyRate) });
    }
    (r.materialsUsed || []).forEach((m) => {
      const numSell = Number(String(m.sellPrice || m.cost || '0').replace(/[^0-9.]/g, '')) || 0;
      const qtyNum = Number(String(m.qty || '1').replace(/[^0-9.]/g, '')) || 1;
      lines.push({
        description: m.item || 'Material / Part',
        qty: qtyNum,
        unitPrice: qtyNum > 0 ? Number((numSell / qtyNum).toFixed(2)) : numSell,
      });
    });

    $('inv-client').value = r.clientName || '';
    $('inv-email').value = r.clientEmail?.to || '';
    $('inv-address').value = r.propertyAddress || '';
    $('inv-number').value = invNo;

    renderInvoiceOutput({
      invoiceNumber: invNo,
      jobTitle: r.jobTitle || 'Completed Trade Work',
      workDescription: r.executiveSummary || (r.workCompleted || []).join('. '),
      clientName: r.clientName || '',
      clientEmail: r.clientEmail?.to || '',
      propertyAddress: r.propertyAddress || '',
      issueDate: issue,
      dueDate: dueDt.toISOString().slice(0, 10),
      taxRate: Number($('inv-tax-rate').value ?? 10),
      lineItems: lines.length ? lines : [{ description: r.jobTitle || 'Trade Services', qty: 1, unitPrice: Number(pa.subtotalExGst || 0) }],
      payment: getInvoicePaymentObj(),
      paymentDetails: formatPaymentSummaryText(getInvoicePaymentObj(), invNo),
      notes: `Work Order Ref: ${r.workOrderRef || '—'}. Please use ${invNo} as your payment reference.`,
      clientEmailDraft: {
        subject: `Invoice ${invNo} — ${r.jobTitle || 'Completed Work'}`,
        body: `Hi ${r.clientName || 'there'},\n\nPlease find attached Invoice ${invNo} for the completed work at ${r.propertyAddress || 'your property'}.\n\n${formatPaymentSummaryText(getInvoicePaymentObj(), invNo)}\n\nThanks,\n${p.businessName || ''}`,
      },
      clientSmsDraft: `Hi ${r.clientName || 'there'}, Invoice ${invNo} for ${r.propertyAddress || 'your job'} is ready. Thanks — ${p.businessName || ''}`,
    });
    showToast(`🧾 Filled invoice from Job Report ${r.workOrderRef || ''}!`);
  });

  // =========================================================================
  // 6. OVERDUE INVOICE CHASER (POLITE -> FIRM -> FINAL)
  // =========================================================================
  $('btn-run-chase')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const clientName = $('ch-client').value.trim();
    const amount = $('ch-amount').value.trim();
    if (!clientName || !amount) { showToast('Enter client name and overdue amount first.'); return; }
    btn.disabled = true;
    btn.textContent = '⏳ Writing 3-Stage Follow-Up Pack...';
    try {
      const res = await fetch('/api/tools/chase', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...getAiConfig(),
          clientName,
          invoiceRef: $('ch-inv').value.trim(),
          amount,
          daysOverdue: $('ch-days').value.trim() || '14',
          jobDesc: $('ch-job').value.trim(),
          profile: getProfile(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Chaser failed');
      const stages = data.chase?.stages || [];
      const out = $('ch-output');
      out.innerHTML = stages.map((s, idx) => `
        <div class="card" style="margin-bottom:12px">
          <div class="card-header">
            <div>
              <h2 class="card-title">${escapeHtml(s.stage)}</h2>
              <p class="card-desc">Best timing: ${escapeHtml(s.whenToSend)}</p>
            </div>
            <div style="display:flex; gap:8px">
              <button class="btn btn-primary btn-sm ch-copy-sms" data-idx="${idx}" type="button">💬 Copy SMS</button>
              <button class="btn btn-secondary btn-sm ch-copy-email" data-idx="${idx}" type="button">✉️ Copy Email</button>
            </div>
          </div>
          <div class="kv-card" style="margin-bottom:10px">
            <small>SMS Text Message</small>
            <div style="font-size:13px; margin-top:4px; white-space:pre-wrap">${escapeHtml(s.sms)}</div>
          </div>
          <div class="kv-card">
            <small>Email — Subject: ${escapeHtml(s.emailSubject)}</small>
            <div style="font-size:13px; margin-top:4px; white-space:pre-wrap">${escapeHtml(s.emailBody)}</div>
          </div>
        </div>
      `).join('');

      out.querySelectorAll('.ch-copy-sms').forEach((b) => {
        b.addEventListener('click', async () => {
          await navigator.clipboard.writeText(stages[Number(b.dataset.idx)].sms || '');
          showToast('SMS copied!');
        });
      });
      out.querySelectorAll('.ch-copy-email').forEach((b) => {
        b.addEventListener('click', async () => {
          const st = stages[Number(b.dataset.idx)];
          await navigator.clipboard.writeText(`Subject: ${st.emailSubject}\n\n${st.emailBody}`);
          showToast('Email copied!');
        });
      });
      showToast('💸 3-Stage Invoice Chaser Pack ready!');
    } catch (err) {
      showToast(`Chaser error: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '⚡ Generate 3-Stage Polite → Firm → Final Pack';
    }
  });

  // =========================================================================
  // 8. SUPER-ADVANCED PARTS & TRADE SUPPLIERS HUB (REECE, BUNNINGS, TRADELINK...)
  // =========================================================================
  wireFileZone('sup-dropzone', 'sup-file-input', 'sup-file-btn', 'supply', 'sup-thumbs');

  function renderQuickSupplierChips() {
    const box = $('sup-quick-chips');
    if (!box) return;
    const q = ($('sup-quick-q')?.value || '').trim();
    const suppliers = getSuppliersForTrade(activeSupplyTrade(), customSuppliers, getProfile().country || 'AU');
    box.innerHTML = suppliers
      .map((sup, i) => {
        const url = buildSupplierUrl(sup, q);
        const catTag = supplyTradeFilter === 'All Trades' && sup.category ? ` <span style="opacity:0.65; font-weight:500">(${escapeHtml(sup.category)})</span>` : '';
        return `<a class="sup-buy-chip ${i < 2 ? 'primary' : ''}" href="${escapeHtml(url)}" target="_blank" rel="noopener">${sup.isCustom ? '⭐ ' : ''}${escapeHtml(sup.name)}${catTag} ↗</a>`;
      })
      .join('');
  }

  async function refreshCustomSuppliers() {
    try {
      const res = await fetch('/api/suppliers/custom');
      const data = await res.json();
      if (res.ok && data.ok) {
        customSuppliers = data.suppliers || [];
        renderQuickSupplierChips();
        const list = $('custom-sup-list');
        if (list) {
          list.innerHTML = customSuppliers.length
            ? customSuppliers
                .map(
                  (s) => `<div style="display:flex; align-items:center; justify-content:space-between; gap:8px; background:var(--surface-2); border:1px solid var(--border); border-radius:8px; padding:7px 10px; font-size:12px">
                    <div style="min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap"><strong>⭐ ${escapeHtml(s.name)}</strong> <span style="color:var(--text-muted)">${escapeHtml(s.urlTemplate)}</span></div>
                    <button class="btn btn-danger btn-sm del-custom-sup" type="button" data-id="${escapeHtml(s.id)}" style="padding:3px 8px">×</button>
                  </div>`
                )
                .join('')
            : `<div style="font-size:12px; color:var(--text-muted)">No custom local suppliers added yet.</div>`;
          list.querySelectorAll('.del-custom-sup').forEach((b) => {
            b.addEventListener('click', async () => {
              const r = await fetch(`/api/suppliers/custom/${encodeURIComponent(b.dataset.id)}`, { method: 'DELETE' });
              if (r.ok) {
                await refreshCustomSuppliers();
                showToast('Removed custom supplier');
              }
            });
          });
        }
      }
    } catch { /* ignore */ }
  }

  $('sup-trade-filter')?.addEventListener('change', (e) => {
    supplyTradeFilter = e.target.value;
    renderQuickSupplierChips();
  });
  $('sup-quick-q')?.addEventListener('input', renderQuickSupplierChips);
  $('sup-quick-q')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('btn-sup-compare')?.click();
  });

  $('btn-sup-compare')?.addEventListener('click', () => {
    const q = ($('sup-quick-q')?.value || '').trim();
    if (!q) {
      showToast('Type a part or tool name first (e.g. 20mm tempering valve, 15A RCBO, 90x45 pine)');
      $('sup-quick-q')?.focus();
      return;
    }
    const tradeForTop3 = supplyTradeFilter === 'All Trades' ? getProfile().tradeType : supplyTradeFilter;
    const top3 = getSuppliersForTrade(tradeForTop3, customSuppliers, getProfile().country || 'AU').slice(0, 3);
    top3.forEach((sup) => window.open(buildSupplierUrl(sup, q), '_blank', 'noopener'));
    showToast(`🚀 Opened ${top3.map((s) => s.name).join(', ')} for "${q}"!`);
  });

  $('btn-add-custom-sup')?.addEventListener('click', async () => {
    const name = ($('custom-sup-name')?.value || '').trim();
    const urlTemplate = ($('custom-sup-url')?.value || '').trim();
    if (!name || !urlTemplate) {
      showToast('Enter supplier name and search URL first.');
      return;
    }
    const res = await fetch('/api/suppliers/custom', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, urlTemplate, trade: getProfile().tradeType }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      showToast(data.error || 'Could not add supplier');
      return;
    }
    $('custom-sup-name').value = '';
    $('custom-sup-url').value = '';
    await refreshCustomSuppliers();
    showToast(`⭐ Added "${name}" to your trade suppliers!`);
  });

  function renderSupplyFinderOutput(r) {
    const out = $('sup-output');
    if (!out) return;
    const parts = r.parts || [];
    const consumables = r.pairedConsumables || [];

    out.innerHTML = `
      <div class="card" style="margin-bottom:14px">
        <div class="card-header">
          <div>
            <h2 class="card-title">🛒 ${escapeHtml(r.summaryTitle || 'Identified Parts & Buy Links')}</h2>
            <p class="card-desc">${escapeHtml(r.identificationNotes || '')}</p>
          </div>
          <div style="display:flex; gap:6px; flex-wrap:wrap">
            <button class="btn btn-primary btn-sm" type="button" id="sup-copy-order">📋 Copy Trade Desk Order</button>
            <button class="btn btn-purple btn-sm" type="button" id="sup-save-vault">🔐 Save to Vault</button>
            <button class="btn btn-secondary btn-sm" type="button" id="sup-to-invoice">🧾 Send to Invoice</button>
          </div>
        </div>

        <div class="pane-stack">
          ${parts
            .map(
              (pt, idx) => `
            <div class="kv-card" style="padding:12px 14px">
              <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:10px; flex-wrap:wrap">
                <div>
                  <div style="display:flex; align-items:center; gap:7px; flex-wrap:wrap">
                    <strong style="font-size:14.5px">${escapeHtml(pt.name)}</strong>
                    <span class="step-tag">Qty: ${escapeHtml(pt.qty || '1')}</span>
                    ${pt.estTradePrice ? `<span style="color:#6ee7b7; font-size:12px; font-weight:700">Est. ${escapeHtml(pt.estTradePrice)}</span>` : ''}
                  </div>
                  ${pt.specs ? `<div style="font-size:12px; color:#cbd5e1; margin-top:3px">📐 Spec: ${escapeHtml(pt.specs)}</div>` : ''}
                  ${pt.alternative ? `<div style="font-size:11.5px; color:var(--text-muted); margin-top:2px">🔁 Backup if out of stock: ${escapeHtml(pt.alternative)}</div>` : ''}
                </div>
                <button class="btn btn-ghost btn-sm sup-open-top3" type="button" data-q="${escapeHtml(pt.searchQuery || pt.name)}">🚀 Compare Top 3</button>
              </div>
              <div class="supplier-chip-bar" style="margin-top:9px">
                ${buyChips(pt.searchQuery || pt.name, pt.bestSupplier || '', 6, supplyTradeFilter === 'All Trades' ? 'All Trades' : supplyTradeFilter)}
              </div>
            </div>`
            )
            .join('')}
        </div>
      </div>

      ${
        consumables.length
          ? `<div class="card" style="margin-bottom:14px">
              <h3 class="card-title" style="margin-bottom:8px">🧰 Paired Consumables &amp; Fittings (Grab on the Same Run)</h3>
              <div class="kv-grid">
                ${consumables
                  .map(
                    (c) => `<div class="kv-card">
                      <small>Qty: ${escapeHtml(c.qty || '1')}</small>
                      <strong>${escapeHtml(c.name)}</strong>
                      <div style="font-size:11.5px; color:var(--text-muted); margin-top:2px">${escapeHtml(c.whyNeeded || '')}</div>
                      <div class="supplier-chip-bar" style="margin-top:7px">${buyChips(c.searchQuery || c.name, '', 3)}</div>
                    </div>`
                  )
                  .join('')}
              </div>
            </div>`
          : ''
      }

      <div class="card">
        <h3 class="card-title" style="margin-bottom:8px">📨 Trade Desk Click &amp; Collect Order</h3>
        <textarea id="sup-order-text" class="field-textarea" style="min-height:110px">${escapeHtml(r.tradeDeskOrderText || '')}</textarea>
      </div>
    `;

    out.querySelectorAll('.sup-open-top3').forEach((b) => {
      b.addEventListener('click', () => {
        const q = b.dataset.q || '';
        const top3 = getSuppliersForTrade(getProfile().tradeType, customSuppliers, getProfile().country || 'AU').slice(0, 3);
        top3.forEach((sup) => window.open(buildSupplierUrl(sup, q), '_blank', 'noopener'));
      });
    });

    $('sup-copy-order')?.addEventListener('click', async () => {
      await navigator.clipboard.writeText($('sup-order-text').value);
      showToast('Trade desk order copied!');
    });

    $('sup-save-vault')?.addEventListener('click', async () => {
      const picked = await chooseVaultFolder?.({ title: '🔐 Save Parts List to Folder' });
      if (!picked) return;
      const links = parts.slice(0, 6).map((pt) => {
        const topSup = getSuppliersForTrade(getProfile().tradeType, customSuppliers, getProfile().country || 'AU')[0];
    return {
          label: `${pt.name} (${topSup?.name || 'Supplier'})`,
          url: buildSupplierUrl(topSup, pt.searchQuery || pt.name),
        };
      });
      const res = await fetch('/api/vault/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: `parts-${Date.now().toString(36)}`,
          kind: 'saved_parts_list',
          folderId: picked.folderId,
          title: r.summaryTitle || 'Trade Parts List',
          ref: 'PARTS',
          status: `${parts.length} Part${parts.length === 1 ? '' : 's'} Sourced`,
          sentLinks: links,
          sitePhotos: toolFiles.supply,
          summary: $('sup-order-text').value,
        }),
      });
      if (res.ok) {
        refreshVault?.();
        showToast(`🔐 Parts list saved into "${picked.folderName}"!`);
      }
    });

    $('sup-to-invoice')?.addEventListener('click', () => {
      const p = getProfile();
      const markup = 1 + Number(p.materialMarkupPct ?? 35) / 100;
      const lines = parts.map((pt) => {
        const m = String(pt.estTradePrice || '').match(/\d+(?:\.\d+)?/);
        const baseCost = m ? Number(m[0]) : 0;
    return {
          description: `${pt.name}${pt.specs ? ` (${pt.specs})` : ''}`,
          qty: Number(String(pt.qty || '1').replace(/[^0-9.]/g, '')) || 1,
          unitPrice: Number((baseCost * markup).toFixed(2)),
        };
      });
      const issue = new Date().toISOString().slice(0, 10);
      const dueDt = new Date();
      dueDt.setDate(dueDt.getDate() + 7);
      const invNo = `INV-${Date.now().toString().slice(-5)}`;
      renderInvoiceOutput({
        invoiceNumber: invNo,
        jobTitle: r.summaryTitle || 'Supplied Parts & Materials',
        workDescription: r.identificationNotes || '',
        clientName: '',
        clientEmail: '',
        propertyAddress: '',
        issueDate: issue,
        dueDate: dueDt.toISOString().slice(0, 10),
        taxRate: 10,
        lineItems: lines,
        payment: getInvoicePaymentObj(),
        paymentDetails: formatPaymentSummaryText(getInvoicePaymentObj(), invNo),
        notes: `Materials supplied with standard trade markup. Reference: ${invNo}.`,
      });
      switchTab('invoices');
      showToast('🧾 Loaded sourced parts into Invoice Creator!');
    });
  }

  $('btn-run-supply-finder')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const query = ($('sup-query')?.value || '').trim();
    if (!query && !toolFiles.supply.length) {
      showToast('Drop a photo of a part or type what materials you need first.');
      return;
    }
    btn.disabled = true;
    btn.textContent = '⏳ Identifying Parts & Matching Suppliers...';
    try {
      const res = await fetch('/api/tools/supply-finder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...getAiConfig(),
          query,
          images: toolFiles.supply,
          tradeType: supplyTradeFilter === 'All Trades' ? 'All Trades (Auto-Detect Trade from Request)' : supplyTradeFilter,
          profile: getProfile(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Parts lookup failed');
      renderSupplyFinderOutput(data.result);
      showToast('🛒 Parts identified with live wholesaler buy links!');
    } catch (err) {
      showToast(`Parts Finder error: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '⚡ Identify Parts & Get Live Buy Links';
    }
  });

  renderQuickSupplierChips();
  refreshCustomSuppliers();

  // =========================================================================
  // 9. UNIVERSAL MESSY PAPERWORK CLEANER (ANY PHOTO -> PERFECT CLEAN DOC)
  // =========================================================================
  wireFileZone('clean-dropzone', 'clean-file-input', 'clean-file-btn', 'cleaner', 'clean-thumbs');
  let activeCleanDoc = null;

  function renderCleanDocOutput(doc) {
    activeCleanDoc = doc;
    const out = $('clean-output');
    if (!out) return;
    const p = getProfile();
    const fields = doc.keyFields || [];
    const sections = doc.sections || [];
    const items = doc.lineItems || [];
    const actions = doc.actionItems || [];
    const unclear = doc.unclearToVerify || [];

    out.innerHTML = `
      <div class="output-toolbar no-print" style="margin-bottom:12px">
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap">
          <span class="step-tag">✨ ${escapeHtml(doc.documentType || 'Cleaned Document')}</span>
          ${doc.totalAmount ? `<strong style="color:#6ee7b7; font-size:14.5px">${escapeHtml(doc.totalAmount)}</strong>` : ''}
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap">
          <button class="btn btn-success btn-sm" type="button" id="cl-dl-pdf">⬇️ Download Clean PDF</button>
          <button class="btn btn-purple btn-sm" type="button" id="cl-save-vault">🔐 Save to Vault</button>
          <button class="btn btn-primary btn-sm" type="button" id="cl-copy-text">📋 Copy Text</button>
        </div>
      </div>

      <div class="copilot-bar no-print" style="margin-bottom:12px">
        <div class="copilot-input-row">
          <input type="text" id="cl-refine-input" class="field-input" placeholder='Refine cleaned doc (e.g. "Make it shorter", "Format as a client quote", "Add 10% GST")...' />
          <button class="btn btn-primary btn-sm" type="button" id="cl-refine-btn">✨ Polish</button>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:8px">
          <button class="btn btn-secondary btn-sm" type="button" id="cl-to-invoice">🧾 Turn Into Invoice</button>
          <button class="btn btn-secondary btn-sm" type="button" id="cl-to-quote">💰 Turn Into Quote</button>
          <button class="btn btn-secondary btn-sm" type="button" id="cl-to-report">📋 Load Into Job Report</button>
        </div>
      </div>

      ${
        unclear.length
          ? `<div class="alert-box" style="margin-bottom:12px">🔍 <strong>Quick Double-Check (Smudged / Unclear on Original):</strong><ul style="margin:4px 0 0; padding-left:18px">${unclear.map((u) => `<li>${escapeHtml(u)}</li>`).join('')}</ul></div>`
          : ''
      }

      <article class="report-sheet" style="margin-bottom:14px">
        <div class="report-banner" style="border-bottom-color:${escapeHtml(p.accentColor || '#d97706')}">
          <div class="report-biz-wrap">
            ${p.logoDataUrl ? `<img class="report-logo" src="${p.logoDataUrl}" alt="Logo" />` : ''}
            <div>
              <div class="report-biz-name">${escapeHtml(p.businessName || 'Trade Documentation')}</div>
              <div class="report-biz-meta">${escapeHtml([p.tradeType, p.license, p.phone, p.email].filter(Boolean).join(' • '))}</div>
            </div>
          </div>
          <div class="report-doc-tag">
            <div class="doc-type">${escapeHtml(doc.documentType || 'Cleaned Document')}</div>
            <div class="doc-ref" style="font-size:14px">${escapeHtml(doc.date || new Date().toISOString().slice(0, 10))}</div>
          </div>
        </div>

        <div class="report-body">
          <h2 class="report-job-title editable" contenteditable="true" id="cl-ed-title">${escapeHtml(doc.title || 'Cleaned Trade Document')}</h2>

          ${
            doc.cleanSummary
              ? `<div style="background:#f8fafc; border-left:4px solid ${escapeHtml(p.accentColor || '#d97706')}; border-radius:6px; padding:11px 14px; margin-bottom:16px; font-size:13.5px; color:#1e293b; line-height:1.55" class="editable" contenteditable="true" id="cl-ed-summary">${escapeHtml(doc.cleanSummary)}</div>`
              : ''
          }

          ${
            fields.length
              ? `<div class="meta-grid">${fields.map((f, i) => `<div class="meta-item"><label>${escapeHtml(f.label)}</label><div class="editable cl-kv" data-idx="${i}" contenteditable="true">${escapeHtml(f.value)}</div></div>`).join('')}</div>`
              : ''
          }

          ${sections
            .map(
              (sec, si) => `
            <div class="report-section">
              <h3>${escapeHtml(sec.heading || 'Details')}</h3>
              ${sec.body ? `<p class="editable cl-sec-body" data-si="${si}" contenteditable="true">${escapeHtml(sec.body)}</p>` : ''}
              ${
                (sec.bullets || []).length
                  ? `<ul class="report-list">${sec.bullets.map((b, bi) => `<li class="editable cl-sec-bullet" data-si="${si}" data-bi="${bi}" contenteditable="true">${escapeHtml(b)}</li>`).join('')}</ul>`
                  : ''
              }
            </div>`
            )
            .join('')}

          ${
            items.length
              ? `<div class="report-section">
                  <h3>Items, Quantities &amp; Amounts</h3>
                  <table class="materials-table">
                    <thead><tr><th>Item / Description</th><th style="width:72px">Qty</th><th style="width:120px">Amount / Note</th><th>Buy Online</th></tr></thead>
                    <tbody>
                      ${items
                        .map(
                          (li, idx) => `<tr>
                            <td class="editable cl-li-item" data-idx="${idx}" contenteditable="true">${escapeHtml(li.item)}</td>
                            <td class="editable cl-li-qty" data-idx="${idx}" contenteditable="true">${escapeHtml(li.qty || '1')}</td>
                            <td class="editable cl-li-amt" data-idx="${idx}" contenteditable="true"><strong>${escapeHtml(li.amount || li.notes || '—')}</strong></td>
                            <td><div class="supplier-chip-bar">${buyChips(li.item, '', 2)}</div></td>
                          </tr>`
                        )
                        .join('')}
                    </tbody>
                  </table>
                  ${doc.totalAmount ? `<div style="text-align:right; margin-top:8px; font-size:15px; font-weight:900; color:#0f172a">Total: ${escapeHtml(doc.totalAmount)}</div>` : ''}
                </div>`
              : ''
          }

          ${
            actions.length
              ? `<div class="upsell-pdf-box">
                  <strong style="font-size:12px; text-transform:uppercase; color:#92400e">✅ Next Steps / Action Items</strong>
                  <ul style="margin:6px 0 0; padding-left:18px; font-size:13px; color:#1e293b">${actions.map((a) => `<li>${escapeHtml(a)}</li>`).join('')}</ul>
                </div>`
              : ''
          }
        </div>
      </article>
    `;

    // Sync inline edits back to activeCleanDoc so PDF & Vault save reflect edits
    $('cl-ed-title')?.addEventListener('input', (e) => { activeCleanDoc.title = e.target.textContent.trim(); });
    $('cl-ed-summary')?.addEventListener('input', (e) => { activeCleanDoc.cleanSummary = e.target.textContent.trim(); });
    out.querySelectorAll('.cl-kv').forEach((el) => {
      el.addEventListener('input', () => {
        const i = Number(el.dataset.idx);
        if (activeCleanDoc.keyFields?.[i]) activeCleanDoc.keyFields[i].value = el.textContent.trim();
      });
    });
    out.querySelectorAll('.cl-sec-body').forEach((el) => {
      el.addEventListener('input', () => {
        const si = Number(el.dataset.si);
        if (activeCleanDoc.sections?.[si]) activeCleanDoc.sections[si].body = el.textContent.trim();
      });
    });
    out.querySelectorAll('.cl-sec-bullet').forEach((el) => {
      el.addEventListener('input', () => {
        const si = Number(el.dataset.si);
        const bi = Number(el.dataset.bi);
        if (activeCleanDoc.sections?.[si]?.bullets) activeCleanDoc.sections[si].bullets[bi] = el.textContent.trim();
      });
    });

    $('cl-dl-pdf')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = '⬇️ Preparing PDF...';
      try {
        const res = await fetch('/api/tools/clean-paperwork/pdf', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ doc: activeCleanDoc, profile: getProfile() }),
        });
        if (!res.ok) throw new Error('Could not build PDF');
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${(activeCleanDoc.title || 'Cleaned-Paperwork').replace(/[^a-zA-Z0-9-_ ]/g, '').trim().replace(/\s+/g, '-').slice(0, 48) || 'Cleaned-Paperwork'}.pdf`;
        a.click();
        URL.revokeObjectURL(url);
        showToast('⬇️ Clean PDF downloaded!');
      } catch (err) {
        showToast(`PDF error: ${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = '⬇️ Download Clean PDF';
      }
    });

    $('cl-save-vault')?.addEventListener('click', async () => {
      const picked = await chooseVaultFolder?.({ title: '🔐 Save Cleaned Document to Folder' });
      if (!picked) return;
      const res = await fetch('/api/vault/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: `clean-${Date.now().toString(36)}`,
          kind: 'cleaned_doc',
          folderId: picked.folderId,
          title: activeCleanDoc.title || 'Cleaned Paperwork',
          ref: (activeCleanDoc.documentType || 'CLEAN DOC').toUpperCase().slice(0, 18),
          clientName: activeCleanDoc.clientName || '',
          address: activeCleanDoc.propertyAddress || '',
          amount: activeCleanDoc.totalAmount || '',
          status: 'Cleaned & Saved',
          paperworkImages: toolFiles.cleaner,
          summary: activeCleanDoc.cleanSummary || '',
          report: activeCleanDoc,
        }),
      });
      if (res.ok) {
        refreshVault?.();
        showToast(`🔐 Saved into "${picked.folderName}"!`);
      }
    });

    $('cl-copy-text')?.addEventListener('click', async () => {
      const txt =
        activeCleanDoc.cleanPlainText ||
        [
          activeCleanDoc.title,
          activeCleanDoc.cleanSummary,
          ...(activeCleanDoc.sections || []).map((s) => `\n${s.heading}:\n${s.body || ''}\n${(s.bullets || []).map((b) => `• ${b}`).join('\n')}`),
          ...(activeCleanDoc.lineItems || []).map((li) => `• ${li.qty || 1}x ${li.item} ${li.amount || ''}`),
        ]
          .filter(Boolean)
          .join('\n');
      await navigator.clipboard.writeText(txt);
      showToast('📋 Clean document text copied!');
    });

    const runRefine = async () => {
      const inst = ($('cl-refine-input')?.value || '').trim();
      if (!inst) return;
      const btn = $('cl-refine-btn');
      btn.disabled = true;
      btn.textContent = '✨ Updating...';
      try {
        const res = await fetch('/api/tools/clean-paperwork', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ existingDoc: activeCleanDoc, instruction: inst, profile: getProfile() }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Could not update');
        renderCleanDocOutput(data.doc);
        showToast('✨ Updated clean document!');
      } catch (err) {
        showToast(`Error: ${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = '✨ Polish';
      }
    };
    $('cl-refine-btn')?.addEventListener('click', runRefine);
    $('cl-refine-input')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') runRefine(); });

    $('cl-to-invoice')?.addEventListener('click', () => {
      const p = getProfile();
      const invNo = `INV-${Date.now().toString().slice(-5)}`;
      const issue = new Date().toISOString().slice(0, 10);
      const dueDt = new Date();
      dueDt.setDate(dueDt.getDate() + 7);
      const lines = (activeCleanDoc.lineItems || []).map((li) => ({
        description: li.item || 'Trade Item',
        qty: Number(String(li.qty || '1').replace(/[^0-9.]/g, '')) || 1,
        unitPrice: Number(String(li.amount || '0').replace(/[^0-9.]/g, '')) || 0,
      }));
      $('inv-client').value = activeCleanDoc.clientName || '';
      $('inv-address').value = activeCleanDoc.propertyAddress || '';
      $('inv-notes').value = activeCleanDoc.cleanSummary || '';
      renderInvoiceOutput({
        invoiceNumber: invNo,
        jobTitle: activeCleanDoc.title || 'Trade Services Invoice',
        workDescription: activeCleanDoc.cleanSummary || '',
        clientName: activeCleanDoc.clientName || '',
        clientEmail: '',
        propertyAddress: activeCleanDoc.propertyAddress || '',
        issueDate: issue,
        dueDate: dueDt.toISOString().slice(0, 10),
        taxRate: 10,
        lineItems: lines.length ? lines : [{ description: activeCleanDoc.title || 'Trade Work', qty: 1, unitPrice: Number(p.calloutFee ?? 95) }],
        payment: getInvoicePaymentObj(),
        paymentDetails: formatPaymentSummaryText(getInvoicePaymentObj(), invNo),
        notes: `Please use ${invNo} as your payment reference.`,
      });
      switchTab('invoices');
      showToast('🧾 Sent cleaned paperwork straight to Invoice Creator!');
    });

    $('cl-to-quote')?.addEventListener('click', () => {
      $('q-note').value = `${activeCleanDoc.title || ''}\n${activeCleanDoc.cleanSummary || ''}\n${(activeCleanDoc.lineItems || []).map((li) => `- ${li.qty || 1}x ${li.item} ${li.amount || ''}`).join('\n')}`.trim();
      switchTab('quotes');
      showToast('💰 Loaded cleaned scope into Quotes!');
    });

    $('cl-to-parts')?.addEventListener('click', () => {
      const partsTxt = (activeCleanDoc.lineItems || []).map((li) => `${li.qty || 1}x ${li.item}`).join(', ') || activeCleanDoc.cleanSummary || activeCleanDoc.title;
      if ($('agent-input')) $('agent-input').value = `Find Australian supplier parts & prices for: ${partsTxt}`;
      switchTab('agent');
      $('agent-input')?.focus();
      showToast('🤖 Loaded items into AI Assistant — click ⚡ Send to source Australian parts!');
    });

    $('cl-to-report')?.addEventListener('click', () => {
      loadIntoJobReport({
        photos: [],
        note: `${activeCleanDoc.title || ''}\n${activeCleanDoc.cleanSummary || ''}\n${activeCleanDoc.cleanPlainText || ''}`.trim(),
      });
      switchTab('workspace');
      showToast('🖥️ Loaded cleaned paperwork notes into Job Reports!');
    });
  }

  $('btn-run-cleaner')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const instruction = ($('clean-instruction')?.value || '').trim();
    if (!toolFiles.cleaner.length && !instruction) {
      showToast('Drop or select at least one messy paperwork photo first.');
      return;
    }
    btn.disabled = true;
    btn.textContent = '✨ Reading & Cleaning Paperwork...';
    try {
      const res = await fetch('/api/tools/clean-paperwork', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...getAiConfig(),
          images: toolFiles.cleaner,
          instruction,
          profile: getProfile(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Could not clean paperwork');
      renderCleanDocOutput(data.doc);
      showToast('✨ Messy paperwork cleaned into a spotless document!');
    } catch (err) {
      showToast(`Error: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '✨ Clean & Perfect My Paperwork';
    }
  });

  // =========================================================================
  // 10. SUPER-ADVANCED AUTONOMOUS AI TRADE ASSISTANT (MULTI-STEP EXECUTOR)
  // =========================================================================
  const agentHistory = [];

  $('btn-agent-photo')?.addEventListener('click', () => $('agent-file-input')?.click());
  $('agent-file-input')?.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    for (const f of files) {
      if (!f.type.startsWith('image/')) continue;
      const dataUrl = await compressImageFile(f);
      toolFiles.agent.push({ name: f.name || 'photo.jpg', dataUrl });
    }
    renderMiniThumbs('agent-thumbs', toolFiles.agent);
    e.target.value = '';
  });

  attachLiveVoiceButton({
    buttonEl: $('btn-agent-mic'),
    inputEl: $('agent-input'),
    statusEl: $('agent-mic-status'),
    idleLabel: '🎤 Speak',
    showToast,
  });

  document.querySelectorAll('#agent-quick-prompts [data-agent-prompt]').forEach((b) => {
    b.addEventListener('click', () => {
      $('agent-input').value = b.dataset.agentPrompt || '';
      $('agent-input').focus();
    });
  });

  $('btn-agent-clear')?.addEventListener('click', () => {
    agentHistory.length = 0;
    const feed = $('agent-chat-feed');
    if (feed) {
      feed.innerHTML = `<div class="agent-msg assistant"><div class="agent-msg-role">🤖 SnapTrades AI Assistant</div><div class="agent-msg-body">Chat cleared. Tell me whatever you need done!</div></div>`;
    }
  });

  function appendAgentMsg({ role, text, steps = [], openActions = [], photoCount = 0 }) {
    const feed = $('agent-chat-feed');
    if (!feed) return null;
    const msg = document.createElement('div');
    msg.className = `agent-msg ${role}`;
    const stepsHtml = steps.length
      ? `<div class="agent-steps-list">${steps.map((s) => `<div class="agent-step-row">✓ ${escapeHtml(s.icon || '⚡')} ${escapeHtml(s.label)}</div>`).join('')}</div>`
      : '';
    msg.innerHTML = `
      <div class="agent-msg-role">${role === 'user' ? '👷 You' : '🤖 SnapTrades AI Assistant'}${photoCount ? ` • 📸 ${photoCount} photo(s)` : ''}</div>
      ${stepsHtml}
      <div class="agent-msg-body">${escapeHtml(text)}</div>
      ${openActions.length ? `<div class="agent-actions-row"></div>` : ''}
    `;

    if (openActions.length) {
      const row = msg.querySelector('.agent-actions-row');
      openActions.forEach((act) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = act.kind === 'download_invoice_pdf' ? 'btn btn-success btn-sm' : act.kind === 'open_folder' ? 'btn btn-purple btn-sm' : 'btn btn-primary btn-sm';
        btn.textContent = act.label;
        btn.addEventListener('click', async () => {
          if (act.kind === 'open_folder') {
            openVaultFolder?.(act.folderId);
          } else if (act.kind === 'open_calendar') {
            openCalendarDate?.(act.date);
          } else if (act.kind === 'open_invoice' && act.data) {
            renderInvoiceOutput(act.data);
            switchTab('invoices');
          } else if (act.kind === 'download_invoice_pdf' && act.data) {
            const res = await fetch('/api/tools/invoice/pdf', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ invoice: act.data, profile: getProfile() }),
            });
            if (res.ok) {
              const blob = await res.blob();
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `Invoice-${(act.data.invoiceNumber || 'INV').replace(/[^a-zA-Z0-9-_]/g, '_')}.pdf`;
              a.click();
              URL.revokeObjectURL(url);
              showToast('⬇️ Invoice PDF downloaded!');
            }
          } else if (act.kind === 'open_quote' && act.data) {
            renderQuoteOutput(act.data);
            switchTab('quotes');
          } else if (act.kind === 'open_clean_doc' && act.data) {
            renderCleanDocOutput(act.data);
            switchTab('cleaner');
          } else if (act.kind === 'open_parts' && act.data) {
            switchTab('vault');
            showToast('📦 Parts list saved in your Job Vault!');
          } else if (act.kind === 'open_takeoff' && act.data) {
            switchTab('vault');
            showToast('📐 Material takeoff saved in your Job Vault!');
          } else if (act.kind === 'copy_text') {
            await navigator.clipboard.writeText(act.text || '');
            showToast('📋 Copied to clipboard!');
          } else if (act.kind === 'apply_logo' && act.dataUrl) {
            setLogoDataUrl?.(act.dataUrl);
            switchTab('settings');
            showToast('✅ Logo applied to your Business Profile!');
          } else if (act.kind === 'open_expenses') {
            window.__expensesTracker?.refreshExpenses?.();
            switchTab('expenses');
          } else if (act.kind === 'download_bas_csv' && act.url) {
            const a = document.createElement('a');
            a.href = act.url;
            a.download = '';
            document.body.appendChild(a);
            a.click();
            a.remove();
            showToast('📊 Downloaded BAS / Accountant CSV!');
          } else if (act.kind === 'open_recycle_bin') {
            window.__refreshRecycleBin?.();
            switchTab('recycle');
          } else if (act.kind === 'open_tab' && act.tab) {
            switchTab(act.tab);
          } else if (act.kind === 'open_url' && act.url) {
            window.open(act.url, '_blank', 'noopener');
          }
        });
        row.appendChild(btn);
        if (act.kind === 'apply_logo' && (act.previewUrl || act.dataUrl)) {
          const wrap = document.createElement('div');
          wrap.style.cssText = 'display:inline-flex; flex-direction:column; align-items:center; gap:5px; margin-top:10px; padding:8px; border-radius:12px; border:2px solid rgba(245,158,11,0.55); background:rgba(15,23,42,0.55); cursor:zoom-in';
          wrap.title = 'Click logo to view large full-size version';
          const img = document.createElement('img');
          img.src = act.previewUrl || act.dataUrl;
          img.alt = 'Generated Business Logo — click to view large';
          img.style.cssText = 'width:136px; height:136px; object-fit:contain; border-radius:10px; background:#ffffff; padding:6px; display:block';
          const cap = document.createElement('div');
          cap.textContent = '🔍 Click logo to see large version';
          cap.style.cssText = 'font-size:11.5px; font-weight:700; color:#fbbf24';
          wrap.appendChild(img);
          wrap.appendChild(cap);
          wrap.addEventListener('click', () => openLogoLightbox?.(act.dataUrl || act.previewUrl));
          msg.appendChild(wrap);
        }
      });
    }

    feed.appendChild(msg);
    feed.scrollTop = feed.scrollHeight;
    return msg;
  }

  async function runAgentCommand() {
    const input = $('agent-input');
    const command = (input?.value || '').trim();
    if (!command && !toolFiles.agent.length) {
      showToast('Tell the AI what to do first!');
      input?.focus();
      return;
    }
    const btn = $('btn-agent-send');
    btn.disabled = true;
    btn.textContent = '⏳ Working...';

    const attached = [...toolFiles.agent];
    appendAgentMsg({ role: 'user', text: command || 'Process attached photo(s)', photoCount: attached.length });
    if (input) input.value = '';
    toolFiles.agent = [];
    renderMiniThumbs('agent-thumbs', toolFiles.agent);

    const thinkingEl = appendAgentMsg({ role: 'assistant', text: 'Working on your request — creating folders, building documents, and saving to your Vault...' });

    try {
      const res = await fetch('/api/agent/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...getAiConfig(),
          command,
          images: attached,
          history: agentHistory,
          profile: getProfile(),
        }),
      });
      const data = await res.json();
      if (thinkingEl) thinkingEl.remove();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Agent failed');

      agentHistory.push({ role: 'user', text: command });
      agentHistory.push({ role: 'assistant', text: data.reply || 'Done.' });

      appendAgentMsg({
        role: 'assistant',
        text: data.reply || 'All done!',
        steps: data.steps || [],
        openActions: data.openActions || [],
      });

      refreshVault?.();
      refreshCustomerLinks?.();
      refreshCalendar?.();
      window.__expensesTracker?.refreshExpenses?.();
      window.__refreshRecycleBin?.();
      showToast('🤖 Done! All actions completed.');
    } catch (err) {
      if (thinkingEl) thinkingEl.remove();
      appendAgentMsg({ role: 'assistant', text: `Error: ${err.message}` });
      showToast(`Agent error: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '⚡ Send';
    }
  }

  $('btn-agent-send')?.addEventListener('click', runAgentCommand);
  $('agent-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      runAgentCommand();
    }
  });

  return {
    refreshCustomerLinks,
    syncInvoicePaymentFromProfile,
    refreshSupplierChips: renderQuickSupplierChips,
    openSavedCleanDoc(docData) {
      if (!docData) return;
      renderCleanDocOutput(docData);
      switchTab('cleaner');
      showToast('Opened cleaned document from Vault');
    },
    openSavedInvoice(invData) {
      if (!invData) return;
      renderInvoiceOutput(invData);
      switchTab('invoices');
      showToast(`Opened Invoice ${invData.invoiceNumber || ''} from Vault`);
    },
    openInvoiceFromCalendar(ev) {
      if (!ev) return;
      const p = getProfile();
      const invNo = `INV-${Date.now().toString().slice(-5)}`;
      const issue = new Date().toISOString().slice(0, 10);
      const dueDt = new Date();
      dueDt.setDate(dueDt.getDate() + 7);
      const estNum = Number(String(ev.estValue || '0').replace(/[^0-9.]/g, '')) || Number(p.calloutFee ?? 95);
      const addr = [ev.address, ev.suburb].filter(Boolean).join(', ');
      if ($('inv-client')) $('inv-client').value = ev.clientName || '';
      if ($('inv-address')) $('inv-address').value = addr;
      if ($('inv-notes')) $('inv-notes').value = `${ev.title}${ev.notes ? ' — ' + ev.notes : ''}`;
      renderInvoiceOutput({
        invoiceNumber: invNo,
        jobTitle: ev.title || 'Trade Services Completed',
        workDescription: ev.notes || ev.title || '',
        clientName: ev.clientName || '',
        clientEmail: '',
        propertyAddress: addr,
        issueDate: issue,
        dueDate: dueDt.toISOString().slice(0, 10),
        taxRate: 10,
        lineItems: [{ description: ev.title || 'Trade Work Completed', qty: 1, unitPrice: estNum }],
        payment: getInvoicePaymentObj(),
        paymentDetails: formatPaymentSummaryText(getInvoicePaymentObj(), invNo),
        notes: `Please use ${invNo} as your payment reference.`,
      });
      switchTab('invoices');
      showToast('🧾 Loaded calendar job into Invoice Creator!');
    },
    openSavedQuote(qData) {
      if (!qData) return;
      renderQuoteOutput(qData);
      switchTab('quotes');
      showToast(`Opened Quote ${qData.quoteRef || ''} from Vault`);
    },
    openSavedTakeoff() {
      switchTab('vault');
      showToast('📐 Saved Takeoff is ready inside your Job Vault!');
    },
    openSavedRunsheet() {
      switchTab('calendar');
      showToast('📅 Open Calendar to view your job schedule & crew runs!');
    },
    refreshMissedCallTemplate() {
      const biz = getProfile().businessName || '';
      if ($('mc-business-name')) $('mc-business-name').value = biz;
      if (currentMcUrl && !urlMatchesBizSlug(currentMcUrl, biz)) {
        try { localStorage.removeItem(MC_LINK_STORAGE); } catch { /* ignore */ }
        renderMissedCallBox('');
      } else if (currentMcUrl) {
        renderMissedCallBox(currentMcUrl);
      }
    },
  };
}
