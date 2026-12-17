// Super-Advanced Trade Dispatch & Smart Job Calendar (ServiceTitan-grade)
// - 4 Views: Month Grid, 7-Day Week Board, Multi-Crew Hourly Dispatch Timeline (6AM–7PM), Day Run
// - Drag-and-Drop Rescheduling across Days, Crews/Vans & Hourly Time Slots
// - Smart Open-Slot & Urgent Callout Finder (prioritises matching suburbs to cut drive time)
// - Recurring Maintenance Jobs (Weekly / Fortnightly / Monthly / Quarterly / Yearly)
// - Live On-Site Job Timer (persisted, feeds real hours into Invoice Creator)
// - AI Natural-Language & Screenshot Scheduler + AI Suburb Route Optimizer + Google Maps Multi-Stop
// - 1-Click Call, "On My Way" SMS, Reminder SMS, Gmail Confirmation, .ics, Job Report, Invoice & Vault

import { attachLiveVoiceButton } from './voice.js';

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toIsoDate(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function parseIsoDate(str) {
  const [y, m, d] = String(str || '').split('-').map(Number);
  if (!y || !m || !d) return new Date();
  return new Date(y, m - 1, d);
}

function fmt12h(hhmm = '08:30') {
  const [hRaw, mRaw] = String(hhmm || '08:30').split(':').map(Number);
  const h = Number.isFinite(hRaw) ? hRaw : 8;
  const m = Number.isFinite(mRaw) ? mRaw : 0;
  const ap = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${h12}:${pad2(m)} ${ap}`;
}

function toMins(hhmm = '08:30') {
  const [h, m] = String(hhmm || '08:30').split(':').map((n) => Number(n) || 0);
  return h * 60 + m;
}

function addMins(hhmm, mins) {
  const tot = toMins(hhmm) + (Number(mins) || 60);
  return `${pad2(Math.floor(tot / 60) % 24)}:${pad2(tot % 60)}`;
}

function parseEstMoney(str) {
  const m = String(str || '').replace(/,/g, '').match(/\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : 0;
}

function liveTrackedMins(ev) {
  const base = Number(ev?.trackedMins || 0);
  if (!ev?.timerStartedAt) return base;
  const started = new Date(ev.timerStartedAt).getTime();
  if (!Number.isFinite(started)) return base;
  return base + Math.max(0, (Date.now() - started) / 60000);
}

function fmtTimer(mins) {
  const totalSec = Math.max(0, Math.round(mins * 60));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return h > 0 ? `${h}h ${pad2(m)}m` : `${pad2(m)}:${pad2(s)}`;
}

function statusMeta(st) {
  if (st === 'urgent') return { icon: '🔴', label: 'Urgent' };
  if (st === 'in_progress') return { icon: '🟠', label: 'On Site' };
  if (st === 'completed') return { icon: '🟢', label: 'Completed' };
  if (st === 'quoted') return { icon: '🟡', label: 'Quoted' };
  return { icon: '🔵', label: 'Booked' };
}

function buildGoogleMapsUrl(ev) {
  const dest = [ev.address, ev.suburb, 'Australia'].filter(Boolean).join(', ');
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(dest || ev.title || '')}`;
}

function buildMultiStopMapsUrl(jobs) {
  const addrs = jobs.map((j) => [j.address, j.suburb, 'Australia'].filter(Boolean).join(', ')).filter((a) => a.length > 10);
  if (!addrs.length) return '';
  if (addrs.length === 1) return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addrs[0])}`;
  const destination = addrs[addrs.length - 1];
  const waypoints = addrs.slice(0, -1).join('|');
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}&waypoints=${encodeURIComponent(waypoints)}`;
}

function buildIcsContent(events, bizName = 'AuraTradie') {
  const fmtIcsDt = (dateStr, hhmm) => `${String(dateStr).replace(/-/g, '')}T${String(hhmm || '08:30').replace(/:/g, '')}00`;
  const escIcs = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:-//${escIcs(bizName)}//AuraTradie//EN`,
    'CALSCALE:GREGORIAN',
  ];
  events.forEach((ev) => {
    const endTime = addMins(ev.startTime, ev.durationMins || 60);
    const loc = [ev.address, ev.suburb].filter(Boolean).join(', ');
    const desc = [
      ev.clientName ? `Client: ${ev.clientName}` : '',
      ev.phone ? `Phone: ${ev.phone}` : '',
      ev.crew ? `Crew: ${ev.crew}` : '',
      ev.estValue ? `Est: ${ev.estValue}` : '',
      ev.accessNotes ? `Access: ${ev.accessNotes}` : '',
      ev.partsNeeded ? `Parts: ${ev.partsNeeded}` : '',
      ev.notes || '',
    ].filter(Boolean).join('\n');
    lines.push(
      'BEGIN:VEVENT',
      `UID:${ev.id}@auratradie.com`,
      `DTSTART:${fmtIcsDt(ev.date, ev.startTime)}`,
      `DTEND:${fmtIcsDt(ev.date, endTime)}`,
      `SUMMARY:${escIcs(`${ev.title}${ev.clientName ? ` — ${ev.clientName}` : ''}`)}`,
      loc ? `LOCATION:${escIcs(loc)}` : '',
      desc ? `DESCRIPTION:${escIcs(desc)}` : '',
      'END:VEVENT'
    );
  });
  lines.push('END:VCALENDAR');
  return lines.filter(Boolean).join('\r\n');
}

