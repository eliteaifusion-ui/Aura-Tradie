import { createPhotoAnnotator } from './annotator.js';
import { renderMarketingGraphic } from './marketing.js';
import { initTradeTools } from './tools.js';
import { renderSupplierBuyChipsHtml } from './suppliers.js';
import { attachLiveVoiceButton } from './voice.js';
import { initSmartCalendar } from './calendar.js';
import { initSaasPlatform } from './saas.js';
import { initExpensesTracker } from './expenses.js';
import { getCountryRule, normalizeCountry, detectBrowserCountry } from './regions.js';
import { attachAddressAutocomplete } from './address-autocomplete.js';

const STORAGE_KEYS = {
  PROFILE: 'sitesnap_profile_v2',
};
let activeProfileUserId = '';
function getScopedProfileKey(userId = activeProfileUserId) {
  return userId ? `${STORAGE_KEYS.PROFILE}:${userId}` : `${STORAGE_KEYS.PROFILE}:guest`;
}
function saveCurrentProfile(syncToServer = true) {
  try {
    localStorage.removeItem(STORAGE_KEYS.PROFILE); // remove legacy shared key so accounts never bleed
    if (activeProfileUserId) {
      localStorage.setItem(getScopedProfileKey(activeProfileUserId), JSON.stringify(state.profile));
    }
  } catch { /* ignore storage quota errors */ }
  if (syncToServer && activeProfileUserId) {
    fetch('/api/auth/onboarding', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile: state.profile, completeOnboarding: false }),
    }).catch(() => {});
  }
}
function replaceProfileForAccount(userId, serverProfile = null) {
  activeProfileUserId = userId ? String(userId) : '';
  try {
    localStorage.removeItem(STORAGE_KEYS.PROFILE); // wipe legacy global key on every switch/signout
  } catch { /* ignore */ }
  if (!activeProfileUserId) {
    let lpSaved = 'AU';
    try {
      lpSaved = normalizeCountry(localStorage.getItem('snaptrades_lp_country') || detectBrowserCountry());
    } catch { lpSaved = 'AU'; }
    state.profile = { ...DEFAULT_PROFILE, country: lpSaved };
    state.logoSourceForAi = '';
    state.currentJob = null;
  } else {
    let scopedSaved = {};
    try {
      const raw = localStorage.getItem(getScopedProfileKey(activeProfileUserId));
      if (raw) scopedSaved = JSON.parse(raw) || {};
    } catch { scopedSaved = {}; }
    const srv = serverProfile && typeof serverProfile === 'object' ? serverProfile : {};
    // Build a clean profile strictly for THIS account — never inherit previous account's logo or fields
    const next = { ...DEFAULT_PROFILE };
    Object.entries(scopedSaved).forEach(([k, v]) => {
      if (v !== undefined) next[k] = v;
    });
    Object.entries(srv).forEach(([k, v]) => {
      if (v !== undefined) next[k] = v;
    });
    // Explicitly enforce blank logo unless THIS account actually saved one
    next.logoDataUrl = typeof srv.logoDataUrl === 'string'
      ? srv.logoDataUrl
      : (typeof scopedSaved.logoDataUrl === 'string' ? scopedSaved.logoDataUrl : '');
    next.country = normalizeCountry(srv.country || scopedSaved.country || 'AU');
    state.profile = next;
    state.logoSourceForAi = next.logoDataUrl || '';
    try {
      localStorage.setItem(getScopedProfileKey(activeProfileUserId), JSON.stringify(state.profile));
    } catch { /* ignore */ }
  }
  hydrateSettingsForm();
  applyCountryUi(state.profile.country);
  refreshLogoPreview();
  if ($('in-business-name')) $('in-business-name').value = state.profile.businessName || '';
  if ($('mc-business-name')) $('mc-business-name').value = state.profile.businessName || '';
  if ($('logo-lightbox-modal')) {
    $('logo-lightbox-modal').classList.remove('open');
    delete $('logo-lightbox-modal').dataset.currentSrc;
  }
  window.__sitesnapTools?.syncInvoicePaymentFromProfile?.();
  window.__sitesnapTools?.refreshSupplierChips?.();
  window.__sitesnapTools?.refreshMissedCallTemplate?.();
  if (activeProfileUserId) window.__sitesnapTools?.refreshCustomerLinks?.();
}

const DEFAULT_PROFILE = {
  country: 'AU',
  businessName: '',
  tradeType: 'Plumbing & Gas',
  techName: '',
  phone: '',
  email: '',
  license: '',
  paymentMethod: 'both',
  bankAccountName: '',
  bankBsb: '',
  bankAccountNumber: '',
  payId: '',
  googleReviewUrl: '',
  accentColor: '#d97706',
  materialMarkupPct: 35,
  hourlyRate: 125,
  calloutFee: 95,
  logoDataUrl: '',
};

const state = {
  mode: 'all_in_one',
  audience: 'property_manager',
  paperworkImages: [],
  sitePhotos: [],
  voiceNote: '',
  profile: { ...DEFAULT_PROFILE },
  vaultItems: [],
  vaultFolders: [],
  vaultFolderId: 'all',
  vaultFilter: 'all',
  recycleBinItems: [],
  binFilter: 'all',
  currentJob: null,
  batchQueue: [],
  batchResults: [],
  annotatingTarget: null,
  recognition: null,
  isRecording: false,
};

function photoSrc(p) {
  return p?.dataUrl || p?.url || '';
}

async function ensureDataUrl(p) {
  if (!p) return '';
  if (p.dataUrl && p.dataUrl.startsWith('data:')) return p.dataUrl;
  const src = p.url || p.dataUrl;
  if (!src) return '';
  const res = await fetch(src);
  const blob = await res.blob();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : structuredClone(fallback);
  } catch {
    return structuredClone(fallback);
  }
}

function loadArray(key) {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => t.classList.remove('show'), 3200);
}

function uid(prefix = 'id') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtMoney(n) {
  return `$${Number(n || 0).toFixed(2)}`;
}

function compressImageFile(file, maxDim = 1500, quality = 0.86) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          if (width >= height) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d').drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject;
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

let annotator;

const TAB_TITLES = {
  home: 'Command Home',
  agent: 'AI Trade Assistant — Tell It Anything to Do',
  calendar: 'Smart Job Calendar & AI Dispatch',
  workspace: 'Job Reports & Paperwork',
  cleaner: 'AI Messy Paperwork Cleaner',
  intake: 'Send Customer Photo Link',
  quotes: 'Quotes — Can\'t-Resist Quote Builder',
  invoices: 'Branded Invoice Creator',
  runsheets: 'Morning Crew Run Sheets',
  takeoff: 'Material Takeoff & Wastage',
  suppliers: 'Parts & Trade Suppliers Hub',
  variations: 'On-Site Variation Sign-Off',
  chaser: 'Overdue Invoice Chaser',
  expenses: 'Glovebox Receipt & GST Summary (Accountant CSV)',
  vault: 'Job Vault — Past Jobs, Sent Links & Saved Photos',
  recycle: 'Recycle Bin — Restore or Permanently Delete',
  batch: '5 PM Batch Dump',
  settings: 'Business Profile & Rates',
};

const SIDEBAR_PARENT_MAP = {
  cleaner: 'vault',
  workspace: 'vault',
  quotes: 'invoices',
  variations: 'invoices',
  chaser: 'invoices',
  expenses: 'invoices',
};

function switchTab(tabName) {
  document.querySelectorAll('.tab-panel').forEach((el) => {
    el.classList.toggle('active', el.id === `tab-${tabName}`);
  });
  const activeNavTab = SIDEBAR_PARENT_MAP[tabName] || tabName;
  document.querySelectorAll('.nav-btn[data-tab], .mnav-btn[data-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === activeNavTab);
  });
  $('topbar-title').textContent = TAB_TITLES[tabName] || 'SnapTrades';
  if (tabName === 'home') window.__tradieSnapSaas?.refreshHomeDashboard?.();
  if (tabName === 'vault') fetchVault();
  if (tabName === 'recycle') fetchRecycleBin();
  if (tabName === 'expenses') window.__expensesTracker?.refreshExpenses?.();
  if (tabName === 'calendar') window.__sitesnapCalendar?.refreshCalendar?.();
}

function switchSubtab(subName) {
  if (!subName) return;
  document.querySelectorAll('.subtab-btn[data-subtab]').forEach((b) => {
    b.classList.toggle('active', b.dataset.subtab === subName);
  });
  document.querySelectorAll('.subpanel').forEach((p) => {
    p.classList.toggle('active', p.id === `subpanel-${subName}`);
  });
  if (subName === 'social' && state.currentJob && !state.currentJob.socialAdDataUrl) {
    refreshMarketingCanvas();
  }
}

function setMode(mode) {
  state.mode = mode;
  document.querySelectorAll('.mode-pill').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === mode);
  });
  $('card-paperwork').style.display = mode === 'job_report' ? 'none' : 'block';
  $('card-photos').style.display = mode === 'paperwork_only' ? 'none' : 'block';
}

function setAudience(aud) {
  state.audience = aud;
  document.querySelectorAll('.audience-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.audience === aud);
  });
}

function updateSidebarStats() {
  const totalCount = state.vaultItems.length;
  const completedJobs = state.vaultItems.filter((j) => j.kind === 'completed_job');
  const recovered = completedJobs.reduce((sum, j) => sum + Number(j.recoveredDollars || j.report?.profitAudit?.recoveredDollars || 0), 0);
  $('stat-jobs').textContent = String(completedJobs.length);
  $('stat-hours').textContent = `${(completedJobs.length * 0.85).toFixed(1)} hrs`;
  $('stat-recovered').textContent = fmtMoney(recovered);

  const badge = $('vault-badge');
  if (badge) {
    badge.textContent = String(totalCount);
    badge.style.display = totalCount ? 'inline-block' : 'none';
  }

  const bBadge = $('batch-badge');
  const bLen = state.batchQueue.length || state.batchResults.length;
  if (bBadge) {
    bBadge.textContent = String(bLen);
    bBadge.style.display = bLen ? 'inline-block' : 'none';
  }
}

function renderPaperworkThumbs() {
  const box = $('paperwork-thumbs');
  box.innerHTML = '';
  state.paperworkImages.forEach((img) => {
    const card = document.createElement('div');
    card.className = 'thumb-card';
    card.innerHTML = `
      <img src="${photoSrc(img)}" alt="${escapeHtml(img.name)}" />
      <button class="thumb-remove" type="button" title="Remove">×</button>
      <div class="thumb-footer"><span class="thumb-label">🧾 ${escapeHtml(img.name)}</span></div>
    `;
    card.querySelector('.thumb-remove').addEventListener('click', () => {
      state.paperworkImages = state.paperworkImages.filter((x) => x.id !== img.id);
      renderPaperworkThumbs();
    });
    box.appendChild(card);
  });
}

function renderPhotoThumbs() {
  const box = $('photo-thumbs');
  box.innerHTML = '';
  state.sitePhotos.forEach((img, idx) => {
    const card = document.createElement('div');
    card.className = 'thumb-card';
    card.innerHTML = `
      <img src="${photoSrc(img)}" alt="${escapeHtml(img.name)}" />
      <button class="thumb-annotate" type="button" title="Draw red arrows or privacy blur">🎯 Markup</button>
      <button class="thumb-remove" type="button" title="Remove">×</button>
      <div class="thumb-footer">
        <select aria-label="Photo Tag">
          <option value="Auto" ${img.tag === 'Auto' ? 'selected' : ''}>✨ Auto Tag</option>
          <option value="Before" ${img.tag === 'Before' ? 'selected' : ''}>🔴 Before</option>
          <option value="Issue Found" ${img.tag === 'Issue Found' ? 'selected' : ''}>🟠 Issue</option>
          <option value="During" ${img.tag === 'During' ? 'selected' : ''}>🔵 During</option>
          <option value="After" ${img.tag === 'After' ? 'selected' : ''}>🟢 After</option>
        </select>
      </div>
    `;
    card.querySelector('.thumb-annotate').addEventListener('click', () => {
      state.annotatingTarget = { source: 'input', index: idx };
      annotator.open({ dataUrl: photoSrc(img), callout: null });
    });
    card.querySelector('.thumb-remove').addEventListener('click', () => {
      state.sitePhotos = state.sitePhotos.filter((x) => x.id !== img.id);
      renderPhotoThumbs();
    });
    card.querySelector('select').addEventListener('change', (e) => { img.tag = e.target.value; });
    box.appendChild(card);
  });
}

async function handleImageFiles(files, target) {
  if (!files || !files.length) return;
  let added = 0;
  for (const file of Array.from(files)) {
    if (!file.type.startsWith('image/')) continue;
    try {
      const dataUrl = await compressImageFile(file);
      if (target === 'paperwork') {
        state.paperworkImages.push({ id: uid('pw'), name: file.name || `paperwork-${Date.now()}.jpg`, dataUrl });
      } else {
        state.sitePhotos.push({ id: uid('sp'), name: file.name || `site-photo-${Date.now()}.jpg`, tag: 'Auto', dataUrl });
      }
      added++;
    } catch {
      showToast(`Could not read ${file.name || 'image'}`);
    }
  }
  if (added) {
    renderPaperworkThumbs();
    renderPhotoThumbs();
    showToast(`Added ${added} ${target === 'paperwork' ? 'paperwork' : 'site'} image(s)`);
  }
}

function setupDropzone(el, onFiles) {
  ['dragenter', 'dragover'].forEach((ev) => {
    el.addEventListener(ev, (e) => { e.preventDefault(); el.classList.add('dragover'); });
  });
  ['dragleave', 'drop'].forEach((ev) => {
    el.addEventListener(ev, (e) => { e.preventDefault(); el.classList.remove('dragover'); });
  });
  el.addEventListener('drop', (e) => onFiles(e.dataTransfer?.files));
}

function handleGlobalPaste(e) {
  const items = e.clipboardData?.items;
  if (!items) return;
  const imageFiles = [];
  for (const item of items) {
    if (item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) imageFiles.push(file);
    }
  }
  if (imageFiles.length > 0) {
    e.preventDefault();
    const target = state.mode === 'job_report' ? 'photos' : 'paperwork';
    switchTab('workspace');
    handleImageFiles(imageFiles, target);
  }
}

let noteMediaRec = null;
let noteStream = null;
let noteChunks = [];

async function toggleVoiceRecording() {
  const micBtn = $('btn-mic');
  if (state.isRecording && noteMediaRec) {
    state.isRecording = false;
    micBtn.disabled = true;
    micBtn.classList.remove('recording');
    micBtn.textContent = '⏳ Transcribing...';
    $('mic-status').textContent = 'Transcribing your voice note...';
    try { noteMediaRec.stop(); } catch { micBtn.disabled = false; micBtn.textContent = '🎤 Dictate'; }
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    showToast('Microphone recording is not supported here — type your note below instead.');
    $('voice-note').focus();
    return;
  }
  try {
    noteStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : '';
    noteChunks = [];
    noteMediaRec = mimeType ? new MediaRecorder(noteStream, { mimeType }) : new MediaRecorder(noteStream);
    noteMediaRec.ondataavailable = (ev) => { if (ev.data?.size > 0) noteChunks.push(ev.data); };
    noteMediaRec.onstop = async () => {
      if (noteStream) { noteStream.getTracks().forEach((t) => t.stop()); noteStream = null; }
      try {
        const blob = new Blob(noteChunks, { type: noteMediaRec.mimeType || 'audio/webm' });
        const audioDataUrl = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(fr.result);
          fr.onerror = reject;
          fr.readAsDataURL(blob);
        });
        const res = await fetch('/api/transcribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ audioDataUrl }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Transcription failed');
        if (data.text) {
          const baseText = $('voice-note').value.trim();
          const combined = baseText ? `${baseText} ${data.text}` : data.text;
          $('voice-note').value = combined;
          state.voiceNote = combined;
          $('mic-status').textContent = 'Voice note captured';
          showToast('🎤 Voice note transcribed!');
        }
      } catch (err) {
        $('mic-status').textContent = 'Could not transcribe';
        showToast(`Mic error: ${err.message}`);
      } finally {
        micBtn.disabled = false;
        micBtn.textContent = '🎤 Dictate';
      }
    };
    noteMediaRec.start();
    state.isRecording = true;
    micBtn.classList.add('recording');
    micBtn.textContent = '⏹️ Stop';
    $('mic-status').textContent = 'Recording... click Stop when finished';
  } catch (err) {
    state.isRecording = false;
    micBtn.classList.remove('recording');
    micBtn.textContent = '🎤 Dictate';
    showToast(err?.name === 'NotAllowedError' ? 'Allow microphone access in your browser bar to dictate.' : `Mic error: ${err?.message || 'Unavailable'}`);
  }
}

async function animateProgress(runPromise) {
  const box = $('progress-box');
  const ids = ['ps-1', 'ps-2', 'ps-3', 'ps-4'];
  const labels = [
    'Reading work orders, handwritten notes & supplier receipts',
    'Labeling site photos & pinpointing fault areas',
    'Checking unbilled parts, markup % & spending cap',
    'Writing branded PDF, client email, care guide & social post',
  ];
  box.classList.add('visible');
  ids.forEach((id, i) => {
    $(id).className = 'progress-step';
    $(id).textContent = `○ ${labels[i]}`;
  });

  let step = 0;
  const tick = () => {
    if (step > 0 && step <= ids.length) {
      $(ids[step - 1]).className = 'progress-step done';
      $(ids[step - 1]).textContent = `✓ ${labels[step - 1]}`;
    }
    if (step < ids.length) {
      $(ids[step]).className = 'progress-step active';
      $(ids[step]).textContent = `⏳ ${labels[step]}...`;
      step++;
    }
  };
  tick();
  const interval = setInterval(tick, 1800);

  try {
    const result = await runPromise;
    clearInterval(interval);
    ids.forEach((id, i) => {
      $(id).className = 'progress-step done';
      $(id).textContent = `✓ ${labels[i]}`;
    });
    await new Promise((r) => setTimeout(r, 200));
    box.classList.remove('visible');
    return result;
  } catch (err) {
    clearInterval(interval);
    box.classList.remove('visible');
    throw err;
  }
}

async function generateReport() {
  const voiceNote = $('voice-note').value.trim();
  state.voiceNote = voiceNote;

  if (!state.paperworkImages.length && !state.sitePhotos.length && !voiceNote) {
    showToast('Drop paperwork, add site photos, paste a screenshot (Ctrl+V), or enter a note first.');
    return;
  }

  const btn = $('btn-generate');
  btn.disabled = true;

  try {
    const reqPromise = fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: state.mode,
        audience: state.audience,
        paperworkImages: state.paperworkImages,
        sitePhotos: state.sitePhotos,
        voiceNote,
        profile: state.profile,
      }),
    }).then(async (res) => {
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Could not process job');
      return data;
    });

    const data = await animateProgress(reqPromise);

    const jobRecord = {
      id: uid('job'),
      createdAt: new Date().toISOString(),
      sent: false,
      share: null,
      report: data.report,
      sitePhotos: structuredClone(state.sitePhotos),
      paperworkImages: structuredClone(state.paperworkImages),
    };

    state.currentJob = jobRecord;
    await saveJobToVault(jobRecord);
    renderReportView(jobRecord);
    switchSubtab('pdf');
    showToast('✨ Report ready & saved to Job Vault!');
  } catch (err) {
    showToast(`Error: ${err.message}`);
  } finally {
    btn.disabled = false;
  }
}

