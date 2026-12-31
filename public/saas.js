// SnapTrades SaaS Engine: Command Home, Multi-Tradie Auth, 60-Sec Onboarding,
// Web-Only Stripe Billing (with Native Companion Guard), Mobile Drawer & PWA Install.
import { getCountryRule, normalizeCountry, detectBrowserCountry } from './regions.js';

export function initSaasPlatform(ctx) {
  const {
    $,
    getProfile,
    replaceProfileForAccount,
    applyProfilePatch,
    switchTab,
    showToast,
    escapeHtml,
    refreshVault,
    refreshCalendar,
    refreshConnectionStatus,
    openInvoiceFromJob,
  } = ctx;

  const detectedNative = Boolean(
    window.Capacitor?.isNativePlatform?.() ||
    /[?&]native=1/.test(location.search) ||
    /SnapTradesNative/i.test(navigator.userAgent || '')
  );
  if (detectedNative) {
    try { sessionStorage.setItem('snaptrades_native', '1'); } catch { /* ignore */ }
  }
  const isNativeApp = detectedNative || (() => {
    try { return sessionStorage.getItem('snaptrades_native') === '1'; } catch { return false; }
  })();

  if (isNativeApp) {
    document.body.classList.add('native-app-mode');
    try {
      const capPlugins = window.Capacitor?.Plugins;
      capPlugins?.StatusBar?.setStyle?.({ style: 'DARK' }).catch?.(() => {});
      capPlugins?.StatusBar?.setBackgroundColor?.({ color: '#0b0f14' }).catch?.(() => {});
      capPlugins?.SplashScreen?.hide?.().catch?.(() => {});
    } catch { /* no-op on web browsers */ }
  }

  let currentUser = null;
  let currentBilling = null;
  let deferredInstallPrompt = null;
  let landingAuthRequested = false;

  // =========================================================================
  // 0. PUBLIC LANDING PAGE (Interactive Demo Tabs, ROI Calculator & CTAs)
  // =========================================================================
  function getLpDemos(country) {
    const isUS = normalizeCountry(country) === 'US';
    return {
      voice: isUS
        ? {
          input: '<strong>"Invoice Sarah at 412 Oak Ridge Rd Austin for 2 hours labor plus a $110 kitchen faucet, then push it to QuickBooks."</strong>',
          steps: [
            ['Drafted Invoice PDF ($360.00 USD · Card, Apple Pay &amp; Zelle)', 'Ready'],
            ['Pushed Unsent Invoice Straight to QuickBooks Online', 'For review'],
            ['Review-First Gmail Preview With PDF Attached', 'You approve'],
            ['Saved Inside Client Folder in Your Vault', 'Filed'],
          ],
        }
        : {
          input: '<strong>"Invoice Sarah at 14 King St Norwood for 2 hours labour plus a $110 kitchen mixer tap, then draft it in Xero."</strong>',
          steps: [
            ['Drafted Tax Invoice PDF ($396.00 inc GST · Card, Apple Pay &amp; PayID)', 'Ready'],
            ['Pushed Draft Invoice Straight to Xero', 'Draft'],
            ['Review-First Gmail Preview With PDF Attached', 'You approve'],
            ['Saved Inside Client Folder in Your Vault', 'Filed'],
          ],
        },
      smsquote: {
        input: '<strong>Box 1: "Replace gas line" &nbsp;·&nbsp; Box 2: "Installing 2 toilets" &nbsp;·&nbsp; Target: $1,450 ex ' + (isUS ? 'tax' : 'GST') + '</strong>',
        steps: [
          ['Built One Clean, Itemized Quote From Your Boxes', 'Editable'],
          ['Generated 3 Ready-to-Paste SMS Quotes (Full · Fast · Follow-Up)', '1-tap copy'],
          [isUS ? 'Convert Straight to Invoice With USD Sales Tax' : 'Convert Straight to Invoice With 10% AU GST', 'Zero retyping'],
          ['Branded Quote PDF With Signature Line', 'Ready'],
        ],
      },
      bas: {
        input: isUS
          ? '<strong>Snapped faded Home Depot receipt + gas station receipt right off the truck dashboard.</strong>'
          : '<strong>Snapped faded Bunnings receipt + BP fuel docket right off the ute dashboard.</strong>',
        steps: [
          [isUS ? 'Extracted Vendor, Date, Total &amp; Sales Tax' : 'Extracted Supplier, ABN, Date, Total &amp; GST', 'Review first'],
          ['Saved Receipt Photo Permanently in Your Vault', 'Never fades'],
          [isUS ? 'Quarterly Tax Year Totals (Q1–Q4 Purchases &amp; Tax)' : 'Quarterly FY Totals (Q1–Q4 Purchases &amp; GST)', 'Real-time'],
          ['1-Click Export Accountant-Ready Summary CSV', 'Tax time done'],
        ],
      },
      link: {
        input: isUS
          ? '<strong>1-Tap Missed-Call Text-Back from your real cell:</strong> <code>snaptrades.io/yourbiz/request/callback-x9k2a1</code>'
          : '<strong>1-Tap Missed-Call Text-Back from your real mobile:</strong> <code>snaptrades.io/yourbiz/request/callback-x9k2a1</code>',
        steps: [
          [isUS ? 'Customer Uploaded 4 Photos + ZIP / Address Details' : 'Customer Uploaded 4 Photos + Suburb Details', 'No 45-min drive'],
          ['Private AI Review &amp; Ballpark Range for Your Eyes First', 'You approve'],
          ['1-Click Convert to Quote or Calendar Booking', 'Instant'],
          ['Photos &amp; Link Stay Saved Permanently in Vault', 'Saved'],
        ],
      },
    };
  }

  let activeDemoKey = 'voice';
  function renderLpDemo(key = activeDemoKey) {
    activeDemoKey = key;
    const d = getLpDemos(lpCountry)[key];
    if (!d) return;
    document.querySelectorAll('#lp-demo-tabs .lp-demo-tab').forEach((b) => {
      b.classList.toggle('active', b.dataset.demo === key);
    });
    if ($('lp-demo-input')) $('lp-demo-input').innerHTML = d.input;
    if ($('lp-demo-results')) {
      $('lp-demo-results').innerHTML = d.steps
        .map(([label, tag]) => `<div class="lp-demo-step"><strong>${label}</strong><span>${tag}</span></div>`)
        .join('');
    }
  }

  document.querySelectorAll('#lp-demo-tabs .lp-demo-tab').forEach((btn) => {
    btn.addEventListener('click', () => renderLpDemo(btn.dataset.demo));
  });

  let lpCountry = (() => {
    try {
      const saved = localStorage.getItem('snaptrades_lp_country');
      if (saved) return normalizeCountry(saved);
    } catch { /* ignore */ }
    return detectBrowserCountry();
  })();

  function applyLandingCountry(code) {
    lpCountry = normalizeCountry(code);
    const rule = getCountryRule(lpCountry);
    try { localStorage.setItem('snaptrades_lp_country', lpCountry); } catch { /* ignore */ }
    document.querySelectorAll('#lp-country-switcher button[data-lpc]').forEach((b) => {
      b.classList.toggle('active', b.dataset.lpc === lpCountry);
    });
    const setTxt = (id, v) => { const el = $(id); if (el) el.textContent = v; };
    setTxt('lp-eyebrow-region', `Built for Solo ${rule.name} ${rule.tradiePlural}`);
    const h1 = $('lp-hero-h1');
    if (h1) h1.innerHTML = `Speak a Job From Your ${rule.vehicleWord.charAt(0).toUpperCase() + rule.vehicleWord.slice(1)}. Send the <span>Invoice in 15 Seconds</span>.`;
    const isUS = rule.code === 'US';
    document.title = isUS
      ? 'SnapTrades — AI Trade Office for US Contractors'
      : 'SnapTrades — AI Trade Office for Australian Tradies';
    const sub = $('lp-hero-sub');
    if (sub) {
      sub.textContent = isUS
        ? 'Built for solo plumbers, electricians, HVAC techs, and carpenters in the United States. Talk into your phone to build branded PDF invoices, SMS quotes, QuickBooks Online drafts, and Sales Tax receipt summaries—no night-time typing.'
        : 'Built for solo plumbers, sparkies, chippies, and HVAC operators. Talk into your phone to build branded PDF invoices, SMS quotes, Xero drafts, and receipt summaries—no night-time typing.';
    }
    setTxt('lp-trust-acct', isUS ? 'QuickBooks Online & Gmail Review' : 'Xero Drafts & Gmail Review');
    setTxt('lp-trust-tax', rule.taxLabelShort);
    setTxt('lp-ute-eyebrow', isUS ? '30-Second Truck Workflow' : '30-Second Ute Workflow');
    setTxt(
      'lp-ute-step1-desc',
      isUS
        ? '"Invoice Sarah, 412 Oak Ridge Rd Austin, 2 hrs labor plus $110 kitchen faucet." Live words appear as you speak.'
        : '"Invoice Sarah, 14 King St Norwood, 2 hrs labour plus $110 mixer tap." Live words appear as you speak.',
    );
    setTxt(
      'lp-ute-step2-desc',
      isUS
        ? 'Check ZIP, dollar lines, and Sales Tax total in large tap-to-edit boxes—fix any road-noise typo in 1 tap.'
        : 'Check suburb, dollar lines, and 10% GST total in large tap-to-edit boxes—fix any road-noise typo in 1 tap.',
    );
    setTxt('lp-ute-step3-title', isUS ? '3. Download Branded Invoice PDF' : '3. Download Branded A4 Tax Invoice');
    setTxt(
      'lp-ute-step3-desc',
      isUS
        ? 'Generates a clean PDF with your State License/EIN, Zelle/Venmo, and Sales Tax ready to send to the homeowner.'
        : 'Generates a clean PDF with your ABN, BSB, PayID, and 10% AU GST ready to send to the homeowner.',
    );
    setTxt('lp-ute-step4-title', isUS ? '4. Push to QuickBooks & Send Preview' : '4. Push Draft to Xero & Send Preview');
    setTxt(
      'lp-ute-step4-desc',
      isUS
        ? 'QuickBooks invoices always land unsent for review and Gmail opens a review-first preview—you stay 100% in control.'
        : 'Xero always lands as a Draft and Gmail opens a review-first preview—you stay 100% in control.',
    );
    setTxt(
      'lp-proof-sub',
      isUS
        ? 'No dark software screenshots—here is the actual white invoice PDF and the mobile link a homeowner opens.'
        : 'No dark software screenshots—here is the actual white A4 tax invoice PDF and the mobile link a homeowner opens.',
    );
    setTxt('lp-proof-inv-lbl', isUS ? 'Branded Invoice PDF' : 'Branded A4 Tax Invoice PDF');
    setTxt('lp-inv-biz-name', isUS ? 'Your Trade Business LLC' : 'Your Trade Business Pty Ltd');
    setTxt(
      'lp-inv-work-desc',
      isUS
        ? 'Replaced leaking kitchen faucet, tested pressure & cleaned work area.'
        : 'Replaced leaking kitchen mixer tap, tested pressure & cleaned site.',
    );
    setTxt('lp-inv-row1-desc', isUS ? 'Labor — plumbing repair & testing' : 'Labour — plumbing repair & testing');
    setTxt('lp-inv-row2-desc', isUS ? 'Kitchen faucet & braided supply lines' : 'Kitchen mixer tap & braided hoses');
    setTxt('lp-ph-phone', isUS ? 'Cell Phone Number' : 'Mobile Number');
    setTxt('lp-ph-addr', isUS ? 'Street Address & ZIP Code' : 'Suburb / Street Address');
    setTxt('lp-ph-desc', isUS ? 'What needs fixing? (e.g. dripping faucet under sink)' : 'What needs fixing? (e.g. dripping tap under sink)');
    setTxt('lp-ph-btn', isUS ? 'Send Photos to Contractor' : 'Send Photos to Tradie');
    setTxt(
      'lp-ph-foot',
      isUS
        ? 'Powered by SnapTrades · Your details go straight to your contractor'
        : 'Powered by SnapTrades · Your details go straight to your tradie',
    );
    setTxt(
      'lp-feat-sub',
      isUS
        ? 'Built strictly for solo US contractors on a phone screen—no corporate dispatch clutter.'
        : 'Built strictly for solo Australian operators on a phone screen—no corporate dispatch clutter.',
    );
    setTxt('lp-feat1-title', isUS ? 'Voice-to-Invoice + QuickBooks Online' : 'Voice-to-Invoice + Xero Drafts');
    if ($('lp-feat1-desc')) {
      $('lp-feat1-desc').innerHTML = isUS
        ? 'Speak the job once from your truck. SnapTrades drafts the itemized PDF invoice with USD Sales Tax, Zelle/Venmo &amp; Check/Card, pushes an <strong>unsent</strong> invoice straight to QuickBooks Online, and opens a review-first Gmail preview before anything sends.'
        : 'Speak the job once from your ute. SnapTrades drafts the itemized A4 PDF invoice with 10% AU GST, BSB &amp; PayID, pushes a <strong>Draft</strong> straight to Xero, and opens a review-first Gmail preview before anything sends.';
    }
    setTxt(
      'lp-feat2-desc',
      isUS
        ? 'Stop driving 45 minutes to quote small jobs. Text a unique link with your business name—homeowners upload photos and address details straight to your screen for review first.'
        : 'Stop driving 45 minutes to quote small jobs. Text a unique link with your business name—homeowners upload photos and suburb details straight to your screen for review first.',
    );
    setTxt('lp-feat4-title', isUS ? 'Glovebox Receipt & Tax Summary' : 'Glovebox Receipt & GST Summary');
    setTxt(
      'lp-feat4-desc',
      isUS
        ? "Snap Home Depot, Lowe's, Ferguson, and gas receipts before thermal ink fades. Extracts vendor, date, total, and sales tax for a CPA-ready CSV summary so tax time takes minutes—not a weekend."
        : 'Snap Bunnings, Reece, and fuel dockets before thermal ink fades. Extracts supplier, ABN, total, and GST for an accountant-ready CSV summary so tax time takes minutes—not a weekend.',
    );
    if ($('lp-feat6-desc')) {
      $('lp-feat6-desc').innerHTML = isUS
        ? 'Save $50+/mo on separate missed-call apps. Tap once when your phone rings on a job to text back from your <strong>real cell number</strong> with your name &amp; business-branded photo link—no fake tracking number.'
        : 'Save $50+/mo on separate missed-call apps. Tap once when your phone rings on the tools to text back from your <strong>real mobile number</strong> with your name &amp; business-branded photo link—no fake tracking number.';
    }
    setTxt('lp-cmp-eyebrow', isUS ? 'Why Solo Contractors Switch' : 'Why Solo Tradies Switch');
    setTxt(
      'lp-cmp-h2',
      isUS
        ? 'Paper, QuickBooks-Only & Legacy Apps vs. SnapTrades'
        : 'Paper, Xero-Only & Legacy Apps vs. SnapTrades',
    );
    setTxt('lp-cmp-col2', isUS ? 'Paper / QuickBooks-Only' : 'Paper / Xero-Only');
    setTxt('lp-cmp-col3', isUS ? 'Legacy Field Service Apps' : 'Legacy Tradie Apps');
    setTxt('lp-cmp-row4', isUS ? 'Receipt & Tax Summary CSV' : 'Receipt & GST Summary CSV');
    setTxt('lp-cmp-row4-old', isUS ? 'Faded receipts in truck' : 'Faded dockets in glovebox');
    setTxt('lp-cmp-pay-old', isUS ? 'Chasing checks & transfers for weeks' : 'Chasing bank transfers for weeks');
    if ($('lp-cmp-mpay-old')) {
      $('lp-cmp-mpay-old').innerHTML = isUS
        ? '<span class="lp-cmp-lbl">Old Way / Legacy</span>Chasing checks / add-ons'
        : '<span class="lp-cmp-lbl">Old Way / Legacy</span>Chasing transfers / add-ons';
    }
    setTxt('lp-cmp-m4-title', isUS ? 'Receipt & Tax Summary CSV' : 'Receipt & GST Summary CSV');
    if ($('lp-cmp-m4-old')) {
      $('lp-cmp-m4-old').innerHTML = isUS
        ? '<span class="lp-cmp-lbl">Old Way / Legacy</span>Lost receipts / extra app'
        : '<span class="lp-cmp-lbl">Old Way / Legacy</span>Lost dockets / extra app';
    }
    setTxt('lp-roi-eyebrow', isUS ? 'Quick Math' : 'Quick Maths');
    setTxt('lp-roi-h2', isUS ? 'Less Than Half an Hour of Your Service Call Rate' : 'Less Than Half an Hour of Your Callout Rate');
    setTxt('lp-fb-eyebrow', isUS ? 'Early Contractor Feedback' : 'Early Tradie Feedback');
    setTxt('lp-fb-h2', isUS ? 'Built With Real US Solo Contractors' : 'Built With Real Aussie Solo Tradies');
    setTxt('lp-fb-empty-title', isUS ? 'Founding Contractor Spots Open' : 'Founding Tradie Spots Open');
    setTxt('lp-price-plan-name', isUS ? 'Solo Contractor' : 'Solo Tradie');
    if ($('lp-price-pdf-li')) {
      $('lp-price-pdf-li').innerHTML = isUS
        ? '<svg class="lp-ico" viewBox="0 0 24 24" style="color:#6ee7b7"><polyline points="20 6 9 17 4 12"/></svg> Voice-to-Invoice + Branded PDF'
        : '<svg class="lp-ico" viewBox="0 0 24 24" style="color:#6ee7b7"><polyline points="20 6 9 17 4 12"/></svg> Voice-to-Invoice + Branded A4 PDF';
    }
    if ($('lp-price-acct-li')) {
      $('lp-price-acct-li').innerHTML = isUS
        ? '<svg class="lp-ico" viewBox="0 0 24 24" style="color:#6ee7b7"><polyline points="20 6 9 17 4 12"/></svg> QuickBooks Online &amp; Review-First Gmail Sends'
        : '<svg class="lp-ico" viewBox="0 0 24 24" style="color:#6ee7b7"><polyline points="20 6 9 17 4 12"/></svg> Xero Drafts &amp; Review-First Gmail Sends';
    }
    setTxt('lp-crew-prefix', isUS ? 'Running 3+ trucks? ' : 'Running 3+ vans? ');
    setTxt('lp-faq-h2', isUS ? 'Questions Contractors Ask First' : 'Questions Tradies Ask First');
    setTxt(
      'lp-faq-acct-q',
      isUS
        ? 'Will SnapTrades accidentally email clients or change my QuickBooks books?'
        : 'Will SnapTrades accidentally email clients or change my Xero books?',
    );
    if ($('lp-faq-acct-a')) {
      $('lp-faq-acct-a').innerHTML = isUS
        ? 'Never. QuickBooks pushes always land <strong>unsent</strong> for your review and Gmail always opens a review-first preview—nothing goes to a customer or bookkeeper until you check the numbers and approve it.'
        : 'Never. Xero pushes always land as <strong>Draft Invoices</strong> and Gmail always opens a review-first preview—nothing goes to a customer or bookkeeper until you check the numbers and approve it.';
    }
    setTxt('lp-faq-tax-q', isUS ? 'Does it give tax or IRS filing advice?' : 'Does it give tax or BAS lodgement advice?');
    setTxt(
      'lp-faq-tax-a',
      isUS
        ? 'No. The Receipt & Tax Summary (CSV) extracts receipt totals and sales tax fields to organize your paperwork for your CPA or tax advisor—always confirm figures before filing.'
        : 'No. The Receipt & GST Summary (Accountant CSV) extracts receipt totals and GST fields to organise your paperwork for your accountant or registered BAS agent—always confirm figures before lodging.',
    );
    setTxt(
      'lp-final-h2',
      isUS
        ? 'Speak One Real Job Before You Leave the Driveway.'
        : 'Speak One Real Job Before You Finish Your Smoko.',
    );
    setTxt('pw-brand-sub', isUS ? 'snaptrades.io · US Contractor AI Office' : 'snaptrades.io · Australian Trade AI Office');
    if ($('pw-email')) $('pw-email').placeholder = isUS ? 'you@yourtrade.com' : 'you@yourtrade.com.au';
    if ($('lp-footer-bizmeta')) $('lp-footer-bizmeta').style.display = isUS ? 'none' : 'inline';
    setTxt(
      'pw-step1-sub',
      isUS
        ? 'Voice-to-Invoice, QuickBooks Online, Customer Photo Links, SMS Quotes & Receipt Summary CSV. Card required on Step 2 ($0 due today) — cancel in 1 click anytime.'
        : 'Voice-to-Invoice, Xero Drafts, Customer Photo Links, SMS Quotes & Receipt Summary CSV. Card required on Step 2 ($0 due today) — cancel in 1 click anytime.',
    );
    renderLpDemo(activeDemoKey);
    window.__applyLandingCountryToApp?.(lpCountry);
    setTxt('lp-inv-biz-meta', rule.sampleBizMeta);
    setTxt('lp-inv-doc-type', rule.invoiceDocTitle);
    const addrEl = $('lp-inv-addr');
    if (addrEl) addrEl.innerHTML = `<strong style="color:#64748b; font-size:10px; text-transform:uppercase; display:block">Bill To</strong>Sarah Mitchell<br/>${escapeHtml(rule.sampleAddress)}`;
    const payEl = $('lp-inv-paybox');
    if (payEl) {
      payEl.innerHTML = isUS
        ? `<strong>Pay via Zelle / Venmo or Check / Card</strong>${escapeHtml(rule.samplePayLine1)}<br/>${escapeHtml(rule.samplePayLine2)}`
        : `<strong>Pay via Bank Transfer or ${escapeHtml(rule.instantPayLabel)}</strong>${escapeHtml(rule.samplePayLine1)}<br/>${escapeHtml(rule.samplePayLine2)}`;
    }
    const subAmt = 360;
    const taxAmt = subAmt * (rule.defaultTaxRate / 100);
    const totAmt = subAmt + taxAmt;
    setTxt('lp-inv-u1', `${rule.symbol}125.00`);
    setTxt('lp-inv-a1', `${rule.symbol}250.00`);
    setTxt('lp-inv-u2', `${rule.symbol}110.00`);
    setTxt('lp-inv-a2', `${rule.symbol}110.00`);
    setTxt('lp-inv-sub', `${rule.symbol}${subAmt.toFixed(2)}`);
    setTxt('lp-inv-tax-lbl', `${rule.taxName} (${rule.defaultTaxRate}%)`);
    setTxt('lp-inv-tax', `${rule.symbol}${taxAmt.toFixed(2)}`);
    setTxt('lp-inv-tot-lbl', `Total Due (${rule.currency})`);
    setTxt('lp-inv-tot', `${rule.symbol}${totAmt.toFixed(2)}`);
    setTxt('lp-price-amount', `${rule.symbol}${rule.priceAmount}`);
    setTxt('lp-price-curr', ` ${rule.currency}/mo`);
    setTxt('lp-roi-rate-lbl', `Your hourly rate (${rule.symbol} ${rule.currency})`);
    setTxt('auth-price-note', `$0 due today · Card required on next step · ${rule.priceDisplay} after 7 days · Cancel anytime`);
    if ($('auth-email')) $('auth-email').placeholder = isUS ? 'you@yourtrade.com' : 'you@yourtrade.com.au';
    const pTaxLi = $('lp-price-tax-li');
    if (pTaxLi) pTaxLi.innerHTML = `<svg class="lp-ico" viewBox="0 0 24 24" style="color:#6ee7b7"><polyline points="20 6 9 17 4 12"/></svg> Glovebox Receipt &amp; ${escapeHtml(rule.taxName)} Summary (Accountant CSV)`;
    setTxt('lp-footer-region', `Built for ${rule.name} Trades`);
    if ($('lp-link-privacy')) $('lp-link-privacy').href = `/privacy?country=${lpCountry}`;
    if ($('lp-link-terms')) $('lp-link-terms').href = `/terms?country=${lpCountry}`;
    if ($('pw-country')) $('pw-country').value = lpCountry;
    if ($('auth-country')) $('auth-country').value = lpCountry;
    updateRoiCalc();
  }

  document.querySelectorAll('#lp-country-switcher button[data-lpc]').forEach((btn) => {
    btn.addEventListener('click', () => applyLandingCountry(btn.dataset.lpc));
  });
  $('auth-country')?.addEventListener('change', (e) => applyLandingCountry(e.target.value));
  $('pw-country')?.addEventListener('change', (e) => applyLandingCountry(e.target.value));

  function updateRoiCalc() {
    const rule = getCountryRule(lpCountry);
    const hrs = Number($('lp-roi-hrs')?.value || 8);
    const rate = Number($('lp-roi-rate')?.value || 125);
    const monthlyHrs = Math.round(hrs * 4.33);
    const monthlyVal = Math.round(hrs * rate * 4.33);
    if ($('lp-roi-hrs-val')) $('lp-roi-hrs-val').textContent = `${hrs} hrs/week`;
    if ($('lp-roi-rate-val')) $('lp-roi-rate-val').textContent = `${rule.symbol}${rate}/hr`;
    if ($('lp-roi-monthly')) $('lp-roi-monthly').textContent = `${rule.symbol}${monthlyVal.toLocaleString(rule.locale)}/mo`;
    if ($('lp-roi-sub')) {
      $('lp-roi-sub').innerHTML = `That's <strong>${monthlyHrs} hours/month</strong> off the tools — vs <strong>${escapeHtml(rule.priceDisplay)}</strong> all-in for SnapTrades.`;
    }
  }
  $('lp-roi-hrs')?.addEventListener('input', updateRoiCalc);
  $('lp-roi-rate')?.addEventListener('input', updateRoiCalc);
  applyLandingCountry(lpCountry);

  // Auto-swap to real recorded 30-sec ute video when public/media/ute-demo.mp4 exists
  const uteVideo = $('lp-ute-video');
  const uteWalkthrough = $('lp-ute-walkthrough');
  if (uteVideo) {
    uteVideo.addEventListener('canplay', () => {
      uteVideo.style.display = 'block';
      if (uteWalkthrough) uteWalkthrough.style.display = 'none';
    }, { once: true });
    uteVideo.addEventListener('error', () => {
      uteVideo.style.display = 'none';
      if (uteWalkthrough) uteWalkthrough.style.display = 'grid';
    }, { once: true });
  }

  // Hydrate real Australian business footer (ABN, support email, phone) from env vars
  fetch('/api/public-config')
    .then((r) => r.json())
    .then((cfg) => {
      if (!cfg?.ok) return;
      const metaEl = $('lp-footer-bizmeta');
      if (metaEl && cfg.businessAbn) {
        metaEl.textContent = ` · ABN: ${cfg.businessAbn}`;
        metaEl.style.display = lpCountry === 'US' ? 'none' : 'inline';
      }
      const supEl = $('lp-footer-support');
      const crewMailEl = $('lp-crew-mailto');
      if (cfg.supportEmail) {
        if (supEl) {
          supEl.href = `mailto:${cfg.supportEmail}`;
          supEl.textContent = cfg.supportEmail;
          supEl.style.display = 'inline';
        }
        if (crewMailEl) {
          crewMailEl.href = `mailto:${cfg.supportEmail}?subject=${encodeURIComponent('SnapTrades Crew Pricing (3+ Vans)')}`;
        }
      } else if (crewMailEl) {
        crewMailEl.addEventListener('click', (e) => {
          e.preventDefault();
          landingAuthRequested = true;
          setPaywallAuthMode('signup');
          renderPaywallGate();
        });
      }
      const phEl = $('lp-footer-phone');
      if (phEl && cfg.supportPhone) {
        phEl.textContent = `SMS / Support: ${cfg.supportPhone}`;
        phEl.style.display = 'inline';
      }
    })
    .catch(() => { });

  // Load real owner-approved tradie feedback onto landing page (shows Founding Tradies invite when 0)
  fetch('/api/feedback/public')
    .then((r) => r.json())
    .then((d) => {
      const grid = $('lp-fb-grid');
      if (!grid || !d?.ok || !Array.isArray(d.items) || !d.items.length) return;
      grid.innerHTML = d.items
        .map((it) => {
          const stars = '★'.repeat(Math.min(5, Math.max(1, Number(it.rating) || 5)));
          const author = [it.name, it.trade, it.suburb].filter(Boolean).join(' · ');
          return `
            <div class="lp-fb-card">
              <div class="lp-fb-stars" aria-label="${it.rating} out of 5 stars">${stars}</div>
              <p class="lp-fb-quote">"${escapeHtml(it.quote)}"</p>
              <div class="lp-fb-author">${escapeHtml(author)}</div>
            </div>`;
        })
        .join('');
    })
    .catch(() => { });

  // Submit real Early Access Feedback from inside the app (#tab-home)
  $('btn-fb-submit')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const msg = $('fb-status-msg');
    const quote = $('fb-quote')?.value.trim() || '';
    if (quote.length < 10) {
      showToast('Write at least a short sentence (10+ characters) first.');
      $('fb-quote')?.focus();
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Sending...';
    if (msg) msg.style.display = 'none';
    try {
      const r = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: $('fb-name')?.value.trim() || '',
          trade: $('fb-trade')?.value.trim() || '',
          suburb: $('fb-suburb')?.value.trim() || '',
          rating: Number($('fb-rating')?.value) || 5,
          quote,
          allowPublic: Boolean($('fb-allow-public')?.checked),
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(d.error || 'Could not send feedback.');
      if ($('fb-quote')) $('fb-quote').value = '';
      if (msg) {
        msg.textContent = 'Thanks! Your feedback was saved — really appreciate you helping shape SnapTrades.';
        msg.style.display = 'block';
      }
      showToast('Feedback sent — thank you!');
    } catch (err) {
      showToast(err.message || 'Could not send feedback.');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Send Feedback';
    }
  });

  document.querySelectorAll('[data-lp-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.lpAction;
      landingAuthRequested = true;
      setPaywallAuthMode(act === 'login' ? 'login' : 'signup');
      renderPaywallGate();
      setTimeout(() => ($('pw-email') || $('pw-biz'))?.focus(), 60);
    });
  });

  $('pw-back-landing-btn')?.addEventListener('click', () => {
    landingAuthRequested = false;
    renderPaywallGate();
  });

  // =========================================================================
  // 1. PWA SERVICE WORKER + INSTALL PROMPT
  // =========================================================================
  if ('serviceWorker' in navigator && !isNativeApp) {
    navigator.serviceWorker.register('/sw.js').catch(() => { });
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    const btn = $('btn-install-pwa');
    if (btn) btn.style.display = 'inline-flex';
    const a2hsBtn = $('a2hs-install-btn');
    if (a2hsBtn) a2hsBtn.style.display = 'inline-flex';
    renderA2hsBanner();
  });

  function renderA2hsBanner() {
    const banner = $('a2hs-banner');
    if (!banner || isNativeApp) return;
    const isStandalone = window.matchMedia?.('(display-mode: standalone)')?.matches || window.navigator.standalone === true;
    let dismissed = false;
    try { dismissed = localStorage.getItem('snaptrades_a2hs_dismissed') === '1'; } catch { /* ignore */ }
    if (isStandalone || dismissed) {
      banner.style.display = 'none';
      return;
    }
    const isIos = /iPhone|iPad|iPod/i.test(navigator.userAgent || '');
    const stepsEl = $('a2hs-steps-text');
    if (stepsEl) {
      stepsEl.innerHTML = isIos
        ? '1. Tap the <strong>Share</strong> icon in Safari → 2. Tap <strong>Add to Home Screen</strong> so it sits next to Messages &amp; Maps.'
        : deferredInstallPrompt
          ? 'Tap <strong>Add to Home Screen</strong> to pin SnapTrades next to Messages &amp; Maps like a native app.'
          : '1. Tap the browser menu (⋮) → 2. Tap <strong>Add to Home screen</strong> or <strong>Install app</strong>.';
    }
    banner.style.display = 'flex';
  }
  renderA2hsBanner();

  $('a2hs-dismiss-btn')?.addEventListener('click', () => {
    try { localStorage.setItem('snaptrades_a2hs_dismissed', '1'); } catch { /* ignore */ }
    if ($('a2hs-banner')) $('a2hs-banner').style.display = 'none';
  });
  $('a2hs-install-btn')?.addEventListener('click', () => $('btn-install-pwa')?.click());
  $('first-win-mic-btn')?.addEventListener('click', () => {
    $('btn-agent-mic')?.click();
    if ($('first-win-banner')) $('first-win-banner').style.display = 'none';
  });

  $('btn-install-pwa')?.addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      if (choice?.outcome === 'accepted') {
        showToast('📲 SnapTrades installed on your device!');
        const btn = $('btn-install-pwa');
        if (btn) btn.style.display = 'none';
      }
    } else {
      showToast('📲 On iPhone: tap Share → "Add to Home Screen". On Android: browser menu → "Install App".');
    }
  });

  // =========================================================================
  // 2. MOBILE SLIDE-OUT DRAWER & BOTTOM NAV SYNC
  // =========================================================================
  const sidebar = document.querySelector('.sidebar');
  const drawerBackdrop = $('mobile-drawer-backdrop');

  function closeMobileDrawer() {
    sidebar?.classList.remove('mobile-open');
    drawerBackdrop?.classList.remove('show');
  }

  function toggleMobileDrawer() {
    const open = !sidebar?.classList.contains('mobile-open');
    sidebar?.classList.toggle('mobile-open', open);
    drawerBackdrop?.classList.toggle('show', open);
  }

  $('btn-mobile-menu')?.addEventListener('click', toggleMobileDrawer);
  $('mobile-nav-more')?.addEventListener('click', toggleMobileDrawer);
  drawerBackdrop?.addEventListener('click', closeMobileDrawer);

  document.querySelectorAll('.sidebar .nav-btn[data-tab], .mobile-bottom-nav [data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => closeMobileDrawer());
  });

  // =========================================================================
  // 3. AUTH & BILLING STATE RENDERING
  // =========================================================================
  function renderAccountAndPlanBadges() {
    const acctBtn = $('btn-account-pill');
    const signoutIconBtn = $('btn-topbar-signout');
    const planPill = $('btn-plan-pill');
    const sidebarPlanBox = $('sidebar-plan-box');

    if (acctBtn) {
      if (currentUser) {
        const label = currentUser.businessName || currentUser.email.split('@')[0];
        acctBtn.textContent = `👤 ${label}`;
        acctBtn.title = `Signed in as ${currentUser.email}`;
      } else {
        acctBtn.textContent = '👤 Sign Up / Login';
        acctBtn.title = 'Create your SnapTrades account or sign in';
      }
    }
    if (signoutIconBtn) {
      signoutIconBtn.style.display = currentUser ? 'inline-flex' : 'none';
    }

    const b = currentBilling;
    if (planPill && !isNativeApp && b) {
      if (b.status === 'active') {
        planPill.textContent = 'Solo All-In';
        planPill.className = 'plan-pill active-plan web-only-billing';
      } else if (b.status === 'trialing' && b.hasAccess) {
        planPill.textContent = `Trial · ${b.trialDaysLeft || 7}d left`;
        planPill.className = 'plan-pill trial-plan web-only-billing';
      } else {
        planPill.textContent = 'Start 7-Day Trial';
        planPill.className = 'plan-pill warn-plan web-only-billing';
      }
    }

    if (sidebarPlanBox && !isNativeApp && b) {
      const subText =
        b.status === 'active'
          ? `Solo Tradie (${b.priceDisplay || '$49 AUD/mo'}) · Active`
          : b.status === 'trialing' && b.hasAccess
            ? `${b.trialDaysLeft || 7} day(s) left in 7-Day Free Trial`
            : 'Add card to start 7-day free trial';
      sidebarPlanBox.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:6px">
          <strong style="font-size:12px; color:var(--text)">${b.status === 'active' ? 'Solo All-In' : '7-Day Free Trial'}</strong>
          <span style="font-size:10.5px; color:var(--accent); font-weight:800">${b.status === 'active' ? 'ACTIVE' : b.hasAccess ? `${b.trialDaysLeft || 7}d` : 'CARD'}</span>
        </div>
        <div style="font-size:11px; color:var(--text-muted); margin:4px 0 8px">${escapeHtml(subText)}</div>
        <button class="btn btn-primary btn-sm" type="button" id="sidebar-upgrade-btn" style="width:100%; justify-content:center">
          ${b.hasAccess ? 'Manage Plan' : 'Start 7-Day Free Trial'}
        </button>
      `;
      $('sidebar-upgrade-btn')?.addEventListener('click', openBillingModal);
    }

    renderPaywallGate();
  }

  // =========================================================================
  // 3B. FULL-SCREEN CARD-REQUIRED 7-DAY FREE TRIAL PAYWALL GATE
  // =========================================================================
  let pwAuthMode = 'signup';

  function setPaywallAuthMode(mode) {
    pwAuthMode = mode;
    $('pw-tab-signup')?.classList.toggle('active', mode === 'signup');
    $('pw-tab-login')?.classList.toggle('active', mode === 'login');
    const extra = $('pw-signup-extra');
    if (extra) extra.style.display = mode === 'signup' ? 'grid' : 'none';
    const subBtn = $('pw-auth-submit');
    if (subBtn) {
      subBtn.textContent =
        mode === 'signup'
          ? 'Continue to Step 2 — Start 7-Day Trial ($0 Today)'
          : 'Sign In to SnapTrades';
    }
    const err = $('pw-auth-error');
    if (err) err.style.display = 'none';
    const fpBtn = $('pw-forgot-btn');
    if (fpBtn) fpBtn.style.display = mode === 'login' ? 'inline-block' : 'none';
  }

  $('pw-tab-signup')?.addEventListener('click', () => setPaywallAuthMode('signup'));
  $('pw-tab-login')?.addEventListener('click', () => setPaywallAuthMode('login'));
  ['pw-email', 'pw-password'].forEach((id) => {
    $(id)?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        $('pw-auth-submit')?.click();
      }
    });
  });
  ['auth-email', 'auth-password'].forEach((id) => {
    $(id)?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        $('auth-submit-btn')?.click();
      }
    });
  });

  $('pw-auth-submit')?.addEventListener('click', async () => {
    const email = $('pw-email')?.value.trim();
    const password = $('pw-password')?.value || '';
    const businessName = $('pw-biz')?.value.trim();
    const tradeType = $('pw-trade')?.value || 'Plumbing & Gas';
    const country = normalizeCountry($('pw-country')?.value || lpCountry || 'AU');
    const errBox = $('pw-auth-error');
    const btn = $('pw-auth-submit');
    if (errBox) errBox.style.display = 'none';
    btn.disabled = true;
    try {
      const endpoint = pwAuthMode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, businessName, tradeType, country }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Authentication failed.');
      currentUser = data.user;
      currentBilling = data.billing;
      replaceProfileForAccount?.(currentUser?.id || '', {
        ...(currentUser?.profile || {}),
        ...(businessName ? { businessName } : {}),
        ...(tradeType ? { tradeType } : {}),
        country: normalizeCountry(currentUser?.country || currentUser?.profile?.country || country),
        email: currentUser?.email || '',
      });
      renderAccountAndPlanBadges();
      if (currentBilling?.hasAccess) {
        await Promise.all([refreshVault?.(), refreshCalendar?.(), refreshConnectionStatus?.(), window.__expensesTracker?.refreshExpenses?.(), refreshHomeDashboard()]);
        if (pwAuthMode === 'signup' && !currentUser.onboardingDone) {
          showToast('Welcome! Complete 3 quick fields and speak your first invoice.');
          openOnboardingModal();
        } else {
          showToast(`Welcome back, ${currentUser.businessName || currentUser.email}!`);
        }
      } else {
        showToast('Account created! Add your card to start your 7-day free trial ($0 today).');
      }
    } catch (err) {
      if (errBox) {
        errBox.textContent = err.message;
        errBox.style.display = 'block';
      }
    } finally {
      btn.disabled = false;
    }
  });

  async function performSignOut() {
    await fetch('/api/auth/logout', { method: 'POST' });
    currentUser = null;
    landingAuthRequested = false;
    replaceProfileForAccount?.('', null);
    authModal?.classList.remove('open');
    await syncAuthState();
    await Promise.all([refreshVault?.(), refreshCalendar?.(), refreshConnectionStatus?.(), window.__expensesTracker?.refreshExpenses?.(), refreshHomeDashboard()]);
    showToast('Signed out');
  }

  $('pw-signout-btn')?.addEventListener('click', performSignOut);
  $('btn-topbar-signout')?.addEventListener('click', performSignOut);

  async function startStripeCheckout(planId, btnEl) {
    if (isNativeApp) {
      showToast('Payments are web-only — open SnapTrades in your web browser.');
      return;
    }
    if (!currentUser) {
      showToast('Create an account or sign in first.');
      return;
    }
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.dataset.origLabel = btnEl.textContent;
      btnEl.textContent = 'Opening Stripe Checkout...';
    }
    try {
      const r = await fetch('/api/billing/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planId, email: currentUser?.email || getProfile().email || '' }),
      });
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error(d.error || 'Could not start Stripe Checkout.');
      window.location.href = d.url;
    } catch (err) {
      showToast(`⚠️ ${err.message}`);
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = btnEl.dataset.origLabel || 'Start 7-Day Free Trial';
      }
    }
  }

  function renderPaywallGate() {
    const gate = $('trial-paywall-gate');
    const landing = $('public-landing-page');
    if (!gate) return;
    const b = currentBilling;
    const mustLock = Boolean(b?.stripeConfigured && !b?.hasAccess);
    const showLanding = Boolean(
      landing && !isNativeApp && !currentUser && (mustLock || /[?&]landing=1/.test(location.search)) && !landingAuthRequested
    );

    if (landing) {
      landing.style.display = showLanding ? 'block' : 'none';
    }
    document.body.classList.toggle('landing-active', showLanding);

    const showGate = mustLock && !showLanding;
    gate.style.display = showGate ? 'flex' : 'none';
    document.body.classList.toggle('paywall-locked', showGate);
    if (!showGate) return;

    const signoutBtn = $('pw-signout-btn');
    const backLandingBtn = $('pw-back-landing-btn');
    const stepAuth = $('pw-step-auth');
    const stepPlans = $('pw-step-plans');

    if (!currentUser) {
      if (signoutBtn) signoutBtn.style.display = 'none';
      if (backLandingBtn) backLandingBtn.style.display = !isNativeApp ? 'inline-flex' : 'none';
      if (stepAuth) stepAuth.style.display = 'grid';
      if (stepPlans) stepPlans.style.display = 'none';
      if (isNativeApp) {
        setPaywallAuthMode('login');
        if ($('pw-step1-kicker')) $('pw-step1-kicker').textContent = 'MOBILE COMPANION APP';
        if ($('pw-step1-title')) $('pw-step1-title').textContent = 'Sign In to SnapTrades';
        if ($('pw-step1-sub')) $('pw-step1-sub').textContent = 'Use your existing SnapTrades web account to access your jobs, calendar, invoices, and vault.';
      }
      return;
    }

    if (backLandingBtn) backLandingBtn.style.display = 'none';
    if (signoutBtn) signoutBtn.style.display = 'inline-flex';
    if (stepAuth) stepAuth.style.display = 'none';
    if (stepPlans) stepPlans.style.display = 'grid';
    if ($('pw-signedin-email')) $('pw-signedin-email').textContent = currentUser.email;

    const isPaymentFailed = Boolean(b?.paymentFailed);
    const isReturning = Boolean(b?.hadTrial);

    if (isNativeApp) {
      if ($('pw-native-title')) {
        $('pw-native-title').textContent = isPaymentFailed
          ? 'Payment Failed — Update on Web App'
          : 'Active Web Membership Required';
      }
      if ($('pw-native-msg')) {
        $('pw-native-msg').textContent = isPaymentFailed
          ? 'Your recent subscription payment did not go through. Payments cannot be processed inside the mobile app — please sign in on the SnapTrades web app in your browser to update your card, then tap Refresh below.'
          : 'Subscriptions and renewals are managed on the SnapTrades web app only and cannot be purchased inside the mobile app. Sign in on the SnapTrades web app in your browser to continue your plan, then tap Refresh below.';
      }
      return;
    }

    const failedBox = $('pw-payment-failed-box');
    if (failedBox) failedBox.style.display = isPaymentFailed ? 'block' : 'none';
    if ($('pw-update-card-btn')) {
      $('pw-update-card-btn').style.display = b?.hasCustomerPortal ? 'inline-flex' : 'none';
    }

    if ($('pw-step2-kicker')) {
      $('pw-step2-kicker').textContent = isPaymentFailed
        ? 'PAYMENT FAILED'
        : isReturning
          ? 'SUBSCRIPTION REQUIRED'
          : 'STEP 2 OF 2 · $0 DUE TODAY FOR 7 DAYS';
    }
    if ($('pw-step2-title')) {
      $('pw-step2-title').textContent = isPaymentFailed
        ? 'Update Your Card to Continue Using SnapTrades'
        : isReturning
          ? 'Reactivate Your Solo Tradie Plan'
          : 'Add Your Card to Unlock Your 7-Day Free Trial';
    }

    const grid = $('pw-plans-grid');
    if (grid && !isNativeApp) {
      const plans = (b.plans || []).slice(0, 1);
      grid.innerHTML = plans
        .map((plan) => {
          const sym = plan.symbol || '$';
          const amt = plan.priceAmount ?? plan.priceAud ?? 49;
          const cur = plan.currency || 'AUD';
          const cta = isReturning
            ? `Subscribe to ${plan.name} — ${sym}${amt}/mo ${cur}`
            : `Start 7-Day Free Trial (${sym}0 Today)`;
          return `
            <div class="plan-card hero">
              ${plan.badge ? `<div class="plan-badge">${escapeHtml(plan.badge)}</div>` : ''}
              <div class="plan-name">${escapeHtml(plan.name)}</div>
              <div class="plan-price">${sym}${amt}<span> ${cur}/mo after 7 days</span></div>
              <div class="plan-tagline">${escapeHtml(plan.tagline)}</div>
              <ul class="plan-features">
                ${(plan.features || []).map((f) => `<li>✓ ${escapeHtml(f)}</li>`).join('')}
              </ul>
              <button class="btn btn-primary" type="button" data-pw-plan="${escapeHtml(plan.id)}" style="width:100%; justify-content:center; margin-top:auto">
                ${escapeHtml(cta)}
              </button>
            </div>`;
        })
        .join('');
      grid.querySelectorAll('[data-pw-plan]').forEach((btn) => {
        btn.addEventListener('click', () => startStripeCheckout(btn.dataset.pwPlan, btn));
      });
    }
  }

  async function syncAuthState() {
    try {
      const res = await fetch('/api/auth/me');
      const data = await res.json();
      if (!res.ok || !data.ok) return;
      currentUser = data.user || null;
      currentBilling = data.billing || null;
      replaceProfileForAccount?.(currentUser?.id || '', currentUser?.profile || null);
      renderAccountAndPlanBadges();
    } catch { /* ignore */ }
  }

  // =========================================================================
  // 4. COMMAND CENTER HOME / TODAY DASHBOARD
  // =========================================================================
  function getGreeting() {
    const h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
  }

  async function refreshHomeDashboard() {
    const profile = getProfile();
    const biz = profile.businessName || currentUser?.businessName || 'SnapTrades Office';
    const greetEl = $('home-greeting');
    if (greetEl) {
      greetEl.textContent = `${getGreeting()}, ${biz}`;
    }
    const subEl = $('home-date-sub');
    if (subEl) {
      subEl.textContent = new Date().toLocaleDateString('en-AU', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      });
    }

    // 60-Second Setup Progress Checklist
    const setupCard = $('home-setup-card');
    const setupIsUS = normalizeCountry(profile.country || currentUser?.country || 'AU') === 'US';
    const hasBiz = Boolean(profile.businessName?.trim());
    const hasPay = setupIsUS
      ? Boolean(profile.payId || profile.paymentMethod === 'cash')
      : Boolean((profile.bankBsb && profile.bankAccountNumber) || profile.payId);

    try {
      const res = await fetch('/api/dashboard/today');
      const data = await res.json();
      if (!res.ok || !data.ok) return;

      if (data.billing) {
        currentBilling = data.billing;
        renderAccountAndPlanBadges();
      }

      const st = data.stats || {};
      if ($('kpi-home-today')) $('kpi-home-today').textContent = String(st.todayCount || 0);
      if ($('kpi-home-leads')) $('kpi-home-leads').textContent = String(st.openLeadsCount || 0);
      if ($('kpi-home-vault')) $('kpi-home-vault').textContent = `${st.vaultItemsCount || 0} (${st.vaultFoldersCount || 0} folders)`;
      if ($('kpi-home-saved')) {
        const rec = Number(st.recoveredDollars || 0);
        $('kpi-home-saved').textContent = rec > 0 ? `$${rec.toFixed(0)} caught` : `${st.hoursSaved || 0} hrs saved`;
      }

      if (setupCard) {
        const isUS = normalizeCountry(profile.country || currentUser?.country || 'AU') === 'US';
        const hasIntegrations = Boolean(data.integrations?.gmailConnected || (isUS ? data.integrations?.qboConnected : data.integrations?.xeroConnected));
        const stepsDone = [hasBiz, hasPay, Boolean(currentUser), hasIntegrations].filter(Boolean).length;
        if (stepsDone >= 4) {
          setupCard.style.display = 'none';
        } else {
          setupCard.style.display = 'block';
          const listEl = $('home-setup-list');
          if (listEl) {
            listEl.innerHTML = `
              <div class="setup-check ${hasBiz ? 'done' : ''}" data-setup-act="onboard">
                <span>${hasBiz ? '✅' : '1️⃣'} Add Business Name, Trade &amp; Hourly Rate</span>
                <small>${hasBiz ? escapeHtml(profile.businessName) : '30 seconds →'}</small>
              </div>
              <div class="setup-check ${hasPay ? 'done' : ''}" data-setup-act="onboard">
                <span>${hasPay ? '✅' : '2️⃣'} ${isUS ? 'Set Zelle / Venmo or Check / Card Payment Option' : 'Set Invoice Bank BSB / Account or PayID'}</span>
                <small>${hasPay ? 'Ready for instant PDFs' : 'Get paid faster →'}</small>
              </div>
              <div class="setup-check ${currentUser ? 'done' : ''}" data-setup-act="auth">
                <span>${currentUser ? '✅' : '3️⃣'} Create Your Free SnapTrades Cloud Account</span>
                <small>${currentUser ? escapeHtml(currentUser.email) : '7-day trial ($0 today) →'}</small>
              </div>
              <div class="setup-check ${hasIntegrations ? 'done' : ''}" data-setup-act="settings">
                <span>${hasIntegrations ? '✅' : '4️⃣'} ${isUS ? 'Connect QuickBooks &amp; Gmail (Optional)' : 'Connect Xero &amp; Gmail (Optional)'}</span>
                <small>${hasIntegrations ? 'Connected' : '1-click sync →'}</small>
              </div>
            `;
            listEl.querySelectorAll('[data-setup-act]').forEach((row) => {
              row.addEventListener('click', () => {
                const act = row.dataset.setupAct;
                if (act === 'onboard') openOnboardingModal();
                else if (act === 'auth') openAuthModal('signup');
                else switchTab('settings');
              });
            });
          }
        }
      }

      // Today's Jobs list
      const todayBox = $('home-today-jobs');
      if (todayBox) {
        const jobs = data.todayJobs || [];
        const upcoming = data.upcomingJobs || [];
        if (!jobs.length && !upcoming.length) {
          todayBox.innerHTML = `
            <div style="text-align:center; padding:22px 10px; color:var(--text-muted); font-size:13px">
              No jobs scheduled for today yet.<br/>
              <button class="btn btn-primary btn-sm" type="button" id="home-empty-cal-btn" style="margin-top:10px">📅 Schedule a Job with AI</button>
            </div>`;
          $('home-empty-cal-btn')?.addEventListener('click', () => switchTab('calendar'));
        } else {
          const listToShow = jobs.length ? jobs : upcoming;
          const label = jobs.length ? "Today's Run" : 'Next Upcoming Jobs';
          todayBox.innerHTML =
            `<div style="font-size:11px; font-weight:800; text-transform:uppercase; color:var(--text-dim); margin-bottom:8px">${label}</div>` +
            listToShow
              .map(
                (ev) => `
              <div class="home-job-row">
                <div>
                  <div style="font-weight:800; font-size:13.5px">${escapeHtml(ev.startTime || '08:00')} · ${escapeHtml(ev.title || 'Scheduled Job')}</div>
                  <div style="font-size:12px; color:var(--text-muted)">${escapeHtml([ev.clientName, ev.address, ev.suburb, ev.crew].filter(Boolean).join(' • '))}</div>
                </div>
                <div style="display:flex; gap:6px; flex-wrap:wrap">
                  <button class="btn btn-secondary btn-sm" type="button" data-home-cal="${escapeHtml(ev.date || '')}">📅 View</button>
                  <button class="btn btn-primary btn-sm" type="button" data-home-inv="${escapeHtml(ev.id || '')}">🧾 Invoice</button>
                </div>
              </div>`
              )
              .join('');
          todayBox.querySelectorAll('[data-home-cal]').forEach((b) => {
            b.addEventListener('click', () => {
              switchTab('calendar');
              window.__sitesnapCalendar?.openOnDate?.(b.dataset.homeCal);
            });
          });
          todayBox.querySelectorAll('[data-home-inv]').forEach((b) => {
            const ev = listToShow.find((x) => x.id === b.dataset.homeInv);
            b.addEventListener('click', () => {
              if (ev && openInvoiceFromJob) openInvoiceFromJob(ev);
              else switchTab('invoices');
            });
          });
        }
      }

      // Recent Vault / Customer Leads feed
      const recentBox = $('home-recent-activity');
      if (recentBox) {
        const items = (data.recentVault || []).slice(0, 4);
        if (!items.length) {
          recentBox.innerHTML = `<div style="text-align:center; padding:20px 10px; color:var(--text-muted); font-size:13px">Your saved invoices, customer links, job reports, and cleaned paperwork will appear here.</div>`;
        } else {
          recentBox.innerHTML = items
            .map(
              (item) => `
            <div class="home-job-row">
              <div>
                <div style="font-weight:700; font-size:13px">${escapeHtml(item.title || 'Saved Item')}</div>
                <div style="font-size:11.5px; color:var(--text-muted)">${escapeHtml(item.status || item.kind || 'Saved')} ${item.clientName ? '• ' + escapeHtml(item.clientName) : ''} ${item.amount ? '• ' + escapeHtml(item.amount) : ''}</div>
              </div>
              <button class="btn btn-ghost btn-sm" type="button" data-open-vault-home="1">🔐 Open</button>
            </div>`
            )
            .join('');
          recentBox.querySelectorAll('[data-open-vault-home]').forEach((b) => {
            b.addEventListener('click', () => switchTab('vault'));
          });
        }
      }
    } catch { /* ignore */ }
  }

  // Home Quick AI Command Bar → hands straight to AI Assistant and runs!
  function runHomeQuickAi() {
    const q = $('home-ai-input')?.value.trim();
    switchTab('agent');
    if (q && $('agent-input')) {
      $('agent-input').value = q;
      $('home-ai-input').value = '';
      $('btn-agent-send')?.click();
    }
  }
  $('btn-home-ai-go')?.addEventListener('click', runHomeQuickAi);
  $('home-ai-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      runHomeQuickAi();
    }
  });
  $('btn-home-60sec')?.addEventListener('click', openOnboardingModal);

  // =========================================================================
  // 5. AUTH MODAL (SIGN UP / LOGIN / ACCOUNT)
  // =========================================================================
  const authModal = $('auth-modal');
  let authMode = 'signup';

  function setAuthMode(mode) {
    authMode = mode;
    $('auth-tab-signup')?.classList.toggle('active', mode === 'signup');
    $('auth-tab-login')?.classList.toggle('active', mode === 'login');
    const extra = $('auth-signup-fields');
    if (extra) extra.style.display = mode === 'signup' ? 'grid' : 'none';
    const submit = $('auth-submit-btn');
    if (submit) submit.textContent = mode === 'signup' ? 'Continue to 7-Day Free Trial' : 'Sign In to SnapTrades';
    const err = $('auth-error');
    if (err) err.style.display = 'none';
    const fpBtn = $('auth-forgot-btn');
    if (fpBtn) fpBtn.style.display = mode === 'login' ? 'inline-block' : 'none';
  }

  function openAuthModal(mode = 'signup') {
    if (currentUser) {
      // Show logged-in view inside modal
      $('auth-guest-view').style.display = 'none';
      $('auth-signedin-view').style.display = 'grid';
      $('auth-user-email').textContent = currentUser.email;
      $('auth-user-biz').textContent = currentUser.businessName || 'Not set yet';
      $('auth-user-plan').textContent = currentBilling?.planName || '7-Day Free Trial';
      const authCancelBtn = $('auth-cancel-plan-btn');
      if (authCancelBtn) {
        authCancelBtn.style.display =
          !isNativeApp && currentBilling?.canCancel && !currentBilling?.cancelAtPeriodEnd ? 'inline-flex' : 'none';
      }
    } else {
      $('auth-guest-view').style.display = 'grid';
      $('auth-signedin-view').style.display = 'none';
      setAuthMode(mode);
    }
    authModal?.classList.add('open');
  }

  $('btn-account-pill')?.addEventListener('click', () => openAuthModal(currentUser ? 'account' : 'signup'));
  $('auth-close')?.addEventListener('click', () => authModal?.classList.remove('open'));
  $('auth-tab-signup')?.addEventListener('click', () => setAuthMode('signup'));
  $('auth-tab-login')?.addEventListener('click', () => setAuthMode('login'));

  $('auth-submit-btn')?.addEventListener('click', async () => {
    const email = $('auth-email')?.value.trim();
    const password = $('auth-password')?.value || '';
    const businessName = $('auth-biz-name')?.value.trim();
    const tradeType = $('auth-trade')?.value || 'Plumbing & Gas';
    const country = normalizeCountry($('auth-country')?.value || lpCountry || 'AU');
    const errBox = $('auth-error');
    const btn = $('auth-submit-btn');

    if (errBox) errBox.style.display = 'none';
    btn.disabled = true;
    try {
      const endpoint = authMode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, businessName, tradeType, country }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Authentication failed.');

      currentUser = data.user;
      currentBilling = data.billing;
      replaceProfileForAccount?.(currentUser?.id || '', {
        ...(currentUser?.profile || {}),
        ...(businessName ? { businessName } : {}),
        ...(tradeType ? { tradeType } : {}),
        country: normalizeCountry(currentUser?.country || currentUser?.profile?.country || country),
        email: currentUser?.email || '',
      });
      renderAccountAndPlanBadges();
      authModal?.classList.remove('open');
      await Promise.all([refreshVault?.(), refreshCalendar?.(), refreshConnectionStatus?.(), window.__expensesTracker?.refreshExpenses?.(), refreshHomeDashboard()]);
      showToast(
        authMode === 'signup'
          ? currentBilling?.hasAccess
            ? 'Welcome! Complete 3 quick fields and speak your first invoice.'
            : 'Account created! Upgrade whenever you are ready.'
          : `Signed in as ${currentUser.email}`
      );
      if (authMode === 'signup' && currentBilling?.hasAccess && !currentUser.onboardingDone) {
        openOnboardingModal();
      }
    } catch (err) {
      if (errBox) {
        errBox.textContent = err.message;
        errBox.style.display = 'block';
      }
    } finally {
      btn.disabled = false;
    }
  });

  $('auth-logout-btn')?.addEventListener('click', async () => {
    await fetch('/api/auth/logout', { method: 'POST' });
    currentUser = null;
    replaceProfileForAccount?.('', null);
    await syncAuthState();
    authModal?.classList.remove('open');
    await Promise.all([refreshVault?.(), refreshCalendar?.(), refreshConnectionStatus?.(), window.__expensesTracker?.refreshExpenses?.(), refreshHomeDashboard()]);
    showToast('Signed out');
  });

  $('auth-open-onboard-btn')?.addEventListener('click', () => {
    authModal?.classList.remove('open');
    openOnboardingModal();
  });

  $('auth-open-billing-btn')?.addEventListener('click', () => {
    authModal?.classList.remove('open');
    openBillingModal();
  });

  // =========================================================================
  // 6. 3-FIELD INSTANT ONBOARDING -> JUMP STRAIGHT TO FIRST VOICE INVOICE
  // =========================================================================
  const onboardModal = $('onboarding-modal');

  function openOnboardingModal() {
    const p = getProfile();
    const rule = getCountryRule(p.country || currentUser?.country || 'AU');
    if ($('ob-biz')) $('ob-biz').value = p.businessName || currentUser?.businessName || '';
    if ($('ob-abn-payid')) {
      $('ob-abn-payid').value = p.payId || p.license || '';
      $('ob-abn-payid').placeholder = rule.bizIdPlaceholder;
    }
    if ($('ob-lbl-bizid')) $('ob-lbl-bizid').textContent = `2. ${rule.bizIdLabel} or ${rule.instantPayLabel} (for Invoices)`;
    if ($('ob-lbl-hourly')) $('ob-lbl-hourly').textContent = `3. Hourly Rate (${rule.symbol} ${rule.currency})`;
    if ($('ob-hourly')) $('ob-hourly').value = p.hourlyRate ?? 125;
    onboardModal?.classList.add('open');
    setTimeout(() => $('ob-biz')?.focus(), 60);
  }

  $('ob-close')?.addEventListener('click', () => onboardModal?.classList.remove('open'));
  $('ob-save-btn')?.addEventListener('click', async () => {
    const biz = $('ob-biz')?.value.trim();
    if (!biz) {
      showToast('Enter your Business Name first.');
      $('ob-biz')?.focus();
      return;
    }
    const abnOrPayId = $('ob-abn-payid')?.value.trim() || '';
    const digitsOnly = abnOrPayId.replace(/\D/g, '');
    const isAbn = /^abn/i.test(abnOrPayId) || digitsOnly.length === 11;
    const patch = {
      businessName: biz,
      hourlyRate: Number($('ob-hourly')?.value) || 125,
      ...(abnOrPayId
        ? isAbn
          ? { license: abnOrPayId, payId: getProfile().payId || abnOrPayId }
          : { payId: abnOrPayId }
        : {}),
    };
    applyProfilePatch(patch);
    try {
      const res = await fetch('/api/auth/onboarding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: patch }),
      });
      const data = await res.json();
      if (data.user) currentUser = data.user;
      if (data.billing) currentBilling = data.billing;
    } catch { /* local fallback already saved */ }
    onboardModal?.classList.remove('open');
    renderAccountAndPlanBadges();
    await refreshHomeDashboard();
    // Force one instant win: drop straight into Voice-to-Invoice with the first-win prompt!
    switchTab('agent');
    const fwBanner = $('first-win-banner');
    if (fwBanner) fwBanner.style.display = 'flex';
    $('btn-agent-mic')?.focus();
    showToast(`${biz} is ready! Tap Speak to create your first invoice.`);
  });

  // =========================================================================
  // 7. WEB-ONLY STRIPE PRICING & BILLING MODAL (HIDDEN IN NATIVE APPS)
  // =========================================================================
  const billingModal = $('billing-modal');

  async function openBillingModal() {
    if (isNativeApp) return; // Strictly web-only checkout (0% Apple/Google fee)
    billingModal?.classList.add('open');
    const grid = $('billing-plans-grid');
    const statusBanner = $('billing-status-banner');
    const portalBtn = $('btn-open-stripe-portal');
    const cancelBtn = $('btn-cancel-subscription');
    const resumeBtn = $('btn-resume-subscription');
    if (grid) grid.innerHTML = '<div style="color:var(--text-muted); font-size:13px">Loading plans...</div>';

    try {
      const res = await fetch('/api/billing/status');
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Could not load plans');
      currentBilling = data.billing;
      const b = data.billing;
      if ($('billing-modal-title')) {
        $('billing-modal-title').textContent = `Solo Tradie — All-In (${b.priceDisplay || '$49 AUD/mo'})`;
      }

      if (statusBanner) {
        if (b.cancelAtPeriodEnd && b.hasAccess) {
          const endDate = b.currentPeriodEnd
            ? new Date(b.currentPeriodEnd).toLocaleDateString(b.country === 'US' ? 'en-US' : 'en-AU', { day: 'numeric', month: 'short', year: 'numeric' })
            : 'the end of this billing period';
          statusBanner.innerHTML = `<strong style="color:#fde68a">✅ Subscription Cancelled — You will NOT be charged again.</strong> You keep full access until <strong>${escapeHtml(endDate)}</strong>.`;
        } else {
          statusBanner.innerHTML = b.stripeConfigured
            ? `<strong>Current Status:</strong> ${escapeHtml(b.planName)} · Web checkout secured by Stripe (${escapeHtml(b.currency || 'AUD')}, cancel anytime in 1 click).`
            : `<strong>Current Status:</strong> ${escapeHtml(b.planName)} · <span style="color:#fde68a">Online billing is temporarily unavailable — please try again shortly.</span>`;
        }
      }
      if (portalBtn) portalBtn.style.display = b.hasCustomerPortal ? 'inline-flex' : 'none';
      if (cancelBtn) cancelBtn.style.display = b.canCancel && !b.cancelAtPeriodEnd ? 'inline-flex' : 'none';
      if (resumeBtn) resumeBtn.style.display = b.canCancel && b.cancelAtPeriodEnd ? 'inline-flex' : 'none';

      if (grid) {
        grid.innerHTML = (b.plans || []).slice(0, 1)
          .map((plan) => {
            const isCurrent = b.status === 'active' && ['solo', 'pro', 'crew'].includes(b.plan);
            return `
              <div class="plan-card hero">
                ${plan.badge ? `<div class="plan-badge">${escapeHtml(plan.badge)}</div>` : ''}
                <div class="plan-name">${escapeHtml(plan.name)}</div>
                <div class="plan-price">${plan.symbol || '$'}${plan.priceAmount ?? plan.priceAud ?? 49}<span> ${plan.currency || 'AUD'}/mo</span></div>
                <div class="plan-tagline">${escapeHtml(plan.tagline)}</div>
                <ul class="plan-features">
                  ${(plan.features || []).map((f) => `<li>✓ ${escapeHtml(f)}</li>`).join('')}
                </ul>
                <button class="btn btn-primary" type="button" data-checkout-plan="${escapeHtml(plan.id)}" ${isCurrent ? 'disabled' : ''} style="width:100%; justify-content:center; margin-top:auto">
                  ${isCurrent ? 'Active Plan' : !b.hadTrial ? `Start 7-Day Free Trial (${plan.symbol || '$'}0 Today)` : `Subscribe — ${plan.symbol || '$'}${plan.priceAmount ?? plan.priceAud ?? 49}/mo ${plan.currency || 'AUD'}`}
                </button>
              </div>`;
          })
          .join('');

        grid.querySelectorAll('[data-checkout-plan]').forEach((btn) => {
          btn.addEventListener('click', () => startStripeCheckout(btn.dataset.checkoutPlan, btn));
        });
      }
    } catch (err) {
      if (grid) grid.innerHTML = `<div style="color:var(--danger)">${escapeHtml(err.message)}</div>`;
    }
  }

  async function handleCancelSubscription(triggerBtn) {
    const ok = confirm(
      'Cancel your SnapTrades subscription?\n\n• You will NOT be charged again.\n• You keep access until the end of your current trial or paid period.\n• You can re-subscribe anytime.'
    );
    if (!ok) return;
    const orig = triggerBtn?.textContent || '❌ Cancel Plan';
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = 'Cancelling on Stripe...';
    }
    try {
      const r = await fetch('/api/billing/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ immediate: false }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(d.error || 'Could not cancel subscription.');
      if (d.user) currentUser = d.user;
      if (d.billing) currentBilling = d.billing;
      renderAccountAndPlanBadges();
      if (authModal?.classList.contains('open')) openAuthModal('account');
      if (billingModal?.classList.contains('open')) await openBillingModal();
      const endStr = d.accessUntil
        ? new Date(d.accessUntil).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })
        : 'end of current period';
      showToast(`✅ Cancelled on Stripe — you will NOT be charged again (access until ${endStr}).`);
    } catch (err) {
      showToast(`⚠️ ${err.message}`);
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = orig;
      }
    }
  }

  $('pw-native-refresh')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Checking status...';
    try {
      await syncAuthState();
      if (currentBilling?.hasAccess) {
        await Promise.all([refreshVault?.(), refreshCalendar?.(), refreshConnectionStatus?.(), window.__expensesTracker?.refreshExpenses?.(), refreshHomeDashboard()]);
        showToast('✅ Membership active — welcome back!');
      } else {
        showToast('Still waiting on web payment update — complete it on the web app, then tap Refresh again.');
      }
    } finally {
      btn.disabled = false;
      btn.textContent = "🔄 I've Updated on Web — Refresh";
    }
  });

  $('pw-update-card-btn')?.addEventListener('click', async (e) => {
    if (isNativeApp) return;
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Opening Stripe...';
    try {
      const r = await fetch('/api/billing/portal', { method: 'POST' });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.url) window.location.href = d.url;
      else showToast(`⚠️ ${d.error || 'Could not open payment update page — pick a plan below instead.'}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '💳 Update Payment Method';
    }
  });

  $('btn-cancel-subscription')?.addEventListener('click', (e) => {
    if (isNativeApp) return;
    handleCancelSubscription(e.currentTarget);
  });
  $('auth-cancel-plan-btn')?.addEventListener('click', (e) => {
    if (isNativeApp) return;
    handleCancelSubscription(e.currentTarget);
  });

  $('btn-resume-subscription')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Resuming...';
    try {
      const r = await fetch('/api/billing/resume', { method: 'POST' });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) throw new Error(d.error || 'Could not resume subscription.');
      if (d.user) currentUser = d.user;
      if (d.billing) currentBilling = d.billing;
      renderAccountAndPlanBadges();
      await openBillingModal();
      showToast('✅ Subscription resumed — your plan stays active!');
    } catch (err) {
      showToast(`⚠️ ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = '↺ Keep Plan';
    }
  });

  $('btn-plan-pill')?.addEventListener('click', openBillingModal);
  $('billing-close')?.addEventListener('click', () => billingModal?.classList.remove('open'));
  $('btn-open-stripe-portal')?.addEventListener('click', async () => {
    const r = await fetch('/api/billing/portal', { method: 'POST' });
    const d = await r.json();
    if (r.ok && d.url) window.location.href = d.url;
    else showToast(`⚠️ ${d.error || 'Could not open billing portal.'}`);
  });

  // Handle Stripe checkout return query params + instant server verification
  const qs = new URLSearchParams(location.search);
  const billingState = qs.get('billing');
  const checkoutSessionId = qs.get('session_id');
  if (billingState === 'success' && checkoutSessionId) {
    history.replaceState({}, '', '/');
    fetch(`/api/billing/verify?session_id=${encodeURIComponent(checkoutSessionId)}`)
      .then((r) => r.json())
      .then((d) => {
        if (d.ok) {
          if (d.user) currentUser = d.user;
          if (d.billing) currentBilling = d.billing;
          renderAccountAndPlanBadges();
          refreshVault?.();
          refreshCalendar?.();
          refreshHomeDashboard();
          showToast('7-Day Free Trial unlocked! Welcome to SnapTrades.');
          if (currentUser && !currentUser.onboardingDone) openOnboardingModal();
        }
      })
      .catch(() => { });
  } else if (billingState === 'success') {
    showToast('Subscription activated! Welcome to SnapTrades.');
    history.replaceState({}, '', '/');
  } else if (billingState === 'cancelled') {
    showToast('Checkout cancelled — add your card whenever you are ready to start your 7-day free trial.');
    history.replaceState({}, '', '/');
  }

  // =========================================================================
  // 8. DIRECT REAR CAMERA (MOBILE) + LIVE WEBCAM MODAL (LAPTOP / DESKTOP)
  // =========================================================================
  let webcamStream = null;
  let webcamTargetInput = null;
  let webcamFallbackInput = null;

  function isMobileDevice() {
    return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
  }

  function stopWebcamStream() {
    if (webcamStream) {
      try { webcamStream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
      webcamStream = null;
    }
    const video = $('webcam-video');
    if (video) video.srcObject = null;
  }

  function closeWebcamModal() {
    stopWebcamStream();
    $('webcam-modal')?.classList.remove('open');
  }

  async function openWebcamCapture(targetInput, fallbackInput = null) {
    webcamTargetInput = targetInput;
    webcamFallbackInput = fallbackInput || targetInput;
    const modal = $('webcam-modal');
    const video = $('webcam-video');
    const errBox = $('webcam-error');
    const snapBtn = $('webcam-snap-btn');
    if (!modal || !video || !navigator.mediaDevices?.getUserMedia) {
      webcamFallbackInput?.click();
      return;
    }
    stopWebcamStream();
    if (errBox) { errBox.style.display = 'none'; errBox.textContent = ''; }
    video.style.display = 'block';
    if (snapBtn) snapBtn.disabled = true;
    modal.classList.add('open');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      });
      if (!modal.classList.contains('open')) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      webcamStream = stream;
      video.srcObject = stream;
      await video.play().catch(() => { });
      if (snapBtn) snapBtn.disabled = false;
    } catch (err) {
      video.style.display = 'none';
      if (errBox) {
        errBox.textContent = err?.name === 'NotAllowedError'
          ? 'Camera permission was blocked. Allow camera access in your browser address bar, or tap Upload File Instead.'
          : 'No webcam was found on this computer (or another app is using it). Tap Upload File Instead.';
        errBox.style.display = 'block';
      }
    }
  }

  window.__openWebcamCapture = openWebcamCapture;

  $('webcam-close')?.addEventListener('click', closeWebcamModal);
  $('webcam-cancel')?.addEventListener('click', closeWebcamModal);
  $('webcam-modal')?.addEventListener('click', (e) => {
    if (e.target?.id === 'webcam-modal') closeWebcamModal();
  });
  $('webcam-upload-fallback')?.addEventListener('click', () => {
    const inp = webcamFallbackInput;
    closeWebcamModal();
    inp?.click();
  });
  $('webcam-snap-btn')?.addEventListener('click', () => {
    const video = $('webcam-video');
    const canvas = $('webcam-canvas');
    if (!video || !canvas || !webcamTargetInput || !video.videoWidth) return;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) return;
      const file = new File([blob], `camera-${Date.now()}.jpg`, { type: 'image/jpeg' });
      const dt = new DataTransfer();
      dt.items.add(file);
      webcamTargetInput.files = dt.files;
      webcamTargetInput.dispatchEvent(new Event('change', { bubbles: true }));
      closeWebcamModal();
      showToast('📸 Photo captured!');
    }, 'image/jpeg', 0.92);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('webcam-modal')?.classList.contains('open')) closeWebcamModal();
  });

  function wireCameraRelay(camBtnId, camInputId, targetFileInputId) {
    const btn = $(camBtnId);
    const camInput = $(camInputId);
    const targetInput = $(targetFileInputId);
    if (!btn || !camInput || !targetInput) return;
    btn.addEventListener('click', () => {
      if (isMobileDevice()) {
        camInput.click();
      } else {
        openWebcamCapture(targetInput, targetInput);
      }
    });
    camInput.addEventListener('change', () => {
      if (!camInput.files?.length) return;
      const dt = new DataTransfer();
      Array.from(camInput.files).forEach((f) => dt.items.add(f));
      targetInput.files = dt.files;
      targetInput.dispatchEvent(new Event('change', { bubbles: true }));
      camInput.value = '';
    });
  }

  wireCameraRelay('btn-cam-paperwork', 'input-cam-paperwork', 'input-paperwork-file');
  wireCameraRelay('btn-cam-photos', 'input-cam-photos', 'input-photo-file');
  wireCameraRelay('btn-cam-cleaner', 'input-cam-cleaner', 'clean-file-input');
  wireCameraRelay('btn-cam-agent', 'input-cam-agent', 'agent-file-input');
  wireCameraRelay('btn-cam-suppliers', 'input-cam-suppliers', 'sup-file-input');

  // Account Security — Change Password (Business Profile)
  const setPwInputsType = (type) => {
    ['sec-cur-pw', 'sec-new-pw', 'sec-confirm-pw'].forEach((id) => {
      const el = $(id);
      if (el) el.type = type;
    });
  };
  const showSecPwMsg = (text, ok = false) => {
    const el = $('sec-pw-msg');
    if (!el) return;
    el.textContent = text;
    el.style.color = ok ? '#6ee7b7' : '#fca5a5';
    el.style.display = text ? 'block' : 'none';
  };
  $('sec-show-pw')?.addEventListener('change', (e) => {
    setPwInputsType(e.currentTarget.checked ? 'text' : 'password');
  });
  const submitChangePassword = async () => {
    const currentPassword = $('sec-cur-pw')?.value || '';
    const newPassword = $('sec-new-pw')?.value || '';
    const confirmPassword = $('sec-confirm-pw')?.value || '';
    const btn = $('btn-change-password');

    if (!currentPassword) {
      showSecPwMsg('Enter your current password.', false);
      $('sec-cur-pw')?.focus();
      return;
    }
    if (newPassword.length < 6) {
      showSecPwMsg('New password must be at least 6 characters.', false);
      $('sec-new-pw')?.focus();
      return;
    }
    if (newPassword !== confirmPassword) {
      showSecPwMsg('New passwords do not match.', false);
      $('sec-confirm-pw')?.focus();
      return;
    }
    if (newPassword === currentPassword) {
      showSecPwMsg('New password must be different from your current password.', false);
      $('sec-new-pw')?.focus();
      return;
    }

    const origText = btn?.textContent || '🔐 Update Password';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Updating...';
    }
    showSecPwMsg('', false);
    try {
      const res = await fetch('/api/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword, confirmPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || 'Could not update password.');
      if ($('sec-cur-pw')) $('sec-cur-pw').value = '';
      if ($('sec-new-pw')) $('sec-new-pw').value = '';
      if ($('sec-confirm-pw')) $('sec-confirm-pw').value = '';
      if ($('sec-show-pw')) $('sec-show-pw').checked = false;
      setPwInputsType('password');
      showSecPwMsg('✅ Password updated! Use your new password next time you sign in.', true);
      showToast('🔐 Password updated!');
    } catch (err) {
      showSecPwMsg(err.message, false);
      showToast(err.message);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }
  };
  $('btn-change-password')?.addEventListener('click', submitChangePassword);
  $('sec-confirm-pw')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitChangePassword();
    }
  });

  // Forgot Password Modal (Web & Mobile — 6-digit email reset code + auto sign-in)
  let fpEmailActive = '';
  const showFpMsg = (text, ok = false) => {
    const el = $('fp-msg');
    if (!el) return;
    el.textContent = text;
    el.style.color = ok ? '#6ee7b7' : '#fca5a5';
    el.style.background = ok ? 'rgba(16,185,129,0.14)' : 'var(--danger-bg)';
    el.style.display = text ? 'block' : 'none';
  };
  const setFpPwType = (type) => {
    ['fp-new-pw', 'fp-confirm-pw'].forEach((id) => {
      const el = $(id);
      if (el) el.type = type;
    });
  };
  const closeForgotPasswordModal = () => {
    $('forgot-pw-modal')?.classList.remove('open');
  };
  const openForgotPasswordModal = (prefillEmail = '') => {
    fpEmailActive = String(prefillEmail || '').trim();
    if ($('fp-email')) $('fp-email').value = fpEmailActive;
    if ($('fp-code')) $('fp-code').value = '';
    if ($('fp-new-pw')) $('fp-new-pw').value = '';
    if ($('fp-confirm-pw')) $('fp-confirm-pw').value = '';
    if ($('fp-show-pw')) $('fp-show-pw').checked = false;
    setFpPwType('password');
    showFpMsg('', false);
    if ($('fp-step1')) $('fp-step1').style.display = 'grid';
    if ($('fp-step2')) $('fp-step2').style.display = 'none';
    $('forgot-pw-modal')?.classList.add('open');
    setTimeout(() => $('fp-email')?.focus(), 60);
  };

  $('auth-forgot-btn')?.addEventListener('click', () => openForgotPasswordModal($('auth-email')?.value.trim()));
  $('pw-forgot-btn')?.addEventListener('click', () => openForgotPasswordModal($('pw-email')?.value.trim()));
  $('fp-close')?.addEventListener('click', closeForgotPasswordModal);
  $('forgot-pw-modal')?.addEventListener('click', (e) => {
    if (e.target === $('forgot-pw-modal')) closeForgotPasswordModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('forgot-pw-modal')?.classList.contains('open')) closeForgotPasswordModal();
  });
  $('fp-back-btn')?.addEventListener('click', () => {
    if ($('fp-step1')) $('fp-step1').style.display = 'grid';
    if ($('fp-step2')) $('fp-step2').style.display = 'none';
    showFpMsg('', false);
    $('fp-email')?.focus();
  });
  $('fp-show-pw')?.addEventListener('change', (e) => {
    setFpPwType(e.currentTarget.checked ? 'text' : 'password');
  });

  const submitForgotSendCode = async () => {
    const email = ($('fp-email')?.value || '').trim().toLowerCase();
    const btn = $('fp-send-btn');
    if (!email || !email.includes('@') || !email.includes('.')) {
      showFpMsg('Enter a valid email address.', false);
      $('fp-email')?.focus();
      return;
    }
    const orig = btn?.textContent || '📧 Send 6-Digit Reset Code';
    if (btn) { btn.disabled = true; btn.textContent = 'Sending code...'; }
    showFpMsg('', false);
    try {
      const res = await fetch('/api/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || 'Could not send reset code.');
      fpEmailActive = email;
      if ($('fp-sent-email')) $('fp-sent-email').textContent = email;
      if ($('fp-step1')) $('fp-step1').style.display = 'none';
      if ($('fp-step2')) $('fp-step2').style.display = 'grid';
      showFpMsg(data.message || 'Check your inbox for your 6-digit reset code.', true);
      setTimeout(() => $('fp-code')?.focus(), 60);
    } catch (err) {
      showFpMsg(err.message, false);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = orig; }
    }
  };
  $('fp-send-btn')?.addEventListener('click', submitForgotSendCode);
  $('fp-email')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submitForgotSendCode(); }
  });

  const submitForgotReset = async () => {
    const email = (fpEmailActive || $('fp-email')?.value || '').trim().toLowerCase();
    const code = ($('fp-code')?.value || '').replace(/\s+/g, '');
    const newPassword = $('fp-new-pw')?.value || '';
    const confirmPassword = $('fp-confirm-pw')?.value || '';
    const btn = $('fp-reset-btn');
    if (!/^\d{6}$/.test(code)) {
      showFpMsg('Enter the 6-digit code sent to your email.', false);
      $('fp-code')?.focus();
      return;
    }
    if (newPassword.length < 6) {
      showFpMsg('New password must be at least 6 characters.', false);
      $('fp-new-pw')?.focus();
      return;
    }
    if (newPassword !== confirmPassword) {
      showFpMsg('New passwords do not match.', false);
      $('fp-confirm-pw')?.focus();
      return;
    }
    const orig = btn?.textContent || '🔐 Reset Password & Sign In';
    if (btn) { btn.disabled = true; btn.textContent = 'Resetting...'; }
    showFpMsg('', false);
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, code, newPassword, confirmPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || 'Could not reset password.');
      currentUser = data.user;
      currentBilling = data.billing;
      closeForgotPasswordModal();
      $('auth-modal')?.classList.remove('open');
      replaceProfileForAccount?.(currentUser?.id || '', {
        ...(currentUser?.profile || {}),
        country: normalizeCountry(currentUser?.country || currentUser?.profile?.country || 'AU'),
        email: currentUser?.email || '',
      });
      renderAccountAndPlanBadges();
      if (currentBilling?.hasAccess) {
        await Promise.all([
          refreshVault?.(),
          refreshCalendar?.(),
          refreshConnectionStatus?.(),
          window.__expensesTracker?.refreshExpenses?.(),
          refreshHomeDashboard(),
        ]);
      }
      showToast('✅ Password reset & signed in!');
    } catch (err) {
      showFpMsg(err.message, false);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = orig; }
    }
  };
  $('fp-reset-btn')?.addEventListener('click', submitForgotReset);
  $('fp-confirm-pw')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submitForgotReset(); }
  });

  // Initial load
  syncAuthState().then(() => refreshHomeDashboard());

  return {
    refreshHomeDashboard,
    syncAuthState,
    openAuthModal,
    openOnboardingModal,
    openBillingModal,
    isNativeApp,
  };
}