export function initSmartCalendar({
  getProfile,
  compressImageFile,
  showToast,
  escapeHtml,
  switchTab,
  loadIntoJobReport,
  openInvoiceFromJob,
  chooseVaultFolder,
  refreshVault,
}) {
  const $ = (id) => document.getElementById(id);

  let events = [];
  let view = 'month'; // 'month' | 'week' | 'dispatch' | 'day'
  let anchorDate = new Date();
  let selectedDate = toIsoDate(new Date());
  let crewFilter = 'all';
  let statusFilter = 'all';
  let searchQuery = '';
  let aiImages = [];
  let editingEvent = null;
  let draggedEventId = null;

  // Live 1-second timer updater for any active on-site timer pills
  setInterval(() => {
    const running = events.filter((e) => e.timerStartedAt);
    if (!running.length) return;
    running.forEach((ev) => {
      const txt = `⏱️ ${fmtTimer(liveTrackedMins(ev))}`;
      document.querySelectorAll(`[data-timer-display="${ev.id}"]`).forEach((el) => {
        el.textContent = txt;
      });
      if (editingEvent?.id === ev.id) {
        const btn = $('cal-act-timer');
        if (btn) btn.textContent = `⏹ Stop (${fmtTimer(liveTrackedMins(ev))})`;
      }
    });
  }, 1000);

  function downloadIcs(list, filename = 'AuraTradie-Schedule.ics') {
    if (!list.length) {
      showToast('No bookings to export.');
      return;
    }
    const content = buildIcsContent(list, getProfile().businessName || 'AuraTradie');
    const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`⬇️ Exported ${list.length} booking(s) to ${filename}`);
  }

  function buildOnMyWaySms(ev) {
    const p = getProfile();
    const who = p.techName ? `${p.techName} from ${p.businessName || 'our team'}` : (p.businessName || 'your tradie');
    return `Hi ${ev.clientName || 'there'}, it's ${who} — I'm on my way to ${[ev.address, ev.suburb].filter(Boolean).join(', ') || 'your property'} now, ETA approx. 20 mins. See you soon!`;
  }

  function buildReminderSms(ev) {
    const p = getProfile();
    const dStr = parseIsoDate(ev.date).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
    return `Hi ${ev.clientName || 'there'}, quick reminder from ${p.businessName || 'our team'} — we're booked in for ${ev.title} on ${dStr} at ${fmt12h(ev.startTime)}${ev.address ? ` (${ev.address})` : ''}. Reply YES to confirm or call ${p.phone || 'us'} if you need to adjust!`;
  }

  function getKnownCrews() {
    return Array.from(new Set(['Van 1', 'Van 2', ...events.map((e) => e.crew).filter(Boolean)])).sort();
  }

  function updateCrewDropdown() {
    const sel = $('cal-crew-filter');
    if (!sel) return;
    const prev = sel.value;
    const crews = getKnownCrews();
    sel.innerHTML = `<option value="all">🚐 All Crews</option>` + crews.map((c) => `<option value="${escapeHtml(c)}">🚐 ${escapeHtml(c)}</option>`).join('');
    if (prev && (prev === 'all' || crews.includes(prev))) sel.value = prev;
  }

  function filteredEvents() {
    const q = searchQuery.trim().toLowerCase();
    return events.filter((ev) => {
      if (crewFilter !== 'all' && ev.crew !== crewFilter) return false;
      if (statusFilter !== 'all' && ev.status !== statusFilter) return false;
      if (q) {
        const hay = `${ev.title} ${ev.clientName} ${ev.phone} ${ev.address} ${ev.suburb} ${ev.crew} ${ev.partsNeeded} ${ev.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function detectClashesInList(list) {
    let count = 0;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.status === 'completed') continue;
      const aS = toMins(a.startTime);
      const aE = aS + (Number(a.durationMins) || 60);
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (b.status === 'completed') continue;
        if (a.date !== b.date || String(a.crew || '').toLowerCase() !== String(b.crew || '').toLowerCase()) continue;
        const bS = toMins(b.startTime);
        const bE = bS + (Number(b.durationMins) || 60);
        if (aS < bE && bS < aE) count++;
      }
    }
    return count;
  }

  function updateTodayBadge() {
    const todayStr = toIsoDate(new Date());
    const todayCount = events.filter((e) => e.date === todayStr && e.status !== 'completed').length;
    const badge = $('cal-today-badge');
    if (badge) {
      badge.textContent = String(todayCount);
      badge.style.display = todayCount ? 'inline-block' : 'none';
    }
  }

  function renderKpis(visibleList) {
    const box = $('cal-kpis');
    if (!box) return;
    const totalVal = visibleList.reduce((s, e) => s + parseEstMoney(e.estValue), 0);
    const totalHrs = visibleList.reduce((s, e) => s + Number(e.durationMins || 60) / 60, 0);
    const doneCnt = visibleList.filter((e) => e.status === 'completed').length;
    const clashes = detectClashesInList(visibleList);
    const activeTimers = visibleList.filter((e) => e.timerStartedAt).length;
    box.innerHTML = `
      <div class="kpi-card"><small>Jobs in View</small><strong>${visibleList.length} (${doneCnt} Done)</strong></div>
      <div class="kpi-card amber"><small>Est. Booked Revenue</small><strong>$${totalVal.toFixed(0)}</strong></div>
      <div class="kpi-card"><small>Booked Hours</small><strong>${totalHrs.toFixed(1)} hrs${activeTimers ? ` • ⏱️ ${activeTimers} Live` : ''}</strong></div>
      <div class="kpi-card ${clashes ? '' : 'good'}"><small>Crew Clashes</small><strong style="color:${clashes ? '#fca5a5' : '#6ee7b7'}">${clashes ? `⚠️ ${clashes} Overlap` : '✓ 0 Clashes'}</strong></div>
    `;
  }

  // Persist quick drag/timer/status update to server
  async function quickUpdateEvent(ev, patch, toastMsg = '') {
    const payload = { ...ev, ...patch };
    const res = await fetch('/api/calendar/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      showToast(data.error || 'Could not update booking');
      return null;
    }
    events = data.events || events;
    renderCalendar();
    if (data.conflicts?.length) {
      showToast(`⚠️ Moved, but overlaps "${data.conflicts[0].title}" on ${payload.crew}!`);
    } else if (toastMsg) {
      showToast(toastMsg);
    }
    return data.event;
  }

  async function toggleJobTimer(ev) {
    if (!ev?.id) return;
    if (ev.timerStartedAt) {
      const totalMins = Math.round(liveTrackedMins(ev) * 10) / 10;
      const updated = await quickUpdateEvent(
        ev,
        { timerStartedAt: null, trackedMins: totalMins },
        `⏹ Timer stopped — ${fmtTimer(totalMins)} logged on "${ev.title}"`
      );
      if (updated && editingEvent?.id === ev.id) {
        editingEvent = updated;
        refreshModalTimerBtn();
      }
    } else {
      const nextStatus = ev.status === 'booked' || ev.status === 'quoted' ? 'in_progress' : ev.status;
      const updated = await quickUpdateEvent(
        ev,
        { timerStartedAt: new Date().toISOString(), status: nextStatus },
        `⏱️ Live timer started for "${ev.title}" (marked On Site)`
      );
      if (updated && editingEvent?.id === ev.id) {
        editingEvent = updated;
        if ($('cal-f-status')) $('cal-f-status').value = updated.status;
        refreshModalTimerBtn();
      }
    }
  }

  function refreshModalTimerBtn() {
    const btn = $('cal-act-timer');
    if (!btn || !editingEvent) return;
    if (editingEvent.timerStartedAt) {
      btn.className = 'btn btn-danger btn-sm';
      btn.textContent = `⏹ Stop (${fmtTimer(liveTrackedMins(editingEvent))})`;
    } else {
      const logged = Number(editingEvent.trackedMins || 0);
      btn.className = 'btn btn-secondary btn-sm';
      btn.textContent = logged > 0 ? `▶ Resume (${fmtTimer(logged)})` : '⏱️ Start Timer';
    }
  }

  function openJobModal(ev = null, prefill = null) {
    const modal = $('cal-job-modal');
    if (!modal) return;
    editingEvent = ev;
    const isEdit = Boolean(ev && ev.id);
    const pre = typeof prefill === 'string' ? { date: prefill } : (prefill || {});

    $('cal-modal-title').textContent = isEdit ? `📅 Edit Job — ${ev.title}` : '📅 Schedule New Job';
    $('cal-f-id').value = ev?.id || '';
    $('cal-f-title').value = ev?.title || pre.title || '';
    $('cal-f-client').value = ev?.clientName || pre.clientName || '';
    if ($('cal-f-email')) $('cal-f-email').value = ev?.clientEmail || pre.clientEmail || '';
    $('cal-f-phone').value = ev?.phone || pre.phone || '';
    $('cal-f-address').value = ev?.address || pre.address || '';
    $('cal-f-suburb').value = ev?.suburb || pre.suburb || '';
    $('cal-f-date').value = ev?.date || pre.date || selectedDate || toIsoDate(new Date());
    $('cal-f-time').value = ev?.startTime || pre.startTime || '08:30';
    $('cal-f-dur').value = ev?.durationMins || pre.durationMins || 90;
    $('cal-f-crew').value = ev?.crew || pre.crew || 'Van 1';
    $('cal-f-status').value = ev?.status || pre.status || 'booked';
    $('cal-f-value').value = ev?.estValue || pre.estValue || '';
    $('cal-f-access').value = ev?.accessNotes || pre.accessNotes || '';
    $('cal-f-parts').value = ev?.partsNeeded || pre.partsNeeded || '';
    $('cal-f-notes').value = ev?.notes || pre.notes || '';

    const recWrap = $('cal-rec-wrap');
    const recSel = $('cal-f-recurrence');
    const recCnt = $('cal-f-rec-count');
    if (recWrap && recSel && recCnt) {
      recWrap.style.display = isEdit ? 'none' : 'block';
      recSel.value = 'none';
      recCnt.style.display = 'none';
      recCnt.value = '6';
    }

    $('cal-modal-delete').style.display = isEdit ? 'inline-flex' : 'none';
    const delSer = $('cal-modal-delete-series');
    if (delSer) delSer.style.display = isEdit && ev?.seriesId ? 'inline-flex' : 'none';

    const actBar = $('cal-modal-actions-bar');
    if (actBar) {
      actBar.style.display = isEdit ? 'flex' : 'none';
      if (isEdit) {
        $('cal-act-maps').href = buildGoogleMapsUrl(ev);
        const callBtn = $('cal-act-call');
        if (callBtn) {
          if (ev.phone) {
            callBtn.href = `tel:${ev.phone.replace(/\s+/g, '')}`;
            callBtn.style.display = 'inline-flex';
          } else {
            callBtn.style.display = 'none';
          }
        }
        refreshModalTimerBtn();
      }
    }
    modal.classList.add('open');
  }

  function closeJobModal() {
    $('cal-job-modal')?.classList.remove('open');
    editingEvent = null;
  }

  function wireDropTarget(el, onDropFn) {
    el.addEventListener('dragover', (e) => {
      e.preventDefault();
      el.classList.add('cal-drop-over');
    });
    el.addEventListener('dragleave', () => el.classList.remove('cal-drop-over'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      el.classList.remove('cal-drop-over');
      const id = e.dataTransfer?.getData('text/plain') || draggedEventId;
      if (!id) return;
      const ev = events.find((x) => x.id === id);
      if (ev) onDropFn(ev);
      draggedEventId = null;
    });
  }

  // =========================================================================
  // VIEW 1: MONTH GRID (with Drag-and-Drop Date Rescheduling)
  // =========================================================================
  function renderMonthView(list) {
    const year = anchorDate.getFullYear();
    const month = anchorDate.getMonth();
    const first = new Date(year, month, 1);
    $('cal-period-label').textContent = first.toLocaleDateString('en-AU', { month: 'long', year: 'numeric' });

    const startOffset = (first.getDay() + 6) % 7;
    const gridStart = new Date(year, month, 1 - startOffset);
    const todayStr = toIsoDate(new Date());

    const monthEvents = list.filter((e) => {
      const d = parseIsoDate(e.date);
      return d.getFullYear() === year && d.getMonth() === month;
    });
    renderKpis(monthEvents);

    const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const wrap = document.createElement('div');
    wrap.className = 'cal-month-grid';
    weekdays.forEach((w) => {
      const h = document.createElement('div');
      h.className = 'cal-weekday-head';
      h.textContent = w;
      wrap.appendChild(h);
    });

    for (let i = 0; i < 42; i++) {
      const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
      const iso = toIsoDate(d);
      const dayJobs = list.filter((e) => e.date === iso).sort((a, b) => a.startTime.localeCompare(b.startTime));
      const dayRev = dayJobs.reduce((s, j) => s + parseEstMoney(j.estValue), 0);
      const cell = document.createElement('div');
      cell.className = `cal-day-cell ${d.getMonth() !== month ? 'other-month' : ''} ${iso === todayStr ? 'is-today' : ''} ${iso === selectedDate ? 'is-selected' : ''}`;
      cell.innerHTML = `
        <div class="cal-day-num">
          <span>${d.getDate()}</span>
          ${dayJobs.length ? `<span style="font-size:10.5px; color:#7dd3fc">${dayJobs.length}j${dayRev ? ` · $${dayRev.toFixed(0)}` : ''}</span>` : ''}
        </div>
      `;
      dayJobs.slice(0, 3).forEach((ev) => {
        const pill = document.createElement('div');
        pill.className = `cal-ev-pill ${ev.status || 'booked'}`;
        pill.draggable = true;
        pill.title = `${fmt12h(ev.startTime)} ${ev.title} (${ev.crew}) — drag onto any day to reschedule`;
        pill.textContent = `${ev.seriesId ? '🔁 ' : ''}${ev.startTime} ${ev.title}`;
        pill.addEventListener('dragstart', (e) => {
          draggedEventId = ev.id;
          e.dataTransfer?.setData('text/plain', ev.id);
        });
        pill.addEventListener('click', (e) => {
          e.stopPropagation();
          selectedDate = iso;
          openJobModal(ev);
        });
        cell.appendChild(pill);
      });
      if (dayJobs.length > 3) {
        const more = document.createElement('div');
        more.style.cssText = 'font-size:10.5px; color:var(--accent); font-weight:700';
        more.textContent = `+${dayJobs.length - 3} more`;
        cell.appendChild(more);
      }

      wireDropTarget(cell, (ev) => {
        if (ev.date !== iso) {
          quickUpdateEvent(ev, { date: iso }, `📅 Moved "${ev.title}" to ${iso}`);
        }
      });

      cell.addEventListener('click', () => {
        selectedDate = iso;
        anchorDate = d;
        if (dayJobs.length) setView('day');
        else {
          renderCalendar();
          openJobModal(null, iso);
        }
      });
      wrap.appendChild(cell);
    }

    const stage = $('cal-stage');
    stage.innerHTML = '';
    stage.appendChild(wrap);
  }

  // =========================================================================
  // VIEW 2: 7-DAY WEEK BOARD (with Drag-and-Drop Date Rescheduling)
  // =========================================================================
  function renderWeekView(list) {
    const base = parseIsoDate(selectedDate);
    const offset = (base.getDay() + 6) % 7;
    const monday = new Date(base.getFullYear(), base.getMonth(), base.getDate() - offset);
    const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
    $('cal-period-label').textContent = `${monday.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })} – ${sunday.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })}`;

    const weekDates = [];
    for (let i = 0; i < 7; i++) {
      weekDates.push(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i));
    }
    const isoSet = new Set(weekDates.map(toIsoDate));
    renderKpis(list.filter((e) => isoSet.has(e.date)));

    const todayStr = toIsoDate(new Date());
    const grid = document.createElement('div');
    grid.className = 'cal-week-grid';

    weekDates.forEach((d) => {
      const iso = toIsoDate(d);
      const dayJobs = list.filter((e) => e.date === iso).sort((a, b) => a.startTime.localeCompare(b.startTime));
      const dayHrs = dayJobs.reduce((s, j) => s + Number(j.durationMins || 60) / 60, 0);
      const col = document.createElement('div');
      col.className = `cal-week-col ${iso === todayStr ? 'is-today' : ''}`;
      col.innerHTML = `
        <div class="cal-week-head">
          <span>${d.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric' })}${dayHrs ? ` <small style="color:var(--text-dim); font-weight:600">(${dayHrs.toFixed(1)}h)</small>` : ''}</span>
          <button type="button" class="btn btn-ghost btn-sm week-add-btn" style="padding:2px 7px; font-size:11px" title="Add job on ${iso}">+</button>
        </div>
      `;
      col.querySelector('.week-add-btn').addEventListener('click', () => {
        selectedDate = iso;
        openJobModal(null, iso);
      });

      wireDropTarget(col, (ev) => {
        if (ev.date !== iso) {
          quickUpdateEvent(ev, { date: iso }, `📅 Moved "${ev.title}" to ${d.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })}`);
        }
      });

      if (!dayJobs.length) {
        const em = document.createElement('div');
        em.style.cssText = 'font-size:11.5px; color:var(--text-dim); text-align:center; padding:18px 4px';
        em.textContent = 'Drop job here';
        col.appendChild(em);
      } else {
        dayJobs.forEach((ev) => {
          const card = document.createElement('div');
          card.className = `cal-job-card ${ev.status || 'booked'}`;
          card.draggable = true;
          card.innerHTML = `
            <div style="display:flex; justify-content:space-between; gap:4px; font-weight:800; color:#fbbf24">
              <span>${fmt12h(ev.startTime)}</span>
              <span style="color:#7dd3fc">${escapeHtml(ev.crew)}</span>
            </div>
            <strong style="color:var(--text)">${ev.seriesId ? '🔁 ' : ''}${escapeHtml(ev.title)}</strong>
            ${ev.clientName ? `<div style="color:var(--text-muted); font-size:11.5px">👤 ${escapeHtml(ev.clientName)}</div>` : ''}
            ${ev.suburb || ev.address ? `<div style="color:var(--text-muted); font-size:11px">📍 ${escapeHtml(ev.suburb || ev.address)}</div>` : ''}
            <div style="display:flex; justify-content:space-between; align-items:center; gap:4px; margin-top:2px">
              ${ev.estValue ? `<span style="color:#6ee7b7; font-size:11.5px; font-weight:700">${escapeHtml(ev.estValue)}</span>` : '<span></span>'}
              ${ev.timerStartedAt ? `<span class="cal-timer-pill running" data-timer-display="${escapeHtml(ev.id)}">⏱️ ${fmtTimer(liveTrackedMins(ev))}</span>` : ''}
            </div>
          `;
          card.addEventListener('dragstart', (e) => {
            draggedEventId = ev.id;
            e.dataTransfer?.setData('text/plain', ev.id);
          });
          card.addEventListener('click', () => {
            selectedDate = iso;
            openJobModal(ev);
          });
          col.appendChild(card);
        });
      }
      grid.appendChild(col);
    });

    const stage = $('cal-stage');
    stage.innerHTML = '';
    stage.appendChild(grid);
  }

  // =========================================================================
  // VIEW 3: MULTI-CREW HOURLY DISPATCH TIMELINE (6 AM – 7 PM, DRAG & DROP!)
  // =========================================================================
  function renderDispatchView(list) {
    const d = parseIsoDate(selectedDate);
    $('cal-period-label').textContent = `🚐 Dispatch Board · ${d.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}`;
    const dayJobs = list.filter((e) => e.date === selectedDate);
    renderKpis(dayJobs);

    const START_H = 6;  // 6:00 AM
    const END_H = 19;   // 7:00 PM
    const TOTAL_MINS = (END_H - START_H) * 60;
    const hours = [];
    for (let h = START_H; h < END_H; h++) hours.push(h);

    const crews = crewFilter !== 'all' ? [crewFilter] : getKnownCrews();
    const isToday = selectedDate === toIsoDate(new Date());
    const now = new Date();
    const nowMins = now.getHours() * 60 + now.getMinutes();
    const nowPct = ((nowMins - START_H * 60) / TOTAL_MINS) * 100;

    const wrap = document.createElement('div');
    wrap.className = 'cal-dispatch-wrap';

    const inner = document.createElement('div');
    inner.className = 'cal-dispatch-inner';

    const header = document.createElement('div');
    header.className = 'cal-dispatch-header';
    header.innerHTML =
      `<div>Crew / Van</div>` +
      hours.map((h) => `<div>${h % 12 || 12}${h < 12 ? 'a' : 'p'}</div>`).join('');
    inner.appendChild(header);

    crews.forEach((crew) => {
      const crewJobs = dayJobs.filter((j) => String(j.crew || 'Van 1').toLowerCase() === crew.toLowerCase());
      const crewHrs = crewJobs.reduce((s, j) => s + Number(j.durationMins || 60) / 60, 0);
      const crewRev = crewJobs.reduce((s, j) => s + parseEstMoney(j.estValue), 0);

      const row = document.createElement('div');
      row.className = 'cal-dispatch-row';

      const left = document.createElement('div');
      left.className = 'cal-dispatch-crew';
      left.innerHTML = `
        <strong style="font-size:13px; color:var(--text)">🚐 ${escapeHtml(crew)}</strong>
        <span style="font-size:11px; color:var(--text-muted)">${crewJobs.length} job${crewJobs.length === 1 ? '' : 's'} · ${crewHrs.toFixed(1)}h</span>
        ${crewRev ? `<span style="font-size:11px; color:#6ee7b7; font-weight:700">$${crewRev.toFixed(0)}</span>` : ''}
      `;
      row.appendChild(left);

      const lane = document.createElement('div');
      lane.className = 'cal-dispatch-lane';

      // 13 clickable & droppable hour slots
      hours.forEach((h) => {
        const slot = document.createElement('div');
        slot.className = 'cal-dispatch-slot';
        const hhmm = `${pad2(h)}:00`;
        slot.title = `Click to book ${crew} at ${fmt12h(hhmm)} — or drop a job here`;
        slot.addEventListener('click', () => {
          openJobModal(null, { date: selectedDate, startTime: hhmm, crew });
        });
        wireDropTarget(slot, (ev) => {
          quickUpdateEvent(
            ev,
            { date: selectedDate, crew, startTime: hhmm },
            `🚐 Dispatched "${ev.title}" → ${crew} at ${fmt12h(hhmm)}`
          );
        });
        lane.appendChild(slot);
      });

      // Live red current-time indicator line
      if (isToday && nowPct >= 0 && nowPct <= 100) {
        const line = document.createElement('div');
        line.className = 'cal-now-line';
        line.style.left = `${nowPct}%`;
        lane.appendChild(line);
      }

      // Proportional job blocks
      crewJobs.forEach((ev) => {
        const sMins = Math.max(START_H * 60, toMins(ev.startTime));
        const dur = Math.max(30, Number(ev.durationMins || 60));
        const leftPct = Math.max(0, Math.min(96, ((sMins - START_H * 60) / TOTAL_MINS) * 100));
        const widthPct = Math.max(5.5, Math.min(100 - leftPct, (dur / TOTAL_MINS) * 100));

        const block = document.createElement('div');
        block.className = `cal-dispatch-block ${ev.status || 'booked'}`;
        block.style.left = `${leftPct}%`;
        block.style.width = `${widthPct}%`;
        block.draggable = true;
        block.title = `${fmt12h(ev.startTime)}–${fmt12h(addMins(ev.startTime, dur))} • ${ev.title} (${ev.clientName || 'Client'}) • Drag to move crew or time`;
        block.innerHTML = `
          <div style="font-weight:800; white-space:nowrap; overflow:hidden; text-overflow:ellipsis">${ev.seriesId ? '🔁 ' : ''}${escapeHtml(ev.title)}</div>
          <div style="font-size:10.5px; color:#dbeafe; white-space:nowrap; overflow:hidden; text-overflow:ellipsis">${fmt12h(ev.startTime)} • ${escapeHtml(ev.suburb || ev.clientName || '')} ${ev.estValue ? `• ${escapeHtml(ev.estValue)}` : ''}</div>
        `;
        block.addEventListener('dragstart', (e) => {
          draggedEventId = ev.id;
          e.dataTransfer?.setData('text/plain', ev.id);
        });
        block.addEventListener('click', (e) => {
          e.stopPropagation();
          openJobModal(ev);
        });
        lane.appendChild(block);
      });

      row.appendChild(lane);
      inner.appendChild(row);
    });

    wrap.appendChild(inner);

    const tip = document.createElement('div');
    tip.style.cssText = 'font-size:11.5px; color:var(--text-muted); margin-top:8px';
    tip.textContent = '💡 Tip: Click any empty hour box to book that exact Van & time, or drag any job block onto another Van or hour to re-dispatch instantly.';

    const stage = $('cal-stage');
    stage.innerHTML = '';
    stage.appendChild(wrap);
    stage.appendChild(tip);
  }

  // =========================================================================
  // VIEW 4: DAY RUN / FIELD AGENDA (with Live Timer, Quick Call, Status & Maps)
  // =========================================================================
  function renderDayView(list) {
    const d = parseIsoDate(selectedDate);
    $('cal-period-label').textContent = d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const dayJobs = list.filter((e) => e.date === selectedDate).sort((a, b) => a.startTime.localeCompare(b.startTime));
    renderKpis(dayJobs);

    const stage = $('cal-stage');
    if (!dayJobs.length) {
      stage.innerHTML = `<div class="card empty-state">
        <div style="font-size:36px; margin-bottom:6px">☀️</div>
        <h3 style="margin:0 0 6px; color:var(--text)">Clear Schedule on ${escapeHtml(selectedDate)}</h3>
        <p style="margin:0 0 12px">Use the AI Smart Scheduler above or click <strong>➕ New Job</strong> to book your first stop.</p>
        <button class="btn btn-primary btn-sm" type="button" id="cal-day-empty-add">➕ Book a Job on This Day</button>
      </div>`;
      $('cal-day-empty-add')?.addEventListener('click', () => openJobModal(null, selectedDate));
      return;
    }

    const multiMapUrl = buildMultiStopMapsUrl(dayJobs);
    const wrap = document.createElement('div');
    wrap.className = 'pane-stack';

    if (multiMapUrl) {
      const topBar = document.createElement('div');
      topBar.className = 'card';
      topBar.style.cssText = 'padding:11px 15px; display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap';
      topBar.innerHTML = `
        <div><strong>🗺️ Full Day Route (${dayJobs.length} stop${dayJobs.length === 1 ? '' : 's'})</strong> <span style="font-size:12px; color:var(--text-muted)">${dayJobs.map((j) => escapeHtml(j.suburb || j.address || j.title)).join(' → ')}</span></div>
        <div style="display:flex; gap:6px; flex-wrap:wrap">
          <a class="btn btn-success btn-sm" href="${escapeHtml(multiMapUrl)}" target="_blank" rel="noopener">🗺️ Open Full Route in Maps</a>
          <button class="btn btn-secondary btn-sm" type="button" id="cal-day-copy-run">📋 Copy Day Run SMS</button>
        </div>
      `;
      topBar.querySelector('#cal-day-copy-run')?.addEventListener('click', async () => {
        const txt = `Run Sheet (${selectedDate}):\n` + dayJobs.map((j, i) => `${i + 1}. ${fmt12h(j.startTime)} — ${j.title} | ${j.clientName || ''} | ${[j.address, j.suburb].filter(Boolean).join(', ')}${j.accessNotes ? ` | Access: ${j.accessNotes}` : ''}${j.partsNeeded ? ` | Parts: ${j.partsNeeded}` : ''}`).join('\n');
        await navigator.clipboard.writeText(txt);
        showToast('Day run sheet copied!');
      });
      wrap.appendChild(topBar);
    }

    dayJobs.forEach((ev, idx) => {
      const sm = statusMeta(ev.status);
      const endT = addMins(ev.startTime, ev.durationMins || 60);
      const logged = liveTrackedMins(ev);
      const card = document.createElement('div');
      card.className = 'card';
      card.style.borderLeft = `4px solid ${ev.status === 'urgent' ? '#ef4444' : ev.status === 'completed' ? '#10b981' : ev.status === 'in_progress' ? '#f59e0b' : '#38bdf8'}`;
      card.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px; flex-wrap:wrap">
          <div style="min-width:0; flex:1">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap">
              <span class="step-tag">#${idx + 1} • ${fmt12h(ev.startTime)} – ${fmt12h(endT)}</span>
              <span class="step-tag" style="color:#7dd3fc">🚐 ${escapeHtml(ev.crew)}</span>
              <span class="step-tag">${sm.icon} ${sm.label}</span>
              ${ev.seriesId ? `<span class="step-tag">🔁 ${escapeHtml(ev.recurrence || 'Recurring')}</span>` : ''}
              ${ev.estValue ? `<strong style="color:#6ee7b7; font-size:13.5px">${escapeHtml(ev.estValue)}</strong>` : ''}
              ${logged > 0 || ev.timerStartedAt ? `<span class="cal-timer-pill ${ev.timerStartedAt ? 'running' : ''}" data-timer-display="${escapeHtml(ev.id)}">⏱️ ${fmtTimer(logged)}</span>` : ''}
            </div>
            <h3 style="margin:8px 0 4px; font-size:16px">${escapeHtml(ev.title)}</h3>
            <div class="history-meta">
              ${ev.clientName ? `👤 ${escapeHtml(ev.clientName)}` : ''}${ev.phone ? ` • 📞 <a href="tel:${escapeHtml(ev.phone.replace(/\s+/g, ''))}" style="color:#7dd3fc; text-decoration:none">${escapeHtml(ev.phone)}</a>` : ''}${ev.address || ev.suburb ? ` • 📍 ${escapeHtml([ev.address, ev.suburb].filter(Boolean).join(', '))}` : ''}
            </div>
            ${ev.accessNotes ? `<div style="font-size:12.5px; color:#fde68a; margin-top:6px">🔑 Access / Site Info: ${escapeHtml(ev.accessNotes)}</div>` : ''}
            ${ev.partsNeeded ? `<div style="font-size:12.5px; color:#7dd3fc; margin-top:4px">🧰 Parts on Van: ${escapeHtml(ev.partsNeeded)}</div>` : ''}
            ${ev.notes ? `<div style="font-size:12.5px; color:var(--text-muted); margin-top:4px">${escapeHtml(ev.notes)}</div>` : ''}
          </div>
          <div style="display:flex; gap:6px; flex-wrap:wrap; flex-shrink:0">
            <button class="btn ${ev.timerStartedAt ? 'btn-danger' : 'btn-secondary'} btn-sm day-timer" type="button">${ev.timerStartedAt ? '⏹ Stop Timer' : '⏱️ Timer'}</button>
            <button class="btn btn-success btn-sm day-omw" type="button">💬 On My Way</button>
            <a class="btn btn-secondary btn-sm" href="${escapeHtml(buildGoogleMapsUrl(ev))}" target="_blank" rel="noopener">🗺️ Maps</a>
            <button class="btn btn-secondary btn-sm day-invoice" type="button">🧾 Invoice</button>
            <button class="btn btn-secondary btn-sm day-toggle-done" type="button">${ev.status === 'completed' ? '↺ Reopen' : '✅ Done'}</button>
            <button class="btn btn-primary btn-sm day-edit" type="button">✏️ Details</button>
          </div>
        </div>
      `;
      card.querySelector('.day-timer').addEventListener('click', () => toggleJobTimer(ev));
      card.querySelector('.day-omw').addEventListener('click', async () => {
        await navigator.clipboard.writeText(buildOnMyWaySms(ev));
        showToast(`💬 Copied "On My Way" SMS for ${ev.clientName || ev.title}!`);
      });
      card.querySelector('.day-invoice').addEventListener('click', () => {
        const mins = Math.round(liveTrackedMins(ev));
        const evWithTime = mins > 0 ? { ...ev, durationMins: mins, notes: `${ev.notes ? ev.notes + '\n' : ''}Tracked on-site time: ${(mins / 60).toFixed(2)} hrs`.trim() } : ev;
        openInvoiceFromJob?.(evWithTime);
      });
      card.querySelector('.day-toggle-done').addEventListener('click', async () => {
        const nextStatus = ev.status === 'completed' ? 'booked' : 'completed';
        const patch = { status: nextStatus };
        if (nextStatus === 'completed' && ev.timerStartedAt) {
          patch.timerStartedAt = null;
          patch.trackedMins = Math.round(liveTrackedMins(ev) * 10) / 10;
        }
        await quickUpdateEvent(ev, patch, nextStatus === 'completed' ? '✅ Marked job Completed!' : 'Marked Booked');
      });
      card.querySelector('.day-edit').addEventListener('click', () => openJobModal(ev));
      wrap.appendChild(card);
    });

    stage.innerHTML = '';
    stage.appendChild(wrap);
  }

  function renderCalendar() {
    updateCrewDropdown();
    updateTodayBadge();
    const list = filteredEvents();
    if (view === 'month') renderMonthView(list);
    else if (view === 'week') renderWeekView(list);
    else if (view === 'dispatch') renderDispatchView(list);
    else renderDayView(list);
  }

  function setView(v) {
    view = v;
    document.querySelectorAll('#cal-view-tabs [data-calview]').forEach((b) => {
      b.classList.toggle('active', b.dataset.calview === v);
    });
    renderCalendar();
  }

  async function fetchEvents() {
    try {
      const res = await fetch('/api/calendar/events');
      const data = await res.json();
      if (res.ok && data.ok) {
        events = Array.isArray(data.events) ? data.events : [];
        renderCalendar();
      }
    } catch { /* ignore */ }
  }

  // Navigation, Search & Filters
  document.querySelectorAll('#cal-view-tabs [data-calview]').forEach((b) => {
    b.addEventListener('click', () => setView(b.dataset.calview));
  });
  $('cal-prev')?.addEventListener('click', () => {
    if (view === 'month') anchorDate = new Date(anchorDate.getFullYear(), anchorDate.getMonth() - 1, 1);
    else if (view === 'week') {
      const d = parseIsoDate(selectedDate);
      d.setDate(d.getDate() - 7);
      selectedDate = toIsoDate(d);
      anchorDate = d;
    } else {
      const d = parseIsoDate(selectedDate);
      d.setDate(d.getDate() - 1);
      selectedDate = toIsoDate(d);
      anchorDate = d;
    }
    renderCalendar();
  });
  $('cal-next')?.addEventListener('click', () => {
    if (view === 'month') anchorDate = new Date(anchorDate.getFullYear(), anchorDate.getMonth() + 1, 1);
    else if (view === 'week') {
      const d = parseIsoDate(selectedDate);
      d.setDate(d.getDate() + 7);
      selectedDate = toIsoDate(d);
      anchorDate = d;
    } else {
      const d = parseIsoDate(selectedDate);
      d.setDate(d.getDate() + 1);
      selectedDate = toIsoDate(d);
      anchorDate = d;
    }
    renderCalendar();
  });
  $('cal-today')?.addEventListener('click', () => {
    anchorDate = new Date();
    selectedDate = toIsoDate(anchorDate);
    renderCalendar();
  });
  $('cal-search')?.addEventListener('input', (e) => { searchQuery = e.target.value; renderCalendar(); });
  $('cal-crew-filter')?.addEventListener('change', (e) => { crewFilter = e.target.value; renderCalendar(); });
  $('cal-status-filter')?.addEventListener('change', (e) => { statusFilter = e.target.value; renderCalendar(); });
  $('btn-cal-new')?.addEventListener('click', () => openJobModal(null, selectedDate));
  $('btn-cal-export-ics')?.addEventListener('click', () => downloadIcs(filteredEvents()));

  // Recurrence selector show/hide count
  $('cal-f-recurrence')?.addEventListener('change', (e) => {
    const cnt = $('cal-f-rec-count');
    if (cnt) cnt.style.display = e.target.value === 'none' ? 'none' : 'block';
  });

  // Smart Open-Slot / Urgent Callout Finder
  $('btn-cal-find-slot')?.addEventListener('click', () => {
    const p = $('cal-slot-panel');
    if (!p) return;
    const opening = p.style.display === 'none';
    p.style.display = opening ? 'block' : 'none';
    if (opening && $('slot-start') && !$('slot-start').value) {
      $('slot-start').value = toIsoDate(new Date());
    }
  });
  $('cal-slot-close')?.addEventListener('click', () => {
    if ($('cal-slot-panel')) $('cal-slot-panel').style.display = 'none';
  });
  $('btn-slot-search')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const suburb = ($('slot-suburb')?.value || '').trim();
    const durationMins = Number($('slot-dur')?.value || 90);
    const startDate = $('slot-start')?.value || toIsoDate(new Date());
    btn.disabled = true;
    btn.textContent = '⏳ Scanning...';
    try {
      const res = await fetch('/api/tools/calendar/find-slot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ suburb, durationMins, startDate, crew: crewFilter }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Could not scan slots');
      const box = $('cal-slot-results');
      const slots = data.slots || [];
      if (!slots.length) {
        box.innerHTML = `<div style="font-size:12.5px; color:var(--text-muted)">No open ${durationMins}-min windows found in the next 14 days.</div>`;
      } else {
        box.innerHTML = slots
          .map(
            (s, i) => `
          <div class="cal-slot-card ${s.sameSuburb ? 'same-suburb' : ''}">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:6px">
              <strong style="font-size:13.5px">${escapeHtml(s.dayLabel)}</strong>
              <span class="step-tag" style="color:#7dd3fc">🚐 ${escapeHtml(s.crew)}</span>
            </div>
            <div style="font-size:13px; font-weight:800; color:#fbbf24">${fmt12h(s.startTime)} – ${fmt12h(s.endTime)} (${s.durationMins}m)</div>
            <div style="font-size:11.5px; color:var(--text-muted)">${escapeHtml(s.reason)}</div>
            <button class="btn btn-primary btn-sm slot-book-btn" type="button" data-si="${i}" style="margin-top:4px; justify-content:center">✅ Book This Slot</button>
          </div>`
          )
          .join('');
        box.querySelectorAll('.slot-book-btn').forEach((b) => {
          b.addEventListener('click', () => {
            const s = slots[Number(b.dataset.si)];
            if (!s) return;
            openJobModal(null, {
              date: s.date,
              startTime: s.startTime,
              durationMins: s.durationMins,
              crew: s.crew,
              suburb,
            });
          });
        });
      }
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '🔍 Find Best Slots';
    }
  });

  // Modal Save / Delete / Connected Tool Handoffs
  $('cal-modal-close')?.addEventListener('click', closeJobModal);
  $('cal-modal-cancel')?.addEventListener('click', closeJobModal);
  $('cal-job-modal')?.addEventListener('click', (e) => { if (e.target === $('cal-job-modal')) closeJobModal(); });

  $('cal-modal-save')?.addEventListener('click', async () => {
    const title = ($('cal-f-title').value || '').trim();
    if (!title) { showToast('Enter a job title first.'); $('cal-f-title').focus(); return; }
    const recurrence = $('cal-f-recurrence')?.value || 'none';
    const recurrenceCount = Number($('cal-f-rec-count')?.value || 1);
    const payload = {
      id: $('cal-f-id').value || undefined,
      seriesId: editingEvent?.seriesId || undefined,
      recurrence: editingEvent?.id ? (editingEvent.recurrence || 'none') : recurrence,
      recurrenceCount: editingEvent?.id ? 1 : recurrenceCount,
      trackedMins: editingEvent?.trackedMins || 0,
      timerStartedAt: editingEvent?.timerStartedAt || null,
      title,
      clientName: $('cal-f-client').value.trim(),
      clientEmail: $('cal-f-email')?.value.trim() || '',
      phone: $('cal-f-phone').value.trim(),
      address: $('cal-f-address').value.trim(),
      suburb: $('cal-f-suburb').value.trim(),
      date: $('cal-f-date').value || selectedDate,
      startTime: $('cal-f-time').value || '08:30',
      durationMins: Number($('cal-f-dur').value || 90),
      crew: $('cal-f-crew').value.trim() || 'Van 1',
      status: $('cal-f-status').value || 'booked',
      estValue: $('cal-f-value').value.trim(),
      accessNotes: $('cal-f-access').value.trim(),
      partsNeeded: $('cal-f-parts').value.trim(),
      notes: $('cal-f-notes').value.trim(),
    };
    const res = await fetch('/api/calendar/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { showToast(data.error || 'Could not save booking'); return; }
    events = data.events || events;
    selectedDate = payload.date;
    anchorDate = parseIsoDate(payload.date);
    closeJobModal();
    renderCalendar();
    if (data.createdCount > 1) {
      showToast(`🔁 Created ${data.createdCount} recurring bookings (${recurrence})!`);
    } else if (data.conflicts?.length) {
      showToast(`⚠️ Saved, but overlaps "${data.conflicts[0].title}" on ${payload.crew}!`);
    } else {
      showToast('📅 Job saved to Calendar!');
    }
  });

  $('cal-modal-delete')?.addEventListener('click', async () => {
    if (!editingEvent?.id) return;
    if (!confirm(`Delete "${editingEvent.title}" from your Calendar?`)) return;
    const res = await fetch(`/api/calendar/events/${encodeURIComponent(editingEvent.id)}`, { method: 'DELETE' });
    const data = await res.json();
    if (res.ok && data.ok) {
      events = data.events || events.filter((x) => x.id !== editingEvent.id);
      closeJobModal();
      renderCalendar();
      showToast('🗑️ Booking deleted from Calendar');
    }
  });

  $('cal-modal-delete-series')?.addEventListener('click', async () => {
    if (!editingEvent?.id || !editingEvent?.seriesId) return;
    if (!confirm(`Delete ALL recurring bookings in the "${editingEvent.title}" series?`)) return;
    const res = await fetch(`/api/calendar/events/${encodeURIComponent(editingEvent.id)}?scope=series`, { method: 'DELETE' });
    const data = await res.json();
    if (res.ok && data.ok) {
      events = data.events || events;
      closeJobModal();
      renderCalendar();
      showToast('🗑️ Deleted entire recurring series');
    }
  });

  $('cal-act-timer')?.addEventListener('click', () => toggleJobTimer(editingEvent));
  $('cal-act-omw')?.addEventListener('click', async () => {
    if (!editingEvent) return;
    await navigator.clipboard.writeText(buildOnMyWaySms(editingEvent));
    showToast('💬 "On My Way" SMS copied!');
  });
  $('cal-act-remind')?.addEventListener('click', async () => {
    if (!editingEvent) return;
    await navigator.clipboard.writeText(buildReminderSms(editingEvent));
    showToast('🔔 Reminder SMS copied!');
  });
  $('cal-act-gmail')?.addEventListener('click', async (e) => {
    if (!editingEvent) return;
    const ev = editingEvent;
    const to = ($('cal-f-email')?.value || ev.clientEmail || '').trim() || prompt('Enter client email address for booking confirmation:', '');
    if (!to || !to.trim()) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '📧 Sending...';
    try {
      const p = getProfile();
      const dStr = parseIsoDate(ev.date).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      const res = await fetch('/api/gmail/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: to.trim(),
          subject: `Booking Confirmed: ${ev.title} — ${dStr} at ${fmt12h(ev.startTime)}`,
          text: `Hi ${ev.clientName || 'there'},\n\nThis is a quick confirmation from ${p.businessName || 'our team'} for your upcoming job:\n\nJob: ${ev.title}\nDate: ${dStr}\nArrival Time: ${fmt12h(ev.startTime)}\nAddress: ${[ev.address, ev.suburb].filter(Boolean).join(', ') || 'As discussed'}\n${ev.estValue ? `Estimated Cost: ${ev.estValue}\n` : ''}\nIf you need to reschedule or add any access notes, simply reply to this email or call ${p.phone || 'us'}.\n\nThanks,\n${p.businessName || 'AuraTradie'}`,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Gmail send failed');
      showToast(`📧 Booking confirmation sent via Gmail (${data.from || ''})!`);
    } catch (err) {
      showToast(err.message);
      if (err.message.toLowerCase().includes('not connected')) switchTab('settings');
    } finally {
      btn.disabled = false;
      btn.textContent = '📧 Email via Gmail';
    }
  });
  $('cal-act-ics')?.addEventListener('click', () => {
    if (!editingEvent) return;
    downloadIcs([editingEvent], `${(editingEvent.title || 'Job').replace(/[^a-zA-Z0-9-_]/g, '_')}.ics`);
  });
  $('cal-act-report')?.addEventListener('click', () => {
    if (!editingEvent) return;
    const ev = editingEvent;
    closeJobModal();
    loadIntoJobReport?.({
      photos: [],
      note: `Job: ${ev.title}\nClient: ${ev.clientName || ''} (${ev.phone || ''})\nAddress: ${[ev.address, ev.suburb].filter(Boolean).join(', ')}\nDate: ${ev.date}\nParts: ${ev.partsNeeded || ''}\nNotes: ${ev.notes || ''}`.trim(),
    });
    switchTab('workspace');
    showToast('📋 Loaded calendar job into Job Report!');
  });
  $('cal-act-invoice')?.addEventListener('click', () => {
    if (!editingEvent) return;
    const ev = editingEvent;
    const mins = Math.round(liveTrackedMins(ev));
    const evWithTime = mins > 0 ? { ...ev, durationMins: mins, notes: `${ev.notes ? ev.notes + '\n' : ''}Tracked on-site time: ${(mins / 60).toFixed(2)} hrs`.trim() } : ev;
    closeJobModal();
    openInvoiceFromJob?.(evWithTime);
  });
  $('cal-act-vault')?.addEventListener('click', async () => {
    if (!editingEvent) return;
    const ev = editingEvent;
    const picked = await chooseVaultFolder?.({ title: `🔐 Save "${ev.title}" to Vault Folder` });
    if (!picked) return;
    const r = await fetch('/api/vault/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: `note-${ev.id}`,
        kind: 'saved_note',
        folderId: picked.folderId,
        title: `${ev.title} (${ev.date} ${fmt12h(ev.startTime)})`,
        ref: 'BOOKING',
        clientName: ev.clientName,
        address: [ev.address, ev.suburb].filter(Boolean).join(', '),
        amount: ev.estValue,
        status: statusMeta(ev.status).label,
        summary: [
          ev.phone ? `Phone: ${ev.phone}` : '',
          `Crew: ${ev.crew} (${ev.durationMins} mins)`,
          ev.accessNotes ? `Access: ${ev.accessNotes}` : '',
          ev.partsNeeded ? `Parts: ${ev.partsNeeded}` : '',
          ev.notes || '',
        ].filter(Boolean).join('\n'),
      }),
    });
    if (r.ok) {
      refreshVault?.();
      showToast(`🔐 Booking saved into "${picked.folderName}"!`);
    }
  });

  // AI Smart Scheduler (Text + Voice + Screenshot)
  $('btn-cal-ai-photo')?.addEventListener('click', () => $('cal-ai-file')?.click());
  $('cal-ai-file')?.addEventListener('change', async (e) => {
    for (const f of Array.from(e.target.files || [])) {
      if (!f.type.startsWith('image/')) continue;
      aiImages.push({ name: f.name || 'booking.jpg', dataUrl: await compressImageFile(f) });
    }
    const box = $('cal-ai-thumbs');
    if (box) {
      box.innerHTML = aiImages.map((img, i) => `<div class="thumb-card"><img src="${img.dataUrl}" style="height:68px" /><button class="thumb-remove" data-i="${i}" type="button">×</button></div>`).join('');
      box.querySelectorAll('.thumb-remove').forEach((b) => {
        b.addEventListener('click', () => { aiImages.splice(Number(b.dataset.i), 1); b.closest('.thumb-card').remove(); });
      });
    }
    e.target.value = '';
  });

  attachLiveVoiceButton({
    buttonEl: $('btn-cal-ai-mic'),
    inputEl: $('cal-ai-input'),
    statusEl: $('cal-ai-status'),
    idleLabel: '🎤 Speak',
    showToast,
  });

  async function runAiSchedule() {
    const prompt = ($('cal-ai-input')?.value || '').trim();
    if (!prompt && !aiImages.length) {
      showToast('Type/speak a booking or attach a screenshot first.');
      $('cal-ai-input')?.focus();
      return;
    }
    const btn = $('btn-cal-ai-run');
    btn.disabled = true;
    btn.textContent = '⏳ Scheduling...';
    try {
      const res = await fetch('/api/tools/calendar/ai-schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          images: aiImages,
          referenceDate: toIsoDate(new Date()),
          profile: getProfile(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || `AI scheduling failed (${res.status})`);
      if (!Array.isArray(data.created) || !data.created.length) {
        throw new Error('Could not book job — include a job title, day, or time.');
      }
      events = data.events || events;
      $('cal-ai-input').value = '';
      aiImages = [];
      if ($('cal-ai-thumbs')) $('cal-ai-thumbs').innerHTML = '';

      if (data.created?.[0]?.date) {
        selectedDate = data.created[0].date;
        anchorDate = parseIsoDate(selectedDate);
      }
      const clashBox = $('cal-clash-banner');
      if (clashBox) {
        if (data.clashWarning || (data.conflicts || []).length) {
          const msg = data.clashWarning || data.conflicts.map((c) => `"${c.booking}" overlaps ${c.clashesWith.join(', ')}`).join(' • ');
          clashBox.innerHTML = `<div class="alert-box">⚠️ <strong>Clash Detected:</strong> ${escapeHtml(msg)}</div>`;
        } else {
          clashBox.innerHTML = '';
        }
      }
      renderCalendar();
      showToast(`📅 ${data.summary || `Booked ${data.created?.length || 1} job(s)!`}`);
    } catch (err) {
      showToast(`Schedule error: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '⚡ AI Book Job';
    }
  }
  $('btn-cal-ai-run')?.addEventListener('click', runAiSchedule);
  $('cal-ai-input')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') runAiSchedule(); });

  // AI Route Optimizer & Gap Finder
  $('btn-cal-optimize')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '⏳ Optimizing...';
    try {
      const res = await fetch('/api/tools/calendar/optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: selectedDate, profile: getProfile() }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Optimization failed');
      const opt = data.optimization || {};
      const box = $('cal-opt-box');
      box.style.display = 'block';
      box.innerHTML = `
        <div class="card" style="border-color:rgba(16,185,129,0.45)">
          <div class="card-header">
            <div>
              <h3 class="card-title">🚗 AI Optimized Route for ${escapeHtml(selectedDate)}</h3>
              <p class="card-desc">${escapeHtml(opt.headline || '')}</p>
            </div>
            <div style="display:flex; gap:6px; flex-wrap:wrap">
              <button class="btn btn-success btn-sm" type="button" id="cal-opt-apply">✅ Apply Suggested Times</button>
              <button class="btn btn-primary btn-sm" type="button" id="cal-opt-copy">📋 Copy Crew SMS</button>
              <button class="btn btn-ghost btn-sm" type="button" id="cal-opt-close">✕</button>
            </div>
          </div>
          ${(opt.openGaps || []).length ? `<div class="alert-box ok" style="margin-bottom:8px">💡 <strong>Open Slots to Fill:</strong> ${opt.openGaps.map(escapeHtml).join(' • ')}</div>` : ''}
          ${(opt.vanPartsChecklist || []).length ? `<div style="font-size:12.5px; color:#7dd3fc; margin-bottom:8px">🧰 <strong>Morning Van Parts Load:</strong> ${opt.vanPartsChecklist.map(escapeHtml).join(', ')}</div>` : ''}
          <textarea class="field-textarea" style="min-height:86px; font-size:12.5px" readonly>${escapeHtml(opt.crewSmsBrief || '')}</textarea>
        </div>
      `;
      $('cal-opt-close')?.addEventListener('click', () => { box.style.display = 'none'; });
      $('cal-opt-copy')?.addEventListener('click', async () => {
        await navigator.clipboard.writeText(opt.crewSmsBrief || '');
        showToast('Crew morning brief copied!');
      });
      $('cal-opt-apply')?.addEventListener('click', async () => {
        const r2 = await fetch('/api/tools/calendar/optimize', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ date: selectedDate, profile: getProfile(), applyTimes: true }),
        });
        const d2 = await r2.json();
        if (r2.ok && d2.ok) {
          events = d2.events || events;
          setView('dispatch');
          showToast('✅ Applied optimized stop times!');
        }
      });
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '🚗 AI Route';
    }
  });

  fetchEvents();

  return {
    refreshCalendar: fetchEvents,
    openOnDate(isoDate) {
      if (isoDate && /^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
        selectedDate = isoDate;
        anchorDate = parseIsoDate(isoDate);
      }
      switchTab('calendar');
      setView('day');
      fetchEvents();
    },
  };
}