async function runCopilotRefine(instruction) {
  if (!state.currentJob || !instruction.trim()) return;
  const btn = $('btn-copilot-run');
  btn.disabled = true;
  btn.textContent = '✨ Updating...';
  try {
    const res = await fetch('/api/refine', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        report: state.currentJob.report,
        instruction,
        profile: state.profile,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Update failed');
    state.currentJob.report = data.report;
    await saveJobToVault(state.currentJob);
    renderReportView(state.currentJob);
    $('copilot-input').value = '';
    showToast('✨ Updated report & saved to Vault!');
  } catch (err) {
    showToast(`Error: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '✨ Apply Edit';
  }
}

async function publishLivePortal() {
  if (!state.currentJob) return;
  const btn = $('btn-publish-portal');
  btn.disabled = true;
  btn.textContent = 'Publishing...';
  try {
    const res = await fetch('/api/share', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        report: state.currentJob.report,
        profile: state.profile,
        sitePhotos: state.currentJob.sitePhotos,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Could not publish link');
    state.currentJob.share = {
      shareId: data.shareId,
      url: data.url,
      views: 0,
      lastViewedAt: null,
      approvedAt: null,
      approvedBy: null,
    };
    if (!$('email-body').value.includes(data.url)) {
      $('email-body').value += `\n\nView interactive Before/After report & approve online:\n${data.url}`;
      state.currentJob.report.clientEmail.body = $('email-body').value;
      updateMailtoLink();
    }
    await saveJobToVault(state.currentJob);
    renderShareStrip(state.currentJob);
    showToast('🔗 Client Portal published & saved to Vault!');
  } catch (err) {
    showToast(`Error: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = '🚀 Republish';
  }
}

async function refreshPortalReceipt() {
  const share = state.currentJob?.share;
  if (!share?.shareId) return;
  try {
    const res = await fetch(`/api/share/${encodeURIComponent(share.shareId)}/status`);
    const data = await res.json();
    if (res.ok && data.ok) {
      state.currentJob.share = { ...share, ...data };
      await saveJobToVault(state.currentJob);
      renderShareStrip(state.currentJob);
      showToast(data.approvedAt ? `✅ Approved by ${data.approvedBy}!` : `👁️ Viewed ${data.views} time(s)`);
    }
  } catch {
    showToast('Could not check read receipt');
  }
}

function renderShareStrip(job) {
  const share = job.share;
  const pill = $('receipt-pill');
  const copyBtn = $('btn-copy-portal');
  const openBtn = $('btn-open-portal');
  const refBtn = $('btn-refresh-receipt');
  const pubBtn = $('btn-publish-portal');

  if (!share) {
    $('share-link-display').textContent = 'Publish a live Before/After link with read receipts & 1-click PM approval';
    pill.style.display = 'none';
    copyBtn.style.display = 'none';
    openBtn.style.display = 'none';
    refBtn.style.display = 'none';
    pubBtn.textContent = '🚀 Publish Live Link';
    return;
  }

  $('share-link-display').innerHTML = `<a href="${escapeHtml(share.url)}" target="_blank" style="color:#7dd3fc; font-weight:700">${escapeHtml(share.url)}</a>`;
  copyBtn.style.display = 'inline-flex';
  openBtn.style.display = 'inline-flex';
  openBtn.href = share.url;
  refBtn.style.display = 'inline-flex';
  pubBtn.textContent = '🚀 Republish';

  pill.style.display = 'inline-flex';
  if (share.approvedAt) {
    pill.className = 'receipt-pill approved';
    pill.textContent = `✅ Approved by ${share.approvedBy || 'Client'} (${share.views} view${share.views === 1 ? '' : 's'})`;
  } else if (share.views > 0) {
    pill.className = 'receipt-pill viewed';
    const time = share.lastViewedAt ? new Date(share.lastViewedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    pill.textContent = `👁️ Viewed ${share.views}× ${time ? `(${time})` : ''}`;
  } else {
    pill.className = 'receipt-pill';
    pill.textContent = '👁️ 0 views (Awaiting open)';
  }
}

async function fetchVault() {
  try {
    const res = await fetch('/api/vault');
    const data = await res.json();
    if (res.ok && data.ok) {
      state.vaultItems = Array.isArray(data.items) ? data.items : [];
      state.vaultFolders = Array.isArray(data.folders) ? data.folders : [];
      if (state.vaultFolderId !== 'all' && state.vaultFolderId !== 'unfiled' && !state.vaultFolders.some((f) => f.id === state.vaultFolderId)) {
        state.vaultFolderId = 'all';
      }
      renderVault();
      updateSidebarStats();
    }
  } catch { /* ignore */ }
}

async function createVaultFolder() {
  const input = $('vault-new-folder-name');
  const name = (input?.value || '').trim();
  if (!name) {
    showToast('Type a folder name first');
    input?.focus();
    return;
  }
  const res = await fetch('/api/vault/folders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    showToast(data.error || 'Could not create folder');
    return;
  }
  state.vaultFolders = data.folders || [];
  state.vaultFolderId = data.folder.id;
  if (input) input.value = '';
  renderVault();
  showToast(`📁 Created folder "${data.folder.name}"`);
}

function fmtBytes(n) {
  const b = Number(n || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

async function renameVaultFolder(folder) {
  if (!folder) return;
  const nextName = prompt('Rename folder:', folder.name);
  if (!nextName || !nextName.trim() || nextName.trim() === folder.name) return;
  const r = await fetch(`/api/vault/folders/${encodeURIComponent(folder.id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: nextName.trim() }),
  });
  const d = await r.json();
  if (r.ok && d.ok) {
    state.vaultFolders = d.folders || [];
    renderVault();
    showToast(`Renamed folder to "${nextName.trim()}"`);
  }
}

async function deleteVaultFolder(folder) {
  if (!folder) return;
  if (!confirm(`Move folder "${folder.name}" to the Recycle Bin?\n\nYou can restore it anytime from the Recycle Bin, and all items inside stay safe in your Vault.`)) return;
  const r = await fetch(`/api/vault/folders/${encodeURIComponent(folder.id)}`, { method: 'DELETE' });
  const d = await r.json();
  if (r.ok && d.ok) {
    state.vaultFolders = d.folders || [];
    state.vaultItems = state.vaultItems.map((it) => (it.folderId === folder.id ? { ...it, folderId: '' } : it));
    if (state.vaultFolderId === folder.id) state.vaultFolderId = 'all';
    renderVault();
    fetchRecycleBin();
    showToast(`🗑️ Folder "${folder.name}" moved to Recycle Bin (restore anytime)`);
  }
}

function renderVaultFoldersBar() {
  const grid = $('vault-folders-grid');
  const wrap = $('vault-folders-section-wrap');
  const crumb = $('vault-folder-breadcrumb');
  const dropLbl = $('vault-drop-target-label');

  const activeFolder = state.vaultFolders.find((f) => f.id === state.vaultFolderId) || null;

  // Update Breadcrumb & Dropzone Target
  if (crumb) {
    if (activeFolder) {
      crumb.style.display = 'flex';
      if ($('vault-active-folder-title')) $('vault-active-folder-title').textContent = `📁 ${activeFolder.name}`;
      if (dropLbl) dropLbl.textContent = `(saves straight into 📁 ${activeFolder.name})`;
    } else if (state.vaultFolderId === 'unfiled') {
      crumb.style.display = 'flex';
      if ($('vault-active-folder-title')) $('vault-active-folder-title').textContent = '📥 Unfiled Items';
      if (dropLbl) dropLbl.textContent = '(saves to Job Vault)';
    } else {
      crumb.style.display = 'none';
      if (dropLbl) dropLbl.textContent = '(saves to Job Vault)';
    }
  }
  if ($('btn-vault-rename-active')) $('btn-vault-rename-active').style.display = activeFolder ? 'inline-flex' : 'none';
  if ($('btn-vault-delete-active')) $('btn-vault-delete-active').style.display = activeFolder ? 'inline-flex' : 'none';

  // Render Actual Visual Folder Cards when at root
  if (wrap && grid) {
    if (state.vaultFolderId === 'all') {
      wrap.style.display = 'block';
      grid.innerHTML = '';
      const q = ($('vault-search')?.value || '').trim().toLowerCase();
      const matchingFolders = state.vaultFolders.filter((f) => !q || f.name.toLowerCase().includes(q));

      if (!matchingFolders.length && !q) {
        grid.innerHTML = `<div class="card" style="grid-column:1/-1; padding:14px 16px; color:var(--text-muted); font-size:13px">No folders yet. Type any folder name above (e.g. a client, address, or job name) and click <strong>📁+ Create Folder</strong>.</div>`;
      } else {
        matchingFolders.forEach((f) => {
          const itemsInFolder = state.vaultItems.filter((i) => i.folderId === f.id);
          const fileCnt = itemsInFolder.reduce((s, i) => s + (i.photos?.length || 0) + (i.files?.length || 0) + (i.paperworkPhotos?.length || 0), 0);
          const card = document.createElement('div');
          card.className = 'vault-folder-card';
          card.innerHTML = `
            <div class="vault-folder-top">
              <span class="vault-folder-icon">📁</span>
              <div style="display:flex; gap:4px">
                <button type="button" class="folder-pill-action ren" title="Rename folder">✏️</button>
                <button type="button" class="folder-pill-action del" title="Delete folder (keeps files safe)">🗑️</button>
              </div>
            </div>
            <div class="vault-folder-name" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</div>
            <div class="vault-folder-meta">${itemsInFolder.length} item${itemsInFolder.length === 1 ? '' : 's'}${fileCnt ? ` • ${fileCnt} file${fileCnt === 1 ? '' : 's'}` : ''}</div>
          `;
          card.addEventListener('click', (e) => {
            if (e.target.closest('.folder-pill-action')) return;
            state.vaultFolderId = f.id;
            renderVault();
          });
          card.querySelector('.ren').addEventListener('click', () => renameVaultFolder(f));
          card.querySelector('.del').addEventListener('click', () => deleteVaultFolder(f));
          grid.appendChild(card);
        });
      }
    } else {
      wrap.style.display = 'none';
    }
  }

  // Sync Customer Link "Save to Folder" dropdown
  const inFolderSel = $('in-vault-folder');
  if (inFolderSel) {
    const prev = inFolderSel.value;
    inFolderSel.innerHTML = `<option value="">📥 Vault (Unfiled)</option>` +
      state.vaultFolders.map((f) => `<option value="${escapeHtml(f.id)}">📁 ${escapeHtml(f.name)}</option>`).join('');
    if (prev && state.vaultFolders.some((f) => f.id === prev)) inFolderSel.value = prev;
  }
}

async function uploadAnyFilesToVault(fileList) {
  if (!fileList?.length) return;
  const activeFolderId = state.vaultFolderId !== 'all' && state.vaultFolderId !== 'unfiled' ? state.vaultFolderId : '';
  const folderName = state.vaultFolders.find((f) => f.id === activeFolderId)?.name;
  showToast(`Uploading ${fileList.length} file(s)...`);
  const payloadFiles = [];
  for (const f of Array.from(fileList)) {
    try {
      const dataUrl = f.type.startsWith('image/') && f.size > 2.5 * 1024 * 1024
        ? await compressImageFile(f, 1800, 0.88)
        : await readFileAsDataUrl(f);
      payloadFiles.push({ name: f.name || 'file', dataUrl });
    } catch {
      showToast(`Could not read ${f.name}`);
    }
  }
  if (!payloadFiles.length) return;

  const res = await fetch('/api/vault/upload-file', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ files: payloadFiles, folderId: activeFolderId }),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    showToast(data.error || 'Upload failed');
    return;
  }
  await fetchVault();
  showToast(`✅ Saved ${payloadFiles.length} file(s) permanently into ${folderName ? `"${folderName}"` : 'Job Vault'}!`);
}

async function saveDirectNoteToVault() {
  const title = ($('vault-note-title')?.value || '').trim();
  const note = ($('vault-note-body')?.value || '').trim();
  if (!title && !note) {
    showToast('Write a note title or text first');
    $('vault-note-title')?.focus();
    return;
  }
  const activeFolderId = state.vaultFolderId !== 'all' && state.vaultFolderId !== 'unfiled' ? state.vaultFolderId : '';
  const folderName = state.vaultFolders.find((f) => f.id === activeFolderId)?.name;
  const res = await fetch('/api/vault/save-note', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, note, folderId: activeFolderId }),
  });
  if (res.ok) {
    if ($('vault-note-title')) $('vault-note-title').value = '';
    if ($('vault-note-body')) $('vault-note-body').value = '';
    if ($('vault-add-note-bar')) $('vault-add-note-bar').style.display = 'none';
    await fetchVault();
    showToast(`📝 Note saved into ${folderName ? `"${folderName}"` : 'Job Vault'}!`);
  }
}

async function saveDirectLinkToVault() {
  const title = ($('vault-link-title')?.value || '').trim();
  const url = ($('vault-link-url')?.value || '').trim();
  if (!url) {
    showToast('Paste a link URL first');
    $('vault-link-url')?.focus();
    return;
  }
  const activeFolderId = state.vaultFolderId !== 'all' && state.vaultFolderId !== 'unfiled' ? state.vaultFolderId : '';
  const folderName = state.vaultFolders.find((f) => f.id === activeFolderId)?.name;
  const res = await fetch('/api/vault/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: uid('link'),
      kind: 'saved_link',
      title: title || url,
      ref: 'LINK',
      folderId: activeFolderId,
      status: 'Saved Link',
      sentLinks: [{ label: title || 'Saved Link', url }],
      summary: folderName ? `Saved in folder "${folderName}".` : 'Saved in Job Vault.',
    }),
  });
  if (res.ok) {
    if ($('vault-link-title')) $('vault-link-title').value = '';
    if ($('vault-link-url')) $('vault-link-url').value = '';
    if ($('vault-add-link-bar')) $('vault-add-link-bar').style.display = 'none';
    await fetchVault();
    showToast(`🔗 Link saved to ${folderName ? `"${folderName}"` : 'Job Vault'}!`);
  }
}

async function saveJobToVault(jobRecord, folderIdOverride = undefined) {
  if (!jobRecord) return;
  const sentLinks = [];
  if (jobRecord.share?.url) {
    sentLinks.push({
      label: 'Client Report Portal',
      url: jobRecord.share.url,
      createdAt: jobRecord.createdAt || new Date().toISOString(),
    });
  }
  const status = jobRecord.share?.approvedAt
    ? 'PM Approved'
    : jobRecord.sent
      ? 'Sent'
      : 'Completed';

  try {
    const payload = {
      id: jobRecord.id,
      kind: 'completed_job',
      report: jobRecord.report,
      sitePhotos: jobRecord.sitePhotos || [],
      paperworkImages: jobRecord.paperworkImages || [],
      sentLinks,
      sent: Boolean(jobRecord.sent),
      share: jobRecord.share || null,
      status,
      upsellPreviewDataUrl: jobRecord.upsellPreviewDataUrl || '',
      socialAdDataUrl: jobRecord.socialAdDataUrl || '',
    };
    if (folderIdOverride !== undefined) payload.folderId = folderIdOverride;

    const res = await fetch('/api/vault/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (res.ok && data.ok && data.entry) {
      const idx = state.vaultItems.findIndex((x) => x.id === data.entry.id);
      if (idx >= 0) state.vaultItems[idx] = data.entry;
      else state.vaultItems.unshift(data.entry);
      renderVault();
      updateSidebarStats();
    }
  } catch { /* ignore */ }
}

// Universal Folder Picker Modal — returns Promise<{ folderId, folderName } | null>
function chooseVaultFolder({ title = '🔐 Save to Vault — Choose Folder', currentFolderId = '' } = {}) {
  return new Promise(async (resolve) => {
    const modal = $('vault-picker-modal');
    const listEl = $('vpick-folder-list');
    const titleEl = $('vpick-title');
    const newInput = $('vpick-new-name');
    const createBtn = $('vpick-create-btn');
    const closeBtn = $('vpick-close');
    if (!modal || !listEl) return resolve({ folderId: '', folderName: 'Job Vault' });

    if (!state.vaultFolders.length) await fetchVault();
    if (titleEl) titleEl.textContent = title;
    if (newInput) newInput.value = '';

    const finish = (val) => {
      modal.classList.remove('open');
      closeBtn.onclick = null;
      createBtn.onclick = null;
      newInput.onkeydown = null;
      modal.onclick = null;
      resolve(val);
    };

    const renderPickerOptions = () => {
      listEl.innerHTML = '';
      // Option 1: Save directly in Vault (no folder / unfiled)
      const rootCard = document.createElement('div');
      rootCard.className = `vault-folder-card ${currentFolderId === '' ? 'active' : ''}`;
      rootCard.style.padding = '12px';
      rootCard.innerHTML = `
        <div class="vault-folder-icon" style="font-size:24px">📥</div>
        <div class="vault-folder-name" style="font-size:13.5px">Vault (No Folder)</div>
        <div class="vault-folder-meta">Put in a folder later</div>
      `;
      rootCard.addEventListener('click', () => finish({ folderId: '', folderName: 'Job Vault' }));
      listEl.appendChild(rootCard);

      // Existing custom folders
      state.vaultFolders.forEach((f) => {
        const cnt = state.vaultItems.filter((i) => i.folderId === f.id).length;
        const card = document.createElement('div');
        card.className = `vault-folder-card ${currentFolderId === f.id ? 'active' : ''}`;
        card.style.padding = '12px';
        card.innerHTML = `
          <div class="vault-folder-icon" style="font-size:24px">📁</div>
          <div class="vault-folder-name" style="font-size:13.5px" title="${escapeHtml(f.name)}">${escapeHtml(f.name)}</div>
          <div class="vault-folder-meta">${cnt} item${cnt === 1 ? '' : 's'}</div>
        `;
        card.addEventListener('click', () => finish({ folderId: f.id, folderName: f.name }));
        listEl.appendChild(card);
      });
    };

    const handleCreateAndPick = async () => {
      const name = (newInput?.value || '').trim();
      if (!name) {
        showToast('Type a folder name first');
        newInput?.focus();
        return;
      }
      createBtn.disabled = true;
      try {
        const res = await fetch('/api/vault/folders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Could not create folder');
        state.vaultFolders = data.folders || [];
        renderVault();
        finish({ folderId: data.folder.id, folderName: data.folder.name });
      } catch (err) {
        showToast(err.message);
      } finally {
        createBtn.disabled = false;
      }
    };

    renderPickerOptions();
    closeBtn.onclick = () => finish(null);
    createBtn.onclick = handleCreateAndPick;
    newInput.onkeydown = (e) => { if (e.key === 'Enter') handleCreateAndPick(); };
    modal.onclick = (e) => { if (e.target === modal) finish(null); };
    modal.classList.add('open');
  });
}

function badgeClass(tag) {
  const t = (tag || '').toLowerCase();
  if (t.includes('before')) return 'before';
  if (t.includes('after')) return 'after';
  if (t.includes('issue')) return 'issue';
  if (t.includes('during')) return 'during';
  return '';
}

async function refreshMarketingCanvas() {
  if (!state.currentJob) return;
  const job = state.currentJob;
  const photos = job.sitePhotos || [];
  const labels = job.report?.photoLabels || [];
  const beforePhoto = photos.find((p, i) => (labels[i]?.tag || p.tag || '').toLowerCase().includes('before')) || photos[0];
  const afterPhoto = photos.find((p, i) => (labels[i]?.tag || p.tag || '').toLowerCase().includes('after')) || photos[1];

  if (!$('marketing-canvas')) return;
  await renderMarketingGraphic({
    canvasEl: $('marketing-canvas'),
    beforeSrc: photoSrc(beforePhoto),
    afterSrc: photoSrc(afterPhoto),
    headline: $('social-headline')?.value || job.report?.socialPost?.headline || job.report?.jobTitle,
    suburb: job.report?.suburbOnly || 'Local Service Area',
    profile: state.profile,
  });
}

function normalizeLogoToJpeg(dataUrl, size = 320) {
  return new Promise((resolve) => {
    if (!dataUrl || typeof dataUrl !== 'string') return resolve('');
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, size, size);
        const scale = Math.min(size / img.width, size / img.height);
        const w = img.width * scale;
        const h = img.height * scale;
        ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.92));
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

async function generateVisualAsset(kind, btnEl, { tweakExisting = false } = {}) {
  const orig = btnEl?.textContent;
  if (kind === 'logo' && tweakExisting && !state.profile.logoDataUrl) {
    showToast('Upload or generate a logo first so AI can upgrade or edit it.');
    return;
  }
  if (btnEl) { btnEl.disabled = true; btnEl.textContent = tweakExisting ? '✨ Upgrading Logo...' : '✨ Generating...'; }
  try {
    let images = [];
    if (kind === 'logo' && tweakExisting && state.profile.logoDataUrl) {
      images = [{ name: 'current-logo.png', dataUrl: state.logoSourceForAi || state.profile.logoDataUrl }];
    } else if (kind === 'upsell_preview' && state.currentJob?.sitePhotos?.length) {
      const p0 = state.currentJob.sitePhotos[0];
      images = [{ ...p0, dataUrl: await ensureDataUrl(p0) }];
    } else if (kind === 'social_ad' && state.currentJob?.sitePhotos?.length) {
      images = await Promise.all(
        state.currentJob.sitePhotos.slice(0, 2).map(async (p) => ({ ...p, dataUrl: await ensureDataUrl(p) }))
      );
    }

    const liveProfile =
      kind === 'logo'
        ? {
            ...state.profile,
            businessName: $('set-biz-name')?.value.trim() || state.profile.businessName,
            tradeType: $('set-trade')?.value || state.profile.tradeType,
            accentColor: $('set-color')?.value || state.profile.accentColor,
          }
        : state.profile;

    const res = await fetch('/api/image/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind,
        profile: liveProfile,
        report: state.currentJob?.report || {},
        images,
        customPrompt:
          kind === 'logo'
            ? ($('logo-ai-prompt')?.value || '').trim()
            : kind === 'social_ad'
              ? ($('social-headline')?.value || '').trim()
              : '',
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Could not generate graphic');

    if (kind === 'logo') {
      state.logoSourceForAi = data.dataUrl;
      state.profile.logoDataUrl = await normalizeLogoToJpeg(data.dataUrl, 320);
      saveCurrentProfile(true);
      refreshLogoPreview();
      const box = $('logo-preview-box');
      if (box) {
        box.style.borderColor = '#f59e0b';
        box.style.borderStyle = 'solid';
        box.style.boxShadow = '0 0 0 4px rgba(245, 158, 11, 0.28)';
      }
      if (state.currentJob) renderReportView(state.currentJob);
      showToast(tweakExisting ? '✨ Logo upgraded! Click on the logo to view it large.' : '✨ Custom logo ready! Click on the logo to view it large.');
    } else if (kind === 'upsell_preview' && state.currentJob) {
      state.currentJob.upsellPreviewDataUrl = data.dataUrl;
      await saveJobToVault(state.currentJob);
      renderReportView(state.currentJob);
      showToast('✨ Upgrade preview added to PDF & saved to Vault!');
    } else if (kind === 'social_ad' && state.currentJob) {
      state.currentJob.socialAdDataUrl = data.dataUrl;
      await saveJobToVault(state.currentJob);
      if ($('marketing-canvas')) $('marketing-canvas').style.display = 'none';
      if ($('marketing-nb3-img')) {
        $('marketing-nb3-img').src = data.dataUrl;
        $('marketing-nb3-img').style.display = 'block';
      }
      showToast('✨ Studio marketing ad ready & saved to Vault!');
    }
  } catch (err) {
    showToast(`Error: ${err.message}`);
  } finally {
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = orig; }
  }
}

function renderReportView(job) {
  $('report-empty').style.display = 'none';
  $('report-ready').style.display = 'block';

  const r = job.report;
  const p = state.profile;
  document.documentElement.style.setProperty('--brand-pdf', p.accentColor || '#d97706');

  const traceGrid = $('agent-trace-grid');
  traceGrid.innerHTML = '';
  (r.agentTrace || []).forEach((t) => {
    const div = document.createElement('div');
    div.className = 'agent-chip';
    div.innerHTML = `<strong>${escapeHtml(t.agent)}</strong>${escapeHtml(t.finding)}`;
    traceGrid.appendChild(div);
  });

  renderShareStrip(job);

  $('pdf-biz-name').textContent = p.businessName || 'Set Business Name in Profile';
  $('pdf-biz-meta').textContent = [p.tradeType, p.license, p.phone, p.email].filter(Boolean).join(' • ');
  const logoEl = $('pdf-logo');
  if (p.logoDataUrl) { logoEl.src = p.logoDataUrl; logoEl.style.display = 'block'; }
  else { logoEl.style.display = 'none'; }

  $('pdf-ref').textContent = r.workOrderRef || 'JOB-REPORT';
  $('pdf-status').textContent = r.status || 'Completed';
  $('pdf-title').textContent = r.jobTitle || 'Job Completion Report';
  $('pdf-address').textContent = r.propertyAddress || '—';
  $('pdf-client').textContent = r.clientName || '—';
  $('pdf-date').textContent = r.dateCompleted || new Date().toISOString().slice(0, 10);
  $('pdf-tech').textContent = p.techName || 'Technician';
  $('pdf-summary').textContent = r.executiveSummary || '';
  $('pdf-issue').textContent = r.issueFound || '';

  const workUl = $('pdf-work-list');
  workUl.innerHTML = '';
  (r.workCompleted || []).forEach((item) => {
    const li = document.createElement('li');
    li.className = 'editable';
    li.contentEditable = 'true';
    li.textContent = item;
    workUl.appendChild(li);
  });

  const matBody = $('pdf-materials-body');
  matBody.innerHTML = '';
  const mats = r.materialsUsed || [];
  $('pdf-materials-section').style.display = mats.length ? 'block' : 'none';
  mats.forEach((m) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="editable" contenteditable="true">${escapeHtml(m.item)}</td>
      <td class="editable" contenteditable="true">${escapeHtml(m.qty || '1')}</td>
      <td class="editable" contenteditable="true">${escapeHtml(m.source || '')}</td>
      <td class="editable" contenteditable="true">${escapeHtml(m.sellPrice || m.cost || '—')}</td>
    `;
    matBody.appendChild(tr);
  });

  const testUl = $('pdf-testing-list');
  testUl.innerHTML = '';
  (r.testingAndHandover || []).forEach((item) => {
    const li = document.createElement('li');
    li.className = 'editable';
    li.contentEditable = 'true';
    li.textContent = item;
    testUl.appendChild(li);
  });

  const careGuide = r.careAndOperationGuide || [];
  const careUl = $('pdf-care-list');
  careUl.innerHTML = '';
  $('pdf-care-section').style.display = careGuide.length ? 'block' : 'none';
  careGuide.forEach((item) => {
    const li = document.createElement('li');
    li.className = 'editable';
    li.contentEditable = 'true';
    li.textContent = item;
    careUl.appendChild(li);
  });

  const upsell = r.upsellOpportunity;
  if (upsell?.detected) {
    $('pdf-upsell-section').style.display = 'block';
    $('pdf-upsell-title').textContent = upsell.title || 'Recommended Preventive Work';
    $('pdf-upsell-price').textContent = upsell.ballparkPrice || '';
    $('pdf-upsell-reason').textContent = upsell.reason || '';
    $('pdf-upsell-reply').textContent = upsell.quickApproveReply || '';
    if (job.upsellPreviewDataUrl) {
      $('pdf-upsell-preview-img').src = job.upsellPreviewDataUrl;
      $('pdf-upsell-preview-wrap').style.display = 'block';
    } else {
      $('pdf-upsell-preview-wrap').style.display = 'none';
    }
  } else {
    $('pdf-upsell-section').style.display = 'none';
  }

  const photosGrid = $('pdf-photos-grid');
  photosGrid.innerHTML = '';
  const photos = job.sitePhotos || [];
  $('pdf-photos-section').style.display = photos.length ? 'block' : 'none';
  photos.forEach((photo, idx) => {
    const labelInfo = (r.photoLabels || []).find((l) => l.index === idx) || {
      tag: photo.tag && photo.tag !== 'Auto' ? photo.tag : idx === 0 ? 'Before' : 'After',
      caption: `Job site photo #${idx + 1}`,
      autoCallout: null,
    };
    const card = document.createElement('div');
    card.className = 'report-photo-card';
    card.innerHTML = `
      <div class="report-photo-wrap">
        <img src="${photoSrc(photo)}" alt="${escapeHtml(labelInfo.caption)}" />
        <span class="photo-badge ${badgeClass(labelInfo.tag)}">${escapeHtml(labelInfo.tag)}</span>
        <button class="photo-markup-btn no-print" type="button">🎯 Annotate / Blur</button>
      </div>
      <div class="report-photo-caption editable" contenteditable="true">${escapeHtml(labelInfo.caption)}</div>
    `;
    card.querySelector('.photo-markup-btn').addEventListener('click', () => {
      state.annotatingTarget = { source: 'report', index: idx };
      annotator.open({ dataUrl: photoSrc(photo), callout: labelInfo.autoCallout || null });
    });
    photosGrid.appendChild(card);
  });

  $('pdf-footer-tech').textContent = p.techName || 'Technician';
  $('pdf-footer-biz').textContent = p.businessName || '';
  $('pdf-footer-contact').textContent = [p.phone, p.email].filter(Boolean).join(' • ');

  const pa = r.profitAudit || {};
  $('profit-cap-banner').innerHTML = pa.approvedCap > 0
    ? `<div class="alert-box ${pa.withinCap ? 'ok' : ''}"><strong>Spending Cap Audit:</strong> ${escapeHtml(pa.capStatus)}</div>`
    : '';
  $('profit-alerts').innerHTML = (pa.unbilledAlerts || [])
    .map((a) => `<div class="alert-box">⚠️ <strong>Profit Catch:</strong> ${escapeHtml(a)}</div>`)
    .join('');

  $('profit-kpis').innerHTML = `
    <div class="kpi-card amber"><small>Est. Invoice (Ex GST)</small><strong>${fmtMoney(pa.subtotalExGst)}</strong></div>
    <div class="kpi-card"><small>Parts Cost → Sell (+${pa.markupPct || 35}%)</small><strong>${fmtMoney(pa.materialsCostTotal)} → ${fmtMoney(pa.materialsSellTotal)}</strong></div>
    <div class="kpi-card good"><small>Gross Profit (${pa.grossMarginPct || 0}%)</small><strong>${fmtMoney(pa.grossProfit)}</strong></div>
    <div class="kpi-card good"><small>Unbilled Parts Caught</small><strong>${fmtMoney(pa.recoveredDollars)}</strong></div>
  `;

  const pBody = $('profit-table-body');
  pBody.innerHTML = '';
  pBody.innerHTML += `<tr><td>Service Callout &amp; Attendance</td><td>1</td><td>Standard Rate</td><td>—</td><td><strong>${fmtMoney(pa.calloutFee)}</strong></td></tr>`;
  pBody.innerHTML += `<tr><td>Trade Labour (${pa.laborHours || 1.5} hrs @ ${fmtMoney(pa.hourlyRate)}/hr)</td><td>${pa.laborHours || 1.5}</td><td>Standard Rate</td><td>—</td><td><strong>${fmtMoney(pa.laborTotal)}</strong></td></tr>`;
  mats.forEach((m) => {
    const buyBtns = renderSupplierBuyChipsHtml(m.item, {
      tradeType: state.profile.tradeType,
      country: state.profile.country || 'AU',
      max: 2,
    });
    pBody.innerHTML += `<tr>
      <td>${escapeHtml(m.item)} ${m.unbilledRisk ? '<span class="unbilled-pill">CAUGHT UNBILLED</span>' : ''}<div class="supplier-chip-bar" style="margin-top:4px">${buyBtns}</div></td>
      <td>${escapeHtml(m.qty)}</td>
      <td>${escapeHtml(m.source)}</td>
      <td>${escapeHtml(m.cost)}</td>
      <td><strong>${escapeHtml(m.sellPrice)}</strong></td>
    </tr>`;
  });
  $('profit-csv-box').value = pa.billingCsv || '';

  $('email-to').value = r.clientEmail?.to || r.clientContact || '';
  $('email-subject').value = r.clientEmail?.subject || `Job Completed — ${r.workOrderRef}`;
  $('email-body').value = r.clientEmail?.body || '';
  updateMailtoLink();
  $('sms-body').value = r.reviewSms || '';

  if ($('social-headline')) {
    $('social-headline').value = r.socialPost?.headline || r.jobTitle || '';
    if ($('social-caption')) $('social-caption').value = [r.socialPost?.caption || '', r.socialPost?.hashtags || ''].filter(Boolean).join('\n\n');
    if (job.socialAdDataUrl && $('marketing-canvas') && $('marketing-nb3-img')) {
      $('marketing-canvas').style.display = 'none';
      $('marketing-nb3-img').src = job.socialAdDataUrl;
      $('marketing-nb3-img').style.display = 'block';
    } else if ($('marketing-canvas') && $('marketing-nb3-img')) {
      $('marketing-nb3-img').style.display = 'none';
      $('marketing-canvas').style.display = 'block';
      refreshMarketingCanvas();
    }
  }

  $('pw-raw-summary').textContent = r.paperworkExtracted?.rawSummary || 'Paperwork extracted.';
  const kvGrid = $('pw-kv-grid');
  kvGrid.innerHTML = '';
  (r.paperworkExtracted?.keyFields || []).forEach((kv) => {
    const div = document.createElement('div');
    div.className = 'kv-card';
    div.innerHTML = `<small>${escapeHtml(kv.label)}</small><strong>${escapeHtml(kv.value)}</strong>`;
    kvGrid.appendChild(div);
  });
  const pwThumbs = $('pw-source-thumbs');
  pwThumbs.innerHTML = '';
  (job.paperworkImages || []).forEach((img) => {
    const c = document.createElement('div');
    c.className = 'thumb-card';
    c.innerHTML = `<img src="${photoSrc(img)}" alt="${escapeHtml(img.name)}" /><div class="thumb-footer"><span class="thumb-label">🧾 ${escapeHtml(img.name)}</span></div>`;
    pwThumbs.appendChild(c);
  });

  const checklist = $('zbf-checklist');
  checklist.innerHTML = '';
  (r.zeroBackAndForthChecks || []).forEach((item) => {
    const row = document.createElement('div');
    row.className = `check-item ${item.ok ? 'ok' : 'warn'}`;
    row.innerHTML = `<span class="check-icon">${item.ok ? '✓' : '!'}</span><span>${escapeHtml(item.label)}</span>`;
    checklist.appendChild(row);
  });

  $('btn-mark-sent').textContent = job.sent ? '✅ Marked Sent' : '✓ Mark Sent';
}

function updateMailtoLink() {
  const to = encodeURIComponent($('email-to').value.trim());
  const sub = encodeURIComponent($('email-subject').value.trim());
  const body = encodeURIComponent($('email-body').value.trim());
  $('btn-mailto').href = `mailto:${to}?subject=${sub}&body=${body}`;
}

function buildStandaloneReportHtml() {
  if (!state.currentJob) return '';
  const clone = $('report-sheet').cloneNode(true);
  clone.querySelectorAll('.no-print').forEach((el) => el.remove());
  const ref = ($('pdf-ref').textContent || 'report').replace(/[^a-zA-Z0-9-_]/g, '_');
  const brandColor = state.profile.accentColor || '#d97706';

  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8" /><title>Job Report — ${escapeHtml(ref)}</title>
<style>
:root{--brand-pdf:${brandColor}}body{margin:24px;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;color:#111827}
.report-sheet{max-width:820px;margin:0 auto;background:#fff;border-radius:10px;overflow:hidden;border:1px solid #e5e7eb}
.report-banner{background:#111827;color:#fff;padding:22px 26px;display:flex;align-items:center;justify-content:space-between;border-bottom:5px solid var(--brand-pdf)}
.report-biz-wrap{display:flex;align-items:center;gap:14px}.report-logo{width:48px;height:48px;object-fit:contain}.report-biz-name{font-size:19px;font-weight:800}.report-biz-meta{font-size:12px;color:#cbd5e1}
.report-doc-tag{text-align:right}.doc-type{font-size:10.5px;font-weight:800;text-transform:uppercase;color:#fbbf24}.doc-ref{font-size:17px;font-weight:800;font-family:monospace}
.doc-status{display:inline-block;margin-top:4px;background:#065f46;color:#d1fae5;font-size:11px;font-weight:700;padding:3px 9px;border-radius:999px}
.report-body{padding:24px 26px}.report-job-title{margin:0 0 14px;font-size:20px;font-weight:800}
.meta-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:10px 16px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px 14px;margin-bottom:18px}
.meta-item label{display:block;font-size:10px;font-weight:800;text-transform:uppercase;color:#64748b}
.report-section{margin-bottom:18px}.report-section h3{margin:0 0 8px;font-size:12px;font-weight:800;text-transform:uppercase;color:#475569;border-bottom:1.5px solid #e2e8f0;padding-bottom:4px}
.report-section p,.report-list{font-size:13.5px;color:#1e293b;line-height:1.5}.materials-table{width:100%;border-collapse:collapse;font-size:13px}
.materials-table th{text-align:left;background:#f1f5f9;padding:7px 10px;border:1px solid #e2e8f0;font-size:11px;text-transform:uppercase}.materials-table td{padding:7px 10px;border:1px solid #e2e8f0}
.upsell-pdf-box{background:#fffbeb;border:1.5px solid #f59e0b;border-radius:9px;padding:13px 15px}
.report-photos-grid{display:grid;grid-template-columns:repeat(2,1fr);gap:12px}.report-photo-card{border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;background:#f8fafc}
.report-photo-wrap{position:relative}.report-photo-card img{width:100%;height:190px;object-fit:cover;display:block}
.photo-badge{position:absolute;top:8px;left:8px;padding:3px 9px;border-radius:5px;font-size:10.5px;font-weight:800;color:#fff;background:#0f172a;text-transform:uppercase}
.photo-badge.before{background:#dc2626}.photo-badge.after{background:#059669}.report-photo-caption{padding:8px 10px;font-size:12.5px}
.report-footer{margin-top:20px;padding-top:12px;border-top:1.5px solid #e2e8f0;display:flex;justify-content:space-between;font-size:12px;color:#475569}
</style></head><body>${clone.outerHTML.replace(/\scontenteditable="true"/g, '')}</body></html>`;
}

function downloadStandaloneReport() {
  if (!state.currentJob) return;
  const fullDoc = buildStandaloneReportHtml();
  const ref = ($('pdf-ref').textContent || 'report').replace(/[^a-zA-Z0-9-_]/g, '_');
  const blob = new Blob([fullDoc], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `SnapTrades-Report-${ref}.html`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('Downloaded standalone branded HTML report!');
}

function renderBatchQueue() {
  const list = $('batch-list');
  const kpis = $('batch-summary-kpis');
  if (!list || !kpis) return;
  if ($('btn-run-batch')) $('btn-run-batch').disabled = state.batchQueue.length === 0;
  updateSidebarStats();

  if (state.batchResults.length > 0) {
    const totalRev = state.batchResults.reduce((s, r) => s + Number(r.report?.profitAudit?.subtotalExGst || 0), 0);
    const totalCaught = state.batchResults.reduce((s, r) => s + Number(r.report?.profitAudit?.recoveredDollars || 0), 0);
    kpis.style.display = 'grid';
    kpis.innerHTML = `
      <div class="kpi-card good"><small>Jobs Cleared in Batch</small><strong>${state.batchResults.length} Jobs</strong></div>
      <div class="kpi-card amber"><small>Total Billable Value</small><strong>${fmtMoney(totalRev)}</strong></div>
      <div class="kpi-card good"><small>Unbilled Parts Caught</small><strong>${fmtMoney(totalCaught)}</strong></div>
      <div class="kpi-card"><small>Evening Admin Saved</small><strong>${(state.batchResults.length * 0.85).toFixed(1)} hrs</strong></div>
    `;

    list.innerHTML = '';
    state.batchResults.forEach((res) => {
      const r = res.report;
      const card = document.createElement('div');
      card.className = 'history-card';
      card.innerHTML = `
        <div>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap">
            <strong style="font-size:14.5px">${escapeHtml(r.jobTitle)}</strong>
            <span class="step-tag">${escapeHtml(r.workOrderRef)}</span>
            <span style="color:#6ee7b7; font-size:12px; font-weight:700">${fmtMoney(r.profitAudit?.subtotalExGst)} billable</span>
            ${r.profitAudit?.recoveredDollars > 0 ? `<span class="unbilled-pill">+$${r.profitAudit.recoveredDollars.toFixed(2)} caught</span>` : ''}
          </div>
          <div class="history-meta">📍 ${escapeHtml(r.propertyAddress)} • 👤 ${escapeHtml(r.clientName)}</div>
        </div>
        <div style="display:flex; gap:8px">
          <button class="btn btn-primary btn-sm open-batch-btn" type="button">Open Full Report</button>
          <button class="btn btn-secondary btn-sm copy-batch-email" type="button">📋 Copy Email</button>
        </div>
      `;
      card.querySelector('.open-batch-btn').addEventListener('click', () => {
        state.currentJob = res;
        renderReportView(res);
        switchTab('workspace');
        switchSubtab('pdf');
      });
      card.querySelector('.copy-batch-email').addEventListener('click', async () => {
        await navigator.clipboard.writeText(`Subject: ${r.clientEmail?.subject}\n\n${r.clientEmail?.body}`);
        showToast(`Copied email for ${r.workOrderRef}!`);
      });
      list.appendChild(card);
    });
    return;
  }

  kpis.style.display = 'none';
  if (!state.batchQueue.length) {
    list.innerHTML = `<div class="card empty-state">Queue is empty. Drag &amp; drop work orders, job cards, or receipts above to clear your entire day's paperwork in one pass.</div>`;
    return;
  }

  list.innerHTML = '';
  state.batchQueue.forEach((q, i) => {
    const card = document.createElement('div');
    card.className = 'history-card';
    card.innerHTML = `
      <div>
        <strong>#${i + 1} — ${escapeHtml(q.label || 'Queued Job')}</strong>
        <div class="history-meta">🧾 ${(q.paperworkImages || []).length} paperwork image(s)</div>
      </div>
      <button class="btn btn-ghost btn-sm" type="button">Remove</button>
    `;
    card.querySelector('button').addEventListener('click', () => {
      state.batchQueue.splice(i, 1);
      renderBatchQueue();
    });
    list.appendChild(card);
  });
}

async function runBatchProcessor() {
  if (!state.batchQueue.length) return;
  const btn = $('btn-run-batch');
  btn.disabled = true;
  btn.textContent = '⏳ Clearing Batch...';
  try {
    const res = await fetch('/api/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobs: state.batchQueue,
        profile: state.profile,
        audience: state.audience,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Batch processing failed');
    state.batchResults = [];
    for (const item of data.results) {
      const record = {
        id: uid('job'),
        createdAt: new Date().toISOString(),
        sent: false,
        share: null,
        report: item.report,
        sitePhotos: item.sitePhotos || [],
        paperworkImages: item.paperworkImages || [],
      };
      await saveJobToVault(record);
      state.batchResults.push(record);
    }
    state.batchQueue = [];
    renderBatchQueue();
    showToast(`🚀 Cleared ${state.batchResults.length} jobs & saved to Vault!`);
  } catch (err) {
    showToast(`Batch error: ${err.message}`);
  } finally {
    btn.disabled = state.batchQueue.length === 0;
    btn.textContent = '🚀 Process Entire Batch';
  }
}

function vaultKindMeta(kind) {
  if (kind === 'customer_link') return { icon: '🔗', label: 'Customer Link', color: '#7dd3fc' };
  if (kind === 'saved_link') return { icon: '🔗', label: 'Saved Link', color: '#7dd3fc' };
  if (kind === 'saved_parts_list') return { icon: '🛒', label: 'Parts & Buy Links', color: '#38bdf8' };
  if (kind === 'saved_photos') return { icon: '📸', label: 'Saved Photos', color: '#38bdf8' };
  if (kind === 'saved_file') return { icon: '📎', label: 'Saved File', color: '#a78bfa' };
  if (kind === 'saved_note') return { icon: '📝', label: 'Saved Note', color: '#fde68a' };
  if (kind === 'cleaned_doc') return { icon: '✨', label: 'Cleaned Paperwork', color: '#a78bfa' };
  if (kind === 'receipt') return { icon: '🧤', label: 'Receipt / BAS', color: '#34d399' };
  if (kind === 'quote') return { icon: '💰', label: 'Quote', color: '#fbbf24' };
  if (kind === 'runsheet') return { icon: '🚐', label: 'Run Sheet', color: '#7dd3fc' };
  if (kind === 'takeoff') return { icon: '📐', label: 'Material Takeoff', color: '#6ee7b7' };
  if (kind === 'customer_submission') return { icon: '📥', label: 'Customer Photos', color: '#fbbf24' };
  if (kind === 'variation_link') return { icon: '✍️', label: 'Variation Link', color: '#c4b5fd' };
  if (kind === 'invoice') return { icon: '🧾', label: 'Invoice', color: '#fbbf24' };
  return { icon: '📄', label: 'Completed Job', color: '#6ee7b7' };
}

function openVaultJobInWorkspace(entry) {
  if (!entry?.report) return;
  const upsellImg = (entry.extraPhotos || []).find((p) => (p.tag || '').toLowerCase().includes('upgrade'));
  const socialImg = (entry.extraPhotos || []).find((p) => (p.tag || '').toLowerCase().includes('marketing'));
  const job = {
    id: entry.id,
    createdAt: entry.createdAt,
    sent: Boolean(entry.sent || entry.status === 'Sent'),
    share: entry.share || null,
    report: entry.report,
    sitePhotos: (entry.photos || []).map((p) => ({ ...p, dataUrl: p.url || p.dataUrl })),
    paperworkImages: (entry.paperworkPhotos || []).map((p) => ({ ...p, dataUrl: p.url || p.dataUrl })),
    upsellPreviewDataUrl: upsellImg?.url || '',
    socialAdDataUrl: socialImg?.url || '',
  };
  state.currentJob = job;
  renderReportView(job);
  switchTab('workspace');
  switchSubtab('pdf');
  showToast(`Opened ${entry.ref || entry.title} from Vault`);
}

function renderVault() {
  const container = $('vault-content');
  if (!container) return;
  const q = ($('vault-search')?.value || '').trim().toLowerCase();
  const filter = state.vaultFilter || 'all';
  renderVaultFoldersBar();
  updateSidebarStats();

  const matchesFolder = (item) => {
    // Inside a specific folder: ONLY show items inside that folder
    if (state.vaultFolderId !== 'all' && state.vaultFolderId !== 'unfiled') {
      return item.folderId === state.vaultFolderId;
    }
    // At Vault root: if actively searching, search across all folders; otherwise ONLY show Unfiled items
    // (anything put inside a folder stays hidden inside that folder until you open it!)
    if (q) return true;
    return !item.folderId;
  };

  const matchesSearch = (item) => {
    if (!q) return true;
    const hay = [
      item.title,
      item.ref,
      item.clientName,
      item.address,
      item.summary,
      item.status,
      ...(item.sentLinks || []).map((l) => `${l.label} ${l.url}`),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  };

  const searched = state.vaultItems.filter((item) => matchesFolder(item) && matchesSearch(item));

  // PHOTO VAULT VIEW: flat visual gallery of every saved photo across all past jobs & links
  if (filter === 'photos') {
    const allPhotos = [];
    searched.forEach((item) => {
      const group = [
        ...(item.photos || []).map((p) => ({ ...p, category: p.tag || 'Site Photo' })),
        ...(item.paperworkPhotos || []).map((p) => ({ ...p, category: 'Paperwork' })),
        ...(item.extraPhotos || []).map((p) => ({ ...p, category: p.tag || 'Visual' })),
      ];
      group.forEach((p) => {
        const src = photoSrc(p);
        if (!src) return;
        allPhotos.push({
          src,
          name: p.name || 'photo.jpg',
          category: p.category,
          jobTitle: item.title || 'Saved Job',
          ref: item.ref || '',
          date: item.dateCompleted || (item.createdAt || '').slice(0, 10),
        });
      });
    });

    if (!allPhotos.length) {
      container.innerHTML = `<div class="card empty-state">No saved photos in your Vault yet. Photos from completed jobs, paperwork scans, customer links, and variations are automatically stored here.</div>`;
      return;
    }

    container.innerHTML = `
      <div class="vault-photo-gallery">
        ${allPhotos
          .map(
            (p) => `
          <div class="vault-photo-tile">
            <a href="${escapeHtml(p.src)}" target="_blank" title="Open full size">
              <img src="${escapeHtml(p.src)}" alt="${escapeHtml(p.name)}" loading="lazy" />
            </a>
            <div class="vault-photo-meta">
              <div style="font-weight:700; color:var(--text); overflow:hidden; text-overflow:ellipsis; white-space:nowrap" title="${escapeHtml(p.jobTitle)}">${escapeHtml(p.jobTitle)}</div>
              <div style="margin-top:2px; display:flex; justify-content:space-between; align-items:center; gap:6px">
                <span>${escapeHtml(p.category)} • ${escapeHtml(p.date)}</span>
                <a href="${escapeHtml(p.src)}" download="${escapeHtml(p.name)}" style="color:#7dd3fc; font-weight:700; text-decoration:none">⬇️ Save</a>
              </div>
            </div>
          </div>`
          )
          .join('')}
      </div>
    `;
    return;
  }

  // LIST VIEWS: All / Completed Jobs / Invoices / Links / Files & Notes
  const filtered = searched.filter((item) => {
    if (filter === 'jobs') return item.kind === 'completed_job';
    if (filter === 'invoices') return item.kind === 'invoice' || item.kind === 'receipt';
    if (filter === 'links') return (item.sentLinks || []).length > 0 || item.kind === 'customer_link' || item.kind === 'saved_link' || item.kind === 'variation_link';
    if (filter === 'files') return item.kind === 'saved_file' || item.kind === 'saved_note' || item.kind === 'cleaned_doc' || item.kind === 'receipt' || (item.files || []).length > 0;
    return true;
  });

  if (!filtered.length) {
    const activeFolderObj = state.vaultFolders.find((f) => f.id === state.vaultFolderId);
    if (!activeFolderObj && !q && state.vaultFolders.length > 0 && state.vaultItems.length > 0) {
      // Everything is neatly filed inside folders — don't clutter root with an empty-state box!
      container.innerHTML = '';
      return;
    }
    const emptyMsg = activeFolderObj
      ? `Folder "${escapeHtml(activeFolderObj.name)}" is ready — drag & drop any file above, click 📤 Upload Any File, 📝 Add Note, or 🔗 Add Link to put items in here.`
      : q
        ? `No matching items found for "${escapeHtml(q)}".`
        : 'No unfiled items. Click any folder above to open it, or create a folder and save jobs, invoices, files, and links into it.';
    container.innerHTML = `<div class="card empty-state">${emptyMsg}</div>`;
    return;
  }

  const listWrap = document.createElement('div');
  listWrap.className = 'history-list';
  const vaultBulkBar = document.createElement('div');
  vaultBulkBar.className = 'bulk-bar';
  vaultBulkBar.innerHTML = `
    <label class="bulk-select-label"><input type="checkbox" class="bulk-cb" id="vault-select-all" /> Select All (<span id="vault-sel-count">0</span>/${filtered.length})</label>
    <button class="btn btn-danger btn-sm" type="button" id="vault-bulk-del" disabled>🗑️ Delete Selected</button>
  `;
  listWrap.appendChild(vaultBulkBar);
  if (state.vaultFolderId === 'all' && !q) {
    const heading = document.createElement('div');
    heading.style.cssText = 'font-size:11.5px; font-weight:800; text-transform:uppercase; color:var(--text-muted); margin-bottom:2px; letter-spacing:0.06em';
    heading.textContent = '📥 Unfiled Items (Not in a Folder Yet)';
    listWrap.appendChild(heading);
  }

  filtered.forEach((item) => {
    const km = vaultKindMeta(item.kind);
    const allItemPhotos = [
      ...(item.photos || []),
      ...(item.paperworkPhotos || []),
      ...(item.extraPhotos || []),
    ].filter((p) => photoSrc(p));

    const linksHtml = (item.sentLinks || []).length
      ? `<div style="margin-top:10px; display:grid; gap:6px">
          ${item.sentLinks
            .map(
              (lnk, li) => `
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; background:rgba(56,189,248,0.08); border:1px solid rgba(56,189,248,0.28); border-radius:8px; padding:7px 10px; font-size:12px">
              <div style="min-width:0; word-break:break-all">
                <strong style="color:#7dd3fc">${escapeHtml(lnk.label || 'Sent Link')}:</strong>
                <a href="${escapeHtml(lnk.url)}" target="_blank" style="color:#e2e8f0; margin-left:4px">${escapeHtml(lnk.url)}</a>
              </div>
              <div style="display:flex; gap:6px; flex-shrink:0">
                <button class="btn btn-secondary btn-sm vault-copy-link" type="button" data-url="${escapeHtml(lnk.url)}">📋 Copy</button>
                <a class="btn btn-ghost btn-sm" href="${escapeHtml(lnk.url)}" target="_blank">↗️ Open</a>
              </div>
            </div>`
            )
            .join('')}
        </div>`
      : '';

    const filesHtml = (item.files || []).length
      ? `<div style="margin-top:10px; display:grid; gap:6px">
          ${item.files
            .map(
              (f) => `
            <div class="vault-file-pill">
              <div style="min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap">
                <strong>📎 ${escapeHtml(f.name)}</strong>
                ${f.size ? `<span style="color:var(--text-muted); margin-left:6px">(${fmtBytes(f.size)})</span>` : ''}
              </div>
              <div style="display:flex; gap:6px; flex-shrink:0">
                <a class="btn btn-secondary btn-sm" href="${escapeHtml(f.url)}" target="_blank">↗️ Open</a>
                <a class="btn btn-primary btn-sm" href="${escapeHtml(f.url)}" download="${escapeHtml(f.name)}">⬇️ Download</a>
              </div>
            </div>`
            )
            .join('')}
        </div>`
      : '';

    const photosHtml = allItemPhotos.length
      ? `<div class="thumb-grid" style="margin-top:10px; grid-template-columns:repeat(auto-fill, minmax(90px, 1fr))">
          ${allItemPhotos
            .slice(0, 8)
            .map(
              (p) => `
            <div class="thumb-card">
              <a href="${escapeHtml(photoSrc(p))}" class="${item.kind === 'logo' ? 'vault-logo-zoom' : item.kind === 'receipt' ? 'vault-receipt-zoom' : ''}" data-zoom-src="${escapeHtml(photoSrc(p))}" data-zoom-title="${escapeHtml(item.title || 'Receipt Photo')}" target="_blank" title="${item.kind === 'logo' ? 'Click to view large logo' : item.kind === 'receipt' ? 'Click to zoom receipt photo' : 'Open full photo'}">
                <img src="${escapeHtml(photoSrc(p))}" alt="${escapeHtml(p.name || 'Photo')}" style="height:76px; ${item.kind === 'logo' ? 'object-fit:contain; background:#fff; padding:4px; cursor:zoom-in' : item.kind === 'receipt' ? 'cursor:zoom-in' : ''}" loading="lazy" />
              </a>
              <div class="thumb-footer">
                <span class="thumb-label">${escapeHtml(p.tag || p.name || 'Photo')}</span>
                <a href="${escapeHtml(photoSrc(p))}" download="${escapeHtml(p.name || 'photo.jpg')}" style="color:#7dd3fc; font-size:11px; text-decoration:none" title="Download">⬇️</a>
              </div>
            </div>`
            )
            .join('')}
        </div>`
      : '';

    const currentFolderObj = state.vaultFolders.find((f) => f.id === item.folderId);
    const folderBtnHtml = currentFolderObj
      ? `<button class="btn btn-secondary btn-sm vault-move-folder-btn" type="button" title="Move to another folder">📁 ${escapeHtml(currentFolderObj.name)}</button>`
      : `<button class="btn btn-purple btn-sm vault-move-folder-btn" type="button" title="Put this item into a folder">📁 Put in Folder</button>`;

    const card = document.createElement('div');
    card.className = 'card';
    card.style.padding = '15px 16px';
    card.innerHTML = `
      <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:12px; flex-wrap:wrap">
        <div style="min-width:0; flex:1; display:flex; align-items:flex-start; gap:10px">
          <input type="checkbox" class="bulk-cb vault-item-cb" data-id="${escapeHtml(item.id)}" aria-label="Select item" style="margin-top:3px" />
          <div style="min-width:0; flex:1">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap">
            <span class="step-tag" style="color:${km.color}">${km.icon} ${km.label}</span>
            <strong style="font-size:15px">${escapeHtml(item.title || 'Saved Item')}</strong>
            ${item.ref ? `<span class="step-tag">${escapeHtml(item.ref)}</span>` : ''}
            ${item.status ? `<span style="font-size:11.5px; font-weight:700; color:#6ee7b7">● ${escapeHtml(item.status)}</span>` : ''}
          </div>
          <div class="history-meta" style="margin-top:5px">
            ${item.clientName ? `👤 ${escapeHtml(item.clientName)} • ` : ''}${item.address ? `📍 ${escapeHtml(item.address)} • ` : ''}${item.amount ? `💰 ${escapeHtml(item.amount)} • ` : ''}📅 ${escapeHtml(item.dateCompleted || (item.createdAt || '').slice(0, 10))}${allItemPhotos.length ? ` • 📸 ${allItemPhotos.length} photo(s)` : ''}
          </div>
          ${item.summary ? `<div style="font-size:12.5px; color:var(--text-muted); margin-top:6px; line-height:1.45; white-space:pre-wrap">${escapeHtml(item.summary)}</div>` : ''}
          </div>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center; flex-shrink:0">
          ${folderBtnHtml}
          ${item.kind === 'completed_job' && item.report ? '<button class="btn btn-primary btn-sm vault-open-btn" type="button">📄 Open Report</button>' : ''}
          ${item.kind === 'cleaned_doc' && item.report ? '<button class="btn btn-primary btn-sm vault-open-clean-btn" type="button">✨ Open Cleaned Doc</button>' : ''}
          ${item.kind === 'invoice' && item.report ? '<button class="btn btn-primary btn-sm vault-open-inv-btn" type="button">🧾 Open Invoice</button>' : ''}
          ${item.kind === 'quote' && item.report ? '<button class="btn btn-primary btn-sm vault-open-quote-btn" type="button">💰 Open Quote</button>' : ''}
          ${item.kind === 'takeoff' && item.report ? '<button class="btn btn-primary btn-sm vault-open-takeoff-btn" type="button">📐 Open Takeoff</button>' : ''}
          ${item.kind === 'runsheet' && item.report ? '<button class="btn btn-primary btn-sm vault-open-runsheet-btn" type="button">🚐 Open Run Sheet</button>' : ''}
          ${(item.kind === 'customer_submission' || item.kind === 'customer_link') && (allItemPhotos.length || (item.summary && !item.summary.startsWith('Waiting for customer'))) ? '<button class="btn btn-primary btn-sm vault-load-btn" type="button">🖥️ Load Into Report</button>' : ''}
          ${allItemPhotos.length ? '<button class="btn btn-secondary btn-sm vault-dl-photos" type="button">💾 Save Photos</button>' : ''}
          ${item.smsInvite ? '<button class="btn btn-secondary btn-sm vault-copy-sms" type="button">💬 Copy SMS</button>' : ''}
          <button class="btn btn-danger btn-sm vault-del-btn" type="button">🗑️ Delete</button>
        </div>
      </div>
      ${filesHtml}
      ${linksHtml}
      ${photosHtml}
    `;

    card.querySelector('.vault-move-folder-btn')?.addEventListener('click', async () => {
      const picked = await chooseVaultFolder({
        title: `📁 Put "${item.title || 'Item'}" in Folder`,
        currentFolderId: item.folderId || '',
      });
      if (!picked) return;
      const r = await fetch(`/api/vault/${encodeURIComponent(item.id)}/folder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderId: picked.folderId }),
      });
      if (r.ok) {
        item.folderId = picked.folderId;
        renderVault();
        showToast(`📁 Moved into "${picked.folderName}"!`);
      }
    });

    card.querySelectorAll('.vault-logo-zoom').forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        openLogoLightbox(a.dataset.zoomSrc || a.getAttribute('href'));
      });
    });
    card.querySelectorAll('.vault-receipt-zoom').forEach((a) => {
      a.addEventListener('click', (e) => {
        e.preventDefault();
        const modal = $('receipt-zoom-modal');
        const img = $('receipt-zoom-img');
        const titleEl = $('receipt-zoom-title');
        const src = a.dataset.zoomSrc || a.getAttribute('href');
        if (modal && img && src) {
          img.src = src;
          if (titleEl) titleEl.textContent = `🧤 ${a.dataset.zoomTitle || 'Receipt Photo'}`;
          modal.dataset.currentSrc = src;
          modal.classList.add('open');
        }
      });
    });
    card.querySelector('.vault-open-btn')?.addEventListener('click', () => openVaultJobInWorkspace(item));
    card.querySelector('.vault-open-clean-btn')?.addEventListener('click', () => {
      window.__sitesnapTools?.openSavedCleanDoc?.(item.report);
    });
    card.querySelector('.vault-open-inv-btn')?.addEventListener('click', () => {
      window.__sitesnapTools?.openSavedInvoice?.(item.report);
    });
    card.querySelector('.vault-open-quote-btn')?.addEventListener('click', () => {
      window.__sitesnapTools?.openSavedQuote?.(item.report);
    });
    card.querySelector('.vault-open-takeoff-btn')?.addEventListener('click', () => {
      switchTab('agent');
      if ($('agent-input')) $('agent-input').value = `Show me a summary of my saved Material Takeoff "${item.title || ''}"`;
      showToast('Opened AI Assistant for your saved Takeoff!');
    });
    card.querySelector('.vault-open-runsheet-btn')?.addEventListener('click', () => {
      switchTab('calendar');
      showToast('Opened Calendar for your job schedule!');
    });
    card.querySelector('.vault-load-btn')?.addEventListener('click', () => {
      state.sitePhotos = (item.photos || []).map((p) => ({ id: uid('sp'), name: p.name || 'customer.jpg', tag: 'Before', url: p.url, dataUrl: p.url }));
      state.voiceNote = `Client: ${item.clientName || ''} at ${item.address || ''}. ${item.summary || ''}`.trim();
      $('voice-note').value = state.voiceNote;
      renderPhotoThumbs();
      switchTab('workspace');
      showToast('Loaded vaulted customer photos into Job Report!');
    });
    card.querySelector('.vault-dl-photos')?.addEventListener('click', () => {
      allItemPhotos.forEach((p, idx) => {
        setTimeout(() => {
          const a = document.createElement('a');
          a.href = photoSrc(p);
          a.download = p.name || `vault-photo-${idx + 1}.jpg`;
          a.click();
        }, idx * 180);
      });
      showToast(`💾 Saving ${allItemPhotos.length} photo(s)...`);
    });
    card.querySelector('.vault-copy-sms')?.addEventListener('click', async () => {
      await navigator.clipboard.writeText(item.smsInvite);
      showToast('Copied SMS invite!');
    });
    card.querySelectorAll('.vault-copy-link').forEach((b) => {
      b.addEventListener('click', async () => {
        await navigator.clipboard.writeText(b.dataset.url || '');
        showToast('Link copied!');
      });
    });
    card.querySelector('.vault-del-btn')?.addEventListener('click', async () => {
      if (!confirm(`Move "${item.title || 'this item'}" to the Recycle Bin?\n\nYou can retrieve it anytime from the Recycle Bin, or permanently delete it there.`)) return;
      const r = await fetch(`/api/vault/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      if (r.ok) {
        state.vaultItems = state.vaultItems.filter((x) => x.id !== item.id);
        renderVault();
        updateSidebarStats();
        fetchRecycleBin();
        window.__sitesnapTools?.refreshCustomerLinks?.();
        showToast('🗑️ Moved to Recycle Bin (restore anytime)');
      }
    });

    listWrap.appendChild(card);
  });

  container.innerHTML = '';
  container.appendChild(listWrap);

  const vAll = listWrap.querySelector('#vault-select-all');
  const vCnt = listWrap.querySelector('#vault-sel-count');
  const vDel = listWrap.querySelector('#vault-bulk-del');
  const vCbs = () => Array.from(listWrap.querySelectorAll('.vault-item-cb'));
  const syncVaultBulk = () => {
    const cbs = vCbs();
    const sel = cbs.filter((cb) => cb.checked);
    cbs.forEach((cb) => cb.closest('.card')?.classList.toggle('bulk-selected', cb.checked));
    if (vCnt) vCnt.textContent = String(sel.length);
    if (vAll) vAll.checked = cbs.length > 0 && sel.length === cbs.length;
    if (vDel) {
      vDel.disabled = sel.length === 0;
      vDel.textContent = sel.length ? `🗑️ Delete Selected (${sel.length})` : '🗑️ Delete Selected';
    }
  };
  vAll?.addEventListener('change', () => {
    vCbs().forEach((cb) => { cb.checked = vAll.checked; });
    syncVaultBulk();
  });
  vCbs().forEach((cb) => cb.addEventListener('change', syncVaultBulk));
  vDel?.addEventListener('click', async () => {
    const ids = vCbs().filter((cb) => cb.checked).map((cb) => cb.dataset.id).filter(Boolean);
    if (!ids.length) return;
    if (!confirm(`Move ${ids.length} selected item(s) to the Recycle Bin?\n\nYou can restore them anytime from the Recycle Bin.`)) return;
    vDel.disabled = true;
    vDel.textContent = 'Deleting...';
    let removed = 0;
    for (const id of ids) {
      const r = await fetch(`/api/vault/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (r.ok) removed++;
    }
    await fetchVault();
    await fetchRecycleBin();
    window.__sitesnapTools?.refreshCustomerLinks?.();
    window.__tradieSnapSaas?.refreshHomeDashboard?.();
    showToast(`🗑️ Moved ${removed} item(s) to Recycle Bin!`);
  });
}

function updateBinBadge() {
  const count = state.recycleBinItems.length;
  const sideBadge = $('bin-badge');
  if (sideBadge) {
    sideBadge.textContent = String(count);
    sideBadge.style.display = count > 0 ? 'inline-block' : 'none';
  }
  const inlineCount = $('vault-bin-count-inline');
  if (inlineCount) inlineCount.textContent = count > 0 ? `(${count})` : '';
  const emptyBtn = $('btn-empty-bin');
  if (emptyBtn) emptyBtn.style.display = count > 0 ? 'inline-flex' : 'none';
}

async function fetchRecycleBin() {
  try {
    const res = await fetch('/api/recycle-bin');
    const data = await res.json();
    if (res.ok && data.ok) {
      state.recycleBinItems = Array.isArray(data.items) ? data.items : [];
      updateBinBadge();
      renderRecycleBin();
    }
  } catch { /* ignore */ }
}

function formatDeletedWhen(iso) {
  if (!iso) return '';
  try {
    const dt = new Date(iso);
    return dt.toLocaleString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  } catch {
    return String(iso).slice(0, 16);
  }
}

function renderRecycleBin() {
  const container = $('bin-content');
  if (!container) return;
  updateBinBadge();

  const q = ($('bin-search')?.value || '').trim().toLowerCase();
  const filtered = state.recycleBinItems.filter((entry) => {
    if (state.binFilter === 'intake') {
      if (entry.binType !== 'intake_link' && entry.binType !== 'intake_lead') return false;
    } else if (state.binFilter !== 'all' && entry.binType !== state.binFilter) {
      return false;
    }
    if (!q) return true;
    const hay = `${entry.title || ''} ${entry.subtitle || ''} ${entry.category || ''}`.toLowerCase();
    return hay.includes(q);
  });

  if (!filtered.length) {
    container.innerHTML = `
      <div class="card empty-state">
        <div style="font-size:40px">🗑️</div>
        <h3 style="color:var(--text)">${state.recycleBinItems.length ? 'No matching deleted items' : 'Recycle Bin is empty'}</h3>
        <p>${state.recycleBinItems.length ? 'Try clearing your search or switching filters.' : 'Anything you delete from Job Vault, Folders, Calendar, or Customer Links will land safely here so you can restore it anytime — or permanently delete it when you are sure.'}</p>
      </div>
    `;
    return;
  }

  const listWrap = document.createElement('div');
  listWrap.style.display = 'grid';
  listWrap.style.gap = '10px';
  const binBulkBar = document.createElement('div');
  binBulkBar.className = 'bulk-bar';
  binBulkBar.style.marginBottom = '0';
  binBulkBar.innerHTML = `
    <label class="bulk-select-label"><input type="checkbox" class="bulk-cb" id="bin-select-all" /> Select All (<span id="bin-sel-count">0</span>/${filtered.length})</label>
    <div style="display:flex; gap:6px; flex-wrap:wrap">
      <button class="btn btn-success btn-sm" type="button" id="bin-bulk-restore" disabled>♻️ Restore Selected</button>
      <button class="btn btn-danger btn-sm" type="button" id="bin-bulk-del" disabled>🔥 Delete Permanently</button>
    </div>
  `;
  listWrap.appendChild(binBulkBar);

  filtered.forEach((entry) => {
    const card = document.createElement('div');
    card.className = 'card';
    card.style.padding = '14px 16px';
    card.innerHTML = `
      <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:12px; flex-wrap:wrap">
        <div style="min-width:0; flex:1; display:flex; align-items:flex-start; gap:10px">
          <input type="checkbox" class="bulk-cb bin-item-cb" data-id="${escapeHtml(entry.binId)}" aria-label="Select deleted item" style="margin-top:3px" />
          <div style="min-width:0; flex:1">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap">
            <span class="step-tag" style="color:#fde68a">${escapeHtml(entry.icon || '📄')} ${escapeHtml(entry.category || 'Deleted Item')}</span>
            <strong style="font-size:15px">${escapeHtml(entry.title || 'Deleted Item')}</strong>
          </div>
          ${entry.subtitle ? `<div style="font-size:12.5px; color:var(--text-muted); margin-top:5px">${escapeHtml(entry.subtitle)}</div>` : ''}
          <div style="font-size:11.5px; color:var(--text-dim); margin-top:6px">🗑️ Deleted ${escapeHtml(formatDeletedWhen(entry.deletedAt))}</div>
          </div>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center; flex-shrink:0">
          <button class="btn btn-success btn-sm bin-restore-btn" type="button">♻️ Restore</button>
          <button class="btn btn-danger btn-sm bin-perm-del-btn" type="button">🗑️ Delete Permanently</button>
        </div>
      </div>
    `;

    card.querySelector('.bin-restore-btn')?.addEventListener('click', async () => {
      const r = await fetch(`/api/recycle-bin/${encodeURIComponent(entry.binId)}/restore`, { method: 'POST' });
      const d = await r.json();
      if (r.ok && d.ok) {
        state.recycleBinItems = d.items || state.recycleBinItems.filter((x) => x.binId !== entry.binId);
        renderRecycleBin();
        await fetchVault();
        window.__sitesnapCalendar?.refreshCalendar?.();
        window.__expensesTracker?.refreshExpenses?.();
        window.__sitesnapTools?.refreshCustomerLinks?.();
        window.__tradieSnapSaas?.refreshHomeDashboard?.();
        showToast(`♻️ Restored "${entry.title || 'item'}"!`);
      } else {
        showToast(d.error || 'Could not restore item');
      }
    });

    card.querySelector('.bin-perm-del-btn')?.addEventListener('click', async () => {
      if (!confirm(`PERMANENTLY delete "${entry.title || 'this item'}"?\n\nThis will erase it forever and cannot be undone.`)) return;
      const r = await fetch(`/api/recycle-bin/${encodeURIComponent(entry.binId)}`, { method: 'DELETE' });
      const d = await r.json();
      if (r.ok && d.ok) {
        state.recycleBinItems = d.items || state.recycleBinItems.filter((x) => x.binId !== entry.binId);
        renderRecycleBin();
        showToast('🔥 Permanently deleted');
      }
    });

    listWrap.appendChild(card);
  });

  container.innerHTML = '';
  container.appendChild(listWrap);

  const bAll = listWrap.querySelector('#bin-select-all');
  const bCnt = listWrap.querySelector('#bin-sel-count');
  const bRest = listWrap.querySelector('#bin-bulk-restore');
  const bDel = listWrap.querySelector('#bin-bulk-del');
  const bCbs = () => Array.from(listWrap.querySelectorAll('.bin-item-cb'));
  const syncBinBulk = () => {
    const cbs = bCbs();
    const sel = cbs.filter((cb) => cb.checked);
    cbs.forEach((cb) => cb.closest('.card')?.classList.toggle('bulk-selected', cb.checked));
    if (bCnt) bCnt.textContent = String(sel.length);
    if (bAll) bAll.checked = cbs.length > 0 && sel.length === cbs.length;
    if (bRest) {
      bRest.disabled = sel.length === 0;
      bRest.textContent = sel.length ? `♻️ Restore Selected (${sel.length})` : '♻️ Restore Selected';
    }
    if (bDel) {
      bDel.disabled = sel.length === 0;
      bDel.textContent = sel.length ? `🔥 Delete Permanently (${sel.length})` : '🔥 Delete Permanently';
    }
  };
  bAll?.addEventListener('change', () => {
    bCbs().forEach((cb) => { cb.checked = bAll.checked; });
    syncBinBulk();
  });
  bCbs().forEach((cb) => cb.addEventListener('change', syncBinBulk));
  bRest?.addEventListener('click', async () => {
    const ids = bCbs().filter((cb) => cb.checked).map((cb) => cb.dataset.id).filter(Boolean);
    if (!ids.length) return;
    bRest.disabled = true;
    bRest.textContent = 'Restoring...';
    let restored = 0;
    for (const id of ids) {
      const r = await fetch(`/api/recycle-bin/${encodeURIComponent(id)}/restore`, { method: 'POST' });
      if (r.ok) restored++;
    }
    await fetchRecycleBin();
    await fetchVault();
    window.__sitesnapCalendar?.refreshCalendar?.();
    window.__expensesTracker?.refreshExpenses?.();
    window.__sitesnapTools?.refreshCustomerLinks?.();
    window.__tradieSnapSaas?.refreshHomeDashboard?.();
    showToast(`♻️ Restored ${restored} item(s)!`);
  });
  bDel?.addEventListener('click', async () => {
    const ids = bCbs().filter((cb) => cb.checked).map((cb) => cb.dataset.id).filter(Boolean);
    if (!ids.length) return;
    if (!confirm(`PERMANENTLY delete ${ids.length} selected item(s)?\n\nThis will erase them forever and cannot be undone.`)) return;
    bDel.disabled = true;
    bDel.textContent = 'Deleting...';
    let deleted = 0;
    for (const id of ids) {
      const r = await fetch(`/api/recycle-bin/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (r.ok) deleted++;
    }
    await fetchRecycleBin();
    showToast(`🔥 Permanently deleted ${deleted} item(s)`);
  });
}

function applyCountryUi(code) {
  const rule = getCountryRule(code);
  const isUS = rule.code === 'US';
  document.title = isUS
    ? 'SnapTrades — AI Trade Office for US Contractors'
    : 'SnapTrades — AI Trade Office for Australian Tradies';
  const setTxt = (id, v) => { const el = $(id); if (el) el.textContent = v; };
  const setPh = (id, v) => { const el = $(id); if (el) el.placeholder = v; };
  if ($('set-country')) $('set-country').value = rule.code;
  setTxt('lbl-set-bizid', rule.bizIdLabel);
  setPh('set-license', rule.bizIdPlaceholder);
  setTxt('lbl-set-bankcode', rule.bankCodeLabel);
  setPh('set-bank-bsb', rule.bankCodePlaceholder);
  setTxt('lbl-set-bankacc', rule.bankAccLabel);
  setPh('set-bank-acc-num', rule.bankAccPlaceholder);
  if ($('set-bank-acc-name-group')) $('set-bank-acc-name-group').style.display = isUS ? 'none' : '';
  if ($('set-bank-bsb-group')) $('set-bank-bsb-group').style.display = isUS ? 'none' : '';
  if ($('set-bank-acc-num-group')) $('set-bank-acc-num-group').style.display = isUS ? 'none' : '';
  setTxt('lbl-set-instantpay', isUS ? 'Zelle / Venmo / Cash App (Phone, Email or @handle)' : 'PayID (Phone / Email / ABN)');
  setPh('set-payid', rule.instantPayPlaceholder);
  setTxt('lbl-set-hourly', `Hourly Rate (${rule.symbol}/hr ${rule.currency})`);
  const pmSel = $('set-payment-method');
  if (pmSel && pmSel.options.length >= 4) {
    pmSel.options[0].hidden = isUS;
    pmSel.options[0].disabled = isUS;
    pmSel.options[1].hidden = isUS;
    pmSel.options[1].disabled = isUS;
    pmSel.options[0].text = `🏦⚡ Both (${rule.payBothLabel})`;
    pmSel.options[1].text = `🏦 Bank Transfer Only (${rule.payBankLabel})`;
    pmSel.options[2].text = `⚡ ${rule.payInstantLabel}`;
    pmSel.options[3].text = `💵 ${rule.cashLabel}`;
    if (isUS && (pmSel.value === 'both' || pmSel.value === 'bank')) {
      pmSel.value = 'payid';
      state.profile.paymentMethod = 'payid';
    }
  }
  setTxt('lbl-inv-tax', `${rule.taxName} (%)`);
  setTxt('lbl-inv-bsb', rule.bankCodeLabel);
  setPh('inv-bsb', rule.bankCodePlaceholder);
  setTxt('lbl-inv-acc', rule.bankAccLabel);
  setPh('inv-acc-num', rule.bankAccPlaceholder);
  setTxt('lbl-inv-payid', isUS ? 'Zelle / Venmo / Cash App (Phone, Email or @handle)' : 'PayID (Phone, Email, or ABN)');
  setPh('inv-payid', rule.instantPayPlaceholder);
  setTxt('lbl-inv-pm-both', rule.payBothLabel);
  setTxt('lbl-inv-pm-bank', rule.payBankLabel);
  setTxt('lbl-inv-pm-instant', rule.payInstantLabel);
  setTxt('lbl-inv-pm-cash', isUS ? 'Check / Cash / Card' : 'Cash / Card');
  if ($('inv-pm-pill-both')) $('inv-pm-pill-both').style.display = isUS ? 'none' : '';
  if ($('inv-pm-pill-bank')) $('inv-pm-pill-bank').style.display = isUS ? 'none' : '';
  if ($('inv-pay-method-pills')) $('inv-pay-method-pills').style.gridTemplateColumns = isUS ? 'repeat(2, minmax(0, 1fr))' : 'repeat(4, minmax(0, 1fr))';
  if (isUS && $('inv-bank-fields')) $('inv-bank-fields').style.display = 'none';
  setTxt('lbl-exp-kpi-total', `Total Purchases (inc ${rule.taxName})`);
  setTxt('lbl-exp-kpi-gst', `Estimated ${rule.taxName} Included`);
  setTxt('lbl-exp-kpi-exgst', `Ex-${rule.taxName} Deductions`);
  setTxt('lbl-exp-f-total', `Total Inc ${rule.taxName} (${rule.symbol} ${rule.currency}) *`);
  setTxt('lbl-exp-f-gst', `${rule.taxName} Amount (${rule.symbol} ${rule.currency})`);
  setTxt('lbl-exp-f-abn', `Supplier ${rule.bizIdLabel}`);
  setTxt('lbl-exp-desc', `Snap faded ${rule.supplierExamples} or supplier receipts. AI pulls out Supplier, ${rule.bizIdLabel}, Date, Total & ${rule.taxName} for an accountant-ready CSV summary. Confirm all figures with your ${rule.taxBody}.`);
  setTxt('ob-lbl-bizid', `2. ${rule.bizIdLabel} or ${rule.instantPayLabel} (for Invoices)`);
  setPh('ob-abn-payid', rule.bizIdPlaceholder);
  setTxt('ob-lbl-hourly', `3. Hourly Rate (${rule.symbol} ${rule.currency})`);
  setTxt('ob-footer-note', isUS ? 'You can add Zelle/Venmo, logo & QuickBooks anytime later in Settings.' : 'You can add BSB, logo & Xero anytime later in Settings.');
  setTxt('pw-brand-sub', isUS ? 'snaptrades.io · US Contractor AI Office' : 'snaptrades.io · Australian Trade AI Office');
  setPh('pw-email', isUS ? 'you@yourtrade.com' : 'you@yourtrade.com.au');
  setTxt('fb-lbl-suburb', isUS ? 'City / State (Optional)' : 'Suburb / State (Optional)');
  setPh('fb-suburb', isUS ? 'e.g. Austin, TX' : 'e.g. Norwood SA');
  setTxt(
    'fb-allow-public-lbl',
    isUS
      ? 'Okay to show my first name, trade & city on SnapTrades.io'
      : 'Okay to show my first name, trade & suburb on SnapTrades.io',
  );
  setPh(
    'home-ai-input',
    isUS
      ? 'Tell AI to do anything... e.g. "Create an invoice for Sarah for 2 hrs + $110 kitchen faucet and save to Sarah folder"'
      : 'Tell AI to do anything... e.g. "Create an invoice for Sarah for 2 hrs + $110 mixer tap and save to Sarah folder"',
  );
  if ($('first-win-desc')) {
    $('first-win-desc').innerHTML = isUS
      ? 'Tap <strong>Speak</strong> below and say a quick job (e.g. <em>"Invoice Sarah, 2 hrs labor plus $110 faucet"</em>) to see your PDF invoice &amp; QuickBooks push in 15 seconds.'
      : 'Tap <strong>Speak</strong> below and say a quick job (e.g. <em>"Invoice Sarah, 2 hrs labour plus $110 tap"</em>) to see your PDF invoice &amp; Xero draft in 15 seconds.';
  }
  setTxt(
    'agent-card-desc',
    isUS
      ? 'Tell it anything in plain English (or attach messy paperwork/photos) — it chains real actions automatically: creates folders, builds invoices, quotes, customer links, cleans paperwork, finds US suppliers, and files everything into your Vault.'
      : 'Tell it anything in plain English (or attach messy paperwork/photos) — it chains real actions automatically: creates folders, builds invoices, quotes, customer links, cleans paperwork, finds AU suppliers, and files everything into your Vault.',
  );
  if ($('agent-welcome-body')) {
    $('agent-welcome-body').innerHTML = isUS
      ? 'Tell me whatever you need done — for example: <em>"Create an invoice for Dave at 412 Oak Ridge Rd Austin for 3 hours electrical work + $140 breaker &amp; outlet parts, make a folder called Dave Austin, and save the invoice inside it."</em><br/><br/>I\'ll build it, create the folder, file everything automatically, and hand you 1-click buttons to open or download it.'
      : 'Tell me whatever you need done — for example: <em>"Create an invoice for Dave at 8 Park Rd for 3 hours electrical work + $140 Clipsal parts, make a folder called Dave Park Rd, and save the invoice inside it."</em><br/><br/>I\'ll build it, create the folder, file everything automatically, and hand you 1-click buttons to open or download it.';
  }
  const setChip = (id, label, prompt) => {
    const el = $(id);
    if (!el) return;
    el.textContent = label;
    el.dataset.agentPrompt = prompt;
  };
  setChip(
    'agent-chip-inv',
    '🧾 Invoice + Folder',
    isUS
      ? 'Create an invoice for Sarah at 412 Oak Ridge Rd Austin for replacing a leaking kitchen faucet (2 hrs labor + $110 faucet), create a folder called Sarah Austin, and save the invoice into that folder'
      : 'Create an invoice for Sarah at 14 King St Norwood for replacing a leaking kitchen mixer tap (2 hrs labour + $110 tap), create a folder called Sarah Norwood, and save the invoice into that folder',
  );
  setChip(
    'agent-chip-quote',
    "🔥 Can't-Resist Quote",
    isUS
      ? "Make a can't-resist quote for Dave to replace his water heater for $1,450 before tax, with free safety check & clean-up included"
      : "Make a can't-resist quote for Dave to replace his hot water system for $1,450 ex GST, with free safety check & clean-up included",
  );
  setChip(
    'agent-chip-rec',
    isUS ? '🧤 Log Receipt & Tax' : '🧤 Log Receipt & GST',
    isUS
      ? 'Log this receipt into my receipt and sales tax summary and save a copy in a folder called Tax Receipts 2026'
      : 'Log this receipt into my receipt and GST summary and save a copy in a folder called Tax Receipts 2026',
  );
  setChip(
    'agent-chip-csv',
    isUS ? '📊 Receipt & Tax CSV' : '📊 Receipt & GST CSV',
    isUS
      ? 'Show my quarterly sales tax receipt summary and give me the CPA CSV download'
      : 'Show my quarterly GST receipt summary and give me the accountant CSV download',
  );
  document.querySelectorAll('.subtab-btn[data-tab="expenses"]').forEach((btn) => {
    btn.textContent = isUS ? '🧤 Receipts & Tax' : '🧤 Receipts & GST';
  });
  setTxt('lbl-exp-ledger-title', isUS ? '📊 Tax & CPA Expense Ledger' : '📊 BAS & Accountant Ledger');
  setTxt(
    'lbl-exp-ledger-desc',
    isUS
      ? 'Filter by US Tax Year (Jan 1 – Dec 31) quarter and export a clean CSV for your CPA.'
      : 'Filter by Australian Financial Year (1 Jul – 30 Jun) quarter and export a clean CSV for your bookkeeper.',
  );
  setTxt('btn-exp-export-csv', isUS ? '⬇️ Export CPA / Tax CSV' : '⬇️ Export BAS / Accountant CSV');
  setPh('exp-f-supplier', isUS ? 'e.g. Home Depot' : 'e.g. Bunnings Warehouse');
  setPh('exp-f-gst', isUS ? '0.00' : 'Auto 1/11th');
  setPh(
    'exp-voice-note',
    isUS
      ? 'e.g. Sarah Austin kitchen faucet, paid on business Visa...'
      : 'e.g. Sarah Norwood kitchen mixer, paid on business Visa...',
  );
  setTxt('conn-card-title', isUS ? '🔗 Connect QuickBooks Online' : '🔗 Connect Xero Accounting');
  setTxt(
    'conn-card-desc',
    isUS
      ? '1-click push unsent Invoices straight into QuickBooks Online. 1-click PDF invoice, quote & job report emails already work automatically — no Gmail setup needed.'
      : '1-click push Draft Invoices straight into Xero. 1-click PDF invoice, quote & job report emails already work automatically — no Gmail setup needed.',
  );
  if ($('conn-card-xero')) $('conn-card-xero').style.display = isUS ? 'none' : 'grid';
  if ($('conn-card-qbo')) $('conn-card-qbo').style.display = isUS ? 'grid' : 'none';
  setTxt('home-tile-inv-sub', isUS ? 'PDF + QuickBooks + Email' : 'PDF + Xero + Email');
  if ($('inv-push-xero')) $('inv-push-xero').style.display = isUS ? 'none' : '';
  if ($('inv-push-qbo')) $('inv-push-qbo').style.display = isUS ? '' : 'none';
  setTxt(
    'mc-card-desc',
    isUS
      ? 'Missed a call on a job? Send a 1-tap text back with your Customer Photo Link so the homeowner sends photos & address instead of calling the next guy.'
      : 'Missed a call on the tools? Send a 1-tap text back with your Customer Photo Link so the homeowner sends photos & suburb instead of calling the next guy.',
  );
  window.__sitesnapTools?.refreshMissedCallTemplate?.();
  window.__expensesTracker?.refreshCountryUi?.();
  window.__sitesnapTools?.syncInvoicePaymentFromProfile?.();
  applyTradeUi(state.profile.tradeType, state.profile.country);
  window.__sitesnapTools?.refreshSupplierChips?.();
}

function getTradeExample(tradeType = '', isUS = false) {
  const t = String(tradeType || '').toLowerCase();
  const addr = isUS ? '412 Oak Ridge Rd Austin' : '14 King St Norwood';
  const folder = isUS ? 'Sarah Austin' : 'Sarah Norwood';
  const labor = isUS ? 'labor' : 'labour';
  const taxEx = isUS ? 'before tax' : 'ex GST';
  if (t.includes('paint') || t.includes('plaster')) {
    return {
      short: `2 hrs ${labor} + $110 interior paint`,
      invNote: isUS
        ? 'Prepped, patched, primed & painted living room walls (2 coats), 3 hrs labor + $145 paint & supplies...'
        : 'Prepped, patched, primed & painted living room walls (2 coats), 3 hrs labour + $145 paint & supplies...',
      agentPrompt: `Create an invoice for Sarah at ${addr} for repainting the living room walls (3 hrs ${labor} + $145 paint), create a folder called ${folder}, and save the invoice into that folder`,
      quotePrompt: `Make a can't-resist quote for Dave to repaint 2 bedrooms and the hallway for $1,850 ${taxEx}, with full masking & clean-up included`,
      welcome: `Create an invoice for Sarah at ${addr} for 3 hours painting work + $145 paint & supplies, make a folder called ${folder}, and save the invoice inside it.`,
    };
  }
  if (t.includes('electr') || t.includes('solar')) {
    return {
      short: `2 hrs ${labor} + $140 breaker & switch parts`,
      invNote: isUS
        ? 'Replaced circuit breaker & 2 outlets, tested safety ground, 2 hrs labor + $140 parts...'
        : 'Replaced RCBO breaker & 2 power points, tested circuit safety, 2 hrs labour + $140 parts...',
      agentPrompt: `Create an invoice for Sarah at ${addr} for installing 2 outlets and a breaker (2 hrs ${labor} + $140 parts), create a folder called ${folder}, and save the invoice into that folder`,
      quotePrompt: `Make a can't-resist quote for Dave to upgrade his electrical panel for $1,450 ${taxEx}, with full safety test included`,
      welcome: `Create an invoice for Sarah at ${addr} for 2 hours electrical work + $140 breaker & switch parts, make a folder called ${folder}, and save the invoice inside it.`,
    };
  }
  if (t.includes('carpent') || t.includes('build')) {
    return {
      short: `3 hrs ${labor} + $180 timber & hardware`,
      invNote: isUS
        ? 'Built custom pantry shelving & hung interior door, 3 hrs labor + $180 lumber & hardware...'
        : 'Hung internal door & fitted timber framing, 3 hrs labour + $180 timber & fixings...',
      agentPrompt: `Create an invoice for Sarah at ${addr} for carpentry repairs (3 hrs ${labor} + $180 materials), create a folder called ${folder}, and save the invoice into that folder`,
      quotePrompt: `Make a can't-resist quote for Dave to repair the deck boards and railings for $1,650 ${taxEx}, with site clean-up included`,
      welcome: `Create an invoice for Sarah at ${addr} for 3 hours carpentry work + $180 materials, make a folder called ${folder}, and save the invoice inside it.`,
    };
  }
  if (t.includes('roof') || t.includes('steel')) {
    return {
      short: `3 hrs ${labor} + $220 flashing & sealants`,
      invNote: `Replaced damaged roof flashing & resealed ridge caps, 3 hrs ${labor} + $220 materials...`,
      agentPrompt: `Create an invoice for Sarah at ${addr} for roof flashing repair (3 hrs ${labor} + $220 materials), create a folder called ${folder}, and save the invoice into that folder`,
      quotePrompt: `Make a can't-resist quote for Dave for roof leak repair & resealing for $1,250 ${taxEx}, with full water-tight inspection included`,
      welcome: `Create an invoice for Sarah at ${addr} for 3 hours roofing repair + $220 materials, make a folder called ${folder}, and save the invoice inside it.`,
    };
  }
  if (t.includes('hvac') || t.includes('refrig')) {
    return {
      short: `2 hrs ${labor} + $160 capacitor & service parts`,
      invNote: `Serviced AC unit, cleared drain line & replaced capacitor, 2 hrs ${labor} + $160 parts...`,
      agentPrompt: `Create an invoice for Sarah at ${addr} for AC service & capacitor replacement (2 hrs ${labor} + $160 parts), create a folder called ${folder}, and save the invoice into that folder`,
      quotePrompt: `Make a can't-resist quote for Dave for a full AC tune-up & ductwork seal for $890 ${taxEx}, with performance test included`,
      welcome: `Create an invoice for Sarah at ${addr} for 2 hours HVAC service + $160 parts, make a folder called ${folder}, and save the invoice inside it.`,
    };
  }
  if (t.includes('til') || t.includes('floor')) {
    return {
      short: `4 hrs ${labor} + $210 tile adhesive & grout`,
      invNote: `Laid replacement floor tiles, grouted & sealed joints, 4 hrs ${labor} + $210 adhesive & grout...`,
      agentPrompt: `Create an invoice for Sarah at ${addr} for regrouting & tile replacement (4 hrs ${labor} + $210 materials), create a folder called ${folder}, and save the invoice into that folder`,
      quotePrompt: `Make a can't-resist quote for Dave to retile the shower base for $1,550 ${taxEx}, with waterproofing check included`,
      welcome: `Create an invoice for Sarah at ${addr} for 4 hours tiling work + $210 adhesive & grout, make a folder called ${folder}, and save the invoice inside it.`,
    };
  }
  if (t.includes('landscap') || t.includes('fenc')) {
    return {
      short: `4 hrs ${labor} + $260 fencing panels & posts`,
      invNote: `Replaced damaged fence posts & levelled garden edging, 4 hrs ${labor} + $260 materials...`,
      agentPrompt: `Create an invoice for Sarah at ${addr} for fence repair & yard tidy (4 hrs ${labor} + $260 materials), create a folder called ${folder}, and save the invoice into that folder`,
      quotePrompt: `Make a can't-resist quote for Dave to replace 12m of side fencing for $2,100 ${taxEx}, with old fence removal included`,
      welcome: `Create an invoice for Sarah at ${addr} for 4 hours fencing & landscaping + $260 materials, make a folder called ${folder}, and save the invoice inside it.`,
    };
  }
  if (t.includes('concret') || t.includes('civil')) {
    return {
      short: `4 hrs ${labor} + $320 concrete & mesh`,
      invNote: `Formed, poured & trowelled pathway slab repair, 4 hrs ${labor} + $320 concrete & mesh...`,
      agentPrompt: `Create an invoice for Sarah at ${addr} for concrete path repair (4 hrs ${labor} + $320 materials), create a folder called ${folder}, and save the invoice into that folder`,
      quotePrompt: `Make a can't-resist quote for Dave to pour a new concrete pad for $2,400 ${taxEx}, with full clean-up included`,
      welcome: `Create an invoice for Sarah at ${addr} for 4 hours concreting + $320 materials, make a folder called ${folder}, and save the invoice inside it.`,
    };
  }
  if (t.includes('weld') || t.includes('fabric')) {
    return {
      short: `3 hrs ${labor} + $150 steel & consumables`,
      invNote: `Cut, welded & painted gate hinge bracket, 3 hrs ${labor} + $150 steel & consumables...`,
      agentPrompt: `Create an invoice for Sarah at ${addr} for steel gate welding repair (3 hrs ${labor} + $150 steel), create a folder called ${folder}, and save the invoice into that folder`,
      quotePrompt: `Make a can't-resist quote for Dave to fabricate & weld a steel handrail for $1,350 ${taxEx}, primed and ready`,
      welcome: `Create an invoice for Sarah at ${addr} for 3 hours welding work + $150 steel & consumables, make a folder called ${folder}, and save the invoice inside it.`,
    };
  }
  if (t.includes('mech') || t.includes('auto')) {
    return {
      short: `2 hrs ${labor} + $165 brake pads & oil`,
      invNote: `Completed oil service & replaced front brake pads, road tested, 2 hrs ${labor} + $165 parts...`,
      agentPrompt: `Create an invoice for Sarah at ${addr} for vehicle service & brake pads (2 hrs ${labor} + $165 parts), create a folder called ${folder}, and save the invoice into that folder`,
      quotePrompt: `Make a can't-resist quote for Dave for a full major service & brake check for $680 ${taxEx}, with safety report included`,
      welcome: `Create an invoice for Sarah at ${addr} for 2 hours mechanical service + $165 parts, make a folder called ${folder}, and save the invoice inside it.`,
    };
  }
  if (t.includes('plumb') || t.includes('gas')) {
    return {
      short: isUS ? `2 hrs ${labor} + $110 kitchen faucet` : `2 hrs ${labor} + $110 mixer tap`,
      invNote: isUS
        ? 'Replaced leaking kitchen faucet & braided supply line, tested pressure, 2 hrs labor + $110 faucet...'
        : 'Swapped leaky hot water valve under sink, fitted new braided hose & tested, 2 hrs labour + $88 valve...',
      agentPrompt: isUS
        ? `Create an invoice for Sarah at ${addr} for replacing a leaking kitchen faucet (2 hrs ${labor} + $110 faucet), create a folder called ${folder}, and save the invoice into that folder`
        : `Create an invoice for Sarah at ${addr} for replacing a leaking kitchen mixer tap (2 hrs ${labor} + $110 tap), create a folder called ${folder}, and save the invoice into that folder`,
      quotePrompt: isUS
        ? `Make a can't-resist quote for Dave to replace his water heater for $1,450 ${taxEx}, with free safety check & clean-up included`
        : `Make a can't-resist quote for Dave to replace his hot water system for $1,450 ${taxEx}, with free safety check & clean-up included`,
      welcome: isUS
        ? `Create an invoice for Sarah at ${addr} for 2 hours plumbing work + $110 kitchen faucet, make a folder called ${folder}, and save the invoice inside it.`
        : `Create an invoice for Sarah at ${addr} for 2 hours plumbing work + $110 mixer tap, make a folder called ${folder}, and save the invoice inside it.`,
    };
  }
  return {
    short: `2 hrs ${labor} + $120 materials`,
    invNote: `Describe what you did, hours, and materials used — AI formats it professionally...`,
    agentPrompt: `Create an invoice for Sarah at ${addr} for completed job work (2 hrs ${labor} + $120 materials), create a folder called ${folder}, and save the invoice into that folder`,
    quotePrompt: `Make a can't-resist quote for Dave for property maintenance repairs for $950 ${taxEx}, with full clean-up included`,
    welcome: `Create an invoice for Sarah at ${addr} for 2 hours work + $120 materials, make a folder called ${folder}, and save the invoice inside it.`,
  };
}

function applyTradeUi(tradeType = state.profile.tradeType, country = state.profile.country) {
  const isUS = normalizeCountry(country || 'AU') === 'US';
  const ex = getTradeExample(tradeType, isUS);
  const setPh = (id, v) => { const el = $(id); if (el) el.placeholder = v; };
  setPh('inv-notes', ex.invNote);
  setPh('home-ai-input', `Tell AI to do anything... e.g. "Create an invoice for Sarah for ${ex.short} and save to Sarah folder"`);
  if ($('first-win-desc')) {
    $('first-win-desc').innerHTML = isUS
      ? `Tap <strong>Speak</strong> below and say a quick job (e.g. <em>"Invoice Sarah, ${escapeHtml(ex.short)}"</em>) to see your PDF invoice &amp; QuickBooks push in 15 seconds.`
      : `Tap <strong>Speak</strong> below and say a quick job (e.g. <em>"Invoice Sarah, ${escapeHtml(ex.short)}"</em>) to see your PDF invoice &amp; Xero draft in 15 seconds.`;
  }
  if ($('agent-welcome-body')) {
    $('agent-welcome-body').innerHTML = `Tell me whatever you need done — for example: <em>"${escapeHtml(ex.welcome)}"</em><br/><br/>I'll build it, create the folder, file everything automatically, and hand you 1-click buttons to open or download it.`;
  }
  if ($('agent-chip-inv')) {
    $('agent-chip-inv').textContent = '🧾 Invoice + Folder';
    $('agent-chip-inv').dataset.agentPrompt = ex.agentPrompt;
  }
  if ($('agent-chip-quote')) {
    $('agent-chip-quote').textContent = "🔥 Can't-Resist Quote";
    $('agent-chip-quote').dataset.agentPrompt = ex.quotePrompt;
  }
}

window.__applyLandingCountryToApp = (code) => {
  if (!activeProfileUserId) {
    state.profile.country = normalizeCountry(code);
    hydrateSettingsForm();
    applyCountryUi(state.profile.country);
  }
};

function hydrateSettingsForm() {
  const p = state.profile;
  if ($('set-country')) $('set-country').value = normalizeCountry(p.country || 'AU');
  $('set-biz-name').value = p.businessName || '';
  $('set-trade').value = p.tradeType || 'Plumbing & Gas';
  $('set-tech-name').value = p.techName || '';
  $('set-phone').value = p.phone || '';
  $('set-email').value = p.email || '';
  $('set-license').value = p.license || '';
  if ($('set-payment-method')) $('set-payment-method').value = p.paymentMethod || 'both';
  if ($('set-bank-acc-name')) $('set-bank-acc-name').value = p.bankAccountName || '';
  if ($('set-bank-bsb')) $('set-bank-bsb').value = p.bankBsb || '';
  if ($('set-bank-acc-num')) $('set-bank-acc-num').value = p.bankAccountNumber || '';
  if ($('set-payid')) $('set-payid').value = p.payId || '';
  $('set-review-url').value = p.googleReviewUrl || '';
  $('set-markup').value = p.materialMarkupPct ?? 35;
  $('set-hourly').value = p.hourlyRate ?? 125;
  $('set-callout').value = p.calloutFee ?? 95;
  $('set-color').value = p.accentColor || '#d97706';
  refreshLogoPreview();
}

function openLogoLightbox(src) {
  const logoSrc = src || state.profile?.logoDataUrl;
  if (!logoSrc) return;
  const modal = $('logo-lightbox-modal');
  const img = $('logo-lb-img');
  if (!modal || !img) return;
  img.src = logoSrc;
  modal.dataset.currentSrc = logoSrc;
  modal.classList.add('open');
}

function refreshLogoPreview() {
  const img = $('logo-preview-img');
  const empty = $('logo-preview-empty');
  const zoomHint = $('logo-zoom-hint');
  const viewLarge = $('btn-view-logo-large');
  const dl = $('btn-download-logo');
  const clr = $('btn-clear-logo');
  const tweak = $('btn-nb3-tweak-logo');
  const hasLogo = Boolean(state.profile?.logoDataUrl);
  if (img) {
    img.src = hasLogo ? (state.logoSourceForAi || state.profile.logoDataUrl) : '';
    img.style.display = hasLogo ? 'block' : 'none';
  }
  if (empty) empty.style.display = hasLogo ? 'none' : 'block';
  if (zoomHint) zoomHint.style.display = hasLogo ? 'block' : 'none';
  if (viewLarge) viewLarge.style.display = hasLogo ? 'inline-flex' : 'none';
  if (dl) dl.style.display = hasLogo ? 'inline-flex' : 'none';
  if (clr) clr.style.display = hasLogo ? 'inline-flex' : 'none';
  if (tweak) tweak.style.display = hasLogo ? 'inline-flex' : 'none';
}

async function init() {
  annotator = createPhotoAnnotator({
    modalEl: $('annotator-modal'),
    canvasEl: $('annotator-canvas'),
    onSave(bakedDataUrl) {
      if (!state.annotatingTarget) return;
      const { source, index } = state.annotatingTarget;
      if (source === 'input' && state.sitePhotos[index]) {
        state.sitePhotos[index].dataUrl = bakedDataUrl;
        renderPhotoThumbs();
      } else if (source === 'report' && state.currentJob?.sitePhotos?.[index]) {
        state.currentJob.sitePhotos[index].dataUrl = bakedDataUrl;
        saveJobToVault(state.currentJob);
        renderReportView(state.currentJob);
      }
      showToast('🎯 Annotated photo saved into report & PDF!');
    },
  });

  document.querySelectorAll('.tool-btn').forEach((b) => {
    b.addEventListener('click', () => {
      document.querySelectorAll('.tool-btn').forEach((x) => x.classList.remove('active'));
      b.classList.add('active');
      annotator.setTool(b.dataset.tool);
    });
  });
  $('ann-ai-auto').addEventListener('click', () => { annotator.applyAiCallout(); showToast('✨ Auto-callout placed!'); });
  $('ann-undo').addEventListener('click', () => annotator.undo());
  $('ann-reset').addEventListener('click', () => annotator.reset());
  $('ann-save').addEventListener('click', () => annotator.save());
  $('ann-close').addEventListener('click', () => annotator.close());

  document.querySelectorAll('[data-tab]').forEach((btn) => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));
  document.querySelectorAll('.subtab-btn[data-subtab]').forEach((btn) => btn.addEventListener('click', () => switchSubtab(btn.dataset.subtab)));
  document.querySelectorAll('.mode-pill').forEach((btn) => btn.addEventListener('click', () => setMode(btn.dataset.mode)));
  document.querySelectorAll('.audience-btn').forEach((btn) => btn.addEventListener('click', () => setAudience(btn.dataset.audience)));

  $('clear-form-btn')?.addEventListener('click', () => {
    state.paperworkImages = [];
    state.sitePhotos = [];
    state.voiceNote = '';
    $('voice-note').value = '';
    renderPaperworkThumbs();
    renderPhotoThumbs();
    switchTab('workspace');
    showToast('Started new blank job');
  });

  $('btn-upload-paperwork').addEventListener('click', () => $('input-paperwork-file').click());
  $('btn-upload-photo').addEventListener('click', () => $('input-photo-file').click());
  $('input-paperwork-file').addEventListener('change', (e) => { handleImageFiles(e.target.files, 'paperwork'); e.target.value = ''; });
  $('input-photo-file').addEventListener('change', (e) => { handleImageFiles(e.target.files, 'photos'); e.target.value = ''; });
  setupDropzone($('paperwork-dropzone'), (f) => handleImageFiles(f, 'paperwork'));
  setupDropzone($('photos-dropzone'), (f) => handleImageFiles(f, 'photos'));
  window.addEventListener('paste', handleGlobalPaste);

  attachLiveVoiceButton({
    buttonEl: $('btn-mic'),
    inputEl: $('voice-note'),
    statusEl: $('mic-status'),
    idleLabel: '🎤 Dictate',
    showToast,
    onTextChange: (txt) => { state.voiceNote = txt; },
  });
  $('voice-note').addEventListener('input', (e) => { state.voiceNote = e.target.value; });
  $('btn-generate').addEventListener('click', generateReport);

  $('btn-copilot-run').addEventListener('click', () => runCopilotRefine($('copilot-input').value));
  $('copilot-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') runCopilotRefine($('copilot-input').value); });
  document.querySelectorAll('.copilot-chip[data-refine]').forEach((c) => c.addEventListener('click', () => runCopilotRefine(c.dataset.refine)));

  $('btn-publish-portal').addEventListener('click', publishLivePortal);
  $('btn-refresh-receipt').addEventListener('click', refreshPortalReceipt);
  $('btn-copy-portal').addEventListener('click', async () => {
    if (!state.currentJob?.share?.url) return;
    await navigator.clipboard.writeText(state.currentJob.share.url);
    showToast('Live Portal URL copied!');
  });

  $('btn-save-job-folder')?.addEventListener('click', async () => {
    if (!state.currentJob) return;
    const existing = state.vaultItems.find((x) => x.id === state.currentJob.id);
    const picked = await chooseVaultFolder({
      title: '🔐 Save Job Report to Vault Folder',
      currentFolderId: existing?.folderId || '',
    });
    if (!picked) return;
    await saveJobToVault(state.currentJob, picked.folderId);
    showToast(`🔐 Job Report saved into "${picked.folderName}"!`);
  });
  $('btn-print-pdf').addEventListener('click', () => { switchSubtab('pdf'); setTimeout(() => window.print(), 80); });
  $('btn-download-html').addEventListener('click', downloadStandaloneReport);
  $('btn-mark-sent').addEventListener('click', async () => {
    if (!state.currentJob) return;
    state.currentJob.sent = !state.currentJob.sent;
    await saveJobToVault(state.currentJob);
    $('btn-mark-sent').textContent = state.currentJob.sent ? '✅ Sent' : '✓ Sent';
    showToast(state.currentJob.sent ? 'Marked Sent & updated Vault!' : 'Marked Draft');
  });

  $('btn-copy-csv').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('profit-csv-box').value);
    showToast('Copied billing CSV lines!');
  });
  $('btn-download-csv').addEventListener('click', () => {
    const ref = ($('pdf-ref').textContent || 'job').replace(/[^a-zA-Z0-9-_]/g, '_');
    const blob = new Blob([$('profit-csv-box').value], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `SnapTrades-Billing-${ref}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Downloaded billing CSV!');
  });

  $('btn-send-report-gmail')?.addEventListener('click', (e) => {
    window.openEmailComposer?.({
      title: '📧 Email Job Report',
      to: $('email-to').value.trim(),
      subject: $('email-subject').value.trim(),
      text: $('email-body').value.trim(),
      profile: state.profile,
      kind: 'report',
      triggerBtn: e.currentTarget,
      onSent: async ({ to, subject, text }) => {
        if ($('email-to')) $('email-to').value = to;
        if ($('email-subject')) $('email-subject').value = subject;
        if ($('email-body')) $('email-body').value = text;
        if (state.currentJob) {
          state.currentJob.sent = true;
          await saveJobToVault(state.currentJob);
          $('btn-mark-sent').textContent = '✅ Sent';
        }
      },
    });
  });
  $('btn-copy-email').addEventListener('click', async () => {
    await navigator.clipboard.writeText(`Subject: ${$('email-subject').value}\n\n${$('email-body').value}`);
    showToast('Email copied!');
  });
  $('btn-copy-sms').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('sms-body').value);
    showToast('Review message copied!');
  });
  ['email-to', 'email-subject', 'email-body'].forEach((id) => $(id).addEventListener('input', updateMailtoLink));

  $('btn-nb3-upsell')?.addEventListener('click', (e) => generateVisualAsset('upsell_preview', e.currentTarget));
  $('btn-nb3-logo')?.addEventListener('click', (e) => generateVisualAsset('logo', e.currentTarget, { tweakExisting: false }));
  $('btn-nb3-tweak-logo')?.addEventListener('click', (e) => generateVisualAsset('logo', e.currentTarget, { tweakExisting: true }));
  attachLiveVoiceButton({
    buttonEl: $('btn-logo-mic'),
    inputEl: $('logo-ai-prompt'),
    statusEl: $('logo-mic-status'),
    idleLabel: '🎤 Speak',
    showToast,
  });
  $('logo-ai-prompt')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      $('btn-nb3-logo')?.click();
    }
  });
  document.querySelectorAll('#logo-style-chips [data-logo-style]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const inp = $('logo-ai-prompt');
      if (!inp) return;
      const cur = inp.value.trim();
      inp.value = cur ? `${cur}, ${chip.dataset.logoStyle}` : chip.dataset.logoStyle;
      inp.focus();
    });
  });
  $('logo-preview-box')?.addEventListener('click', () => {
    const src = state.logoSourceForAi || state.profile?.logoDataUrl;
    if (src) openLogoLightbox(src);
  });
  $('btn-view-logo-large')?.addEventListener('click', () => {
    const src = state.logoSourceForAi || state.profile?.logoDataUrl;
    if (src) openLogoLightbox(src);
  });
  $('logo-lb-close')?.addEventListener('click', () => $('logo-lightbox-modal')?.classList.remove('open'));
  $('logo-lb-done')?.addEventListener('click', () => $('logo-lightbox-modal')?.classList.remove('open'));
  $('logo-lightbox-modal')?.addEventListener('click', (e) => {
    if (e.target === $('logo-lightbox-modal')) $('logo-lightbox-modal')?.classList.remove('open');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      $('logo-lightbox-modal')?.classList.remove('open');
      $('receipt-zoom-modal')?.classList.remove('open');
    }
  });
  $('logo-lb-bg-light')?.addEventListener('click', () => {
    if ($('logo-lb-stage')) $('logo-lb-stage').style.background = '#ffffff';
    $('logo-lb-bg-light')?.classList.add('active');
    $('logo-lb-bg-dark')?.classList.remove('active');
  });
  $('logo-lb-bg-dark')?.addEventListener('click', () => {
    if ($('logo-lb-stage')) $('logo-lb-stage').style.background = '#0f172a';
    $('logo-lb-bg-dark')?.classList.add('active');
    $('logo-lb-bg-light')?.classList.remove('active');
  });
  $('logo-lb-download')?.addEventListener('click', () => {
    const src = $('logo-lightbox-modal')?.dataset.currentSrc || state.profile.logoDataUrl;
    if (!src) return;
    const a = document.createElement('a');
    a.href = src;
    a.download = `${(state.profile.businessName || 'SnapTrades').replace(/[^a-zA-Z0-9-_]/g, '_')}-Logo.png`;
    a.click();
    showToast('⬇️ Downloaded business logo!');
  });
  $('btn-download-logo')?.addEventListener('click', () => {
    const src = state.logoSourceForAi || state.profile.logoDataUrl;
    if (!src) return;
    const a = document.createElement('a');
    a.href = src;
    a.download = `${(state.profile.businessName || 'SnapTrades').replace(/[^a-zA-Z0-9-_]/g, '_')}-Logo.png`;
    a.click();
    showToast('⬇️ Downloaded business logo!');
  });

  $('vault-search')?.addEventListener('input', renderVault);
  $('btn-create-folder')?.addEventListener('click', createVaultFolder);
  $('vault-new-folder-name')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') createVaultFolder();
  });
  $('btn-vault-back-root')?.addEventListener('click', () => {
    state.vaultFolderId = 'all';
    renderVault();
  });
  $('btn-vault-rename-active')?.addEventListener('click', () => {
    const f = state.vaultFolders.find((x) => x.id === state.vaultFolderId);
    renameVaultFolder(f);
  });
  $('btn-vault-delete-active')?.addEventListener('click', () => {
    const f = state.vaultFolders.find((x) => x.id === state.vaultFolderId);
    deleteVaultFolder(f);
  });
  $('btn-vault-upload-any')?.addEventListener('click', () => $('vault-any-file-input')?.click());
  $('vault-any-file-input')?.addEventListener('change', (e) => {
    uploadAnyFilesToVault(e.target.files);
    e.target.value = '';
  });
  if ($('vault-dropzone')) setupDropzone($('vault-dropzone'), uploadAnyFilesToVault);
  $('btn-vault-toggle-note')?.addEventListener('click', () => {
    const bar = $('vault-add-note-bar');
    if (!bar) return;
    const open = bar.style.display === 'none';
    bar.style.display = open ? 'block' : 'none';
    if ($('vault-add-link-bar')) $('vault-add-link-bar').style.display = 'none';
    if (open) $('vault-note-title')?.focus();
  });
  $('btn-vault-save-note')?.addEventListener('click', saveDirectNoteToVault);
  $('btn-vault-toggle-link')?.addEventListener('click', () => {
    const bar = $('vault-add-link-bar');
    if (!bar) return;
    const open = bar.style.display === 'none';
    bar.style.display = open ? 'block' : 'none';
    if ($('vault-add-note-bar')) $('vault-add-note-bar').style.display = 'none';
    if (open) $('vault-link-title')?.focus();
  });
  $('btn-vault-save-link')?.addEventListener('click', saveDirectLinkToVault);
  $('vault-link-url')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveDirectLinkToVault();
  });
  $('btn-refresh-vault')?.addEventListener('click', async () => {
    await fetchVault();
    showToast('Job Vault refreshed');
  });
  document.querySelectorAll('#vault-filters [data-vfilter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.vaultFilter = btn.dataset.vfilter;
      document.querySelectorAll('#vault-filters [data-vfilter]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      renderVault();
    });
  });

  // Recycle Bin controls
  $('bin-search')?.addEventListener('input', renderRecycleBin);
  $('btn-refresh-bin')?.addEventListener('click', async () => {
    await fetchRecycleBin();
    showToast('Recycle Bin refreshed');
  });
  $('btn-empty-bin')?.addEventListener('click', async () => {
    const n = state.recycleBinItems.length;
    if (!n) return;
    if (!confirm(`PERMANENTLY delete all ${n} item(s) in your Recycle Bin?\n\nEverything in the Recycle Bin will be erased forever and cannot be undone.`)) return;
    const r = await fetch('/api/recycle-bin', { method: 'DELETE' });
    if (r.ok) {
      state.recycleBinItems = [];
      renderRecycleBin();
      showToast('🔥 Recycle Bin emptied permanently');
    }
  });
  document.querySelectorAll('#bin-filters [data-bfilter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.binFilter = btn.dataset.bfilter;
      document.querySelectorAll('#bin-filters [data-bfilter]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });
      renderRecycleBin();
    });
  });
  window.__refreshRecycleBin = fetchRecycleBin;

  $('set-country')?.addEventListener('change', (e) => {
    const c = normalizeCountry(e.target.value);
    const rule = getCountryRule(c);
    state.profile.country = c;
    if ($('inv-tax-rate')) $('inv-tax-rate').value = String(rule.defaultTaxRate);
    applyCountryUi(c);
  });

  $('set-trade')?.addEventListener('change', (e) => {
    const nextTrade = e.target.value;
    state.profile.tradeType = nextTrade;
    saveCurrentProfile(true);
    applyTradeUi(nextTrade, state.profile.country);
    window.__sitesnapTools?.refreshSupplierChips?.();
    showToast(`Trade updated to ${nextTrade}!`);
  });

  $('btn-save-settings').addEventListener('click', () => {
    const chosenCountry = normalizeCountry($('set-country')?.value || state.profile.country || 'AU');
    const isUS = chosenCountry === 'US';
    const rawPm = $('set-payment-method')?.value || (isUS ? 'payid' : 'both');
    const safePm = isUS && (rawPm === 'both' || rawPm === 'bank') ? 'payid' : rawPm;
    state.profile = {
      ...state.profile,
      country: chosenCountry,
      businessName: $('set-biz-name').value.trim(),
      tradeType: $('set-trade').value,
      techName: $('set-tech-name').value.trim(),
      phone: $('set-phone').value.trim(),
      email: $('set-email').value.trim(),
      license: $('set-license').value.trim(),
      paymentMethod: safePm,
      bankAccountName: isUS ? '' : ($('set-bank-acc-name')?.value.trim() || ''),
      bankBsb: isUS ? '' : ($('set-bank-bsb')?.value.trim() || ''),
      bankAccountNumber: isUS ? '' : ($('set-bank-acc-num')?.value.trim() || ''),
      payId: $('set-payid')?.value.trim() || '',
      googleReviewUrl: $('set-review-url').value.trim(),
      materialMarkupPct: Number($('set-markup').value || 35),
      hourlyRate: Number($('set-hourly').value || 125),
      calloutFee: Number($('set-callout').value || 95),
      accentColor: $('set-color').value || '#d97706',
    };
    saveCurrentProfile(false);
    fetch('/api/auth/onboarding', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile: state.profile, completeOnboarding: false }),
    }).catch(() => {});
    if ($('in-business-name')) $('in-business-name').value = state.profile.businessName;
    if ($('mc-business-name')) $('mc-business-name').value = state.profile.businessName;
    applyTradeUi(state.profile.tradeType, state.profile.country);
    window.__sitesnapTools?.refreshMissedCallTemplate?.();
    window.__sitesnapTools?.syncInvoicePaymentFromProfile?.();
    window.__sitesnapTools?.refreshSupplierChips?.();
    window.__tradieSnapSaas?.refreshHomeDashboard?.();
    if (state.currentJob) renderReportView(state.currentJob);
    showToast('Business profile & rates saved!');
  });

  $('btn-upload-logo').addEventListener('click', () => $('input-logo').click());
  $('input-logo').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const hiResForAi = await compressImageFile(f, 1024, 0.94);
    state.logoSourceForAi = hiResForAi;
    state.profile.logoDataUrl = await normalizeLogoToJpeg(hiResForAi, 320);
    saveCurrentProfile(true);
    refreshLogoPreview();
    if (state.currentJob) renderReportView(state.currentJob);
    showToast('Logo uploaded! Click it to zoom, or click ✨ AI Upgrade / Edit Logo to make a pro version.');
    e.target.value = '';
  });
  $('btn-clear-logo').addEventListener('click', () => {
    state.logoSourceForAi = '';
    state.profile.logoDataUrl = '';
    saveCurrentProfile(true);
    refreshLogoPreview();
    if (state.currentJob) renderReportView(state.currentJob);
    showToast('Logo removed');
  });

  async function refreshConnectionStatus() {
    try {
      const res = await fetch('/api/connect/status');
      const data = await res.json();
      if (!res.ok || !data.ok) return;
      const g = data.gmail || {};
      const x = data.xero || {};
      const q = data.qbo || {};

      const gPill = $('conn-gmail-pill');
      if (gPill) {
        gPill.className = (g.connected || g.resendFallback) ? 'receipt-pill approved' : 'receipt-pill';
        gPill.textContent = g.connected
          ? `✅ Connected`
          : g.resendFallback
            ? '⚡ Instant Send Ready'
            : g.configured ? 'Ready to Connect' : 'Not connected';
      }
      if ($('conn-gmail-meta')) {
        $('conn-gmail-meta').textContent = g.connected
          ? `Connected as ${g.email} — emails send straight from your Gmail.`
          : g.resendFallback
            ? '1-click PDF invoice & quote emails already work automatically via SnapTrades (replies go straight to your email). Connecting Gmail is optional.'
            : 'Send branded PDF invoices, job reports & quotes directly from your Gmail account.';
      }
      if ($('btn-disconnect-gmail')) $('btn-disconnect-gmail').style.display = g.connected ? 'inline-flex' : 'none';
      if ($('btn-connect-gmail')) $('btn-connect-gmail').textContent = g.connected ? '🔄 Reconnect Gmail' : '🔗 Connect Gmail';

      const xPill = $('conn-xero-pill');
      if (xPill) {
        xPill.className = x.connected ? 'receipt-pill approved' : 'receipt-pill';
        xPill.textContent = x.connected ? `✅ Connected` : x.configured ? 'Ready to Connect' : 'Not connected';
      }
      if ($('conn-xero-meta')) {
        $('conn-xero-meta').textContent = x.connected
          ? `Connected to ${x.orgName} — invoices push directly as Xero Draft Invoices.`
          : 'Push invoices with exact line items & 10% AU GST straight into Xero as Draft Invoices.';
      }
      if ($('btn-disconnect-xero')) $('btn-disconnect-xero').style.display = x.connected ? 'inline-flex' : 'none';
      if ($('btn-connect-xero')) $('btn-connect-xero').textContent = x.connected ? '🔄 Reconnect Xero' : '🔗 Connect Xero';

      const qPill = $('conn-qbo-pill');
      if (qPill) {
        qPill.className = q.connected ? 'receipt-pill approved' : 'receipt-pill';
        qPill.textContent = q.connected ? `✅ Connected` : q.configured ? 'Ready to Connect' : 'Not connected';
      }
      if ($('conn-qbo-meta')) {
        q.connected
          ? ($('conn-qbo-meta').textContent = `Connected to ${q.companyName || 'QuickBooks Online'}${q.sandbox ? ' (Sandbox)' : ''} — invoices push unsent for your review.`)
          : ($('conn-qbo-meta').textContent = 'Push review-first (unsent) invoices with exact line items straight into QuickBooks Online.');
      }
      if ($('btn-disconnect-qbo')) $('btn-disconnect-qbo').style.display = q.connected ? 'inline-flex' : 'none';
      if ($('btn-connect-qbo')) $('btn-connect-qbo').textContent = q.connected ? '🔄 Reconnect QuickBooks' : '🔗 Connect QuickBooks';
    } catch { /* ignore */ }
    await refreshPayoutsStatus();
  }

  async function refreshPayoutsStatus() {
    try {
      const res = await fetch('/api/connect/payouts/status');
      const data = await res.json();
      if (!res.ok || !data.ok) return;
      window.__payoutsConnected = Boolean(data.connected);
      const pill = $('conn-payouts-pill');
      if (pill) {
        pill.className = data.connected ? 'receipt-pill approved' : 'receipt-pill';
        pill.textContent = data.connected
          ? '✅ Active'
          : data.accountId
            ? 'Finish Setup'
            : 'Not connected';
      }
      if ($('conn-payouts-meta')) {
        $('conn-payouts-meta').textContent = data.connected
          ? `Card, Apple Pay & Google Pay enabled (${data.currency}). Funds pay out straight to your bank (${data.feePct ?? 1}% platform fee).`
          : data.accountId
            ? 'Finish your quick Stripe verification to activate 1-tap Pay Now links on invoices.'
            : 'Let customers tap Pay Now on your invoices with Apple Pay or Card. Funds go straight to your bank account.';
      }
      if ($('btn-connect-payouts')) {
        $('btn-connect-payouts').textContent = data.connected
          ? '⚙️ Manage Bank Details'
          : data.accountId
            ? '⏳ Finish Setup'
            : '💳 Enable Pay Now';
      }
      if ($('btn-payouts-dashboard')) {
        $('btn-payouts-dashboard').style.display = 'none';
      }
    } catch { /* ignore */ }
  }

  $('btn-connect-payouts')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const orig = btn.textContent;
    const errEl = $('conn-payouts-err');
    if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }
    btn.disabled = true;
    btn.textContent = 'Opening Stripe...';
    try {
      const res = await fetch('/api/connect/payouts/onboard', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.ok || !data.url) throw new Error(data.error || 'Could not start payout setup.');
      location.href = data.url;
    } catch (err) {
      if (errEl) { errEl.textContent = err.message; errEl.style.display = 'block'; }
      showToast(err.message);
      btn.disabled = false;
      btn.textContent = orig;
    }
  });

  $('btn-payouts-dashboard')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Opening...';
    try {
      const res = await fetch('/api/connect/payouts/dashboard', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || !data.ok || !data.url) throw new Error(data.error || 'Could not open payout dashboard.');
      window.open(data.url, '_blank', 'noopener');
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });

  $('btn-disconnect-gmail')?.addEventListener('click', async () => {
    await fetch('/api/oauth/gmail/disconnect', { method: 'POST' });
    await refreshConnectionStatus();
    showToast('Disconnected Gmail');
  });
  $('btn-disconnect-xero')?.addEventListener('click', async () => {
    await fetch('/api/oauth/xero/disconnect', { method: 'POST' });
    await refreshConnectionStatus();
    showToast('Disconnected Xero');
  });
  $('btn-disconnect-qbo')?.addEventListener('click', async () => {
    await fetch('/api/oauth/qbo/disconnect', { method: 'POST' });
    await refreshConnectionStatus();
    showToast('Disconnected QuickBooks Online');
  });

  hydrateSettingsForm();
  applyCountryUi(state.profile.country);
  // Live multi-address autocomplete strictly on tradie Address inputs
  const getAddrCountry = () => normalizeCountry(state.profile?.country || 'AU');
  attachAddressAutocomplete($('inv-address'), { getCountry: getAddrCountry });
  attachAddressAutocomplete($('var-address'), { getCountry: getAddrCountry });
  attachAddressAutocomplete($('cal-f-address'), {
    getCountry: getAddrCountry,
    splitSuburbEl: $('cal-f-suburb'),
  });
  await refreshConnectionStatus();
  const urlParams = new URLSearchParams(location.search);
  const justConnected = urlParams.get('connected');
  if (justConnected === 'gmail' || justConnected === 'xero' || justConnected === 'qbo') {
    const lbl = justConnected === 'gmail' ? 'Gmail' : justConnected === 'xero' ? 'Xero' : 'QuickBooks Online';
    switchTab('settings');
    showToast(`✅ Connected to ${lbl} successfully!`);
    history.replaceState({}, '', '/');
  }
  const payoutParam = urlParams.get('connect_payouts');
  if (payoutParam === 'return' || payoutParam === 'refresh') {
    switchTab('settings');
    await refreshPayoutsStatus();
    showToast(
      payoutParam === 'return'
        ? '💳 Card & Apple Pay setup updated!'
        : 'Finish your Card & Apple Pay setup whenever you are ready.',
    );
    history.replaceState({}, '', '/');
  }
  await fetchVault();
  await fetchRecycleBin();
  if ($('batch-list')) renderBatchQueue();
  window.__sitesnapTools = initTradeTools({
    getAiConfig: () => ({}),
    getProfile: () => state.profile,
    getCurrentJob: () => state.currentJob,
    setBusinessName(name) {
      state.profile.businessName = name;
      saveCurrentProfile(true);
      if ($('set-biz-name')) $('set-biz-name').value = name;
    },
    async setLogoDataUrl(dataUrl) {
      state.logoSourceForAi = dataUrl;
      state.profile.logoDataUrl = await normalizeLogoToJpeg(dataUrl, 320);
      saveCurrentProfile(true);
      refreshLogoPreview();
      if (state.currentJob) renderReportView(state.currentJob);
    },
    openLogoLightbox,
    compressImageFile,
    showToast,
    escapeHtml,
    switchTab,
    refreshVault: () => Promise.all([fetchVault(), fetchRecycleBin()]),
    chooseVaultFolder,
    openVaultFolder(folderId) {
      state.vaultFolderId = folderId || 'all';
      state.vaultFilter = 'all';
      document.querySelectorAll('#vault-filters [data-vfilter]').forEach((b) => {
        b.classList.toggle('active', b.dataset.vfilter === 'all');
      });
      switchTab('vault');
      fetchVault();
    },
    openCalendarDate(isoDate) {
      window.__sitesnapCalendar?.openOnDate?.(isoDate);
    },
    refreshCalendar() {
      window.__sitesnapCalendar?.refreshCalendar?.();
    },
    loadIntoJobReport({ photos = [], note = '' }) {
      state.sitePhotos = photos.map((p) => ({ id: uid('sp'), name: p.name, tag: p.tag || 'Before', dataUrl: p.dataUrl || p.url }));
      state.voiceNote = note;
      $('voice-note').value = note;
      renderPhotoThumbs();
    },
  });

  window.__expensesTracker = initExpensesTracker({
    getCountry: () => normalizeCountry(state.profile?.country || 'AU'),
    compressImageFile,
    showToast,
    escapeHtml,
    chooseVaultFolder,
    refreshVault: () => Promise.all([fetchVault(), fetchRecycleBin()]),
  });
  window.__expensesTracker.refreshExpenses();

  window.__sitesnapCalendar = initSmartCalendar({
    getProfile: () => state.profile,
    compressImageFile,
    showToast,
    escapeHtml,
    switchTab,
    chooseVaultFolder,
    refreshVault: () => Promise.all([fetchVault(), fetchRecycleBin()]),
    loadIntoJobReport({ photos = [], note = '' }) {
      state.sitePhotos = photos;
      state.voiceNote = note;
      $('voice-note').value = note;
      renderPhotoThumbs();
    },
    openInvoiceFromJob(ev) {
      window.__sitesnapTools?.openInvoiceFromCalendar?.(ev);
    },
  });

function setupEmailComposer() {
  const modal = $('email-composer-modal');
  if (!modal) return;
  let activeOpts = null;

  const setBanner = (msg, isErr = true) => {
    const el = $('ec-msg');
    if (!el) return;
    if (!msg) {
      el.style.display = 'none';
      el.textContent = '';
      return;
    }
    el.style.display = 'block';
    el.style.background = isErr ? 'rgba(239,68,68,0.16)' : 'rgba(16,185,129,0.16)';
    el.style.border = isErr ? '1px solid rgba(239,68,68,0.4)' : '1px solid rgba(16,185,129,0.4)';
    el.style.color = isErr ? '#fca5a5' : '#6ee7b7';
    el.textContent = msg;
  };

  const closeModal = () => {
    modal.classList.remove('open');
    setBanner('');
    activeOpts = null;
  };

  $('ec-close')?.addEventListener('click', closeModal);
  $('ec-cancel')?.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal.classList.contains('open')) closeModal();
  });

  window.openEmailComposer = (opts = {}) => {
    activeOpts = opts;
    const p = opts.profile || state.profile || {};
    const biz = String(p.businessName || '').trim();
    const myEmail = String(p.email || '').trim();
    const isUS = normalizeCountry(p.country || 'AU') === 'US';

    if ($('ec-title')) $('ec-title').textContent = opts.title || '📧 Send Email';
    if ($('ec-from-sub')) {
      const fromLabel = biz ? `${biz} via SnapTrades` : 'SnapTrades';
      $('ec-from-sub').textContent = myEmail
        ? `From: ${fromLabel} · Replies go to ${myEmail}`
        : `From: ${fromLabel} (add your email in Business Profile for replies)`;
    }
    if ($('ec-to')) $('ec-to').value = String(opts.to || '').trim();
    if ($('ec-subject')) $('ec-subject').value = String(opts.subject || '').trim();
    if ($('ec-body')) $('ec-body').value = String(opts.text || '');
    setBanner('');

    const badgesEl = $('ec-badges');
    if (badgesEl) {
      if (opts.invoice) {
        const safeName = String(opts.invoice.invoiceNumber || 'Invoice').replace(/[^a-zA-Z0-9-_]/g, '_');
        const hasPay = /^https?:\/\//i.test(String(opts.invoice.payUrl || '').trim());
        const pdfPill = `<span class="receipt-pill" style="background:rgba(59,130,246,0.16); color:#93c5fd; border:1px solid rgba(59,130,246,0.35)">📎 Invoice-${escapeHtml(safeName)}.pdf (${isUS ? 'PDF attached' : 'A4 PDF attached'})</span>`;
        const payPill = hasPay
          ? `<span class="receipt-pill approved">💳 Pay Now button included</span>`
          : `<span class="receipt-pill" style="background:rgba(245,158,11,0.12); color:#fde68a; border:1px solid rgba(245,158,11,0.3)">💡 Tip: tap "Create Pay Now Link" to add 1-tap Card &amp; Apple Pay</span>`;
        badgesEl.innerHTML = pdfPill + payPill;
        badgesEl.style.display = 'flex';
      } else {
        badgesEl.innerHTML = '';
        badgesEl.style.display = 'none';
      }
    }

    const ccWrap = $('ec-cc-wrap');
    const ccSelf = $('ec-cc-self');
    const ccLabel = $('ec-cc-label');
    if (ccWrap && ccSelf && ccLabel) {
      if (myEmail) {
        ccWrap.style.display = 'flex';
        ccSelf.checked = true;
        ccLabel.textContent = `Send a copy to myself (${myEmail})`;
      } else {
        ccWrap.style.display = 'none';
        ccSelf.checked = false;
      }
    }

    const sendBtn = $('ec-send-btn');
    if (sendBtn) {
      sendBtn.disabled = false;
      sendBtn.textContent = '📧 Send Email Now';
    }

    modal.classList.add('open');
    setTimeout(() => {
      if (!$('ec-to')?.value.trim()) $('ec-to')?.focus();
      else $('ec-send-btn')?.focus();
    }, 30);
  };

  $('ec-send-btn')?.addEventListener('click', async () => {
    if (!activeOpts) return;
    const toVal = ($('ec-to')?.value || '').trim();
    const subjVal = ($('ec-subject')?.value || '').trim();
    const bodyVal = $('ec-body')?.value || '';
    if (!toVal || !toVal.includes('@') || !toVal.includes('.')) {
      setBanner('Enter a valid client email address.');
      $('ec-to')?.focus();
      return;
    }
    if (!subjVal) {
      setBanner('Enter a subject line before sending.');
      $('ec-subject')?.focus();
      return;
    }
    const opts = activeOpts;
    const p = opts.profile || state.profile || {};
    const sendBtn = $('ec-send-btn');
    sendBtn.disabled = true;
    sendBtn.textContent = '⏳ Sending...';
    setBanner('');
    try {
      const res = await fetch('/api/gmail/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: toVal,
          subject: subjVal,
          text: bodyVal,
          invoice: opts.invoice || null,
          profile: p,
          ccSelf: Boolean($('ec-cc-self')?.checked),
          kind: opts.kind || '',
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || 'Email send failed');
      await opts.onSent?.({ to: toVal, subject: subjVal, text: bodyVal, data });
      closeModal();
      const triggerBtn = opts.triggerBtn;
      if (triggerBtn) {
        const origText = triggerBtn.dataset.origLabel || (triggerBtn.textContent !== '✅ Emailed' ? triggerBtn.textContent : '📧 Email');
        triggerBtn.dataset.origLabel = origText;
        triggerBtn.textContent = '✅ Emailed';
        setTimeout(() => {
          triggerBtn.textContent = triggerBtn.dataset.origLabel || origText;
        }, 3500);
      }
      showToast(`📧 Sent to ${toVal}${data.bccSelf ? ' (+ copy to you)' : ''}!`);
    } catch (err) {
      setBanner(err.message || 'Could not send email.');
    } finally {
      sendBtn.disabled = false;
      sendBtn.textContent = '📧 Send Email Now';
    }
  });
}

  setupEmailComposer();

  window.__tradieSnapSaas = initSaasPlatform({
    $,
    getProfile: () => state.profile,
    replaceProfileForAccount,
    applyProfilePatch(patch) {
      state.profile = { ...state.profile, ...patch };
      saveCurrentProfile(false);
      hydrateSettingsForm();
      refreshLogoPreview();
      if ($('in-business-name')) {
        $('in-business-name').value = state.profile.businessName || '';
      }
      if ($('mc-business-name')) {
        $('mc-business-name').value = state.profile.businessName || '';
      }
      window.__sitesnapTools?.refreshMissedCallTemplate?.();
      window.__sitesnapTools?.syncInvoicePaymentFromProfile?.();
      window.__sitesnapTools?.refreshSupplierChips?.();
    },
    switchTab,
    showToast,
    escapeHtml,
    refreshVault: () => Promise.all([fetchVault(), fetchRecycleBin()]),
    refreshCalendar: () => window.__sitesnapCalendar?.refreshCalendar?.(),
    refreshConnectionStatus,
    openInvoiceFromJob(ev) {
      window.__sitesnapTools?.openInvoiceFromCalendar?.(ev);
    },
  });
}

init();
