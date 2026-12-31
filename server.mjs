import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const ACCOUNTS_DIR = path.join(DATA_DIR, 'accounts');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SESSION_SECRET_FILE = path.join(DATA_DIR, '.session-secret');
const ARCHIVE_DIR = path.join(__dirname, 'archive');
const VAULT_DIR = path.join(DATA_DIR, 'vault');
const VAULT_FOLDERS_DIR = path.join(VAULT_DIR, 'folders');
const VAULT_INDEX_FILE = path.join(DATA_DIR, 'vault-index.json');
const VAULT_FOLDERS_FILE = path.join(DATA_DIR, 'vault-folders.json');
const SHARED_FILE = path.join(DATA_DIR, 'shared-reports.json');
const VARIATIONS_FILE = path.join(DATA_DIR, 'variations.json');
const INTAKE_FILE = path.join(DATA_DIR, 'intake-leads.json');
const PAY_LINKS_FILE = path.join(DATA_DIR, 'pay-links.json');
const CUSTOM_SUPPLIERS_FILE = path.join(DATA_DIR, 'custom-suppliers.json');
const CALENDAR_FILE = path.join(DATA_DIR, 'calendar-events.json');
const EXPENSES_FILE = path.join(DATA_DIR, 'expenses.json');
const RECYCLE_BIN_FILE = path.join(DATA_DIR, 'recycle-bin.json');
const FEEDBACK_FILE = path.join(DATA_DIR, 'feedback.json');
const CONNECTIONS_FILE = path.join(DATA_DIR, 'connections.json');
const requestContext = new AsyncLocalStorage();

function loadDotEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}

loadDotEnv();
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(ACCOUNTS_DIR, { recursive: true });
fs.mkdirSync(VAULT_DIR, { recursive: true });
fs.mkdirSync(VAULT_FOLDERS_DIR, { recursive: true });

const PORT = Number(process.env.PORT || 3456);
const HOST = (process.env.HOST || '0.0.0.0').trim();
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');

function getSessionSecret() {
  if (process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16) {
    return process.env.SESSION_SECRET.trim();
  }
  // Stable deterministic secret across Render redeploys so users stay signed in!
  const envSeed = `${process.env.STRIPE_SECRET_KEY || ''}|${process.env.GEMINI_API_KEY || ''}|snaptrades-v2`;
  if (envSeed.length > 30) {
    return crypto.createHash('sha256').update(envSeed).digest('hex');
  }
  try {
    if (fs.existsSync(SESSION_SECRET_FILE)) {
      const existing = fs.readFileSync(SESSION_SECRET_FILE, 'utf8').trim();
      if (existing.length >= 32) return existing;
    }
    const fresh = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(SESSION_SECRET_FILE, fresh, 'utf8');
    return fresh;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

const SESSION_SECRET = getSessionSecret();

// =========================================================================
// CLOUD PERSISTENCE (Upstash Redis REST + Stripe Customer Account Backup)
// Ensures user accounts & data NEVER vanish on Render Free tier redeploys!
// =========================================================================
const UPSTASH_URL = (process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
const UPSTASH_TOKEN = (process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
const CLOUD_KV_ENABLED = Boolean(UPSTASH_URL && UPSTASH_TOKEN);

async function upstashCmd(args) {
  if (!CLOUD_KV_ENABLED) return null;
  try {
    const r = await fetch(UPSTASH_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${UPSTASH_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
    });
    if (!r.ok) return null;
    const d = await r.json();
    return d?.result ?? null;
  } catch {
    return null;
  }
}

function toCloudKey(filePath) {
  const rel = path.relative(DATA_DIR, filePath).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..')) return null;
  return `snaptrades:file:${rel}`;
}

function syncFileToCloudAsync(filePath, jsonText) {
  if (!CLOUD_KV_ENABLED) return;
  const key = toCloudKey(filePath);
  if (!key) return;
  const rel = path.relative(DATA_DIR, filePath).replace(/\\/g, '/');
  upstashCmd(['SET', key, jsonText]).catch(() => { });
  upstashCmd(['SADD', 'snaptrades:manifest', rel]).catch(() => { });
}

async function hydrateDataFromCloud() {
  if (!CLOUD_KV_ENABLED) return;
  try {
    const files = await upstashCmd(['SMEMBERS', 'snaptrades:manifest']);
    if (!Array.isArray(files) || !files.length) return;
    let restored = 0;
    for (const rel of files) {
      if (typeof rel !== 'string' || rel.includes('..')) continue;
      const targetPath = path.resolve(DATA_DIR, rel);
      if (!targetPath.startsWith(DATA_DIR + path.sep)) continue;
      const raw = await upstashCmd(['GET', `snaptrades:file:${rel}`]);
      if (typeof raw === 'string' && raw.length) {
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.writeFileSync(targetPath, raw, 'utf8');
        restored++;
      }
    }
    if (restored) console.log(`Hydrated ${restored} data file(s) from Upstash Cloud KV.`);
  } catch (err) {
    console.error('Cloud hydration error:', err.message);
  }
}

function userFromStripeCustomer(cust) {
  if (!cust?.id || !cust.email) return null;
  const meta = cust.metadata || {};
  const subs = Array.isArray(cust.subscriptions?.data) ? cust.subscriptions.data : [];
  const activeSub =
    subs.find((s) => ['active', 'trialing'].includes(s.status)) ||
    subs[0] ||
    null;
  const subPlan = activeSub?.metadata?.planId || meta.plan || '';
  const hasAccessSub = Boolean(activeSub && ['active', 'trialing'].includes(activeSub.status));
  return {
    id: meta.snaptrades_id || `trd_${cust.id.replace(/^cus_/, '').toLowerCase()}`,
    email: String(cust.email).trim().toLowerCase(),
    passwordHash: meta.pw_hash || '',
    businessName: meta.biz || cust.name || '',
    tradeType: meta.trade || 'Plumbing & Gas',
    phone: cust.phone || meta.phone || '',
    plan: hasAccessSub ? (['solo', 'pro', 'crew'].includes(subPlan) ? subPlan : 'solo') : 'none',
    country: normalizeCountry(meta.country || 'AU'),
    subscriptionStatus: activeSub?.status || 'card_required',
    cancelAtPeriodEnd: Boolean(activeSub?.cancel_at_period_end),
    currentPeriodEnd: activeSub?.current_period_end
      ? new Date(Number(activeSub.current_period_end) * 1000).toISOString()
      : activeSub?.trial_end
        ? new Date(Number(activeSub.trial_end) * 1000).toISOString()
        : null,
    hadTrial: Boolean(activeSub || meta.had_trial === '1'),
    trialEndsAt: activeSub?.trial_end ? new Date(Number(activeSub.trial_end) * 1000).toISOString() : null,
    stripeCustomerId: cust.id,
    stripeSubscriptionId: activeSub?.id || '',
    stripeConnectAccountId: meta.connect_acct_id || '',
    stripeConnectChargesEnabled: meta.connect_charges === '1',
    onboardingDone: Boolean(meta.biz || cust.name),
    profile: {
      businessName: meta.biz || cust.name || '',
      tradeType: meta.trade || 'Plumbing & Gas',
      phone: cust.phone || meta.phone || '',
      email: String(cust.email).trim().toLowerCase(),
      country: normalizeCountry(meta.country || 'AU'),
    },
    createdAt: cust.created ? new Date(Number(cust.created) * 1000).toISOString() : new Date().toISOString(),
  };
}

async function backupUserToStripe(user) {
  const stripeKey = (process.env.STRIPE_SECRET_KEY || '').trim();
  if (!stripeKey || !user?.email) return user?.stripeCustomerId || '';
  try {
    const params = new URLSearchParams({
      email: user.email,
      name: user.businessName || user.email.split('@')[0],
      'metadata[snaptrades_id]': user.id,
      'metadata[pw_hash]': String(user.passwordHash || '').slice(0, 490),
      'metadata[biz]': String(user.businessName || '').slice(0, 120),
      'metadata[trade]': String(user.tradeType || '').slice(0, 80),
      'metadata[phone]': String(user.phone || '').slice(0, 40),
      'metadata[plan]': String(user.plan || 'none'),
      'metadata[had_trial]': user.hadTrial ? '1' : '0',
      'metadata[country]': normalizeCountry(user.country || user.profile?.country || 'AU'),
      'metadata[connect_acct_id]': String(user.stripeConnectAccountId || ''),
      'metadata[connect_charges]': user.stripeConnectChargesEnabled ? '1' : '0',
    });
    if (user.phone) params.set('phone', user.phone);
    const endpoint = user.stripeCustomerId
      ? `https://api.stripe.com/v1/customers/${encodeURIComponent(user.stripeCustomerId)}`
      : 'https://api.stripe.com/v1/customers';
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params,
    });
    const data = await res.json();
    if (res.ok && data?.id) return data.id;
  } catch { /* ignore */ }
  return user?.stripeCustomerId || '';
}

async function restoreUserFromStripe({ email = '', customerId = '' }) {
  const stripeKey = (process.env.STRIPE_SECRET_KEY || '').trim();
  if (!stripeKey) return null;
  const targetEmail = String(email || '').trim().toLowerCase();
  try {
    let matches = [];
    if (customerId) {
      const r = await fetch(`https://api.stripe.com/v1/customers/${encodeURIComponent(customerId)}?expand[]=subscriptions`, {
        headers: { Authorization: `Bearer ${stripeKey}` },
      });
      const d = await r.json();
      if (r.ok && d?.id && !d.deleted) matches.push(d);
    }
    if (targetEmail) {
      // Exact lowercase lookup first
      const r1 = await fetch(
        `https://api.stripe.com/v1/customers?email=${encodeURIComponent(targetEmail)}&limit=10&expand[]=data.subscriptions`,
        { headers: { Authorization: `Bearer ${stripeKey}` } }
      );
      const d1 = await r1.json();
      if (r1.ok && Array.isArray(d1?.data)) matches.push(...d1.data);

      // Case-insensitive fallback (Stripe email filter is case-sensitive — catches iPhone auto-caps like "John@...")
      if (!matches.length) {
        const r2 = await fetch(
          `https://api.stripe.com/v1/customers?limit=100&expand[]=data.subscriptions`,
          { headers: { Authorization: `Bearer ${stripeKey}` } }
        );
        const d2 = await r2.json();
        if (r2.ok && Array.isArray(d2?.data)) {
          matches.push(...d2.data.filter((c) => !c.deleted && String(c.email || '').trim().toLowerCase() === targetEmail));
        }
      }
    }

    // Deduplicate by customer ID
    const seen = new Set();
    matches = matches.filter((c) => c?.id && !c.deleted && !seen.has(c.id) && (seen.add(c.id), true));
    if (!matches.length) return null;

    // Pick best customer with active/trialing subscription AND merge pw_hash from any matching customer
    const subCust =
      matches.find((c) => c.subscriptions?.data?.some((s) => ['active', 'trialing'].includes(s.status))) ||
      matches.find((c) => c.subscriptions?.data?.length) ||
      null;
    const pwCust = matches.find((c) => c.metadata?.pw_hash) || null;
    const primary = subCust || pwCust || matches[0];

    const restored = userFromStripeCustomer(primary);
    if (!restored) return null;
    if (!restored.passwordHash && pwCust?.metadata?.pw_hash) {
      restored.passwordHash = pwCust.metadata.pw_hash;
    }
    if (!restored.businessName && pwCust?.metadata?.biz) {
      restored.businessName = pwCust.metadata.biz;
      restored.profile.businessName = pwCust.metadata.biz;
    }

    const users = loadUsers();
    const idx = users.findIndex((u) => u.id === restored.id || u.email === restored.email);
    if (idx >= 0) {
      users[idx] = {
        ...restored,
        ...users[idx],
        passwordHash: users[idx].passwordHash || restored.passwordHash,
        stripeCustomerId: restored.stripeCustomerId || users[idx].stripeCustomerId,
        stripeSubscriptionId: restored.stripeSubscriptionId || users[idx].stripeSubscriptionId,
        plan: ['solo', 'pro', 'crew'].includes(restored.plan) ? restored.plan : users[idx].plan,
        subscriptionStatus: ['active', 'trialing'].includes(restored.subscriptionStatus)
          ? restored.subscriptionStatus
          : users[idx].subscriptionStatus,
        cancelAtPeriodEnd: restored.cancelAtPeriodEnd !== undefined ? Boolean(restored.cancelAtPeriodEnd) : Boolean(users[idx].cancelAtPeriodEnd),
        currentPeriodEnd: restored.currentPeriodEnd || users[idx].currentPeriodEnd || null,
        hadTrial: Boolean(users[idx].hadTrial || restored.hadTrial),
        trialEndsAt: restored.trialEndsAt || users[idx].trialEndsAt,
        stripeConnectAccountId: users[idx].stripeConnectAccountId || restored.stripeConnectAccountId || '',
        stripeConnectChargesEnabled: Boolean(users[idx].stripeConnectChargesEnabled || restored.stripeConnectChargesEnabled),
      };
    } else {
      users.push(restored);
    }
    saveUsers(users);
    fs.mkdirSync(path.join(ACCOUNTS_DIR, restored.id, 'vault', 'folders'), { recursive: true });
    return idx >= 0 ? users[idx] : restored;
  } catch {
    return null;
  }
}

// =========================================================================
// MULTI-COUNTRY RULES (AU PRESERVED + SEPARATE US, CA & UK LAWS / TAX)
// =========================================================================
const COUNTRY_RULES = {
  AU: {
    code: 'AU',
    name: 'Australia',
    currency: 'AUD',
    stripeCurrency: 'aud',
    symbol: '$',
    geoCode: 'au',
    geoName: 'Australia',
    priceAmount: 49,
    unitAmountCents: 4900,
    stripePriceEnv: 'STRIPE_PRICE_SOLO',
    priceDisplay: '$49 AUD/mo',
    taxName: 'GST',
    defaultTaxRate: 10,
    defaultExpenseTaxDivisor: 11,
    invoiceDocTitle: 'TAX INVOICE',
    bizIdLabel: 'ABN',
    bankCodeLabel: 'BSB',
    bankAccLabel: 'Account No',
    instantPayLabel: 'PayID (Instant Transfer)',
    cashLabel: 'Cash or EFTPOS / Card on Site',
    fyStartMonth: 7,
    fyColumnLabel: 'AU FY',
    quarterColumnLabel: 'BAS Quarter',
    taxBody: 'Registered BAS Agent or Accountant',
    receiptTaxThreshold: 82.5,
    supplierExamples: 'Bunnings Warehouse, Reece Plumbing, BP',
    tradieWord: 'tradie',
    officeTagline: 'Australian Trade Office AI',
    csvTitle: 'SnapTrades — Australian BAS & Expense Ledger (AUD)',
    csvTaxSummaryLabel: 'Estimated GST Included (Confirm with Accountant)',
    csvTaxRateLabel: 'GST 10%',
    csvTaxFreeLabel: 'GST-Free',
    privacyLaw: 'the <em>Australian Privacy Principles</em> (Privacy Act 1988)',
    consumerLaw: 'Australian Consumer Law',
    taxDisclaimer: 'Always check client details, dollar amounts, ABN, and GST totals before issuing an invoice. The <strong>Receipt &amp; GST Summary (Accountant CSV)</strong> is an organisational aid only and does <strong>not</strong> constitute tax, accounting, or BAS lodgement advice — confirm all figures with your registered BAS agent or accountant.',
    planTagline: 'Everything a solo Aussie tradie needs. Zero per-job fees. Cancel in 1 click.',
    planTaxFeature: 'Fair-use AI limits included · 10% AU GST · ABN · BSB · PayID',
  },
  US: {
    code: 'US',
    name: 'United States',
    currency: 'USD',
    stripeCurrency: 'usd',
    symbol: '$',
    geoCode: 'us',
    geoName: 'United States',
    priceAmount: 49,
    unitAmountCents: 4900,
    stripePriceEnv: 'STRIPE_PRICE_SOLO_US',
    priceDisplay: '$49 USD/mo',
    taxName: 'Sales Tax',
    defaultTaxRate: 0,
    defaultExpenseTaxDivisor: 0,
    invoiceDocTitle: 'INVOICE',
    bizIdLabel: 'License / EIN',
    bankCodeLabel: 'ACH Routing #',
    bankAccLabel: 'Account No',
    instantPayLabel: 'Zelle / Venmo / Cash App',
    cashLabel: 'Check, Cash or Card on Site',
    fyStartMonth: 1,
    fyColumnLabel: 'Tax Year',
    quarterColumnLabel: 'Quarter',
    taxBody: 'CPA or Tax Professional',
    receiptTaxThreshold: 75,
    supplierExamples: "Home Depot, Lowe's, Ferguson",
    tradieWord: 'contractor',
    officeTagline: 'US Trade Contractor AI Office',
    csvTitle: 'SnapTrades — US Contractor Expense & Sales Tax Ledger (USD)',
    csvTaxSummaryLabel: 'Estimated Sales Tax Paid (Confirm with CPA)',
    csvTaxRateLabel: 'Taxable',
    csvTaxFreeLabel: 'Tax-Exempt',
    privacyLaw: 'applicable US federal and state privacy laws (including CCPA/CPRA where applicable)',
    consumerLaw: 'applicable US state and federal consumer protection laws',
    taxDisclaimer: 'Always check client details, state license/EIN numbers, dollar amounts, and local state/county sales tax rates before issuing an invoice. The <strong>Receipt &amp; Tax Summary (CSV)</strong> is an organisational aid only and does <strong>not</strong> constitute tax, IRS filing, or CPA advice — confirm all figures with your licensed CPA or tax advisor.',
    planTagline: 'Everything a solo US contractor needs. Zero per-job fees. Cancel in 1 click.',
    planTaxFeature: 'Fair-use AI limits included · US Sales Tax · EIN · Zelle / Venmo',
  },
};

function normalizeCountry(code) {
  const c = String(code || '').trim().toUpperCase();
  if (c === 'US' || c === 'USA' || c === 'UNITED STATES') return 'US';
  return 'AU';
}

function getCountryRule(code) {
  return COUNTRY_RULES[normalizeCountry(code)] || COUNTRY_RULES.AU;
}

function getActiveCountry(fallbackProfile = null) {
  const u = getActiveUser();
  return normalizeCountry(fallbackProfile?.country || u?.country || u?.profile?.country || 'AU');
}

function getTradeSuppliersForPrompt(tradeType = '', country = 'AU') {
  const t = String(tradeType || '').trim().toLowerCase();
  const isUS = normalizeCountry(country) === 'US';
  if (isUS) {
    if (t.includes('paint') || t.includes('plaster')) return "Sherwin-Williams, Benjamin Moore, PPG Paints, The Home Depot, Lowe's";
    if (t.includes('plumb') || t.includes('gas')) return "Ferguson, SupplyHouse, The Home Depot, Lowe's";
    if (t.includes('electr') || t.includes('solar')) return "Graybar, CED Greentech, The Home Depot, Lowe's";
    if (t.includes('carpent') || t.includes('build')) return "84 Lumber, ABC Supply, The Home Depot, Lowe's, Harbor Freight";
    if (t.includes('roof') || t.includes('steel')) return "ABC Supply, 84 Lumber, The Home Depot, Lowe's";
    if (t.includes('hvac') || t.includes('refrig')) return "Johnstone Supply, Ferguson, SupplyHouse, The Home Depot";
    if (t.includes('til') || t.includes('floor')) return "Floor & Decor, The Home Depot, Lowe's";
    if (t.includes('landscap') || t.includes('fenc')) return "SiteOne Landscape, The Home Depot, Lowe's";
    if (t.includes('concret') || t.includes('civil')) return "White Cap, The Home Depot, Lowe's, Grainger";
    if (t.includes('weld') || t.includes('fabric')) return "Airgas, Grainger, Harbor Freight, The Home Depot";
    if (t.includes('mech') || t.includes('auto')) return "AutoZone, O'Reilly Auto Parts, Harbor Freight, Grainger";
    return "The Home Depot, Lowe's, Ace Hardware, Harbor Freight";
  }
  if (t.includes('paint') || t.includes('plaster')) return 'Dulux Trade, Inspirations Paint, Mitre 10 Trade, Bunnings, Total Tools';
  if (t.includes('plumb') || t.includes('gas')) return 'Reece, Tradelink, Bunnings, Total Tools, Sydney Tools';
  if (t.includes('electr') || t.includes('solar')) return "Voltex, Middy's, Rexel, L&H Electrical, Bunnings, Total Tools";
  if (t.includes('carpent') || t.includes('build')) return 'Bowens, Dahlsens, Mitre 10 Trade, Bunnings, Total Tools';
  if (t.includes('roof') || t.includes('steel')) return 'Stratco, Bowens, Dahlsens, Konnect Fasteners, Bunnings';
  if (t.includes('hvac') || t.includes('refrig')) return 'Actrol, Kirby HVACR, Reece, Bunnings, Total Tools';
  if (t.includes('til') || t.includes('floor')) return 'Beaumont Tiles, National Tiles, Bunnings, Total Tools';
  if (t.includes('landscap') || t.includes('fenc')) return 'Stratco, Bowens, Mitre 10 Trade, Bunnings, Total Tools';
  if (t.includes('concret') || t.includes('civil')) return 'Bowens, Dahlsens, Konnect Fasteners, Bunnings, Blackwoods';
  if (t.includes('weld') || t.includes('fabric')) return 'BOC Gas & Gear, Blackwoods, Konnect Fasteners, Total Tools, Bunnings';
  if (t.includes('mech') || t.includes('auto')) return 'Repco, Supercheap Auto, Blackwoods, Total Tools, Bunnings';
  return 'Bunnings, Mitre 10 Trade, Total Tools, Sydney Tools, TradeTools, RSEA Safety';
}

function buildStrictTradeRule(tradeType = 'Trade Services') {
  const trade = String(tradeType || 'Trade Services').trim() || 'Trade Services';
  return `STRICT TRADE-LOCK RULE (MANDATORY):
- This business's trade is "${trade}". Stay 100% strictly inside "${trade}" and the exact work described by the user.
- NEVER mention, assume, or invent parts, services, terminology, or wholesalers from ANY other trade (for example, NEVER put plumbing, Tradelink, Reece, pipes, or valves on a Painting, Electrical, Carpentry, Roofing, HVAC, Tiling, Landscaping, Concreting, Welding, or Mechanical job — and vice versa).
- NEVER invent or mention a supplier/wholesaler name (such as Tradelink, Reece, Bunnings, Dulux, Home Depot, etc.) on an invoice, quote, or report unless the user explicitly wrote it OR it is literally printed on an attached receipt image.`;
}

function buildPlanForCountry(code) {
  const rule = getCountryRule(code);
  return {
    id: 'solo',
    name: 'Solo Tradie — All-In',
    priceAud: rule.priceAmount,
    priceAmount: rule.priceAmount,
    unitAmountCents: rule.unitAmountCents,
    currency: rule.currency,
    stripeCurrency: rule.stripeCurrency,
    symbol: rule.symbol,
    priceDisplay: rule.priceDisplay,
    interval: 'month',
    tagline: rule.planTagline,
    badge: 'ONE SIMPLE PLAN',
    stripePriceEnv: rule.stripePriceEnv,
    features: [
      code === 'US'
        ? 'Voice-to-Invoice + QuickBooks Online & Gmail Review-First Sends'
        : 'Voice-to-Invoice + Xero Drafts & Gmail Review-First Sends',
      'Branded Customer Photo Links (yourbiz/request/...)',
      'SMS-First Quotes (Full · Fast · 48-Hr Follow-Up)',
      `Glovebox Receipt & ${rule.taxName} Summary (Accountant CSV)`,
      'Smart Calendar, Live GPS Map & Permanent Job Vault',
      rule.planTaxFeature,
    ],
  };
}

// =========================================================================
// MULTI-TRADIE ACCOUNTS, AUTH & WEB-ONLY STRIPE SUBSCRIPTION PLANS
// =========================================================================
const TRIAL_DAYS = 7;
const FAIR_USE_MONTHLY_LIMITS = {
  jobs: 300,
  receipts: 250,
  logos: 30,
};

const SAAS_PLANS = [buildPlanForCountry('AU')];

function getCurrentMonthKey() {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function consumeFreeSandboxJob() {
  return null;
}

function checkAiFairUse(req, bucket = 'jobs') {
  const u = getActiveUser();
  if (!u || isLocalRequest(req)) return { ok: true };
  const limit = FAIR_USE_MONTHLY_LIMITS[bucket] || 300;
  const monthKey = getCurrentMonthKey();
  const users = loadUsers();
  const target = users.find((x) => x.id === u.id);
  if (!target) return { ok: true };
  if (!target.fairUse || target.fairUse.month !== monthKey) {
    target.fairUse = { month: monthKey, jobs: 0, receipts: 0, logos: 0 };
  }
  const used = Number(target.fairUse[bucket] || 0);
  if (used >= limit) {
    return {
      ok: false,
      error: `Monthly fair-use limit reached for this feature (${limit}/month). Please contact support if your business needs higher volume.`,
    };
  }
  target.fairUse[bucket] = used + 1;
  saveUsers(users);
  return { ok: true };
}

function getPublicBusinessConfig() {
  return {
    supportEmail: String(process.env.PUBLIC_SUPPORT_EMAIL || '').trim(),
    supportPhone: String(process.env.PUBLIC_SUPPORT_PHONE || '').trim(),
    businessAbn: String(process.env.PUBLIC_BUSINESS_ABN || '').trim(),
    businessName: String(process.env.PUBLIC_BUSINESS_NAME || 'SnapTrades').trim(),
  };
}

function renderLegalPageHtml(kind = 'privacy', countryCode = 'AU') {
  const cfg = getPublicBusinessConfig();
  const rule = getCountryRule(countryCode);
  const isPrivacy = kind === 'privacy';
  const pageSlug = isPrivacy ? 'privacy' : 'terms';
  const title = isPrivacy ? `Privacy Policy (${rule.name}) — SnapTrades` : `Terms of Service (${rule.name}) — SnapTrades`;
  const contactLine = [
    cfg.businessAbn ? `ABN: ${escapeHtml(cfg.businessAbn)}` : '',
    cfg.supportEmail ? `Email: <a href="mailto:${escapeHtml(cfg.supportEmail)}" style="color:#fbbf24">${escapeHtml(cfg.supportEmail)}</a>` : '',
    cfg.supportPhone ? `SMS / Phone: ${escapeHtml(cfg.supportPhone)}` : '',
  ].filter(Boolean).join(' · ') || 'Contact us via your SnapTrades account support link.';
  const switcherHtml = ['AU', 'US']
    .map((c) => {
      const r = COUNTRY_RULES[c];
      const active = c === rule.code;
      return `<a href="/${pageSlug}?country=${c}" style="padding:5px 11px;border-radius:999px;font-size:12px;font-weight:700;text-decoration:none;border:1px solid ${active ? '#f59e0b' : '#334155'};background:${active ? 'rgba(245,158,11,0.16)' : 'transparent'};color:${active ? '#fde68a' : '#94a3b8'}">${escapeHtml(r.name)}</a>`;
    })
    .join('');
  const bodyHtml = isPrivacy
    ? `
      <p>SnapTrades is committed to protecting the privacy of ${escapeHtml(rule.name)} trade businesses and their customers in line with ${rule.privacyLaw}.</p>
      <h2>1. Information We Collect</h2>
      <p>We collect account details (country, business name, email, trade, ${escapeHtml(rule.bizIdLabel)} / payment details you enter), job photos, voice transcripts you initiate, quotes, invoices, and receipts you save inside SnapTrades.</p>
      <h2>2. ${rule.code === 'US' ? 'Gmail &amp; QuickBooks Online OAuth Access' : 'Gmail &amp; Xero OAuth Access'}</h2>
      <p>${rule.code === 'US'
      ? 'When you connect <strong>QuickBooks Online</strong>, SnapTrades only sends unsent invoices and reads company/customer/item details you authorise. When you connect <strong>Gmail</strong>, SnapTrades only sends review-first invoice emails when you tap Send. We do not read your personal inbox, sell your data, or share Gmail or QuickBooks data with third-party advertisers.'
      : 'When you connect <strong>Xero</strong>, SnapTrades only sends draft invoices and reads organisation/contact details you authorise. When you connect <strong>Gmail</strong>, SnapTrades only sends review-first invoice emails when you tap Send. We do not read your personal inbox, sell your data, or share Gmail or Xero data with third-party advertisers.'
    }</p>
      <h2>3. Payments (Stripe)</h2>
      <p>Subscription payments are processed directly by <strong>Stripe</strong> in ${escapeHtml(rule.currency)}. SnapTrades never stores your full card number or CVV on our servers.</p>
      <h2>4. Data Storage &amp; Deletion</h2>
      <p>Your Job Vault, quotes, invoices, and receipts are scoped privately to your account. You can delete items anytime via the Recycle Bin or contact us to request full account deletion.</p>
      <h2>5. Contact</h2>
      <p>${contactLine}</p>`
    : `
      <p>By using SnapTrades (<strong>snaptrades.io</strong>) in <strong>${escapeHtml(rule.name)}</strong>, you agree to these Terms of Service (read alongside ${rule.consumerLaw}).</p>
      <h2>1. 7-Day Free Trial &amp; Subscription Billing</h2>
      <p>New accounts receive a <strong>7-day free trial (${escapeHtml(rule.symbol)}0 due today, credit card required upfront)</strong>. After 7 days, your plan continues at <strong>${escapeHtml(rule.priceDisplay)}</strong> billed securely via Stripe on the web app. Cancel anytime with 1 click inside SnapTrades before day 7 to pay nothing — or anytime after to stop future charges.</p>
      <h2>2. Fair Use</h2>
      <p>AI invoice, quote, receipt scanning, and assistant features are included under generous monthly fair-use limits designed for solo ${escapeHtml(rule.name)} trade operators.</p>
      <h2>3. Draft Invoices &amp; Tax Summary Disclaimer (${escapeHtml(rule.code)})</h2>
      <p>${rule.code === 'US'
      ? 'QuickBooks Online invoices are created unsent (<code>EmailStatus: NotSet</code>) for your review, and Gmail emails require your review before sending.'
      : 'Xero pushes are always created as <strong>Draft Invoices</strong>, and Gmail emails require your review before sending.'
    } ${rule.taxDisclaimer}</p>
      <h2>4. Contact</h2>
      <p>${contactLine}</p>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <style>
    body{margin:0;background:#070a0f;color:#e2e8f0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Inter,Arial,sans-serif;line-height:1.65;padding:32px 18px}
    .wrap{max-width:740px;margin:0 auto;background:#0f151e;border:1px solid #253344;border-radius:16px;padding:30px}
    h1{margin:0 0 8px;font-size:26px;color:#fff}
    h2{margin:22px 0 6px;font-size:17px;color:#fde68a}
    p{margin:0 0 12px;font-size:14.5px;color:#cbd5e1}
    a.back{display:inline-block;margin-bottom:14px;color:#fbbf24;text-decoration:none;font-weight:700;font-size:13.5px}
    .sw{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0 18px}
  </style>
</head>
<body>
  <div class="wrap">
    <a class="back" href="/">← Back to SnapTrades</a>
    <div class="sw" aria-label="Select country terms">${switcherHtml}</div>
    <h1>${escapeHtml(isPrivacy ? 'Privacy Policy' : 'Terms of Service')} — ${escapeHtml(rule.name)}</h1>
    <p style="color:#94a3b8;font-size:12.5px">Last updated: December 2026 · ${escapeHtml(cfg.businessName)} · Region: ${escapeHtml(rule.name)} (${escapeHtml(rule.currency)})</p>
    ${bodyHtml}
  </div>
</body>
</html>`;
}

function loadUsers() {
  const list = loadJsonFile(USERS_FILE, []);
  return Array.isArray(list) ? list : [];
}

function saveUsers(list) {
  saveJsonFile(USERS_FILE, list);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  const [salt, expectedHex] = String(stored || '').split(':');
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function createSessionToken(userOrId) {
  const obj = typeof userOrId === 'object' && userOrId
    ? { uid: userOrId.id, cid: userOrId.stripeCustomerId || '', email: userOrId.email || '', exp: Date.now() + 30 * 24 * 60 * 60 * 1000 }
    : { uid: String(userOrId), cid: '', email: '', exp: Date.now() + 30 * 24 * 60 * 60 * 1000 };
  const payload = Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionPayload(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!parsed?.uid || (parsed.exp && Date.now() > parsed.exp)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function verifySessionToken(token) {
  return verifySessionPayload(token)?.uid || null;
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || '';
  header.split(';').forEach((part) => {
    const eq = part.indexOf('=');
    if (eq === -1) return;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  });
  return out;
}

function setSessionCookie(res, token, req = null) {
  const isLocal = req ? isLocalRequest(req) : false;
  const isHttps =
    !isLocal &&
    (String(req?.headers?.['x-forwarded-proto'] || '').includes('https') ||
      Boolean(process.env.PUBLIC_BASE_URL && process.env.PUBLIC_BASE_URL.startsWith('https://')));
  const parts = [
    `snaptrades_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${30 * 24 * 60 * 60}`,
  ];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res, req = null) {
  const isLocal = req ? isLocalRequest(req) : false;
  const isHttps =
    !isLocal &&
    (String(req?.headers?.['x-forwarded-proto'] || '').includes('https') ||
      Boolean(process.env.PUBLIC_BASE_URL && process.env.PUBLIC_BASE_URL.startsWith('https://')));
  const parts = ['snaptrades_session=', 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function sanitizeUser(u) {
  if (!u) return null;
  const { passwordHash, ...safe } = u;
  return safe;
}

function computeBillingSummary(user, isLocal = false) {
  const now = Date.now();
  const stripeConfigured = Boolean((process.env.STRIPE_SECRET_KEY || '').trim());
  const country = normalizeCountry(user?.country || user?.profile?.country || 'AU');
  const rule = getCountryRule(country);
  const regionalPlans = [buildPlanForCountry(country)];
  if (!stripeConfigured || isLocal) {
    return {
      country,
      currency: rule.currency,
      symbol: rule.symbol,
      priceAmount: rule.priceAmount,
      priceDisplay: rule.priceDisplay,
      plan: user?.plan && ['solo', 'pro', 'crew'].includes(user.plan) ? user.plan : 'trial',
      planName: isLocal ? '7-Day Free Trial (Local Preview)' : '7-Day Free Trial (Local)',
      status: 'trialing',
      hasAccess: true,
      requiresCard: false,
      hadTrial: Boolean(user?.hadTrial),
      trialDaysLeft: TRIAL_DAYS,
      trialExpired: false,
      stripeConfigured,
      hasCustomerPortal: Boolean(user?.stripeCustomerId && stripeConfigured),
      cancelAtPeriodEnd: Boolean(user?.cancelAtPeriodEnd),
      currentPeriodEnd: user?.currentPeriodEnd || null,
      canCancel: Boolean(user?.stripeSubscriptionId || user?.stripeCustomerId),
      plans: regionalPlans,
    };
  }
  if (!user) {
    return {
      country,
      currency: rule.currency,
      symbol: rule.symbol,
      priceAmount: rule.priceAmount,
      priceDisplay: rule.priceDisplay,
      plan: 'none',
      planName: 'Card Required for 7-Day Free Trial',
      status: 'card_required',
      hasAccess: false,
      requiresCard: true,
      hadTrial: false,
      trialDaysLeft: TRIAL_DAYS,
      trialExpired: false,
      stripeConfigured: true,
      hasCustomerPortal: false,
      cancelAtPeriodEnd: false,
      currentPeriodEnd: null,
      canCancel: false,
      plans: regionalPlans,
    };
  }
  const hasPaidOrStripeTrial =
    ['solo', 'pro', 'crew'].includes(user.plan) &&
    ['active', 'trialing'].includes(user.subscriptionStatus || '');
  const paymentFailed = ['past_due', 'unpaid', 'incomplete_expired'].includes(user.subscriptionStatus || '');
  const trialEnds = user.trialEndsAt ? new Date(user.trialEndsAt).getTime() : 0;
  const trialDaysLeft =
    user.subscriptionStatus === 'trialing' && trialEnds > now
      ? Math.max(1, Math.ceil((trialEnds - now) / 86400000))
      : 0;
  const planObj = regionalPlans[0];
  const statusLabel =
    paymentFailed
      ? 'Payment Failed — Update Card on Web'
      : user.cancelAtPeriodEnd && hasPaidOrStripeTrial
        ? `${planObj.name} (Cancelling — No Future Charges)`
        : user.subscriptionStatus === 'trialing'
          ? `${planObj.name} · 7-Day Free Trial`
          : hasPaidOrStripeTrial
            ? `${planObj.name} (${rule.priceDisplay})`
            : 'Card Required — Start 7-Day Free Trial';
  return {
    country,
    currency: rule.currency,
    symbol: rule.symbol,
    priceAmount: rule.priceAmount,
    priceDisplay: rule.priceDisplay,
    plan: hasPaidOrStripeTrial ? user.plan : 'none',
    planName: statusLabel,
    status: hasPaidOrStripeTrial ? user.subscriptionStatus : (user.subscriptionStatus || 'card_required'),
    hasAccess: hasPaidOrStripeTrial,
    requiresCard: !hasPaidOrStripeTrial,
    paymentFailed,
    hadTrial: Boolean(user.hadTrial),
    trialDaysLeft,
    trialEndsAt: user.trialEndsAt || null,
    trialExpired: !hasPaidOrStripeTrial && Boolean(user.hadTrial),
    cancelAtPeriodEnd: Boolean(user.cancelAtPeriodEnd),
    currentPeriodEnd: user.currentPeriodEnd || user.trialEndsAt || null,
    canCancel: Boolean(hasPaidOrStripeTrial && (user.stripeSubscriptionId || user.stripeCustomerId)),
    stripeConfigured: true,
    hasCustomerPortal: Boolean(user.stripeCustomerId),
    plans: regionalPlans,
  };
}

function getScopedDirs() {
  const ctx = requestContext.getStore();
  const uid = ctx?.userId ? String(ctx.userId).replace(/[^a-zA-Z0-9_-]/g, '') : '';
  if (!uid) {
    return {
      accountId: '',
      baseDir: DATA_DIR,
      vaultDir: VAULT_DIR,
      vaultFoldersDir: VAULT_FOLDERS_DIR,
      vaultIndexFile: VAULT_INDEX_FILE,
      vaultFoldersFile: VAULT_FOLDERS_FILE,
      calendarFile: CALENDAR_FILE,
      expensesFile: EXPENSES_FILE,
      recycleBinFile: RECYCLE_BIN_FILE,
      connectionsFile: CONNECTIONS_FILE,
      customSuppliersFile: CUSTOM_SUPPLIERS_FILE,
      mediaPrefix: '/vault-media',
      filesPrefix: '/vault-files',
    };
  }
  const baseDir = path.join(ACCOUNTS_DIR, uid);
  const vaultDir = path.join(baseDir, 'vault');
  const vaultFoldersDir = path.join(vaultDir, 'folders');
  fs.mkdirSync(vaultFoldersDir, { recursive: true });
  return {
    accountId: uid,
    baseDir,
    vaultDir,
    vaultFoldersDir,
    vaultIndexFile: path.join(baseDir, 'vault-index.json'),
    vaultFoldersFile: path.join(baseDir, 'vault-folders.json'),
    calendarFile: path.join(baseDir, 'calendar-events.json'),
    expensesFile: path.join(baseDir, 'expenses.json'),
    recycleBinFile: path.join(baseDir, 'recycle-bin.json'),
    connectionsFile: path.join(baseDir, 'connections.json'),
    customSuppliersFile: path.join(baseDir, 'custom-suppliers.json'),
    mediaPrefix: `/vault-media/u_${uid}`,
    filesPrefix: `/vault-files/u_${uid}`,
  };
}

function getActiveUser() {
  return requestContext.getStore()?.user || null;
}

function safeDecode(val) {
  try {
    return decodeURIComponent(String(val ?? ''));
  } catch {
    return String(val ?? '');
  }
}

function belongsToActiveUser(ownerUserId) {
  const activeUid = getActiveUser()?.id || '';
  if (!activeUid) return !ownerUserId;
  return ownerUserId === activeUid;
}

function buildViralFooterHtml(profile = {}, dark = false) {
  const fg = dark ? '#94a3b8' : '#64748b';
  const border = dark ? '#253344' : '#e2e8f0';
  const linkColor = dark ? '#fbbf24' : '#d97706';
  return `<div style="margin:22px auto 6px; max-width:920px; padding-top:14px; border-top:1px solid ${border}; text-align:center; font-size:12px; color:${fg}; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif">
    ⚡ Powered by <a href="https://snaptrades.io" target="_blank" rel="noopener" style="color:${linkColor}; font-weight:800; text-decoration:none">SnapTrades</a> — Send job photos, quotes &amp; invoices in 15 seconds · <a href="https://snaptrades.io" target="_blank" rel="noopener" style="color:${linkColor}; text-decoration:underline">Start 7-day free trial</a>
  </div>`;
}

function isNativeAppRequest(req) {
  const ua = String(req?.headers?.['user-agent'] || '');
  const hdr = String(req?.headers?.['x-snaptrades-native'] || '');
  const ref = String(req?.headers?.referer || '');
  return hdr === '1' || /SnapTradesNative/i.test(ua) || /[?&]native=1/.test(ref);
}

function isLocalRequest(req) {
  const host = String(req?.headers?.['x-forwarded-host'] || req?.headers?.host || '').toLowerCase();
  return host.startsWith('127.0.0.1') || host.startsWith('localhost');
}

function getPublicBaseUrl(req) {
  if (isLocalRequest(req)) {
    const host = req.headers.host || `127.0.0.1:${PORT}`;
    return `http://${host}`;
  }
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL;
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || `127.0.0.1:${PORT}`;
  return `${proto}://${host}`;
}

const DEFAULT_MODELS = {
  gemini: process.env.GEMINI_MODEL || 'gemini-4-neon',
  openai: process.env.OPENAI_MODEL || 'gpt-4.1-mini',
  anthropic: process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-20250514',
  ollama: process.env.OLLAMA_MODEL || 'qwen2.5vl',
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.zip': 'application/zip',
};

function loadJsonFile(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return structuredClone(fallback);
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) ?? structuredClone(fallback);
  } catch {
    return structuredClone(fallback);
  }
}

function saveJsonFile(filePath, data) {
  try {
    const text = JSON.stringify(data, null, 2);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, text, 'utf8');
    syncFileToCloudAsync(filePath, text);
  } catch (err) {
    console.error(`Failed saving ${path.basename(filePath)}:`, err.message);
  }
}

function loadVaultIndex() {
  const list = loadJsonFile(getScopedDirs().vaultIndexFile, []);
  return Array.isArray(list) ? list : [];
}

function saveVaultIndex(list) {
  saveJsonFile(getScopedDirs().vaultIndexFile, list);
}

function loadVaultFolders() {
  const list = loadJsonFile(getScopedDirs().vaultFoldersFile, []);
  return Array.isArray(list) ? list : [];
}

function saveVaultFolders(list) {
  saveJsonFile(getScopedDirs().vaultFoldersFile, list);
}

function loadRecycleBin() {
  const list = loadJsonFile(getScopedDirs().recycleBinFile, []);
  return Array.isArray(list) ? list : [];
}

function saveRecycleBin(list) {
  saveJsonFile(getScopedDirs().recycleBinFile, list);
}

function moveToRecycleBin({ binType, title, subtitle = '', category = 'Item', icon = '📄', originalId = '', payload }) {
  const list = loadRecycleBin();
  const entry = {
    binId: `bin-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    binType,
    title: String(title || 'Deleted Item'),
    subtitle: String(subtitle || ''),
    category: String(category || 'Item'),
    icon: String(icon || '📄'),
    originalId: String(originalId || ''),
    deletedAt: new Date().toISOString(),
    payload,
  };
  list.unshift(entry);
  saveRecycleBin(list);
  return entry;
}

function permanentlyPurgeBinEntryFiles(entry) {
  if (!entry) return;
  const scoped = getScopedDirs();
  // Collect URLs still referenced by live expenses or vault items so deleting a copy never breaks the other!
  const activeUrls = new Set();
  loadExpenses().forEach((e) => (e.receiptPhotos || []).forEach((f) => { if (f?.url) activeUrls.add(f.url); }));
  loadVaultIndex().forEach((it) => {
    [...(it.files || []), ...(it.photos || []), ...(it.sitePhotos || []), ...(it.paperworkPhotos || [])].forEach((f) => {
      if (f?.url) activeUrls.add(f.url);
    });
  });

  if (entry.binType === 'expense') {
    const exp = entry.payload?.expense;
    if (!exp) return;
    const safeId = String(exp.id || '').replace(/[^a-zA-Z0-9-_]/g, '_');
    const photos = exp.receiptPhotos || [];
    const anyStillUsed = photos.some((f) => f?.url && activeUrls.has(f.url));
    photos.forEach((f) => {
      if (f?.url && !activeUrls.has(f.url) && f.url.startsWith(scoped.mediaPrefix + '/')) {
        const fp = path.resolve(scoped.vaultDir, safeDecode(f.url.slice((scoped.mediaPrefix + '/').length)));
        if (fp.startsWith(scoped.vaultDir + path.sep) && fs.existsSync(fp) && !fs.statSync(fp).isDirectory()) {
          try { fs.unlinkSync(fp); } catch { /* ignore */ }
        }
      }
    });
    if (safeId && !anyStillUsed) {
      try { fs.rmSync(path.join(scoped.vaultDir, safeId), { recursive: true, force: true }); } catch { /* ignore */ }
    }
    return;
  }
  if (entry.binType !== 'vault_item') return;
  const item = entry.payload?.item;
  if (!item) return;
  const safeId = String(item.id || '').replace(/[^a-zA-Z0-9-_]/g, '_');
  const itemMedia = [...(item.files || []), ...(item.photos || []), ...(item.sitePhotos || []), ...(item.paperworkPhotos || [])];
  const anyStillUsed = itemMedia.some((f) => f?.url && activeUrls.has(f.url));
  itemMedia.forEach((f) => {
    if (f?.url && !activeUrls.has(f.url) && (f.url.startsWith(scoped.filesPrefix + '/') || f.url.startsWith(scoped.mediaPrefix + '/'))) {
      const prefix = f.url.startsWith(scoped.filesPrefix + '/') ? scoped.filesPrefix + '/' : scoped.mediaPrefix + '/';
      const fp = path.resolve(scoped.vaultDir, safeDecode(f.url.slice(prefix.length)));
      if (fp.startsWith(scoped.vaultDir + path.sep) && fs.existsSync(fp) && !fs.statSync(fp).isDirectory()) {
        try { fs.unlinkSync(fp); } catch { /* ignore */ }
      }
    }
  });
  if (safeId && !anyStillUsed) {
    try { fs.rmSync(path.join(scoped.vaultDir, safeId), { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function loadCalendarEvents() {
  const list = loadJsonFile(getScopedDirs().calendarFile, []);
  return Array.isArray(list) ? list : [];
}

function saveCalendarEvents(list) {
  saveJsonFile(getScopedDirs().calendarFile, list);
}

function loadExpenses() {
  const list = loadJsonFile(getScopedDirs().expensesFile, []);
  return Array.isArray(list) ? list : [];
}

function saveExpenses(list) {
  saveJsonFile(getScopedDirs().expensesFile, list);
}

function getFinancialYear(dateStr, countryCode = 'AU') {
  const rule = getCountryRule(countryCode);
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  const dt = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date();
  const year = dt.getFullYear();
  const month = dt.getMonth() + 1;
  if (rule.fyStartMonth === 7) {
    // AU: 1 July to 30 June
    const startYear = month >= 7 ? year : year - 1;
    const fyLabel = `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
    let quarter = 'Q4';
    if (month >= 7 && month <= 9) quarter = 'Q1';
    else if (month >= 10 && month <= 12) quarter = 'Q2';
    else if (month >= 1 && month <= 3) quarter = 'Q3';
    return { fyLabel, quarter, startYear };
  }
  if (rule.fyStartMonth === 4) {
    // UK: 1 April to 31 March
    const startYear = month >= 4 ? year : year - 1;
    const fyLabel = `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
    let quarter = 'Q4';
    if (month >= 4 && month <= 6) quarter = 'Q1';
    else if (month >= 7 && month <= 9) quarter = 'Q2';
    else if (month >= 10 && month <= 12) quarter = 'Q3';
    return { fyLabel, quarter, startYear };
  }
  // US / CA: Jan-Dec calendar tax year
  let quarter = 'Q4';
  if (month >= 1 && month <= 3) quarter = 'Q1';
  else if (month >= 4 && month <= 6) quarter = 'Q2';
  else if (month >= 7 && month <= 9) quarter = 'Q3';
  return { fyLabel: String(year), quarter, startYear: year };
}

function getAuFinancialYear(dateStr) {
  return getFinancialYear(dateStr, 'AU');
}

function normalizeExpenseNumbers(raw = {}, countryCode = 'AU') {
  const rule = getCountryRule(countryCode);
  const totalIncGst = Math.max(0, Number(raw.totalIncGst) || 0);
  const hasGst = raw.hasGst !== false;
  let gstAmount = 0;
  if (hasGst) {
    const providedGst = raw.gstAmount !== '' && raw.gstAmount !== null && raw.gstAmount !== undefined ? Number(raw.gstAmount) : NaN;
    const fallbackTax = rule.defaultExpenseTaxDivisor > 0 ? totalIncGst / rule.defaultExpenseTaxDivisor : 0;
    gstAmount = Number.isFinite(providedGst) && providedGst >= 0 ? providedGst : fallbackTax;
    if (gstAmount > totalIncGst) gstAmount = fallbackTax;
  }
  const exGst = Math.max(0, totalIncGst - gstAmount);
  return {
    totalIncGst: Number(totalIncGst.toFixed(2)),
    gstAmount: Number(gstAmount.toFixed(2)),
    exGst: Number(exGst.toFixed(2)),
    hasGst,
  };
}

function csvCell(val) {
  const s = String(val ?? '').replace(/\r?\n/g, ' ');
  if (/[",]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

// =========================================================================
// DIRECT OFFICIAL OAUTH 2.0 STORAGE & TOKEN REFRESH (GMAIL + XERO + QUICKBOOKS)
// =========================================================================
function loadConnections() {
  return loadJsonFile(getScopedDirs().connectionsFile, { gmail: null, xero: null, qbo: null, oauthConfig: {} });
}

function saveConnections(conn) {
  saveJsonFile(getScopedDirs().connectionsFile, conn);
}

function getOAuthCredentials() {
  const conn = loadConnections();
  const cfg = conn.oauthConfig || {};
  const rawSandbox = process.env.QBO_SANDBOX !== undefined ? process.env.QBO_SANDBOX : cfg.qboSandbox;
  const qboSandbox = String(rawSandbox || '').toLowerCase() === 'true' || rawSandbox === true;
  return {
    googleClientId: (process.env.GOOGLE_CLIENT_ID || cfg.googleClientId || '').trim(),
    googleClientSecret: (process.env.GOOGLE_CLIENT_SECRET || cfg.googleClientSecret || '').trim(),
    xeroClientId: (process.env.XERO_CLIENT_ID || cfg.xeroClientId || '').trim(),
    xeroClientSecret: (process.env.XERO_CLIENT_SECRET || cfg.xeroClientSecret || '').trim(),
    qboClientId: (process.env.QBO_CLIENT_ID || cfg.qboClientId || '').trim(),
    qboClientSecret: (process.env.QBO_CLIENT_SECRET || cfg.qboClientSecret || '').trim(),
    qboSandbox,
  };
}

function getQboApiBase(realmId) {
  const { qboSandbox } = getOAuthCredentials();
  const host = qboSandbox ? 'https://sandbox-quickbooks.api.intuit.com' : 'https://quickbooks.api.intuit.com';
  return `${host}/v3/company/${encodeURIComponent(String(realmId || ''))}`;
}

async function getValidGmailToken() {
  const conn = loadConnections();
  const g = conn.gmail;
  if (!g?.accessToken) throw new Error('Gmail is not connected yet. Connect Gmail in Business Profile.');
  if (g.expiresAt && Date.now() < g.expiresAt - 60000) return g.accessToken;
  if (!g.refreshToken) return g.accessToken;

  const { googleClientId, googleClientSecret } = getOAuthCredentials();
  if (!googleClientId || !googleClientSecret) throw new Error('Missing Google OAuth credentials.');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: googleClientId,
      client_secret: googleClientSecret,
      refresh_token: g.refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) throw new Error(data.error_description || 'Could not refresh Gmail token — please reconnect Gmail.');
  conn.gmail.accessToken = data.access_token;
  conn.gmail.expiresAt = Date.now() + Number(data.expires_in || 3500) * 1000;
  saveConnections(conn);
  return conn.gmail.accessToken;
}

async function getValidXeroToken() {
  const conn = loadConnections();
  const x = conn.xero;
  if (!x?.accessToken || !x?.tenantId) throw new Error('Xero is not connected yet. Connect Xero in Business Profile.');
  if (x.expiresAt && Date.now() < x.expiresAt - 60000) return { accessToken: x.accessToken, tenantId: x.tenantId };
  if (!x.refreshToken) return { accessToken: x.accessToken, tenantId: x.tenantId };

  const { xeroClientId, xeroClientSecret } = getOAuthCredentials();
  if (!xeroClientId || !xeroClientSecret) throw new Error('Missing Xero OAuth credentials.');
  const basicAuth = Buffer.from(`${xeroClientId}:${xeroClientSecret}`).toString('base64');
  const res = await fetch('https://identity.xero.com/connect/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Basic ${basicAuth}`,
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: x.refreshToken,
    }),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) throw new Error(data.error_description || 'Could not refresh Xero token — please reconnect Xero.');
  conn.xero.accessToken = data.access_token;
  if (data.refresh_token) conn.xero.refreshToken = data.refresh_token;
  conn.xero.expiresAt = Date.now() + Number(data.expires_in || 1700) * 1000;
  saveConnections(conn);
  return { accessToken: conn.xero.accessToken, tenantId: conn.xero.tenantId };
}

async function getValidQboToken() {
  const conn = loadConnections();
  const q = conn.qbo;
  if (!q?.accessToken || !q?.realmId) {
    throw new Error('QuickBooks Online is not connected yet. Connect QuickBooks in Business Profile.');
  }
  if (q.expiresAt && Date.now() < q.expiresAt - 60000) {
    return { accessToken: q.accessToken, realmId: q.realmId };
  }
  if (!q.refreshToken) {
    return { accessToken: q.accessToken, realmId: q.realmId };
  }

  const { qboClientId, qboClientSecret } = getOAuthCredentials();
  if (!qboClientId || !qboClientSecret) throw new Error('Missing QuickBooks OAuth credentials.');
  const basicAuth = Buffer.from(`${qboClientId}:${qboClientSecret}`).toString('base64');
  const res = await fetch('https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      Authorization: `Basic ${basicAuth}`,
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: q.refreshToken,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || 'Could not refresh QuickBooks token — please reconnect QuickBooks.');
  }
  conn.qbo.accessToken = data.access_token;
  if (data.refresh_token) conn.qbo.refreshToken = data.refresh_token;
  conn.qbo.expiresAt = Date.now() + Number(data.expires_in || 3500) * 1000;
  saveConnections(conn);
  return { accessToken: conn.qbo.accessToken, realmId: conn.qbo.realmId };
}

function buildMimeEmailRaw({ from, to, subject, text, attachment = null }) {
  const safeSubj = `=?UTF-8?B?${Buffer.from(String(subject || ''), 'utf8').toString('base64')}?=`;
  if (!attachment) {
    const raw = [
      from ? `From: ${from}` : '',
      `To: ${to}`,
      `Subject: ${safeSubj}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset="UTF-8"',
      '',
      String(text || ''),
    ].filter((l, i) => i >= 5 || l !== '').join('\r\n');
    return Buffer.from(raw, 'utf8').toString('base64url');
  }
  const boundary = `sitesnap_${crypto.randomBytes(8).toString('hex')}`;
  const raw = [
    from ? `From: ${from}` : '',
    `To: ${to}`,
    `Subject: ${safeSubj}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 7bit',
    '',
    String(text || ''),
    '',
    `--${boundary}`,
    `Content-Type: ${attachment.mimeType || 'application/pdf'}; name="${attachment.filename}"`,
    `Content-Disposition: attachment; filename="${attachment.filename}"`,
    'Content-Transfer-Encoding: base64',
    '',
    attachment.base64,
    '',
    `--${boundary}--`,
  ].filter((l, i) => i >= 4 || l !== '').join('\r\n');
  return Buffer.from(raw, 'utf8').toString('base64url');
}

function timeToMinutes(hhmm = '08:00') {
  const [h, m] = String(hhmm || '08:00').split(':').map((n) => Number(n) || 0);
  return h * 60 + m;
}

function findCalendarConflicts(events, candidate) {
  const cStart = timeToMinutes(candidate.startTime);
  const cEnd = cStart + Math.max(15, Number(candidate.durationMins || 60));
  const cCrew = String(candidate.crew || 'Van 1').trim().toLowerCase();
  return events.filter((ev) => {
    if (ev.id === candidate.id) return false;
    if (ev.date !== candidate.date) return false;
    if (String(ev.crew || 'Van 1').trim().toLowerCase() !== cCrew) return false;
    const eStart = timeToMinutes(ev.startTime);
    const eEnd = eStart + Math.max(15, Number(ev.durationMins || 60));
    return cStart < eEnd && eStart < cEnd;
  });
}

function ensureVaultFolderByName(rawName) {
  const name = String(rawName || '').trim().slice(0, 80);
  if (!name) return null;
  const folders = loadVaultFolders();
  const existing = folders.find((f) => f.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    if (existing.dirName) fs.mkdirSync(path.join(VAULT_FOLDERS_DIR, existing.dirName), { recursive: true });
    return { folder: existing, created: false };
  }
  const scoped = getScopedDirs();
  const id = `fld-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
  const safeDir = `${name.replace(/[^a-zA-Z0-9-_ ]/g, '').trim().replace(/\s+/g, '_').slice(0, 40) || 'Folder'}-${id.slice(-4)}`;
  fs.mkdirSync(path.join(scoped.vaultFoldersDir, safeDir), { recursive: true });
  const folder = { id, name, dirName: safeDir, createdAt: new Date().toISOString() };
  folders.push(folder);
  saveVaultFolders(folders);
  return { folder, created: true };
}

// Saves base64 dataUrl images to disk inside scoped vault/<entryId>/ and returns lightweight /vault-media URLs
function persistVaultImages(entryId, images = [], prefix = 'img') {
  const scoped = getScopedDirs();
  const safeId = String(entryId).replace(/[^a-zA-Z0-9-_]/g, '_');
  const dir = path.join(scoped.vaultDir, safeId);
  fs.mkdirSync(dir, { recursive: true });

  const saved = [];
  images.forEach((img, idx) => {
    if (!img) return;
    if (img.url && !img.dataUrl) {
      saved.push({ id: img.id || `${prefix}-${idx + 1}`, name: img.name || `${prefix}-${idx + 1}.jpg`, tag: img.tag || '', url: img.url });
      return;
    }
    const parsed = parseDataUrl(img.dataUrl || '');
    if (!parsed) return;
    const ext = parsed.mimeType.includes('png') ? 'png' : 'jpg';
    const fname = `${prefix}-${String(idx + 1).padStart(2, '0')}.${ext}`;
    fs.writeFileSync(path.join(dir, fname), Buffer.from(parsed.data, 'base64'));
    saved.push({
      id: img.id || `${prefix}-${idx + 1}`,
      name: img.name || fname,
      tag: img.tag || '',
      url: `${scoped.mediaPrefix}/${safeId}/${fname}`,
    });
  });
  return saved;
}

function upsertVaultEntry(entry) {
  const list = loadVaultIndex();
  const idx = list.findIndex((x) => x.id === entry.id);
  if (idx >= 0) list[idx] = { ...list[idx], ...entry, updatedAt: new Date().toISOString() };
  else list.unshift({ ...entry, createdAt: entry.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() });
  saveVaultIndex(list);
  return list[idx >= 0 ? idx : 0];
}

function loadSharedStore() {
  return loadJsonFile(SHARED_FILE, {});
}

function saveSharedStore(store) {
  saveJsonFile(SHARED_FILE, store);
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': Buffer.byteLength(html),
    'Cache-Control': 'no-store',
  });
  res.end(html);
}

function readJsonBody(req, maxBytes = 40 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request payload too large (max 40MB).'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('Invalid JSON payload.'));
      }
    });
    req.on('error', reject);
  });
}

function parseDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:([^;,]+)(?:;[^;,]+)*;base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1], data: match[2] };
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parseMoney(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  const m = String(val ?? '').replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  return m ? Number(m[0]) : 0;
}

function slugifyBusiness(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

// =========================================================================
// PURE ZERO-DEPENDENCY A4 BRANDED PDF INVOICE GENERATOR (PDF 1.4)
// =========================================================================
function pdfCleanText(str) {
  return String(str ?? '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '|')
    .replace(/[^\x20-\x7E\u00A3\n]/g, '')
    .trim();
}

function pdfEsc(str) {
  return pdfCleanText(str).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)').replace(/\u00A3/g, '\\243');
}

function pdfWrap(str, maxChars = 78) {
  const out = [];
  const paragraphs = pdfCleanText(str).split(/\r?\n/);
  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    let line = '';
    for (const w of words) {
      if (!line) line = w;
      else if (line.length + 1 + w.length <= maxChars) line += ' ' + w;
      else { out.push(line); line = w; }
    }
    if (line) out.push(line);
  }
  return out;
}

function hexToPdfRgb(hex, fallback = [0.85, 0.47, 0.02]) {
  const m = String(hex || '').trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return fallback;
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// Extract raw JPEG bytes + dimensions from a data:image/jpeg dataUrl for native PDF 1.4 /DCTDecode embedding
function extractPdfJpeg(dataUrl) {
  const parsed = parseDataUrl(dataUrl);
  if (!parsed || !/jpe?g/i.test(parsed.mimeType || '')) return null;
  const buf = Buffer.from(parsed.data, 'base64');
  if (buf.length < 10 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 8 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    while (i < buf.length && buf[i] === 0xff) i++;
    if (i >= buf.length) break;
    const marker = buf[i++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (i + 2 > buf.length) break;
    const segLen = buf.readUInt16BE(i);
    if (segLen < 2 || i + segLen > buf.length) break;
    // SOF0 / SOF1 / SOF2 / SOF3 markers hold exact image height & width
    if (marker >= 0xc0 && marker <= 0xc3 && segLen >= 7) {
      const height = buf.readUInt16BE(i + 3);
      const width = buf.readUInt16BE(i + 5);
      const components = buf[i + 7] || 3;
      if (width > 0 && height > 0) {
        return { buf, width, height, colorSpace: components === 1 ? '/DeviceGray' : '/DeviceRGB' };
      }
    }
    i += segLen;
  }
  return null;
}

function assemblePdf14({ pages, W, H, logoJpeg = null, linkAnnots = [] }) {
  const objs = []; // each entry is a Buffer
  const addTextObj = (str) => {
    objs.push(Buffer.from(str, 'latin1'));
    return objs.length;
  };
  const addBinObj = (headerStr, binBuf, footerStr = '\nendstream') => {
    objs.push(Buffer.concat([Buffer.from(headerStr, 'latin1'), binBuf, Buffer.from(footerStr, 'latin1')]));
    return objs.length;
  };

  const catalogId = addTextObj('');
  const pagesId = addTextObj('');
  const f1Id = addTextObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2Id = addTextObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  let im1Id = 0;
  if (logoJpeg) {
    im1Id = addBinObj(
      `<< /Type /XObject /Subtype /Image /Width ${logoJpeg.width} /Height ${logoJpeg.height} /ColorSpace ${logoJpeg.colorSpace} /BitsPerComponent 8 /Filter /DCTDecode /Length ${logoJpeg.buf.length} >>\nstream\n`,
      logoJpeg.buf
    );
  }

  const xobjRes = im1Id ? ` /XObject << /Im1 ${im1Id} 0 R >>` : '';
  const pageIds = [];
  for (let pageIdx = 0; pageIdx < pages.length; pageIdx++) {
    const stream = pages[pageIdx];
    const streamBuf = Buffer.from(stream, 'latin1');
    const contentId = addBinObj(`<< /Length ${streamBuf.length} >>\nstream\n`, streamBuf);
    const pageAnnots = (linkAnnots || []).filter((a) => (a.pageIndex || 0) === pageIdx && a.uri && Array.isArray(a.rect));
    const annotIds = pageAnnots.map((a) => {
      const [x1, y1, x2, y2] = a.rect.map((v) => Number(v).toFixed(1));
      const safeUri = pdfEsc(a.uri);
      return addTextObj(`<< /Type /Annot /Subtype /Link /Rect [${x1} ${y1} ${x2} ${y2}] /Border [0 0 0] /A << /Type /Action /S /URI /URI (${safeUri}) >> >>`);
    });
    const annotsEntry = annotIds.length ? ` /Annots [${annotIds.map((id) => `${id} 0 R`).join(' ')}]` : '';
    const pageId = addTextObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1Id} 0 R /F2 ${f2Id} 0 R >>${xobjRes} >>${annotsEntry} /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objs[catalogId - 1] = Buffer.from(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`, 'latin1');
  objs[pagesId - 1] = Buffer.from(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`, 'latin1');

  const headerBuf = Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1');
  const parts = [headerBuf];
  const offsets = [0];
  let pos = headerBuf.length;

  objs.forEach((bodyBuf, idx) => {
    offsets.push(pos);
    const pre = Buffer.from(`${idx + 1} 0 obj\n`, 'latin1');
    const post = Buffer.from('\nendobj\n', 'latin1');
    parts.push(pre, bodyBuf, post);
    pos += pre.length + bodyBuf.length + post.length;
  });

  const xrefPos = pos;
  const xrefLines = [`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`];
  for (let i = 1; i <= objs.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  xrefLines.push(`trailer\n<< /Size ${objs.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);
  parts.push(Buffer.from(xrefLines.join(''), 'latin1'));
  return Buffer.concat(parts);
}

function buildInvoicePdfBuffer(inv = {}, profile = {}) {
  const W = 595;
  const H = 842;
  const M = 42;
  const CW = W - M * 2;
  const accent = hexToPdfRgb(profile.accentColor || '#d97706');
  const rgb = (c) => c.map((v) => v.toFixed(3)).join(' ');
  const rule = getCountryRule(inv.country || profile.country || getActiveCountry(profile));
  const money = (n) => `${rule.symbol}${Number(n || 0).toFixed(2)}`;
  const logoJpeg = extractPdfJpeg(profile.logoDataUrl || '');

  const pages = [];
  const linkAnnots = [];
  let ops = [];
  let y = H;

  const pushPage = () => {
    if (ops.length) pages.push(ops.join('\n'));
    ops = [];
    y = H - 46;
  };
  const ensureSpace = (needed) => {
    if (y - needed < 56) pushPage();
  };
  const fillRect = (x, yy, w, h, color) => {
    ops.push(`${rgb(color)} rg ${x.toFixed(1)} ${yy.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re f`);
  };
  const strokeRect = (x, yy, w, h, color, lw = 0.8) => {
    ops.push(`${lw} w ${rgb(color)} RG ${x.toFixed(1)} ${yy.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re S`);
  };
  const drawLine = (x1, y1, x2, y2, color, lw = 0.7) => {
    ops.push(`${lw} w ${rgb(color)} RG ${x1.toFixed(1)} ${y1.toFixed(1)} m ${x2.toFixed(1)} ${y2.toFixed(1)} l S`);
  };
  const text = (str, x, yy, size = 10, bold = false, color = [0.07, 0.09, 0.15]) => {
    const clean = pdfEsc(str);
    if (!clean) return;
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${rgb(color)} rg ${x.toFixed(1)} ${yy.toFixed(1)} Td (${clean}) Tj ET`);
  };
  const textRight = (str, rightX, yy, size = 10, bold = false, color = [0.07, 0.09, 0.15]) => {
    const clean = pdfCleanText(str);
    const estW = clean.length * size * (bold ? 0.56 : 0.52);
    text(clean, Math.max(M, rightX - estW), yy, size, bold, color);
  };

  // Header Banner (with embedded business logo when uploaded or AI-generated!)
  const headerH = 84;
  fillRect(0, H - headerH, W, headerH, [0.067, 0.094, 0.153]);
  fillRect(0, H - headerH - 5, W, 5, accent);
  let titleX = M;
  if (logoJpeg) {
    const boxSize = 52;
    const lx = M;
    const ly = H - headerH + 16;
    fillRect(lx - 2, ly - 2, boxSize + 4, boxSize + 4, [1, 1, 1]);
    ops.push(`q ${boxSize} 0 0 ${boxSize} ${lx.toFixed(1)} ${ly.toFixed(1)} cm /Im1 Do Q`);
    titleX = M + boxSize + 14;
  }
  text(profile.businessName || 'Trade Services', titleX, H - 36, 17.5, true, [1, 1, 1]);
  const bizMeta = [profile.tradeType, profile.license, profile.phone, profile.email].filter(Boolean).join('  |  ');
  if (bizMeta) text(bizMeta.slice(0, logoJpeg ? 58 : 72), titleX, H - 56, 8.6, false, [0.8, 0.84, 0.88]);

  textRight(rule.invoiceDocTitle, W - M, H - 28, 9.5, true, [0.98, 0.75, 0.14]);
  textRight(inv.invoiceNumber || 'INV-001', W - M, H - 48, 16, true, [1, 1, 1]);
  textRight(`Due: ${inv.dueDate || ''}`, W - M, H - 64, 9, false, [0.8, 0.84, 0.88]);

  y = H - headerH - 32;

  // Job Title
  const titleLines = pdfWrap(inv.jobTitle || 'Trade Services Invoice', 58);
  titleLines.forEach((ln) => {
    text(ln, M, y, 14, true, [0.06, 0.09, 0.16]);
    y -= 18;
  });
  y -= 6;

  // Metadata Box
  const metaH = 66;
  fillRect(M, y - metaH, CW, metaH, [0.97, 0.98, 0.99]);
  strokeRect(M, y - metaH, CW, metaH, [0.88, 0.91, 0.94]);
  const midX = M + CW * 0.54;
  text('BILL TO', M + 12, y - 16, 7.5, true, [0.39, 0.45, 0.55]);
  text(inv.clientName || 'Client', M + 12, y - 30, 10.5, true);
  if (inv.clientEmail) text(inv.clientEmail, M + 12, y - 44, 9, false, [0.28, 0.33, 0.41]);
  if (inv.propertyAddress) text(`Site: ${inv.propertyAddress}`.slice(0, 48), M + 12, y - 57, 8.8, false, [0.28, 0.33, 0.41]);

  text('ISSUE DATE', midX, y - 16, 7.5, true, [0.39, 0.45, 0.55]);
  text(inv.issueDate || '', midX, y - 30, 10, true);
  text('DUE DATE', midX + 108, y - 16, 7.5, true, [0.39, 0.45, 0.55]);
  text(inv.dueDate || '', midX + 108, y - 30, 10, true);
  text('REFERENCE', midX, y - 46, 7.5, true, [0.39, 0.45, 0.55]);
  text(inv.invoiceNumber || '', midX, y - 58, 9.5, true);
  y -= metaH + 16;

  // Work Completed Summary
  if (inv.workDescription && pdfCleanText(inv.workDescription)) {
    const descLines = pdfWrap(inv.workDescription, 84);
    const boxH = 26 + descLines.length * 13.5;
    ensureSpace(boxH + 12);
    fillRect(M, y - boxH, CW, boxH, [0.97, 0.98, 0.99]);
    fillRect(M, y - boxH, 3.5, boxH, accent);
    text('WORK COMPLETED', M + 12, y - 15, 8, true, [0.39, 0.45, 0.55]);
    let dy = y - 30;
    descLines.forEach((ln) => {
      text(ln, M + 12, dy, 9.5, false, [0.12, 0.16, 0.23]);
      dy -= 13.5;
    });
    y -= boxH + 16;
  }

  // Line Items Table Header
  const drawTableHeader = () => {
    fillRect(M, y - 22, CW, 22, [0.94, 0.96, 0.98]);
    strokeRect(M, y - 22, CW, 22, [0.85, 0.88, 0.92]);
    text('DESCRIPTION', M + 10, y - 14.5, 8.2, true, [0.28, 0.33, 0.41]);
    textRight('QTY', M + CW - 168, y - 14.5, 8.2, true, [0.28, 0.33, 0.41]);
    textRight('UNIT PRICE', M + CW - 92, y - 14.5, 8.2, true, [0.28, 0.33, 0.41]);
    textRight('LINE TOTAL', M + CW - 10, y - 14.5, 8.2, true, [0.28, 0.33, 0.41]);
    y -= 22;
  };
  ensureSpace(60);
  drawTableHeader();

  const items = Array.isArray(inv.lineItems) ? inv.lineItems : [];
  items.forEach((li) => {
    const wrapped = pdfWrap(li.description || 'Trade Item', 52);
    const rowH = Math.max(24, wrapped.length * 13 + 11);
    if (y - rowH < 70) {
      pushPage();
      drawTableHeader();
    }
    strokeRect(M, y - rowH, CW, rowH, [0.89, 0.91, 0.94], 0.6);
    let ly = y - 15;
    wrapped.forEach((ln) => {
      text(ln, M + 10, ly, 9.5, false, [0.08, 0.11, 0.17]);
      ly -= 13;
    });
    const qty = Number(li.qty || 0);
    const unit = Number(li.unitPrice || 0);
    textRight(String(qty), M + CW - 168, y - 15, 9.5, false);
    textRight(money(unit), M + CW - 92, y - 15, 9.5, false);
    textRight(money(qty * unit), M + CW - 10, y - 15, 9.5, true);
    y -= rowH;
  });

  y -= 14;

  // Totals Box
  const subtotal = items.reduce((s, li) => s + (Number(li.qty) || 0) * (Number(li.unitPrice) || 0), 0);
  const taxRate = Math.max(0, Number(inv.taxRate ?? 10) || 0);
  const taxAmt = Number(((subtotal * taxRate) / 100).toFixed(2));
  const total = Number((subtotal + taxAmt).toFixed(2));

  ensureSpace(95);
  const totW = 225;
  const totX = M + CW - totW;
  const totH = 74;
  fillRect(totX, y - totH, totW, totH, [0.97, 0.98, 0.99]);
  strokeRect(totX, y - totH, totW, totH, [0.85, 0.88, 0.92]);
  text('Subtotal', totX + 12, y - 19, 9.5, false, [0.28, 0.33, 0.41]);
  textRight(money(subtotal), totX + totW - 12, y - 19, 9.5, true);
  text(`${rule.taxName} (${taxRate}%)`, totX + 12, y - 36, 9.5, false, [0.28, 0.33, 0.41]);
  textRight(money(taxAmt), totX + totW - 12, y - 36, 9.5, true);
  drawLine(totX + 10, y - 46, totX + totW - 10, y - 46, [0.79, 0.84, 0.88], 1);
  text('TOTAL DUE', totX + 12, y - 64, 11.5, true, [0.06, 0.09, 0.16]);
  textRight(money(total), totX + totW - 12, y - 64, 12.5, true, [0.06, 0.09, 0.16]);
  y -= totH + 18;

  // Clickable Quick Pay Button directly on Invoice PDF (when Pay Now link exists)
  const payUrlClean = inv.payUrl ? String(inv.payUrl).trim() : '';
  if (payUrlClean) {
    ensureSpace(64);
    const btnH = 34;
    const btnY = y - btnH;
    fillRect(M, btnY, CW, btnH, [0.086, 0.639, 0.290]);
    const btnLabel = `PAY NOW ONLINE  -  Card / Apple Pay / Google Pay (${money(total)})`;
    text(btnLabel, M + 18, btnY + 13, 10.5, true, [1, 1, 1]);
    linkAnnots.push({ pageIndex: pages.length, rect: [M, btnY, M + CW, y], uri: payUrlClean });
    const subUrlLine = `Or open: ${payUrlClean}`;
    text(subUrlLine, M, btnY - 12, 7.8, false, [0.08, 0.42, 0.21]);
    linkAnnots.push({ pageIndex: pages.length, rect: [M, btnY - 16, M + CW, btnY - 2], uri: payUrlClean });
    y -= btnH + 24;
  }

  // Payment Details Box (strictly matching tradie's country & selected payment option)
  const pay = inv.payment || {};
  const pm = pay.method || (rule.code === 'US' ? 'payid' : 'both');
  const payLines = [];
  if (inv.payUrl) {
    payLines.push(`Pay Online (Card / Apple Pay): ${String(inv.payUrl).trim()}`);
  }
  if (rule.code === 'US') {
    if (pm === 'cash') {
      payLines.push(`Payment Method: ${rule.cashLabel}`);
    } else if (pay.payId) {
      payLines.push(`${rule.instantPayLabel}: ${pay.payId}`);
    }
  } else if (pm === 'cash') {
    payLines.push(`Payment Method: ${rule.cashLabel}`);
  } else {
    if (pm === 'bank' || pm === 'both') {
      if (pay.accountName) payLines.push(`Account Name: ${pay.accountName}`);
      const bsbAcc = [pay.bsb ? `${rule.bankCodeLabel}: ${pay.bsb}` : '', pay.accountNumber ? `${rule.bankAccLabel}: ${pay.accountNumber}` : ''].filter(Boolean).join('     ');
      if (bsbAcc) payLines.push(bsbAcc);
    }
    if ((pm === 'payid' || pm === 'both') && pay.payId) {
      payLines.push(`${rule.instantPayLabel}: ${pay.payId}`);
    }
  }
  if (!payLines.length && inv.paymentDetails) {
    payLines.push(...pdfWrap(inv.paymentDetails, 80));
  }
  if (payLines.length) {
    payLines.push(`Payment Reference: ${inv.invoiceNumber || ''}`);
    const pBoxH = 26 + payLines.length * 14;
    ensureSpace(pBoxH + 16);
    fillRect(M, y - pBoxH, CW, pBoxH, [1, 0.984, 0.92]);
    strokeRect(M, y - pBoxH, CW, pBoxH, [0.96, 0.62, 0.04], 1.1);
    text('HOW TO PAY', M + 12, y - 16, 8.2, true, [0.57, 0.25, 0.05]);
    let py = y - 32;
    payLines.forEach((ln, idx) => {
      text(ln, M + 12, py, 9.5, idx === payLines.length - 1, [0.15, 0.11, 0.04]);
      py -= 14;
    });
    y -= pBoxH + 14;
  }

  // Notes
  if (inv.notes && pdfCleanText(inv.notes)) {
    const nLines = pdfWrap(inv.notes, 88);
    ensureSpace(nLines.length * 13 + 12);
    nLines.forEach((ln) => {
      text(ln, M, y, 8.8, false, [0.39, 0.45, 0.55]);
      y -= 13;
    });
  }

  // Powered by SnapTrades footer (always shown)
  text('Powered by SnapTrades (snaptrades.io) - Quotes, job photos & invoices in 15 seconds', M, 28, 7.8, false, [0.55, 0.6, 0.68]);

  if (ops.length) pages.push(ops.join('\n'));
  return assemblePdf14({ pages, W, H, logoJpeg, linkAnnots });
}

// Pure Zero-Dependency Branded A4 PDF Generator for Cleaned Paperwork Documents
function buildCleanDocPdfBuffer(doc = {}, profile = {}) {
  const W = 595;
  const H = 842;
  const M = 42;
  const CW = W - M * 2;
  const accent = hexToPdfRgb(profile.accentColor || '#d97706');
  const rgb = (c) => c.map((v) => v.toFixed(3)).join(' ');
  const logoJpeg = extractPdfJpeg(profile.logoDataUrl || '');

  const pages = [];
  let ops = [];
  let y = H;

  const pushPage = () => {
    if (ops.length) pages.push(ops.join('\n'));
    ops = [];
    y = H - 46;
  };
  const ensureSpace = (needed) => {
    if (y - needed < 56) pushPage();
  };
  const fillRect = (x, yy, w, h, color) => {
    ops.push(`${rgb(color)} rg ${x.toFixed(1)} ${yy.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re f`);
  };
  const strokeRect = (x, yy, w, h, color, lw = 0.8) => {
    ops.push(`${lw} w ${rgb(color)} RG ${x.toFixed(1)} ${yy.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re S`);
  };
  const text = (str, x, yy, size = 10, bold = false, color = [0.07, 0.09, 0.15]) => {
    const clean = pdfEsc(str);
    if (!clean) return;
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${rgb(color)} rg ${x.toFixed(1)} ${yy.toFixed(1)} Td (${clean}) Tj ET`);
  };
  const textRight = (str, rightX, yy, size = 10, bold = false, color = [0.07, 0.09, 0.15]) => {
    const clean = pdfCleanText(str);
    const estW = clean.length * size * (bold ? 0.56 : 0.52);
    text(clean, Math.max(M, rightX - estW), yy, size, bold, color);
  };

  // Header Banner (with embedded business logo!)
  const headerH = 82;
  fillRect(0, H - headerH, W, headerH, [0.067, 0.094, 0.153]);
  fillRect(0, H - headerH - 5, W, 5, accent);
  let titleX = M;
  if (logoJpeg) {
    const boxSize = 48;
    const lx = M;
    const ly = H - headerH + 17;
    fillRect(lx - 2, ly - 2, boxSize + 4, boxSize + 4, [1, 1, 1]);
    ops.push(`q ${boxSize} 0 0 ${boxSize} ${lx.toFixed(1)} ${ly.toFixed(1)} cm /Im1 Do Q`);
    titleX = M + boxSize + 14;
  }
  text(profile.businessName || 'Trade Documentation', titleX, H - 34, 17, true, [1, 1, 1]);
  const bizMeta = [profile.tradeType, profile.license, profile.phone, profile.email].filter(Boolean).join('  |  ');
  if (bizMeta) text(bizMeta.slice(0, logoJpeg ? 58 : 72), titleX, H - 54, 8.6, false, [0.8, 0.84, 0.88]);
  textRight(String(doc.documentType || 'CLEANED DOCUMENT').toUpperCase(), W - M, H - 30, 9, true, [0.98, 0.75, 0.14]);
  textRight(doc.date || new Date().toISOString().slice(0, 10), W - M, H - 48, 9.5, false, [0.85, 0.88, 0.92]);

  y = H - headerH - 30;

  // Document Title
  pdfWrap(doc.title || 'Cleaned Trade Document', 56).forEach((ln) => {
    text(ln, M, y, 15, true, [0.06, 0.09, 0.16]);
    y -= 19;
  });
  y -= 4;

  // Summary Box
  if (doc.cleanSummary && pdfCleanText(doc.cleanSummary)) {
    const sLines = pdfWrap(doc.cleanSummary, 84);
    const boxH = 22 + sLines.length * 13.5;
    ensureSpace(boxH + 10);
    fillRect(M, y - boxH, CW, boxH, [0.97, 0.98, 0.99]);
    fillRect(M, y - boxH, 3.5, boxH, accent);
    let sy = y - 16;
    sLines.forEach((ln) => {
      text(ln, M + 12, sy, 9.5, false, [0.12, 0.16, 0.23]);
      sy -= 13.5;
    });
    y -= boxH + 14;
  }

  // Key Details Grid (2 columns)
  const fields = Array.isArray(doc.keyFields) ? doc.keyFields.filter((f) => f?.label && f?.value) : [];
  if (fields.length) {
    const rows = Math.ceil(fields.length / 2);
    const gridH = rows * 32 + 12;
    ensureSpace(gridH + 12);
    fillRect(M, y - gridH, CW, gridH, [0.97, 0.98, 0.99]);
    strokeRect(M, y - gridH, CW, gridH, [0.88, 0.91, 0.94]);
    const colW = CW / 2;
    fields.forEach((f, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const fx = M + 12 + col * colW;
      const fy = y - 16 - row * 32;
      text(String(f.label).toUpperCase().slice(0, 32), fx, fy, 7.5, true, [0.39, 0.45, 0.55]);
      text(String(f.value).slice(0, 44), fx, fy - 13, 9.5, true, [0.07, 0.09, 0.15]);
    });
    y -= gridH + 16;
  }

  // Clean Sections
  const sections = Array.isArray(doc.sections) ? doc.sections : [];
  sections.forEach((sec) => {
    const heading = pdfCleanText(sec.heading || '');
    const bullets = Array.isArray(sec.bullets) ? sec.bullets.filter(Boolean) : [];
    const bodyText = pdfCleanText(sec.body || '');
    if (!heading && !bullets.length && !bodyText) return;
    ensureSpace(44);
    if (heading) {
      text(heading.toUpperCase(), M, y, 9.5, true, [0.28, 0.33, 0.41]);
      y -= 5;
      fillRect(M, y, CW, 1, [0.88, 0.91, 0.94]);
      y -= 14;
    }
    if (bodyText) {
      pdfWrap(bodyText, 86).forEach((ln) => {
        ensureSpace(16);
        text(ln, M, y, 9.5, false, [0.12, 0.16, 0.23]);
        y -= 13.5;
      });
      y -= 4;
    }
    bullets.forEach((b) => {
      const bLines = pdfWrap(b, 82);
      bLines.forEach((ln, bi) => {
        ensureSpace(16);
        text(bi === 0 ? `- ${ln}` : `  ${ln}`, M + 6, y, 9.5, false, [0.12, 0.16, 0.23]);
        y -= 13.5;
      });
    });
    y -= 10;
  });

  // Table / Line Items
  const items = Array.isArray(doc.lineItems) ? doc.lineItems.filter((li) => li?.item) : [];
  if (items.length) {
    ensureSpace(58);
    text('ITEMS, QUANTITIES & AMOUNTS', M, y, 9.5, true, [0.28, 0.33, 0.41]);
    y -= 14;
    fillRect(M, y - 20, CW, 20, [0.94, 0.96, 0.98]);
    strokeRect(M, y - 20, CW, 20, [0.85, 0.88, 0.92]);
    text('ITEM / DESCRIPTION', M + 10, y - 13.5, 8, true, [0.28, 0.33, 0.41]);
    textRight('QTY', M + CW - 145, y - 13.5, 8, true, [0.28, 0.33, 0.41]);
    textRight('PRICE / NOTE', M + CW - 10, y - 13.5, 8, true, [0.28, 0.33, 0.41]);
    y -= 20;
    items.forEach((li) => {
      const wrapped = pdfWrap(li.item, 56);
      const rowH = Math.max(22, wrapped.length * 12.5 + 10);
      ensureSpace(rowH + 10);
      strokeRect(M, y - rowH, CW, rowH, [0.89, 0.91, 0.94], 0.6);
      let ly = y - 14;
      wrapped.forEach((ln) => {
        text(ln, M + 10, ly, 9.2, false, [0.08, 0.11, 0.17]);
        ly -= 12.5;
      });
      textRight(String(li.qty || '1'), M + CW - 145, y - 14, 9.2, false);
      textRight(String(li.amount || li.notes || '-').slice(0, 22), M + CW - 10, y - 14, 9.2, true);
      y -= rowH;
    });
    if (doc.totalAmount && pdfCleanText(doc.totalAmount)) {
      y -= 16;
      textRight(`Total: ${doc.totalAmount}`, M + CW - 4, y, 11.5, true, [0.06, 0.09, 0.16]);
    }
    y -= 16;
  }

  // Action Items
  const actions = Array.isArray(doc.actionItems) ? doc.actionItems.filter(Boolean) : [];
  if (actions.length) {
    ensureSpace(40 + actions.length * 14);
    text('NEXT STEPS / ACTION ITEMS', M, y, 9.5, true, [0.57, 0.25, 0.05]);
    y -= 15;
    actions.forEach((a) => {
      pdfWrap(a, 82).forEach((ln, bi) => {
        ensureSpace(15);
        text(bi === 0 ? `[ ] ${ln}` : `    ${ln}`, M + 6, y, 9.3, false, [0.15, 0.11, 0.04]);
        y -= 13.5;
      });
    });
  }

  const docRule = getCountryRule(profile.country || getActiveCountry(profile));
  text(`Cleaned & formatted with SnapTrades (snaptrades.io) - ${docRule.officeTagline}`, M, 28, 7.8, false, [0.55, 0.6, 0.68]);

  if (ops.length) pages.push(ops.join('\n'));
  return assemblePdf14({ pages, W, H, logoJpeg });
}

function formatMoney(n) {
  return `$${Number(n || 0).toFixed(2)}`;
}

function extractJsonObject(rawText) {
  const cleaned = String(rawText || '')
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error('AI returned non-JSON output. Try again or switch to a stronger vision model.');
  }
}

function resolveAiConfig(reqBody = {}) {
  const provider = (reqBody.provider || process.env.AI_PROVIDER || (process.env.OPENAI_API_KEY ? 'openai' : process.env.ANTHROPIC_API_KEY ? 'anthropic' : 'gemini')).toLowerCase();
  const model = (reqBody.model || DEFAULT_MODELS[provider] || DEFAULT_MODELS.gemini).trim();
  const ollamaUrl = (reqBody.ollamaUrl || process.env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');

  let apiKey = (reqBody.apiKey || '').trim();
  if (!apiKey) {
    if (provider === 'gemini') apiKey = (process.env.GEMINI_API_KEY || '').trim();
    else if (provider === 'openai') apiKey = (process.env.OPENAI_API_KEY || '').trim();
    else if (provider === 'anthropic') apiKey = (process.env.ANTHROPIC_API_KEY || '').trim();
  }

  if (provider !== 'ollama' && !apiKey) {
    throw new Error(
      `Live AI is not configured yet. Add your ${provider.toUpperCase()} API key in "Rates, Profile & AI" (or in .env), or select Local Ollama.`
    );
  }

  return { provider, model, apiKey, ollamaUrl };
}

const NANO_BANANA_MODEL = process.env.GEMINI_IMAGE_MODEL || 'gemini-nano-banana-3';

async function callNanoBanana3({ apiKey, promptText, images = [] }) {
  const parts = [{ text: promptText }];
  for (const img of images) {
    const parsed = parseDataUrl(img.dataUrl || img);
    if (!parsed) continue;
    parts.push({ inline_data: { mime_type: parsed.mimeType, data: parsed.data } });
  }
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(NANO_BANANA_MODEL)}:generateContent`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: { responseModalities: ['IMAGE', 'TEXT'] },
    }),
  });
  if (!res.ok) {
    console.error(`[SnapTrades AI Image ${res.status}]`, (await res.text()).slice(0, 300));
    throw new Error(`SnapTrades Design Studio is temporarily busy (${res.status}). Please try again in a moment.`);
  }
  const data = await res.json();
  const resParts = data?.candidates?.[0]?.content?.parts || [];
  const imgPart = resParts.find((p) => p.inlineData?.data || p.inline_data?.data);
  if (!imgPart) {
    const fallbackText = resParts.map((p) => p.text).filter(Boolean).join(' ').slice(0, 200);
    throw new Error(fallbackText || 'SnapTrades Design Studio did not return an image. Please try adjusting your description.');
  }
  const inline = imgPart.inlineData || imgPart.inline_data;
  const mimeType = inline.mimeType || inline.mime_type || 'image/jpeg';
  return {
    mimeType,
    dataUrl: `data:${mimeType};base64,${inline.data}`,
  };
}

// Unified Live Multimodal LLM Caller (Gemini, OpenAI, Anthropic, Ollama)
async function callVisionJson({ provider, model, apiKey, ollamaUrl, promptText, images = [] }) {
  if (provider === 'gemini') {
    const parts = [{ text: promptText }];
    for (const img of images) {
      const parsed = parseDataUrl(img.dataUrl);
      if (!parsed) continue;
      if (img.contextLabel) parts.push({ text: img.contextLabel });
      parts.push({ inline_data: { mime_type: parsed.mimeType, data: parsed.data } });
    }
    const resolvedModel = model === 'auto-pro-router' ? 'gemini-4-neon' : model;
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(resolvedModel)}:generateContent`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: 0.15,
          responseMimeType: 'application/json',
        },
      }),
    });
    if (!res.ok) {
      console.error(`[SnapTrades AI ${res.status}]`, (await res.text()).slice(0, 320));
      throw new Error(`SnapTrades AI is temporarily unavailable (${res.status}). Please try again in a moment.`);
    }
    const data = await res.json();
    const resParts = data?.candidates?.[0]?.content?.parts || [];
    const text = resParts.filter((p) => p.text && !p.thought).map((p) => p.text).join('').trim() || resParts[0]?.text;
    if (!text) throw new Error('SnapTrades AI returned an empty response. Please try again.');
    return extractJsonObject(text);
  }

  if (provider === 'openai') {
    const content = [{ type: 'text', text: promptText }];
    for (const img of images) {
      if (!img.dataUrl) continue;
      if (img.contextLabel) content.push({ type: 'text', text: img.contextLabel });
      content.push({ type: 'image_url', image_url: { url: img.dataUrl, detail: 'high' } });
    }
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.15,
        response_format: { type: 'json_object' },
        messages: [{ role: 'user', content }],
      }),
    });
    if (!res.ok) {
      console.error(`[SnapTrades AI ${res.status}]`, (await res.text()).slice(0, 320));
      throw new Error(`SnapTrades AI is temporarily unavailable (${res.status}). Please try again in a moment.`);
    }
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    if (!text) throw new Error('SnapTrades AI returned an empty response. Please try again.');
    return extractJsonObject(text);
  }

  if (provider === 'anthropic') {
    const content = [{ type: 'text', text: promptText }];
    for (const img of images) {
      const parsed = parseDataUrl(img.dataUrl);
      if (!parsed) continue;
      if (img.contextLabel) content.push({ type: 'text', text: img.contextLabel });
      content.push({
        type: 'image',
        source: { type: 'base64', media_type: parsed.mimeType, data: parsed.data },
      });
    }
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 4096,
        temperature: 0.15,
        messages: [{ role: 'user', content }],
      }),
    });
    if (!res.ok) {
      console.error(`[SnapTrades AI ${res.status}]`, (await res.text()).slice(0, 320));
      throw new Error(`SnapTrades AI is temporarily unavailable (${res.status}). Please try again in a moment.`);
    }
    const data = await res.json();
    const text = data?.content?.find((c) => c.type === 'text')?.text;
    if (!text) throw new Error('SnapTrades AI returned an empty response. Please try again.');
    return extractJsonObject(text);
  }

  if (provider === 'ollama') {
    const base64Images = [];
    for (const img of images) {
      const parsed = parseDataUrl(img.dataUrl);
      if (parsed) base64Images.push(parsed.data);
    }
    const res = await fetch(`${ollamaUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        format: 'json',
        messages: [
          {
            role: 'user',
            content: promptText,
            ...(base64Images.length ? { images: base64Images } : {}),
          },
        ],
      }),
    });
    if (!res.ok) throw new Error(`Ollama error (${res.status}): ${(await res.text()).slice(0, 320)}`);
    const data = await res.json();
    const text = data?.message?.content;
    if (!text) throw new Error('Ollama returned an empty response.');
    return extractJsonObject(text);
  }

  throw new Error(`Unsupported AI provider: ${provider}`);
}

function enrichFinancialAudit(report, profile = {}) {
  const markupPct = Number(profile.materialMarkupPct ?? 35);
  const hourlyRate = Number(profile.hourlyRate ?? 125);
  const calloutFee = Number(profile.calloutFee ?? 95);

  const materials = (report.materialsUsed || []).map((m) => {
    const costNum = parseMoney(m.unitCost ?? m.cost);
    const totalCost = m.totalCostNum != null ? Number(m.totalCostNum) : costNum;
    const sellPrice = m.sellPriceNum != null
      ? Number(m.sellPriceNum)
      : Number((totalCost * (1 + markupPct / 100)).toFixed(2));
    return {
      item: m.item || 'Trade material',
      qty: String(m.qty || '1'),
      source: m.source || 'Job notes / Van stock',
      cost: totalCost > 0 ? formatMoney(totalCost) : (m.cost || '$0.00'),
      costNum: totalCost,
      sellPrice: sellPrice > 0 ? formatMoney(sellPrice) : formatMoney(totalCost),
      sellPriceNum: sellPrice,
      unbilledRisk: Boolean(m.unbilledRisk),
      flagReason: m.flagReason || '',
    };
  });

  const materialsCostTotal = Number(materials.reduce((s, m) => s + (m.costNum || 0), 0).toFixed(2));
  const materialsSellTotal = Number(materials.reduce((s, m) => s + (m.sellPriceNum || 0), 0).toFixed(2));
  const laborHours = Number(report.profitAudit?.laborHours ?? 1.5);
  const laborTotal = Number((laborHours * hourlyRate).toFixed(2));
  const subtotalExGst = Number((calloutFee + laborTotal + materialsSellTotal).toFixed(2));
  const grossProfit = Number((subtotalExGst - materialsCostTotal).toFixed(2));
  const grossMarginPct = subtotalExGst > 0 ? Math.round((grossProfit / subtotalExGst) * 100) : 0;

  const capLimit = parseMoney(report.profitAudit?.approvedCap ?? 0);
  const capStatus = capLimit > 0
    ? subtotalExGst <= capLimit
      ? `Within Pre-Approved Cap (${formatMoney(subtotalExGst)} / ${formatMoney(capLimit)})`
      : `Exceeds Cap by ${formatMoney(subtotalExGst - capLimit)} — Request Variation Before Invoicing`
    : 'No Spending Cap Specified';

  const unbilledAlerts = (report.profitAudit?.unbilledAlerts || []).length
    ? report.profitAudit.unbilledAlerts
    : materials
      .filter((m) => m.unbilledRisk)
      .map((m) => `Unbilled part risk: ${m.item} (${m.cost}) — ${m.flagReason || 'Verify included on final invoice.'}`);

  const csvRows = [
    ['ItemCode', 'Description', 'Quantity', 'UnitAmount', 'AccountCode'],
    ['CALLOUT', 'Service Callout & Diagnostic Attendance', '1', calloutFee.toFixed(2), '200'],
    ['LABOUR', `Qualified Trade Labour (${laborHours} hrs @ ${formatMoney(hourlyRate)}/hr)`, String(laborHours), hourlyRate.toFixed(2), '200'],
    ...materials.map((m, idx) => [
      `MAT-${idx + 1}`,
      `${m.item} (${m.source})`,
      '1',
      (m.sellPriceNum || m.costNum || 0).toFixed(2),
      '200',
    ]),
  ];
  const billingCsv = csvRows
    .map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
    .join('\n');

  report.materialsUsed = materials;
  report.profitAudit = {
    markupPct,
    hourlyRate,
    calloutFee,
    laborHours,
    materialsCostTotal,
    materialsSellTotal,
    laborTotal,
    subtotalExGst,
    grossProfit,
    grossMarginPct,
    approvedCap: capLimit,
    capStatus,
    withinCap: capLimit === 0 || subtotalExGst <= capLimit,
    unbilledAlerts,
    recoveredDollars: Number(
      materials
        .filter((m) => m.unbilledRisk)
        .reduce((s, m) => s + (m.sellPriceNum || 0), 0)
        .toFixed(2)
    ),
    billingCsv,
  };

  return report;
}

// REAL 2-STAGE LIVE MULTI-AGENT PIPELINE WITH SMART MULTI-MODEL ROUTING
// Stage 1 (Multimodal Vision): gemini-3.5-flash (or selected model) — Paperwork OCR + Spatial Fault Callouts + Uncertainty Audit
// Stage 2 (Deep Reasoning): gemini-3.1-pro-preview (in auto-pro-router mode, with 3.5-flash fallback) — Profit/Parts Auditor + Audience Comms + Upsell
async function runLiveMultiAgentPipeline({ aiConfig, mode, audience, paperworkImages, sitePhotos, voiceNote, profile, isBatch = false }) {
  const isAutoGemini = aiConfig.provider === 'gemini' && aiConfig.model === 'auto-pro-router';
  const stage1Model = isAutoGemini ? 'gemini-3.8-flash' : aiConfig.model;
  const stage2Model = isAutoGemini ? (isBatch ? 'gemini-3.8-flash' : 'gemini-4-neon') : aiConfig.model;

  const today = new Date().toISOString().slice(0, 10);
  const biz = (profile?.businessName || '').trim() || 'Trade Business';
  const tech = (profile?.techName || '').trim() || 'Technician';
  const trade = (profile?.tradeType || '').trim() || 'General Maintenance';
  const reviewUrl = (profile?.googleReviewUrl || '').trim();
  const markupPct = Number(profile?.materialMarkupPct ?? 35);
  const hourlyRate = Number(profile?.hourlyRate ?? 125);
  const calloutFee = Number(profile?.calloutFee ?? 95);

  const images = [];
  (paperworkImages || []).forEach((img, i) => {
    images.push({
      dataUrl: img.dataUrl,
      contextLabel: `PAPERWORK IMAGE #${i + 1} (${img.name || 'paperwork.jpg'}): Read ALL printed & handwritten text, numbers, addresses, emails, work order/PO refs, spending caps, and supplier receipt line items.`,
    });
  });
  (sitePhotos || []).forEach((img, i) => {
    images.push({
      dataUrl: img.dataUrl,
      contextLabel: `SITE PHOTO #${i + 1} (index=${i}, user_tag=${img.tag || 'Auto'}, name=${img.name || `photo-${i + 1}.jpg`}): Identify if Before/Issue Found/During/After, describe visible condition accurately, and locate focal/fault coordinates [x, y] from 0.0 to 1.0.`,
    });
  });

  // STAGE 1: Real Vision OCR + Visual Site Evidence Extraction
  const stage1Prompt = `You are Stage 1 of SiteSnap's Multi-Agent Trade AI: [Agent 1: Paperwork OCR Specialist] + [Agent 3: Visual Site Evidence Analyst].
Trade: ${trade}. Workflow Mode: ${mode}. Today's date: ${today}.
${buildStrictTradeRule(trade)}
Technician Note: ${voiceNote ? `"${voiceNote}"` : '(None provided — extract everything from the images)'}
Paperwork images attached: ${(paperworkImages || []).length}. Site photos attached: ${(sitePhotos || []).length}.

Extract ONLY factual information actually present in the images and technician note. Never invent fake addresses, fake work order numbers, or fake receipt prices. If any handwriting or receipt number is blurry/ambiguous, add a short warning to "ocrConfidenceWarnings" so the user can double-check it instead of guessing.

Return ONLY valid JSON:
{
  "ocrAgentFinding": "1-sentence summary of what Agent 1 actually read from the paperwork/notes",
  "visualAgentFinding": "1-sentence summary of what Agent 3 actually observed in the site photos",
  "ocrConfidenceWarnings": ["Any blurry/uncertain text or numbers to verify, or empty array []"],
  "documentTypes": ["e.g. Work Order", "Supplier Receipt", "Handwritten Note"],
  "workOrderRef": "Exact WO/PO/Job ref read, or '' if none",
  "propertyAddress": "Exact address read, or ''",
  "suburbOnly": "Suburb and state/city only (NO street number), or ''",
  "clientName": "Client, agency, or PM name read, or ''",
  "clientEmail": "Exact email read, or ''",
  "clientPhone": "Exact phone read, or ''",
  "tenantOrOccupant": "Tenant/onsite contact read, or ''",
  "approvedCap": 0,
  "estimatedLaborHours": 1.5,
  "rawPaperworkSummary": "Comprehensive summary of all handwritten & printed text read from the paperwork.",
  "keyFields": [{ "label": "Field name", "value": "Extracted value" }],
  "extractedMaterials": [
    { "item": "Exact part/material name", "qty": "1", "source": "Docket/Receipt # or Note", "cost": "$0.00" }
  ],
  "observedIssue": "Factual description of the fault/issue observed in photos & notes",
  "observedWorkDone": ["Factual action 1", "Factual action 2"],
  "observedSecondaryWear": "Any secondary wear, aging component, or potential preventive work mentioned or visible, or ''",
  "photoLabels": [
    {
      "index": 0,
      "tag": "Before",
      "caption": "Factual client-ready caption for site photo #1",
      "autoCallout": { "x": 0.5, "y": 0.5, "label": "SHORT UPPERCASE LABEL" }
    }
  ]
}`;

  const stage1 = await callVisionJson({
    ...aiConfig,
    model: stage1Model,
    promptText: stage1Prompt,
    images,
  });

  // STAGE 2: Real Profit/Unbilled-Parts Auditor + Audience Comms, Upsell & Social Strategist
  const audienceGuide = {
    property_manager:
      'Property Manager / Strata Manager: crisp, factual, zero fluff. Clarify wear-and-tear vs misuse objectively if evident, confirm cap compliance, confirm cleanup/testing, and make it 1-click ready to approve for invoicing with ZERO email back-and-forth.',
    homeowner:
      'Homeowner: warm, friendly, plain English, zero confusing trade jargon. Reassure them what was fixed and tested.',
    commercial:
      'Commercial Builder / Site Supervisor: concise, scope/PO-aligned, formal handover & defect-clearance focus.',
  }[audience] || 'Property Manager / Client: clear, professional, zero back-and-forth.';

  const stage2Prompt = `You are Stage 2 of SiteSnap's Multi-Agent Trade AI: [Agent 2: Profit & Unbilled-Parts Auditor] + [Agent 4: Audience Comms, Upsell & Local Marketing Strategist].

BUSINESS PROFILE:
- Business: ${biz} | Technician: ${tech} | Trade: ${trade}
- Rates: Callout $${calloutFee}, Labour $${hourlyRate}/hr, Material Markup ${markupPct}%
- Google Review URL: ${reviewUrl || '(Not configured — do NOT invent a fake link; write a polite review request without a placeholder URL)'}
- Target Audience & Tone: ${audienceGuide}

VERIFIED STAGE-1 OCR & VISUAL FINDINGS:
${JSON.stringify(stage1, null, 2)}

ORIGINAL TECHNICIAN NOTE:
${voiceNote ? `"${voiceNote}"` : '(None)'}

YOUR TASKS:
1. [Agent 2 — Profit & Unbilled-Parts Auditor]:
   - Include all extractedMaterials from Stage 1 accurately.
   - Check if common small job-specific consumables/disposal items (e.g. PTFE/sealant, fixings, fasteners, cable clips, waste removal) were clearly used for this trade task yet missing from the supplier receipt—if genuinely applicable, add at most 1 realistic consumable line marked "unbilledRisk": true with a brief "flagReason" and realistic modest cost, and add a clear alert in "unbilledAlerts".
   - Do NOT fabricate wild costs or legal compliance certificates.
2. [Agent 4 — Comms, Upsell & Local Marketing Strategist]:
   - Produce a polished, zero-back-and-forth Job Completion Report & Client Email tailored strictly to the Target Audience above.
   - If Stage 1 found secondary wear or a logical preventive follow-up ("observedSecondaryWear"), populate "upsellOpportunity" with "detected": true, a realistic ballpark price, and a 1-line quick-approve reply. Otherwise set "detected": false.
   - Write a natural, short Google Review SMS${reviewUrl ? ` including ${reviewUrl}` : ' (no fake URL — omit link since Google Review URL is not set yet)'}.
   - Write an anonymized local marketing post ("socialPost") using ONLY "suburbOnly" (NEVER include a street number or client full name for privacy!).
   - Write a concise 4-bullet "careAndOperationGuide" tailored specifically to the exact fixture/work completed (how to operate, simple care tips, what's normal, and when to call back) so the homeowner doesn't call with basic questions 3 days later.

Return ONLY valid JSON:
{
  "profitAgentFinding": "1-sentence summary of Agent 2's parts/markup/cap audit",
  "commsAgentFinding": "1-sentence summary of Agent 4's audience tone, upsell & marketing output",
  "audience": "${audience}",
  "jobTitle": "Clear professional job title",
  "workOrderRef": "Exact ref from Stage 1 or SS-${today.replace(/-/g, '').slice(2)}-01 if none",
  "dateCompleted": "${today}",
  "propertyAddress": "Exact address from Stage 1 or 'Not specified — click to edit'",
  "suburbOnly": "Suburb only (NO street number)",
  "clientName": "Client/agency name from Stage 1 or 'Client — click to edit'",
  "clientContact": "Email or phone from Stage 1 or ''",
  "tenantOrOccupant": "Tenant/occupant from Stage 1 or ''",
  "status": "Completed",
  "executiveSummary": "2-3 crisp sentences tailored to the target audience.",
  "issueFound": "Clear factual description of root cause / fault.",
  "workCompleted": ["Bullet 1", "Bullet 2"],
  "testingAndHandover": ["Testing/verification check 1", "Clean-up/handover check 2"],
  "materialsUsed": [
    { "item": "Material", "qty": "1", "source": "Source", "cost": "$0.00", "unbilledRisk": false, "flagReason": "" }
  ],
  "profitAudit": {
    "laborHours": 1.5,
    "approvedCap": 0,
    "unbilledAlerts": []
  },
  "upsellOpportunity": {
    "detected": false,
    "title": "",
    "reason": "",
    "ballparkPrice": "",
    "quickApproveReply": ""
  },
  "followUpNotes": "Recommended follow-up or 'None — issue fully resolved.'",
  "careAndOperationGuide": [
    "Plain-English operating / care tip 1 specific to what was fixed or installed",
    "Tip 2",
    "Tip 3",
    "Tip 4"
  ],
  "clientEmail": {
    "to": "",
    "subject": "Job Completed — ...",
    "body": "Tailored zero-back-and-forth email body."
  },
  "reviewSms": "Friendly short review SMS with review link.",
  "socialPost": {
    "headline": "Punchy Before/After headline (max 44 chars)",
    "caption": "Anonymized local SEO caption (suburb only, zero street address).",
    "hashtags": "#LocalTradie #BeforeAndAfter"
  },
  "zeroBackAndForthChecks": [
    { "label": "Check label", "ok": true }
  ]
}`;

  let actualStage2Model = stage2Model;
  let stage2;
  try {
    stage2 = await callVisionJson({
      ...aiConfig,
      model: stage2Model,
      promptText: stage2Prompt,
      images: [],
    });
  } catch (err) {
    if (isAutoGemini && stage2Model !== 'gemini-3.8-flash') {
      actualStage2Model = 'gemini-3.8-flash';
      stage2 = await callVisionJson({
        ...aiConfig,
        model: 'gemini-3.8-flash',
        promptText: stage2Prompt,
        images: [],
      });
    } else {
      throw err;
    }
  }

  // Merge verified Stage 1 + Stage 2 into final report (clean tradie-facing labels — no internal model names)
  const ocrWarnings = Array.isArray(stage1.ocrConfidenceWarnings) ? stage1.ocrConfidenceWarnings.filter(Boolean) : [];
  const report = {
    ...stage2,
    agentTrace: [
      { agent: 'Paperwork Reader', finding: stage1.ocrAgentFinding || 'Extracted structured fields from paperwork & notes.' },
      { agent: 'Parts & Margin Check', finding: stage2.profitAgentFinding || 'Checked materials, markup & spending cap.' },
      { agent: 'Photo Labeling', finding: stage1.visualAgentFinding || 'Analyzed site photos & fault callouts.' },
      { agent: 'Client Comms & Upsell', finding: stage2.commsAgentFinding || 'Prepared client email, upsell & marketing post.' },
    ],
    paperworkExtracted: {
      documentTypes: stage1.documentTypes || [],
      keyFields: stage1.keyFields || [],
      rawSummary: stage1.rawPaperworkSummary || '',
      ocrWarnings,
    },
    photoLabels: Array.isArray(stage1.photoLabels) ? stage1.photoLabels : [],
    zeroBackAndForthChecks: [
      ...(stage2.zeroBackAndForthChecks || []),
      ...ocrWarnings.map((w) => ({ label: `Double-check: ${w}`, ok: false })),
    ],
  };

  return enrichFinancialAudit(report, profile);
}

async function refineReportLive({ aiConfig, report, instruction, profile }) {
  const promptText = `You are SiteSnap AI Co-Pilot. Update the JSON Job Completion Report below according to this exact user instruction:
"${instruction}"

Preserve all existing schema keys (agentTrace, audience, jobTitle, workOrderRef, dateCompleted, propertyAddress, suburbOnly, clientName, clientContact, status, executiveSummary, issueFound, workCompleted, testingAndHandover, materialsUsed, profitAudit, upsellOpportunity, followUpNotes, paperworkExtracted, photoLabels, clientEmail, reviewSms, socialPost, zeroBackAndForthChecks).
Append one entry to agentTrace: { "agent": "AI Co-Pilot", "finding": "Brief summary of change applied" }.
Return ONLY valid JSON.

CURRENT REPORT JSON:
${JSON.stringify(report)}`;

  const updated = await callVisionJson({ ...aiConfig, promptText, images: [] });
  return enrichFinancialAudit(updated, profile);
}

function renderPublicPortalHtml(shareId, entry) {
  const { report, profile, sitePhotos = [], approvedAt, approvedBy } = entry;
  const accent = profile?.accentColor || '#d97706';
  const beforePhoto = sitePhotos.find((p, i) => (report.photoLabels?.[i]?.tag || p.tag || '').toLowerCase().includes('before')) || sitePhotos[0];
  const afterPhoto = sitePhotos.find((p, i) => (report.photoLabels?.[i]?.tag || p.tag || '').toLowerCase().includes('after')) || sitePhotos[1];
  const hasSlider = Boolean(beforePhoto && afterPhoto && beforePhoto !== afterPhoto);

  const materialsRows = (report.materialsUsed || [])
    .map(
      (m) => `<tr><td>${escapeHtml(m.item)}</td><td>${escapeHtml(m.qty)}</td><td>${escapeHtml(m.source)}</td><td>${escapeHtml(m.sellPrice || m.cost || '—')}</td></tr>`
    )
    .join('');

  const photosCards = sitePhotos
    .map((p, idx) => {
      const lbl = (report.photoLabels || []).find((l) => l.index === idx) || { tag: p.tag || 'Photo', caption: `Site Photo #${idx + 1}` };
      const cls = (lbl.tag || '').toLowerCase().includes('before') ? 'before' : (lbl.tag || '').toLowerCase().includes('after') ? 'after' : '';
      return `<div class="pcard"><div class="pwrap"><img src="${p.dataUrl || p.url || ''}" alt="${escapeHtml(lbl.caption)}" /><span class="pbadge ${cls}">${escapeHtml(lbl.tag)}</span></div><div class="pcap">${escapeHtml(lbl.caption)}</div></div>`;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(report.workOrderRef)} — ${escapeHtml(report.jobTitle)}</title>
<style>
  :root { --accent: ${escapeHtml(accent)}; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #0f172a; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; color: #111827; padding: 28px 16px 60px; }
  .wrap { max-width: 880px; margin: 0 auto; }
  .top-actions { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-bottom: 16px; color: #e2e8f0; flex-wrap: wrap; }
  .btn { padding: 10px 16px; border-radius: 9px; font-weight: 700; font-size: 13.5px; border: none; cursor: pointer; }
  .btn-approve { background: #10b981; color: #052e1e; }
  .btn-print { background: #334155; color: #fff; }
  .approved-pill { background: rgba(16,185,129,0.2); border: 1px solid #10b981; color: #6ee7b7; padding: 8px 14px; border-radius: 9px; font-weight: 700; font-size: 13px; }
  .sheet { background: #fff; border-radius: 14px; overflow: hidden; box-shadow: 0 24px 60px rgba(0,0,0,0.45); }
  .banner { background: #111827; color: #fff; padding: 24px 30px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 16px; border-bottom: 5px solid var(--accent); }
  .biz { font-size: 21px; font-weight: 800; }
  .meta { font-size: 12.5px; color: #cbd5e1; margin-top: 3px; }
  .ref-box { text-align: right; }
  .ref-box .t { font-size: 11px; text-transform: uppercase; letter-spacing: 0.1em; color: #fbbf24; font-weight: 800; }
  .ref-box .r { font-size: 20px; font-weight: 800; font-family: monospace; }
  .body { padding: 28px 30px; }
  h1 { margin: 0 0 16px; font-size: 22px; color: #0f172a; }
  .mgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px; margin-bottom: 22px; }
  .mgrid small { display: block; font-size: 10.5px; text-transform: uppercase; color: #64748b; font-weight: 800; }
  .mgrid strong { font-size: 13.5px; color: #0f172a; }
  .sec { margin-bottom: 22px; }
  .sec h2 { margin: 0 0 8px; font-size: 12.5px; text-transform: uppercase; letter-spacing: 0.08em; color: #475569; border-bottom: 1.5px solid #e2e8f0; padding-bottom: 5px; }
  .sec p, .sec li { font-size: 14px; color: #1e293b; line-height: 1.55; }
  table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
  th { background: #f1f5f9; text-align: left; padding: 8px 10px; border: 1px solid #e2e8f0; font-size: 11px; text-transform: uppercase; }
  td { padding: 8px 10px; border: 1px solid #e2e8f0; }
  .slider-box { position: relative; width: 100%; height: 340px; border-radius: 10px; overflow: hidden; border: 1px solid #cbd5e1; user-select: none; margin-bottom: 16px; }
  .slider-box img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .slider-after { clip-path: inset(0 0 0 50%); }
  .slider-range { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: ew-resize; z-index: 5; margin: 0; }
  .slider-line { position: absolute; top: 0; bottom: 0; left: 50%; width: 3px; background: #fff; box-shadow: 0 0 10px rgba(0,0,0,0.6); z-index: 4; pointer-events: none; }
  .slider-tag { position: absolute; top: 12px; padding: 4px 10px; border-radius: 6px; font-size: 11px; font-weight: 800; color: #fff; z-index: 3; }
  .slider-tag.b { left: 12px; background: #dc2626; }
  .slider-tag.a { right: 12px; background: #059669; }
  .pgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; }
  .pcard { border: 1px solid #cbd5e1; border-radius: 10px; overflow: hidden; background: #f8fafc; }
  .pwrap { position: relative; }
  .pcard img { width: 100%; height: 210px; object-fit: cover; display: block; }
  .pbadge { position: absolute; top: 10px; left: 10px; padding: 4px 10px; border-radius: 6px; font-size: 11px; font-weight: 800; color: #fff; background: #0f172a; text-transform: uppercase; }
  .pbadge.before { background: #dc2626; }
  .pbadge.after { background: #059669; }
  .pcap { padding: 10px 12px; font-size: 13px; color: #1e293b; }
  .upsell { background: #fffbeb; border: 1.5px solid #f59e0b; border-radius: 10px; padding: 14px 16px; }
  @media print { body { background: #fff; padding: 0; } .top-actions, .slider-box { display: none !important; } .sheet { box-shadow: none; } }
</style>
</head>
<body>
<div class="wrap">
  <div class="top-actions">
    <div><strong>Live Job Completion Portal</strong> • Verified by ${escapeHtml(profile?.businessName || 'SnapTrades')}</div>
    <div style="display:flex; gap:10px; align-items:center">
      <button class="btn btn-print" onclick="window.print()">🖨️ Download / Print PDF</button>
      <span id="approve-wrap">
        ${approvedAt
      ? `<span class="approved-pill">✅ Approved for Invoicing (${escapeHtml(approvedBy || 'Client')})</span>`
      : `<button class="btn btn-approve" id="approve-btn">✅ Approve Report for Invoicing</button>`
    }
      </span>
    </div>
  </div>
  <div class="sheet">
    <div class="banner">
      <div>
        <div class="biz">${escapeHtml(profile?.businessName || 'Trade Services')}</div>
        <div class="meta">${escapeHtml([profile?.tradeType, profile?.license, profile?.phone, profile?.email].filter(Boolean).join(' • '))}</div>
      </div>
      <div class="ref-box">
        <div class="t">Job Completion Report</div>
        <div class="r">${escapeHtml(report.workOrderRef)}</div>
      </div>
    </div>
    <div class="body">
      <h1>${escapeHtml(report.jobTitle)}</h1>
      <div class="mgrid">
        <div><small>Property Address</small><strong>${escapeHtml(report.propertyAddress)}</strong></div>
        <div><small>Client / Agency</small><strong>${escapeHtml(report.clientName)}</strong></div>
        <div><small>Date Completed</small><strong>${escapeHtml(report.dateCompleted)}</strong></div>
        <div><small>Technician</small><strong>${escapeHtml(profile?.techName || 'Technician')}</strong></div>
      </div>
      ${hasSlider
      ? `<div class="sec"><h2>Interactive Before &amp; After Comparison (Drag Slider)</h2>
             <div class="slider-box">
               <img src="${beforePhoto.dataUrl || beforePhoto.url || ''}" alt="Before" />
               <img src="${afterPhoto.dataUrl || afterPhoto.url || ''}" alt="After" class="slider-after" id="sa" />
               <div class="slider-line" id="sl"></div>
               <span class="slider-tag b">BEFORE</span>
               <span class="slider-tag a">AFTER</span>
               <input type="range" min="0" max="100" value="50" class="slider-range" id="sr" />
             </div></div>`
      : ''
    }
      <div class="sec"><h2>Executive Summary</h2><p>${escapeHtml(report.executiveSummary)}</p></div>
      <div class="sec"><h2>Root Cause / Issue Found</h2><p>${escapeHtml(report.issueFound)}</p></div>
      <div class="sec"><h2>Work Completed</h2><ul>${(report.workCompleted || []).map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul></div>
      ${materialsRows ? `<div class="sec"><h2>Materials &amp; Parts</h2><table><thead><tr><th>Description</th><th>Qty</th><th>Source</th><th>Line Total</th></tr></thead><tbody>${materialsRows}</tbody></table></div>` : ''}
      <div class="sec"><h2>Testing &amp; Handover</h2><ul>${(report.testingAndHandover || []).map((t) => `<li>${escapeHtml(t)}</li>`).join('')}</ul></div>
      ${(report.careAndOperationGuide || []).length
      ? `<div class="sec"><h2>Customer Care &amp; Operation Guide</h2><ul>${report.careAndOperationGuide.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}</ul></div>`
      : ''
    }
      ${report.upsellOpportunity?.detected
      ? `<div class="sec"><div class="upsell"><strong>💡 Optional Recommended Extra Work: ${escapeHtml(report.upsellOpportunity.title)}</strong><p style="margin:6px 0">${escapeHtml(report.upsellOpportunity.reason)}</p><p style="margin:0"><strong>Ballpark:</strong> ${escapeHtml(report.upsellOpportunity.ballparkPrice)} — <em>${escapeHtml(report.upsellOpportunity.quickApproveReply)}</em></p></div></div>`
      : ''
    }
      ${photosCards ? `<div class="sec"><h2>Labeled Site Photos</h2><div class="pgrid">${photosCards}</div></div>` : ''}
    </div>
  </div>
  ${buildViralFooterHtml(profile, false)}
</div>
<script>
  const sr = document.getElementById('sr');
  if (sr) {
    sr.addEventListener('input', () => {
      const v = sr.value;
      document.getElementById('sa').style.clipPath = 'inset(0 0 0 ' + v + '%)';
      document.getElementById('sl').style.left = v + '%';
    });
  }
  const ab = document.getElementById('approve-btn');
  if (ab) {
    ab.addEventListener('click', async () => {
      const name = prompt('Enter your name to confirm approval for invoicing:', '${escapeHtml(report.clientName || 'Property Manager')}');
      if (name === null) return;
      ab.disabled = true;
      ab.textContent = 'Recording approval...';
      const r = await fetch('/api/share/${encodeURIComponent(shareId)}/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approvedBy: name || 'Client' }),
      });
      if (r.ok) {
        document.getElementById('approve-wrap').innerHTML = '<span class="approved-pill">✅ Approved for Invoicing (' + (name || 'Client') + ')</span>';
      }
    });
  }
</script>
</body>
</html>`;
}

function renderVariationPortalHtml(varId, entry) {
  const { variation, profile, approvedAt, approvedBy, declinedAt } = entry;
  const accent = profile?.accentColor || '#d97706';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Scope Variation Approval — ${escapeHtml(variation.variationRef || varId)}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #0f172a; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; color: #111827; padding: 32px 16px; }
  .card { max-width: 680px; margin: 0 auto; background: #fff; border-radius: 14px; overflow: hidden; box-shadow: 0 24px 60px rgba(0,0,0,0.45); }
  .head { background: #111827; color: #fff; padding: 22px 26px; border-bottom: 5px solid ${escapeHtml(accent)}; display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  .body { padding: 26px; }
  h1 { margin: 0 0 12px; font-size: 21px; }
  .price-box { background: #fffbeb; border: 2px solid #f59e0b; border-radius: 10px; padding: 14px 16px; margin: 16px 0; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px; }
  .price { font-size: 24px; font-weight: 900; color: #b45309; }
  .meta { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 12px 14px; font-size: 13.5px; display: grid; gap: 6px; margin-bottom: 16px; }
  .actions { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 20px; }
  .btn { padding: 13px 20px; border-radius: 10px; border: none; font-weight: 800; font-size: 14.5px; cursor: pointer; }
  .btn-yes { background: #10b981; color: #052e1e; flex: 1; }
  .btn-no { background: #e2e8f0; color: #334155; }
  .pill { padding: 12px 16px; border-radius: 10px; font-weight: 800; font-size: 14px; }
  .pill.ok { background: #d1fae5; color: #065f46; }
  .pill.no { background: #fee2e2; color: #991b1b; }
  img { width: 100%; max-height: 280px; object-fit: cover; border-radius: 10px; margin-top: 12px; border: 1px solid #cbd5e1; }
</style>
</head>
<body>
  <div class="card">
    <div class="head">
      <div style="display:flex; align-items:center; gap:12px">
        ${profile?.logoDataUrl ? `<img src="${profile.logoDataUrl}" alt="Logo" style="width:48px; height:48px; object-fit:contain; border-radius:8px; background:#fff; padding:3px; margin:0; border:none" />` : ''}
        <div><strong style="font-size:18px">${escapeHtml(profile?.businessName || 'Trade Services')}</strong><div style="font-size:12px; color:#cbd5e1">On-Site Extra Work / Scope Variation Confirmation</div></div>
      </div>
      <div style="text-align:right; font-family:monospace; font-weight:800; color:#fbbf24">${escapeHtml(variation.variationRef || varId)}</div>
    </div>
    <div class="body">
      <h1>${escapeHtml(variation.title || 'Additional Work Requested')}</h1>
      <div class="meta">
        <div><strong>Property / Job:</strong> ${escapeHtml(variation.propertyAddress || 'Current Job Site')}</div>
        <div><strong>Client:</strong> ${escapeHtml(variation.clientName || 'Client')}</div>
        <div><strong>Schedule Impact:</strong> ${escapeHtml(variation.scheduleImpact || 'Completed during current visit')}</div>
      </div>
      <p style="font-size:14.5px; line-height:1.6; color:#1e293b">${escapeHtml(variation.scopeDescription || '')}</p>
      ${variation.exclusions ? `<p style="font-size:13px; color:#475569"><strong>Clarification / Exclusions:</strong> ${escapeHtml(variation.exclusions)}</p>` : ''}
      ${entry.photoDataUrl ? `<img src="${entry.photoDataUrl}" alt="Variation Photo" />` : ''}
      <div class="price-box">
        <div><strong>Additional Agreed Cost (Outside Original Quote)</strong><div style="font-size:12px; color:#78350f">${escapeHtml(variation.priceNote || 'Fixed addition ex GST')}</div></div>
        <div class="price">${escapeHtml(variation.extraPrice || '$0.00')}</div>
      </div>
      <div id="status-area">
        ${approvedAt
      ? `<div class="pill ok">✅ Approved by ${escapeHtml(approvedBy || 'Client')} on ${escapeHtml(new Date(approvedAt).toLocaleString())}</div>`
      : declinedAt
        ? `<div class="pill no">❌ Declined — original scope only will be completed.</div>`
        : `<div class="actions">
                   <button class="btn btn-yes" id="btn-approve">✅ Approve Extra Work (${escapeHtml(variation.extraPrice || '')})</button>
                   <button class="btn btn-no" id="btn-decline">Decline Extra</button>
                 </div>`
    }
      </div>
    </div>
  </div>
  ${buildViralFooterHtml(profile, false)}
<script>
  const okBtn = document.getElementById('btn-approve');
  const noBtn = document.getElementById('btn-decline');
  if (okBtn) {
    okBtn.addEventListener('click', async () => {
      const name = prompt('Enter your full name to confirm approval of this extra work:', '${escapeHtml(variation.clientName || '')}');
      if (name === null) return;
      okBtn.disabled = true;
      const r = await fetch('/api/variation/${encodeURIComponent(varId)}/respond', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'approved', name: name || 'Client' })
      });
      if (r.ok) document.getElementById('status-area').innerHTML = '<div class="pill ok">✅ Approved by ' + (name || 'Client') + ' — timestamp logged!</div>';
    });
  }
  if (noBtn) {
    noBtn.addEventListener('click', async () => {
      noBtn.disabled = true;
      const r = await fetch('/api/variation/${encodeURIComponent(varId)}/respond', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'declined', name: 'Client' })
      });
      if (r.ok) document.getElementById('status-area').innerHTML = '<div class="pill no">❌ Declined — original scope only will be completed.</div>';
    });
  }
</script>
</body>
</html>`;
}

function renderPublicIntakePortalHtml(slug, cfg, customerNameHint = '', linkObj = null) {
  const accent = cfg.accentColor || '#d97706';
  const biz = cfg.businessName || 'Trade Services';
  const linkId = linkObj?.linkId || '';
  const submissions = Array.isArray(linkObj?.submissions) ? linkObj.submissions : [];
  const hasSaved = submissions.length > 0;
  const greeting = hasSaved
    ? `Saved Job Request for ${biz}`
    : customerNameHint
      ? `Hi ${customerNameHint} — tell us what you need done`
      : `Send ${biz} photos & details of what you need done`;

  const savedHtml = hasSaved
    ? `<div class="body" id="saved-view" style="border-bottom:1px solid #253344">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap">
          <div style="font-size:13px; font-weight:800; color:#6ee7b7">✅ Saved Customer Photos &amp; Job Details</div>
          <button type="button" class="photo-btn" id="btn-toggle-add" style="margin:0; padding:7px 12px; font-size:12.5px">➕ Add More Photos / Details</button>
        </div>
        ${submissions
      .map(
        (sub, idx) => `
          <div class="saved-card">
            <div style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:8px">
              <strong style="font-size:15px">${escapeHtml(sub.name || customerNameHint || 'Customer')}</strong>
              <span style="font-size:11.5px; color:#98a8bc">${submissions.length > 1 ? `Update #${idx + 1} • ` : ''}${escapeHtml(new Date(sub.submittedAt).toLocaleString())}</span>
            </div>
            <div class="meta-pills">
              ${sub.suburb ? `<span>📍 ${escapeHtml(sub.suburb)}</span>` : ''}
              ${sub.contact ? `<span>📞 ${escapeHtml(sub.contact)}</span>` : ''}
              ${sub.preferredSlot ? `<span>🗓️ ${escapeHtml(sub.preferredSlot)}</span>` : ''}
              ${sub.budget ? `<span>💰 ${escapeHtml(sub.budget)}</span>` : ''}
            </div>
            ${sub.description
            ? `<div class="saved-desc"><div style="font-size:11px; text-transform:uppercase; color:#98a8bc; font-weight:800; margin-bottom:4px">What the Customer Needs</div>${escapeHtml(sub.description)}</div>`
            : ''
          }
            ${(sub.photos || []).length
            ? `<div class="saved-gallery">${sub.photos
              .map(
                (p) =>
                  `<div class="saved-photo"><a href="${escapeHtml(p.url)}" target="_blank" title="Open full photo"><img src="${escapeHtml(p.url)}" alt="${escapeHtml(p.name || 'Customer photo')}" /></a><a class="dl-link" href="${escapeHtml(p.url)}" download="${escapeHtml(p.name || 'photo.jpg')}">⬇️ Download</a></div>`
              )
              .join('')}</div>`
            : ''
          }
          </div>`
      )
      .join('')}
      </div>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${hasSaved ? 'Saved Job Request' : 'Send Job Photos'} — ${escapeHtml(biz)}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #0b0f14; color: #f3f6fa; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif; padding: 24px 14px 48px; }
  .box { max-width: 700px; margin: 0 auto; background: #141c26; border: 1px solid #253344; border-radius: 16px; overflow: hidden; box-shadow: 0 24px 60px rgba(0,0,0,0.5); }
  .head { background: #111827; padding: 22px 24px; border-bottom: 4px solid ${escapeHtml(accent)}; }
  .biz { font-size: 21px; font-weight: 800; }
  .sub { font-size: 13.5px; color: #98a8bc; margin-top: 4px; }
  .body { padding: 22px 24px; display: grid; gap: 14px; }
  label { display: block; font-size: 12px; font-weight: 700; color: #98a8bc; margin-bottom: 5px; }
  input, textarea, select { width: 100%; background: #1b2532; border: 1px solid #34465c; border-radius: 9px; padding: 11px 13px; color: #f3f6fa; font: inherit; font-size: 14.5px; }
  .photo-drop { border: 2px dashed #3a4f69; border-radius: 12px; padding: 18px; text-align: center; background: rgba(27,37,50,0.6); }
  .photo-btn { display: inline-block; background: #243142; border: 1px solid #475e7b; color: #f3f6fa; padding: 10px 16px; border-radius: 9px; font-weight: 700; font-size: 14px; cursor: pointer; margin-top: 6px; }
  .thumbs { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 8px; margin-top: 12px; }
  .thumb { position: relative; border-radius: 8px; overflow: hidden; border: 1px solid #34465c; }
  .thumb img { width: 100%; height: 82px; object-fit: cover; display: block; }
  .thumb button { position: absolute; top: 4px; right: 4px; width: 22px; height: 22px; border-radius: 50%; border: none; background: rgba(0,0,0,0.85); color: #fff; font-weight: 800; cursor: pointer; }
  .btn { background: ${escapeHtml(accent)}; color: #11161c; border: none; border-radius: 11px; padding: 14px 18px; font-weight: 800; font-size: 15.5px; cursor: pointer; width: 100%; }
  .btn:disabled { opacity: 0.6; }
  .result { display: none; background: rgba(16,185,129,0.12); border: 1.5px solid #10b981; border-radius: 11px; padding: 16px; }
  .bands { background: #1b2532; border: 1px solid #2a3a4d; border-radius: 9px; padding: 11px 13px; font-size: 12.5px; color: #cbd5e1; }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .saved-card { background: #1b2532; border: 1px solid #2e4056; border-radius: 12px; padding: 14px 16px; display: grid; gap: 10px; }
  .meta-pills { display: flex; flex-wrap: wrap; gap: 8px; font-size: 12.5px; color: #cbd5e1; }
  .meta-pills span { background: #111827; border: 1px solid #2a3a4d; border-radius: 7px; padding: 4px 9px; }
  .saved-desc { background: #111827; border: 1px solid #253344; border-radius: 9px; padding: 12px; font-size: 14px; line-height: 1.55; white-space: pre-wrap; color: #f3f6fa; }
  .saved-gallery { display: grid; grid-template-columns: repeat(auto-fill, minmax(165px, 1fr)); gap: 10px; }
  .saved-photo { background: #111827; border: 1px solid #2a3a4d; border-radius: 9px; overflow: hidden; }
  .saved-photo img { width: 100%; height: 145px; object-fit: cover; display: block; }
  .dl-link { display: block; text-align: center; padding: 6px; font-size: 12px; font-weight: 700; color: #7dd3fc; text-decoration: none; border-top: 1px solid #253344; }
  @media (max-width: 520px) { .grid2 { grid-template-columns: 1fr; } }
</style>
</head>
<body>
  <div class="box">
    <div class="head" style="display:flex; align-items:center; gap:14px">
      ${cfg.logoDataUrl ? `<img src="${cfg.logoDataUrl}" alt="Logo" style="width:52px; height:52px; object-fit:contain; border-radius:10px; background:#fff; padding:3px; flex-shrink:0" />` : ''}
      <div>
        <div class="biz">${escapeHtml(biz)}</div>
        <div class="sub">${escapeHtml(greeting)}</div>
      </div>
    </div>
    ${savedHtml}
    <div class="body" id="form-area" style="${hasSaved ? 'display:none' : ''}">
      ${cfg.priceBands ? `<div class="bands"><strong>Typical Price Guide:</strong> ${escapeHtml(cfg.priceBands)}</div>` : ''}

      <div class="photo-drop">
        <div style="font-size:28px">📸</div>
        <div style="font-weight:700; font-size:14px">Add Photos of What You Want Done (Up to 6)</div>
        <div style="font-size:12px; color:#98a8bc; margin-top:2px">Clear photos help us quote accurately without wasting your time</div>
        <label class="photo-btn" for="c-photos">📷 Choose / Take Photos</label>
        <input id="c-photos" type="file" accept="image/*" multiple style="display:none" />
        <div class="thumbs" id="c-thumbs"></div>
      </div>

      <div>
        <label>What do you want fixed, replaced, or installed?</label>
        <textarea id="c-desc" rows="4" placeholder="Describe what you'd like done, any measurements, colours, or issues..."></textarea>
      </div>

      <div class="grid2">
        <div><label>Your Name</label><input id="c-name" value="${escapeHtml(submissions[0]?.name || customerNameHint)}" placeholder="Your name" /></div>
        <div><label>Phone or Email (so we can reply)</label><input id="c-contact" value="${escapeHtml(submissions[0]?.contact || '')}" placeholder="0400... or email" /></div>
      </div>

      <div class="grid2">
        <div><label>Address or Suburb</label><input id="c-suburb" value="${escapeHtml(submissions[0]?.suburb || '')}" placeholder="e.g. 14 King St, Norwood" /></div>
        <div><label>Best Time / Urgency</label>
          <select id="c-slot">
            <option>ASAP / Urgent</option>
            <option>This week (Flexible)</option>
            <option>Weekday Morning (8am – 12pm)</option>
            <option>Weekday Afternoon (12pm – 4pm)</option>
            <option>Just looking for a quote first</option>
          </select>
        </div>
      </div>

      <div><label>Rough Budget (Optional)</label><input id="c-budget" value="${escapeHtml(submissions[0]?.budget || '')}" placeholder="e.g. $400 – $1,000 or unsure" /></div>

      <button class="btn" id="c-submit">⚡ Send Photos &amp; Details to ${escapeHtml(biz)}</button>
      <div class="result" id="c-result"></div>
    </div>
  </div>
  ${buildViralFooterHtml(cfg, true)}
<script>
  const LINK_ID = ${JSON.stringify(linkId)};
  const toggleBtn = document.getElementById('btn-toggle-add');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      const fa = document.getElementById('form-area');
      const open = fa.style.display === 'none';
      fa.style.display = open ? 'grid' : 'none';
      toggleBtn.textContent = open ? '✕ Hide Form' : '➕ Add More Photos / Details';
    });
  }
  const selectedPhotos = [];
  function compress(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => {
        const img = new Image();
        img.onload = () => {
          const max = 1200;
          let w = img.width, h = img.height;
          if (w > max || h > max) {
            if (w >= h) { h = Math.round(h * max / w); w = max; }
            else { w = Math.round(w * max / h); h = max; }
          }
          const c = document.createElement('canvas');
          c.width = w; c.height = h;
          c.getContext('2d').drawImage(img, 0, 0, w, h);
          resolve(c.toDataURL('image/jpeg', 0.8));
        };
        img.onerror = reject;
        img.src = r.result;
      };
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }
  function renderThumbs() {
    const box = document.getElementById('c-thumbs');
    box.innerHTML = '';
    selectedPhotos.forEach((p, idx) => {
      const d = document.createElement('div');
      d.className = 'thumb';
      d.innerHTML = '<img src="' + p.dataUrl + '" /><button type="button">×</button>';
      d.querySelector('button').onclick = () => { selectedPhotos.splice(idx, 1); renderThumbs(); };
      box.appendChild(d);
    });
  }
  document.getElementById('c-photos').addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    for (const f of files) {
      if (selectedPhotos.length >= 6) break;
      if (!f.type.startsWith('image/')) continue;
      selectedPhotos.push({ name: f.name || 'photo.jpg', dataUrl: await compress(f) });
    }
    renderThumbs();
    e.target.value = '';
  });
  document.getElementById('c-submit').addEventListener('click', async () => {
    const btn = document.getElementById('c-submit');
    const name = document.getElementById('c-name').value.trim();
    const desc = document.getElementById('c-desc').value.trim();
    if (!name || (!desc && !selectedPhotos.length)) { alert('Please enter your name and describe what you want done (or add photos).'); return; }
    btn.disabled = true; btn.textContent = 'Saving your photos & details...';
    try {
      const res = await fetch('/api/intake/${encodeURIComponent(slug)}/submit', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          linkId: LINK_ID,
          name,
          contact: document.getElementById('c-contact').value.trim(),
          suburb: document.getElementById('c-suburb').value.trim(),
          description: desc,
          budget: document.getElementById('c-budget').value.trim(),
          preferredSlot: document.getElementById('c-slot').value,
          photos: selectedPhotos
        })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Submission failed');
      if (LINK_ID) {
        location.reload();
        return;
      }
      const box = document.getElementById('c-result');
      box.style.display = 'block';
      box.innerHTML = '<strong>✅ Photos &amp; Details Sent to ${escapeHtml(biz)}!</strong><p style="margin:8px 0 0; font-size:13.5px; color:#d1fae5">Thank you! Your photos and job details are now saved with our team for personal review. We will get back to you shortly.</p>';
      btn.textContent = '✅ Saved & Sent for Review';
    } catch (e) {
      alert('Error: ' + e.message);
      btn.disabled = false; btn.textContent = '⚡ Send Photos & Details to ${escapeHtml(biz)}';
    }
  });
</script>
</body>
</html>`;
}

function serveStatic(req, res) {
  const urlPath = (req.url || '/').split('?')[0];
  let relPath = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  relPath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, relPath);

  if (!fullPath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(fullPath, (err, stat) => {
    if (err || !stat.isFile()) {
      const fallback = path.join(PUBLIC_DIR, 'index.html');
      fs.readFile(fallback, (e2, data) => {
        if (e2) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(data);
      });
      return;
    }

    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(fullPath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const cookies = parseCookies(req);
    const sess = verifySessionPayload(cookies.snaptrades_session || '');
    let user = sess?.uid ? loadUsers().find((u) => u.id === sess.uid) || null : null;
    // Auto-recover user from Stripe if container disk reset (e.g. Render Free tier redeploy)
    if (!user && sess && (sess.cid || sess.email)) {
      user = await restoreUserFromStripe({ customerId: sess.cid, email: sess.email });
    }
    requestContext.run({ userId: user?.id || '', user }, () => {
      handleRequest(req, res).catch((err) => {
        console.error('Unhandled request error:', err);
        if (!res.headersSent) sendJson(res, 500, { ok: false, error: err?.message || 'Internal server error' });
      });
    });
  } catch (err) {
    console.error('Request bootstrap error:', err);
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: err?.message || 'Internal server error' });
  }
});

async function handleRequest(req, res) {
  const urlPath = (req.url || '/').split('?')[0];

  if (req.method === 'GET' && urlPath === '/api/health') {
    return sendJson(res, 200, {
      ok: true,
      app: 'SnapTrades',
      version: '2.0-saas',
      ready: Boolean(process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY || process.env.ANTHROPIC_API_KEY),
      stripeConfigured: Boolean((process.env.STRIPE_SECRET_KEY || '').trim()),
      cloudKvConfigured: CLOUD_KV_ENABLED,
      publicBaseUrl: PUBLIC_BASE_URL,
    });
  }

  if (req.method === 'GET' && urlPath === '/privacy') {
    const q = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
    const country = normalizeCountry(q.searchParams.get('country') || getActiveCountry());
    return sendHtml(res, 200, renderLegalPageHtml('privacy', country));
  }
  if (req.method === 'GET' && urlPath === '/terms') {
    const q = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
    const country = normalizeCountry(q.searchParams.get('country') || getActiveCountry());
    return sendHtml(res, 200, renderLegalPageHtml('terms', country));
  }
  if (req.method === 'GET' && urlPath === '/api/public-config') {
    return sendJson(res, 200, { ok: true, ...getPublicBusinessConfig() });
  }

  // Real Early Access Tradie Feedback (pending approval before showing publicly)
  if (req.method === 'GET' && urlPath === '/api/feedback/public') {
    const all = loadJsonFile(FEEDBACK_FILE, []);
    const approved = (Array.isArray(all) ? all : [])
      .filter((item) => item && item.approved === true && item.allowPublic === true && String(item.quote || '').trim())
      .slice(0, 12)
      .map((item) => ({
        id: item.id,
        name: item.name,
        trade: item.trade,
        suburb: item.suburb,
        rating: item.rating,
        quote: item.quote,
        createdAt: item.createdAt,
      }));
    return sendJson(res, 200, { ok: true, items: approved });
  }

  if (req.method === 'POST' && urlPath === '/api/feedback') {
    try {
      const active = getActiveUser();
      const body = await readJsonBody(req);
      const quote = String(body.quote || '').trim().slice(0, 320);
      const rating = Math.min(5, Math.max(1, Math.round(Number(body.rating) || 5)));
      const name = String(body.name || active?.businessName || '').trim().slice(0, 60);
      const trade = String(body.trade || active?.tradeType || '').trim().slice(0, 60);
      const suburb = String(body.suburb || '').trim().slice(0, 60);
      const allowPublic = Boolean(body.allowPublic);
      if (quote.length < 10) {
        return sendJson(res, 400, { ok: false, error: 'Please write at least a short sentence (10+ characters) so we can act on your feedback.' });
      }
      const entry = {
        id: `fb_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
        userId: active?.id || '',
        email: active?.email || '',
        name: name || 'Australian Tradie',
        trade: trade || 'Trade Operator',
        suburb,
        rating,
        quote,
        allowPublic,
        approved: false,
        createdAt: new Date().toISOString(),
      };
      const all = loadJsonFile(FEEDBACK_FILE, []);
      const list = Array.isArray(all) ? all : [];
      list.unshift(entry);
      saveJsonFile(FEEDBACK_FILE, list.slice(0, 500));
      console.log(`[SnapTrades Feedback] ${entry.rating}/5 from ${entry.name} (${entry.trade}): ${entry.quote}`);
      return sendJson(res, 200, { ok: true, feedbackId: entry.id });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // =========================================================================
  // MULTI-TRADIE AUTH, NO-CARD 3-JOB FREE SANDBOX & 60-SECOND ONBOARDING
  // =========================================================================
  if (req.method === 'GET' && urlPath === '/api/auth/me') {
    const u = getActiveUser();
    return sendJson(res, 200, {
      ok: true,
      user: sanitizeUser(u),
      billing: computeBillingSummary(u, isLocalRequest(req)),
      totalAccounts: loadUsers().length,
    });
  }

  if (req.method === 'POST' && urlPath === '/api/auth/signup') {
    try {
      const body = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const businessName = String(body.businessName || '').trim().slice(0, 80);
      const tradeType = String(body.tradeType || 'Plumbing & Gas').trim().slice(0, 60);
      const phone = String(body.phone || '').trim().slice(0, 40);
      const country = normalizeCountry(body.country || 'AU');
      const countryRule = getCountryRule(country);

      if (!email || !email.includes('@') || !email.includes('.')) {
        return sendJson(res, 400, { ok: false, error: 'Enter a valid email address.' });
      }
      if (password.length < 6) {
        return sendJson(res, 400, { ok: false, error: 'Password must be at least 6 characters.' });
      }
      const users = loadUsers();
      if (users.some((u) => u.email === email)) {
        return sendJson(res, 409, { ok: false, error: 'An account with this email already exists. Log in instead.' });
      }

      // Check Stripe backup first so accounts from previous deploys are recognised & never lose paid trials!
      const stripeOn = Boolean((process.env.STRIPE_SECRET_KEY || '').trim());
      const existingStripeUser = stripeOn ? await restoreUserFromStripe({ email }) : null;
      if (existingStripeUser && existingStripeUser.passwordHash) {
        return sendJson(res, 409, { ok: false, error: 'An account with this email already exists. Sign in instead!' });
      }

      const id = existingStripeUser?.id || `trd_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      const newUser = {
        ...(existingStripeUser || {}),
        id,
        email,
        passwordHash: hashPassword(password),
        businessName: businessName || existingStripeUser?.businessName || '',
        tradeType: tradeType || existingStripeUser?.tradeType || 'Plumbing & Gas',
        phone: phone || existingStripeUser?.phone || '',
        country,
        plan: existingStripeUser?.plan && existingStripeUser.plan !== 'none' ? existingStripeUser.plan : (stripeOn ? 'none' : 'trial'),
        subscriptionStatus:
          existingStripeUser?.subscriptionStatus && ['active', 'trialing'].includes(existingStripeUser.subscriptionStatus)
            ? existingStripeUser.subscriptionStatus
            : (stripeOn ? 'card_required' : 'trialing'),
        hadTrial: Boolean(existingStripeUser?.hadTrial),
        trialEndsAt: existingStripeUser?.trialEndsAt || (stripeOn ? null : new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000).toISOString()),
        stripeCustomerId: existingStripeUser?.stripeCustomerId || '',
        stripeSubscriptionId: existingStripeUser?.stripeSubscriptionId || '',
        onboardingDone: false,
        profile: {
          businessName: businessName || existingStripeUser?.businessName || '',
          tradeType: tradeType || existingStripeUser?.tradeType || 'Plumbing & Gas',
          phone: phone || existingStripeUser?.phone || '',
          email,
          country,
          taxRate: countryRule.defaultTaxRate,
        },
        createdAt: existingStripeUser?.createdAt || new Date().toISOString(),
      };

      // Back up account & password hash permanently to Stripe Customer metadata
      if (stripeOn) {
        newUser.stripeCustomerId = await backupUserToStripe(newUser);
      }

      const latestUsers = loadUsers();
      const exIdx = latestUsers.findIndex((u) => u.id === newUser.id || u.email === newUser.email);
      if (exIdx >= 0) latestUsers[exIdx] = newUser;
      else latestUsers.push(newUser);
      saveUsers(latestUsers);
      fs.mkdirSync(path.join(ACCOUNTS_DIR, id, 'vault', 'folders'), { recursive: true });

      const token = createSessionToken(newUser);
      setSessionCookie(res, token, req);
      return sendJson(res, 200, {
        ok: true,
        user: sanitizeUser(newUser),
        billing: computeBillingSummary(newUser, isLocalRequest(req)),
      });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/auth/login') {
    try {
      const body = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (!email || !password) {
        return sendJson(res, 400, { ok: false, error: 'Enter your email and password.' });
      }
      let users = loadUsers();
      let found = users.find((u) => u.email === email) || null;
      // If disk reset on Render Free tier, automatically recover the account from Stripe by email!
      if (!found) {
        found = await restoreUserFromStripe({ email });
      }
      if (!found) {
        return sendJson(res, 401, { ok: false, error: 'No account found for that email — click "Start 7-Day Free Trial" to create your account.' });
      }
      // Legacy Stripe customer created before password backup existed -> claim password once & save to Stripe!
      if (!found.passwordHash) {
        if (password.length < 6) {
          return sendJson(res, 400, { ok: false, error: 'Password must be at least 6 characters.' });
        }
        found.passwordHash = hashPassword(password);
        users = loadUsers();
        const uIdx = users.findIndex((u) => u.id === found.id || u.email === found.email);
        if (uIdx >= 0) users[uIdx] = found;
        else users.push(found);
        saveUsers(users);
        await backupUserToStripe(found);
      } else if (!verifyPassword(password, found.passwordHash)) {
        return sendJson(res, 401, { ok: false, error: 'Incorrect password. Double-check your password and try again.' });
      }
      // Refresh live subscription status from Stripe if customer exists
      if (found.stripeCustomerId) {
        const refreshed = await restoreUserFromStripe({ customerId: found.stripeCustomerId, email: found.email });
        if (refreshed) found = refreshed;
      }
      const token = createSessionToken(found);
      setSessionCookie(res, token, req);
      return sendJson(res, 200, {
        ok: true,
        user: sanitizeUser(found),
        billing: computeBillingSummary(found, isLocalRequest(req)),
      });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/auth/logout') {
    clearSessionCookie(res, req);
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && urlPath === '/api/auth/change-password') {
    try {
      const active = getActiveUser();
      if (!active) {
        return sendJson(res, 401, { ok: false, error: 'Sign in to your account first to change your password.' });
      }
      const body = await readJsonBody(req);
      const currentPassword = String(body.currentPassword || '');
      const newPassword = String(body.newPassword || '');
      const confirmPassword = body.confirmPassword !== undefined ? String(body.confirmPassword || '') : undefined;

      if (!currentPassword) {
        return sendJson(res, 400, { ok: false, error: 'Enter your current password.' });
      }
      if (newPassword.length < 6) {
        return sendJson(res, 400, { ok: false, error: 'New password must be at least 6 characters.' });
      }
      if (newPassword.length > 128) {
        return sendJson(res, 400, { ok: false, error: 'New password is too long.' });
      }
      if (confirmPassword !== undefined && newPassword !== confirmPassword) {
        return sendJson(res, 400, { ok: false, error: 'New passwords do not match.' });
      }
      if (newPassword === currentPassword) {
        return sendJson(res, 400, { ok: false, error: 'New password must be different from your current password.' });
      }

      const users = loadUsers();
      const target = users.find((u) => u.id === active.id);
      if (!target) {
        return sendJson(res, 404, { ok: false, error: 'Account not found.' });
      }
      if (target.passwordHash && !verifyPassword(currentPassword, target.passwordHash)) {
        return sendJson(res, 401, { ok: false, error: 'Current password is incorrect.' });
      }

      target.passwordHash = hashPassword(newPassword);
      target.passwordChangedAt = new Date().toISOString();
      saveUsers(users);

      if ((process.env.STRIPE_SECRET_KEY || '').trim()) {
        try { await backupUserToStripe(target); } catch { /* local password save already succeeded */ }
      }

      setSessionCookie(res, createSessionToken(target), req);
      return sendJson(res, 200, { ok: true, message: 'Password updated successfully!' });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // Forgot Password (Option 1: 1-Click Email Reset Link via Resend API)
  if (req.method === 'POST' && urlPath === '/api/auth/forgot-password') {
    try {
      const body = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      if (!email || !email.includes('@') || !email.includes('.')) {
        return sendJson(res, 400, { ok: false, error: 'Enter a valid email address.' });
      }
      const resendKey = String(process.env.RESEND_API_KEY || '').trim();
      if (!resendKey) {
        return sendJson(res, 503, {
          ok: false,
          code: 'EMAIL_NOT_CONFIGURED',
          error: 'Password reset emails are not enabled yet. Please contact support@snaptrades.io for help.',
        });
      }

      if (!globalThis.__pwResetTokens) globalThis.__pwResetTokens = new Map();
      if (!globalThis.__pwResetSentAt) globalThis.__pwResetSentAt = new Map();
      const tokens = globalThis.__pwResetTokens;
      const sentAtMap = globalThis.__pwResetSentAt;

      const lastSent = sentAtMap.get(email) || 0;
      if (Date.now() - lastSent < 45 * 1000) {
        return sendJson(res, 429, { ok: false, error: 'Please wait a moment before requesting another reset link.' });
      }

      let found = loadUsers().find((u) => u.email === email) || null;
      if (!found) {
        try { found = await restoreUserFromStripe({ email }); } catch { found = null; }
      }

      if (found) {
        const token = crypto.randomBytes(32).toString('hex');
        const tokenHashHex = crypto.createHash('sha256').update(token).digest('hex');
        if (tokens.size >= 500) {
          const oldest = tokens.keys().next().value;
          if (oldest) tokens.delete(oldest);
        }
        if (sentAtMap.size >= 500) {
          const oldest = sentAtMap.keys().next().value;
          if (oldest) sentAtMap.delete(oldest);
        }
        tokens.set(tokenHashHex, {
          email,
          expiresAt: Date.now() + 30 * 60 * 1000,
        });
        sentAtMap.set(email, Date.now());

        const resetUrl = `${getPublicBaseUrl(req)}/reset-password?token=${encodeURIComponent(token)}`;
        const resendFrom = String(process.env.RESEND_FROM || 'SnapTrades <noreply@snaptrades.io>').trim();
        const resendUrl = String(process.env.RESEND_API_URL || 'https://api.resend.com/emails').trim();
        const emailHtml = `
          <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;max-width:520px;margin:0 auto;background:#0f151e;color:#f3f6fa;border:1px solid #253344;border-radius:14px;padding:28px">
            <div style="font-size:20px;font-weight:800;color:#fbbf24;margin-bottom:10px">⚡ SnapTrades</div>
            <h2 style="margin:0 0 10px;font-size:21px;color:#ffffff">Reset Your Password</h2>
            <p style="margin:0 0 20px;font-size:14.5px;color:#cbd5e1;line-height:1.55">Tap the button below to choose a new password for your SnapTrades account — no code to type.</p>
            <div style="text-align:center;margin:22px 0">
              <a href="${escapeHtml(resetUrl)}" style="display:inline-block;background:linear-gradient(135deg,#f59e0b,#ea580c);color:#0b0f14;text-decoration:none;font-weight:800;font-size:15.5px;padding:14px 26px;border-radius:11px">🔐 Reset My Password</a>
            </div>
            <p style="margin:18px 0 8px;font-size:12.5px;color:#94a3b8;line-height:1.5">This link expires in <strong>30 minutes</strong> and can only be used once. If you didn't request this, you can safely ignore this email.</p>
            <p style="margin:0;font-size:11.5px;color:#64748b;word-break:break-all">${escapeHtml(resetUrl)}</p>
          </div>`;
        const emailText = `Reset your SnapTrades password using this 1-click link (expires in 30 minutes, single use):\n\n${resetUrl}\n\nIf you didn't request this, you can safely ignore this email.`;

        let sentOk = false;
        try {
          const rEmail = await fetch(resendUrl, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${resendKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              from: resendFrom,
              to: [email],
              subject: 'Reset your SnapTrades password',
              html: emailHtml,
              text: emailText,
            }),
            signal: AbortSignal.timeout(8000),
          });
          sentOk = rEmail.ok;
        } catch { sentOk = false; }

        if (!sentOk) {
          tokens.delete(tokenHashHex);
          sentAtMap.delete(email);
          return sendJson(res, 502, { ok: false, error: 'Could not send reset email right now. Please try again in a moment.' });
        }
      }

      return sendJson(res, 200, {
        ok: true,
        message: 'If an account exists for that email, we sent a 1-click reset link. Check your inbox (and spam folder).',
      });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // Public 1-Click Reset Password Page (opened from email button)
  if (req.method === 'GET' && urlPath === '/reset-password') {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
    const rawToken = String(parsedUrl.searchParams.get('token') || '').trim();
    const tokenHashHex = rawToken ? crypto.createHash('sha256').update(rawToken).digest('hex') : '';
    const rec = tokenHashHex ? globalThis.__pwResetTokens?.get(tokenHashHex) : null;
    const isValid = Boolean(rec && Date.now() <= rec.expiresAt);
    if (rec && !isValid) globalThis.__pwResetTokens.delete(tokenHashHex);

    const html = isValid
      ? `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="theme-color" content="#0b0f14" />
  <title>Reset Your Password — SnapTrades</title>
  <style>
    *{box-sizing:border-box}
    body{margin:0;min-height:100vh;background:#070a0f;color:#f3f6fa;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;display:grid;place-items:center;padding:24px 16px}
    .card{width:100%;max-width:420px;background:#0f151e;border:1px solid #253344;border-radius:16px;padding:28px 24px;box-shadow:0 22px 60px rgba(0,0,0,0.55)}
    .brand{font-size:19px;font-weight:800;color:#fbbf24;margin-bottom:8px}
    h1{margin:0 0 6px;font-size:22px}
    p{margin:0 0 18px;font-size:13.5px;color:#94a3b8;line-height:1.5}
    label{display:block;font-size:12px;font-weight:700;color:#cbd5e1;margin-bottom:5px}
    input[type=password],input[type=text]{width:100%;padding:12px 13px;border-radius:10px;border:1px solid #334155;background:#16202d;color:#f8fafc;font-size:16px;margin-bottom:13px}
    .show{display:inline-flex;align-items:center;gap:8px;font-size:13px;color:#94a3b8;margin-bottom:16px;cursor:pointer;user-select:none}
    .show input{width:16px;height:16px;accent-color:#f59e0b}
    button{width:100%;border:none;border-radius:11px;padding:13px 16px;background:linear-gradient(135deg,#f59e0b,#ea580c);color:#0b0f14;font-weight:800;font-size:15.5px;cursor:pointer}
    button:disabled{opacity:0.65}
    .msg{display:none;padding:10px 12px;border-radius:9px;font-size:13px;font-weight:700;margin-bottom:13px}
    .msg.err{display:block;background:rgba(239,68,68,0.16);color:#fca5a5;border:1px solid rgba(239,68,68,0.35)}
    .msg.ok{display:block;background:rgba(16,185,129,0.16);color:#6ee7b7;border:1px solid rgba(16,185,129,0.35)}
    a.back{display:inline-block;margin-top:14px;font-size:13px;color:#fbbf24;text-decoration:none;font-weight:700}
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">⚡ SnapTrades</div>
    <h1>Set Your New Password</h1>
    <p>Choose a new password for <strong>${escapeHtml(rec.email)}</strong>. You'll be signed straight in right after.</p>
    <div id="msg" class="msg"></div>
    <form id="rp-form">
      <label for="new-pw">New Password</label>
      <input id="new-pw" type="password" autocomplete="new-password" placeholder="At least 6 characters" required minlength="6" />
      <label for="confirm-pw">Confirm New Password</label>
      <input id="confirm-pw" type="password" autocomplete="new-password" placeholder="Re-enter new password" required minlength="6" />
      <label class="show"><input type="checkbox" id="show-pw" /> Show passwords</label>
      <button type="submit" id="save-btn">🔐 Save New Password &amp; Sign In</button>
    </form>
    <a class="back" href="/">← Back to SnapTrades</a>
  </div>
  <script>
    var token = ${JSON.stringify(rawToken)};
    var n = document.getElementById('new-pw');
    var c = document.getElementById('confirm-pw');
    var msg = document.getElementById('msg');
    var btn = document.getElementById('save-btn');
    document.getElementById('show-pw').addEventListener('change', function (e) {
      var t = e.target.checked ? 'text' : 'password';
      n.type = t; c.type = t;
    });
    function show(text, ok) {
      msg.className = 'msg ' + (ok ? 'ok' : 'err');
      msg.textContent = text;
    }
    document.getElementById('rp-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      if (n.value.length < 6) { show('New password must be at least 6 characters.', false); return; }
      if (n.value !== c.value) { show('New passwords do not match.', false); return; }
      btn.disabled = true; btn.textContent = 'Saving...';
      try {
        var r = await fetch('/api/auth/reset-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: token, newPassword: n.value, confirmPassword: c.value })
        });
        var d = await r.json().catch(function () { return {}; });
        if (!r.ok || !d.ok) throw new Error(d.error || 'Could not reset password.');
        show('✅ Password updated! Opening SnapTrades...', true);
        setTimeout(function () { window.location.replace('/'); }, 700);
      } catch (err) {
        show(err.message, false);
        btn.disabled = false; btn.textContent = '🔐 Save New Password & Sign In';
      }
    });
  </script>
</body>
</html>`
      : `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="theme-color" content="#0b0f14" />
  <title>Reset Link Expired — SnapTrades</title>
  <style>
    *{box-sizing:border-box}
    body{margin:0;min-height:100vh;background:#070a0f;color:#f3f6fa;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;display:grid;place-items:center;padding:24px 16px}
    .card{width:100%;max-width:420px;background:#0f151e;border:1px solid #253344;border-radius:16px;padding:28px 24px;text-align:center}
    .brand{font-size:19px;font-weight:800;color:#fbbf24;margin-bottom:8px}
    h1{margin:0 0 8px;font-size:21px}
    p{margin:0 0 20px;font-size:14px;color:#94a3b8;line-height:1.5}
    a{display:inline-block;background:linear-gradient(135deg,#f59e0b,#ea580c);color:#0b0f14;text-decoration:none;font-weight:800;font-size:14.5px;padding:12px 20px;border-radius:10px}
  </style>
</head>
<body>
  <div class="card">
    <div class="brand">⚡ SnapTrades</div>
    <h1>Reset Link Expired or Invalid</h1>
    <p>This password reset link has expired or already been used. Go back to Sign In and tap <strong>Forgot password?</strong> to get a fresh 1-click link.</p>
    <a href="/">← Back to SnapTrades</a>
  </div>
</body>
</html>`;
    return sendHtml(res, 200, html);
  }

  // Forgot Password (Option 1: Consume single-use token, update password & sign in)
  if (req.method === 'POST' && urlPath === '/api/auth/reset-password') {
    try {
      const body = await readJsonBody(req);
      const rawToken = String(body.token || '').trim();
      const newPassword = String(body.newPassword || '');
      const confirmPassword = body.confirmPassword !== undefined ? String(body.confirmPassword || '') : undefined;

      if (!rawToken || !/^[a-f0-9]{32,128}$/i.test(rawToken)) {
        return sendJson(res, 400, { ok: false, error: 'This reset link has expired or already been used. Please request a new one.' });
      }
      if (newPassword.length < 6) {
        return sendJson(res, 400, { ok: false, error: 'New password must be at least 6 characters.' });
      }
      if (newPassword.length > 128) {
        return sendJson(res, 400, { ok: false, error: 'New password is too long.' });
      }
      if (confirmPassword !== undefined && newPassword !== confirmPassword) {
        return sendJson(res, 400, { ok: false, error: 'New passwords do not match.' });
      }

      const tokenHashHex = crypto.createHash('sha256').update(rawToken).digest('hex');
      const tokens = globalThis.__pwResetTokens;
      const rec = tokens?.get(tokenHashHex);
      if (!rec || Date.now() > rec.expiresAt) {
        if (rec) tokens.delete(tokenHashHex);
        return sendJson(res, 400, { ok: false, error: 'This reset link has expired or already been used. Please request a new one.' });
      }

      // Single-use: invalidate immediately
      tokens.delete(tokenHashHex);
      const email = rec.email;

      let users = loadUsers();
      let target = users.find((u) => u.email === email) || null;
      if (!target) {
        try { target = await restoreUserFromStripe({ email }); } catch { target = null; }
      }
      if (!target) {
        return sendJson(res, 404, { ok: false, error: 'Account not found.' });
      }

      target.passwordHash = hashPassword(newPassword);
      target.passwordChangedAt = new Date().toISOString();
      users = loadUsers();
      const idx = users.findIndex((u) => u.id === target.id || u.email === target.email);
      if (idx >= 0) users[idx] = target;
      else users.push(target);
      saveUsers(users);

      if ((process.env.STRIPE_SECRET_KEY || '').trim()) {
        try { await backupUserToStripe(target); } catch { /* local save already succeeded */ }
      }

      const sessionToken = createSessionToken(target);
      setSessionCookie(res, sessionToken, req);
      return sendJson(res, 200, {
        ok: true,
        user: sanitizeUser(target),
        billing: computeBillingSummary(target, isLocalRequest(req)),
        message: 'Password updated! Signing you in...',
      });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/auth/onboarding') {
    try {
      const body = await readJsonBody(req);
      const active = getActiveUser();
      if (!active) {
        return sendJson(res, 200, { ok: true, localMode: true, profile: body.profile || {} });
      }
      const users = loadUsers();
      const target = users.find((u) => u.id === active.id);
      if (!target) return sendJson(res, 404, { ok: false, error: 'Account not found.' });
      const p = body.profile && typeof body.profile === 'object' ? body.profile : body;
      target.businessName = String(p.businessName || target.businessName || '').trim().slice(0, 80);
      target.tradeType = String(p.tradeType || target.tradeType || 'Plumbing & Gas').trim().slice(0, 60);
      target.phone = String(p.phone || target.phone || '').trim().slice(0, 40);
      if (p.country || body.country) {
        target.country = normalizeCountry(p.country || body.country);
      }
      target.profile = { ...(target.profile || {}), ...p, country: normalizeCountry(p.country || body.country || target.country || 'AU') };
      if (body.completeOnboarding !== false) {
        target.onboardingDone = true;
      }
      target.updatedAt = new Date().toISOString();
      saveUsers(users);
      backupUserToStripe(target).catch(() => { });
      return sendJson(res, 200, {
        ok: true,
        user: sanitizeUser(target),
        billing: computeBillingSummary(target, isLocalRequest(req)),
      });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // =========================================================================
  // WEB-ONLY STRIPE SUBSCRIPTION BILLING (0% APPLE / GOOGLE APP STORE CUT)
  // =========================================================================
  if (
    req.method === 'POST' &&
    ['/api/billing/checkout', '/api/billing/portal', '/api/billing/cancel', '/api/billing/resume'].includes(urlPath) &&
    isNativeAppRequest(req)
  ) {
    return sendJson(res, 403, {
      ok: false,
      code: 'WEB_BILLING_ONLY',
      error: 'Subscriptions and payments can only be managed on the SnapTrades web app.',
    });
  }

  if (req.method === 'GET' && urlPath === '/api/billing/status') {
    const u = getActiveUser();
    return sendJson(res, 200, { ok: true, billing: computeBillingSummary(u, isLocalRequest(req)), user: sanitizeUser(u) });
  }

  if (req.method === 'POST' && urlPath === '/api/billing/checkout') {
    try {
      const body = await readJsonBody(req);

      const stripeKey = (process.env.STRIPE_SECRET_KEY || '').trim();
      if (!stripeKey) {
        return sendJson(res, 400, {
          ok: false,
          code: 'STRIPE_NOT_CONFIGURED',
          error: 'Online billing is not configured yet. Please contact support.',
        });
      }

      const active = getActiveUser();
      if (!active) {
        return sendJson(res, 401, {
          ok: false,
          code: 'AUTH_REQUIRED',
          error: 'Create your SnapTrades account (or sign in) first before starting your 7-day free trial.',
        });
      }
      const countryRule = getCountryRule(active.country || active.profile?.country || 'AU');
      const plan = buildPlanForCountry(countryRule.code);
      const baseUrl = getPublicBaseUrl(req);
      const params = new URLSearchParams({
        mode: 'subscription',
        payment_method_collection: 'always',
        success_url: `${baseUrl}/?billing=success&plan=${plan.id}&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${baseUrl}/?billing=cancelled`,
        'metadata[planId]': plan.id,
        'metadata[country]': countryRule.code,
        'metadata[userId]': active.id,
        'subscription_data[metadata][planId]': plan.id,
        'subscription_data[metadata][country]': countryRule.code,
        'subscription_data[metadata][userId]': active.id,
        allow_promotion_codes: 'true',
      });
      // Give 7-day free trial (card required upfront) on first subscription
      if (!active.hadTrial) {
        params.set('subscription_data[trial_period_days]', String(TRIAL_DAYS));
      }
      if (active.stripeCustomerId) {
        params.set('customer', active.stripeCustomerId);
      } else if (active.email || body.email) {
        params.set('customer_email', active.email || String(body.email).trim());
      }

      const configuredPriceId = (process.env[plan.stripePriceEnv] || '').trim();
      if (configuredPriceId) {
        params.set('line_items[0][price]', configuredPriceId);
        params.set('line_items[0][quantity]', '1');
      } else {
        params.set('line_items[0][price_data][currency]', countryRule.stripeCurrency);
        params.set('line_items[0][price_data][unit_amount]', String(plan.unitAmountCents));
        params.set('line_items[0][price_data][recurring][interval]', 'month');
        params.set('line_items[0][price_data][product_data][name]', `SnapTrades ${plan.name} (${countryRule.code})`);
        params.set('line_items[0][price_data][product_data][description]', plan.tagline);
        params.set('line_items[0][quantity]', '1');
      }

      const stripeRes = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${stripeKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params,
      });
      const stripeData = await stripeRes.json();
      if (!stripeRes.ok || !stripeData.url) {
        return sendJson(res, 502, { ok: false, error: stripeData.error?.message || 'Stripe Checkout creation failed.' });
      }
      return sendJson(res, 200, { ok: true, url: stripeData.url, sessionId: stripeData.id });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/billing/portal') {
    try {
      const stripeKey = (process.env.STRIPE_SECRET_KEY || '').trim();
      const active = getActiveUser();
      if (!stripeKey) return sendJson(res, 400, { ok: false, error: 'Online billing is not configured yet. Please contact support.' });
      if (!active?.stripeCustomerId) {
        return sendJson(res, 400, { ok: false, error: 'No active Stripe billing profile found on this account yet.' });
      }
      const baseUrl = getPublicBaseUrl(req);
      const stripeRes = await fetch('https://api.stripe.com/v1/billing_portal/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${stripeKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          customer: active.stripeCustomerId,
          return_url: `${baseUrl}/?tab=settings`,
        }),
      });
      const stripeData = await stripeRes.json();
      if (!stripeRes.ok || !stripeData.url) {
        return sendJson(res, 502, { ok: false, error: stripeData.error?.message || 'Could not open billing portal.' });
      }
      return sendJson(res, 200, { ok: true, url: stripeData.url });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  // Instant Checkout Return Verification (unlocks immediately on redirect from Stripe)
  if (req.method === 'GET' && urlPath === '/api/billing/verify') {
    try {
      const parsed = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
      const sessionId = (parsed.searchParams.get('session_id') || '').trim();
      const stripeKey = (process.env.STRIPE_SECRET_KEY || '').trim();
      if (!sessionId || !stripeKey) {
        return sendJson(res, 400, { ok: false, error: 'Missing session_id or Stripe key.' });
      }
      const sRes = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=subscription`, {
        headers: { Authorization: `Bearer ${stripeKey}` },
      });
      const sess = await sRes.json();
      if (!sRes.ok) {
        return sendJson(res, 502, { ok: false, error: sess.error?.message || 'Could not verify Stripe session.' });
      }
      if (sess.status !== 'complete') {
        return sendJson(res, 400, { ok: false, error: 'Checkout session is not complete yet.' });
      }
      const active = getActiveUser();
      const uid = sess.metadata?.userId || active?.id;
      const planId = sess.metadata?.planId || 'pro';
      const subObj = typeof sess.subscription === 'object' && sess.subscription ? sess.subscription : null;
      const users = loadUsers();
      const target = users.find((u) => u.id === uid || (sess.customer_email && u.email === sess.customer_email.toLowerCase()));
      if (target) {
        target.plan = planId;
        target.subscriptionStatus = subObj?.status || 'trialing';
        target.hadTrial = true;
        if (subObj?.trial_end) {
          target.trialEndsAt = new Date(Number(subObj.trial_end) * 1000).toISOString();
        } else if (target.subscriptionStatus === 'trialing') {
          target.trialEndsAt = new Date(Date.now() + TRIAL_DAYS * 86400000).toISOString();
        }
        if (sess.customer) target.stripeCustomerId = typeof sess.customer === 'string' ? sess.customer : sess.customer.id;
        if (sess.subscription) target.stripeSubscriptionId = typeof sess.subscription === 'string' ? sess.subscription : sess.subscription.id;
        target.cancelAtPeriodEnd = Boolean(subObj?.cancel_at_period_end);
        if (subObj?.current_period_end) {
          target.currentPeriodEnd = new Date(Number(subObj.current_period_end) * 1000).toISOString();
        }
        saveUsers(users);
        backupUserToStripe(target).catch(() => { });
        setSessionCookie(res, createSessionToken(target), req);
        return sendJson(res, 200, { ok: true, user: sanitizeUser(target), billing: computeBillingSummary(target, isLocalRequest(req)) });
      }
      return sendJson(res, 404, { ok: false, error: 'Matching account not found.' });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  // DIRECT 1-CLICK STRIPE SUBSCRIPTION CANCEL (Stops ALL recurring monthly charges immediately!)
  if (req.method === 'POST' && urlPath === '/api/billing/cancel') {
    try {
      const body = await readJsonBody(req).catch(() => ({}));
      const immediate = Boolean(body.immediate);
      const stripeKey = (process.env.STRIPE_SECRET_KEY || '').trim();
      const active = getActiveUser();
      if (!active) return sendJson(res, 401, { ok: false, error: 'Sign in first to manage your plan.' });
      if (!stripeKey) return sendJson(res, 400, { ok: false, error: 'Stripe is not configured.' });

      // Find EVERY active/trialing subscription on this customer (prevents any stray duplicate sub from charging!)
      const subIds = new Set();
      if (active.stripeSubscriptionId) subIds.add(active.stripeSubscriptionId);
      if (active.stripeCustomerId) {
        const listRes = await fetch(
          `https://api.stripe.com/v1/subscriptions?customer=${encodeURIComponent(active.stripeCustomerId)}&status=all&limit=20`,
          { headers: { Authorization: `Bearer ${stripeKey}` } }
        );
        const listData = await listRes.json().catch(() => ({}));
        if (listRes.ok && Array.isArray(listData?.data)) {
          listData.data.forEach((s) => {
            if (['active', 'trialing', 'past_due', 'incomplete'].includes(s.status)) subIds.add(s.id);
          });
        }
      }

      if (!subIds.size) {
        return sendJson(res, 400, { ok: false, error: 'No active Stripe subscription found to cancel.' });
      }

      let accessUntil = null;
      let canceledCount = 0;
      for (const sid of subIds) {
        if (immediate) {
          const delRes = await fetch(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(sid)}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${stripeKey}` },
          });
          if (delRes.ok) canceledCount++;
        } else {
          const updRes = await fetch(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(sid)}`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${stripeKey}`,
              'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: new URLSearchParams({ cancel_at_period_end: 'true' }),
          });
          const updData = await updRes.json().catch(() => ({}));
          if (!updRes.ok) {
            throw new Error(updData.error?.message || 'Stripe could not cancel subscription.');
          }
          canceledCount++;
          const endTs = updData.current_period_end || updData.trial_end;
          if (endTs) accessUntil = new Date(Number(endTs) * 1000).toISOString();
        }
      }

      const users = loadUsers();
      const target = users.find((u) => u.id === active.id);
      if (target) {
        if (immediate) {
          target.plan = 'none';
          target.subscriptionStatus = 'canceled';
          target.cancelAtPeriodEnd = false;
        } else {
          target.cancelAtPeriodEnd = true;
          if (accessUntil) target.currentPeriodEnd = accessUntil;
        }
        saveUsers(users);
        backupUserToStripe(target).catch(() => { });
        return sendJson(res, 200, {
          ok: true,
          canceledCount,
          immediate,
          accessUntil: target.currentPeriodEnd || target.trialEndsAt || null,
          user: sanitizeUser(target),
          billing: computeBillingSummary(target, isLocalRequest(req)),
        });
      }
      return sendJson(res, 200, { ok: true, canceledCount, immediate, accessUntil });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  // Undo scheduled cancellation (resume auto-renew on Stripe)
  if (req.method === 'POST' && urlPath === '/api/billing/resume') {
    try {
      const stripeKey = (process.env.STRIPE_SECRET_KEY || '').trim();
      const active = getActiveUser();
      if (!active?.stripeSubscriptionId || !stripeKey) {
        return sendJson(res, 400, { ok: false, error: 'No subscription found to resume.' });
      }
      const r = await fetch(`https://api.stripe.com/v1/subscriptions/${encodeURIComponent(active.stripeSubscriptionId)}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${stripeKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ cancel_at_period_end: 'false' }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error?.message || 'Could not resume subscription.');
      const users = loadUsers();
      const target = users.find((u) => u.id === active.id);
      if (target) {
        target.cancelAtPeriodEnd = false;
        if (d.status) target.subscriptionStatus = d.status;
        saveUsers(users);
        return sendJson(res, 200, { ok: true, user: sanitizeUser(target), billing: computeBillingSummary(target, isLocalRequest(req)) });
      }
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/billing/webhook') {
    try {
      const rawBuf = await new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        req.on('data', (c) => {
          total += c.length;
          if (total > 2 * 1024 * 1024) {
            reject(new Error('Webhook payload too large.'));
            req.destroy();
            return;
          }
          chunks.push(c);
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
      });
      const rawText = rawBuf.toString('utf8');
      const whSecret = (process.env.STRIPE_WEBHOOK_SECRET || '').trim();
      if (whSecret) {
        const sigHeader = String(req.headers['stripe-signature'] || '');
        const parts = Object.fromEntries(sigHeader.split(',').map((p) => p.split('=')));
        const expected = crypto.createHmac('sha256', whSecret).update(`${parts.t || ''}.${rawText}`).digest('hex');
        const a = Buffer.from(parts.v1 || '');
        const b = Buffer.from(expected);
        if (!parts.t || !parts.v1 || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          return sendJson(res, 400, { ok: false, error: 'Invalid Stripe webhook signature.' });
        }
      }
      const event = JSON.parse(rawText || '{}');
      const obj = event?.data?.object || {};
      const users = loadUsers();
      let changed = false;

      let updatedUser = null;
      if (event.type === 'checkout.session.completed') {
        if (obj.metadata?.payId && obj.payment_status === 'paid') {
          const allPayLinks = loadPayLinks();
          const pl = allPayLinks[obj.metadata.payId];
          if (pl) {
            pl.status = 'paid';
            pl.paidAt = new Date().toISOString();
            pl.stripeSessionId = obj.id || pl.stripeSessionId || '';
            savePayLinks(allPayLinks);
          }
        }
        const uid = obj.metadata?.userId;
        const planId = obj.metadata?.planId || 'pro';
        const custEmail = String(obj.customer_email || obj.customer_details?.email || '').trim().toLowerCase();
        const target = users.find((u) => (uid && u.id === uid) || (custEmail && String(u.email || '').toLowerCase() === custEmail));
        if (target) {
          target.plan = planId;
          target.subscriptionStatus = obj.payment_status === 'no_payment_required' ? 'trialing' : 'active';
          target.hadTrial = true;
          if (!target.trialEndsAt && target.subscriptionStatus === 'trialing') {
            target.trialEndsAt = new Date(Date.now() + TRIAL_DAYS * 86400000).toISOString();
          }
          if (obj.customer) target.stripeCustomerId = obj.customer;
          if (obj.subscription) target.stripeSubscriptionId = obj.subscription;
          changed = true;
          updatedUser = target;
        }
      } else if (event.type === 'invoice.payment_failed') {
        const target = users.find((u) => u.stripeCustomerId === obj.customer || u.stripeSubscriptionId === obj.subscription);
        if (target) {
          target.subscriptionStatus = 'past_due';
          changed = true;
          updatedUser = target;
        }
      } else if (event.type === 'invoice.paid') {
        const target = users.find((u) => u.stripeCustomerId === obj.customer || u.stripeSubscriptionId === obj.subscription);
        if (target && obj.subscription) {
          target.subscriptionStatus = 'active';
          if (target.plan === 'none') target.plan = 'pro';
          changed = true;
          updatedUser = target;
        }
      } else if (event.type === 'customer.subscription.updated' || event.type === 'customer.subscription.deleted') {
        const target = users.find((u) => u.stripeCustomerId === obj.customer || u.stripeSubscriptionId === obj.id);
        if (target) {
          target.subscriptionStatus = event.type === 'customer.subscription.deleted' ? 'canceled' : (obj.status || 'active');
          target.cancelAtPeriodEnd = event.type === 'customer.subscription.deleted' ? false : Boolean(obj.cancel_at_period_end);
          if (obj.current_period_end) target.currentPeriodEnd = new Date(Number(obj.current_period_end) * 1000).toISOString();
          if (obj.metadata?.planId) target.plan = obj.metadata.planId;
          if (obj.trial_end) target.trialEndsAt = new Date(Number(obj.trial_end) * 1000).toISOString();
          if (event.type === 'customer.subscription.deleted') target.plan = 'none';
          changed = true;
          updatedUser = target;
        }
      }
      if (changed) {
        saveUsers(users);
        if (updatedUser) backupUserToStripe(updatedUser).catch(() => { });
      }
      return sendJson(res, 200, { ok: true, received: true });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // =========================================================================
  // COMMAND CENTER HOME / TODAY DASHBOARD LIVE SUMMARY
  // =========================================================================
  if (req.method === 'GET' && urlPath === '/api/dashboard/today') {
    const todayIso = new Date().toISOString().slice(0, 10);
    const calEvents = loadCalendarEvents();
    const todayJobs = calEvents
      .filter((e) => e.date === todayIso)
      .sort((a, b) => String(a.startTime || '').localeCompare(String(b.startTime || '')));
    const upcomingJobs = calEvents
      .filter((e) => e.date > todayIso && e.status !== 'completed')
      .sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`))
      .slice(0, 5);
    const vaultItems = loadVaultIndex();
    const vaultFolders = loadVaultFolders();
    const intakeStore = loadJsonFile(INTAKE_FILE, { configs: {}, links: {}, leads: [] });
    const myLeads = (intakeStore.leads || []).filter((l) => belongsToActiveUser(l.ownerUserId));
    const recentLeads = myLeads.slice(0, 5);
    const recoveredTotal = vaultItems.reduce((s, x) => s + Number(x.recoveredDollars || 0), 0);
    const conn = loadConnections();
    const u = getActiveUser();
    return sendJson(res, 200, {
      ok: true,
      todayIso,
      todayJobs,
      upcomingJobs,
      stats: {
        todayCount: todayJobs.length,
        totalScheduled: calEvents.filter((e) => e.status !== 'completed').length,
        vaultItemsCount: vaultItems.length,
        vaultFoldersCount: vaultFolders.length,
        openLeadsCount: myLeads.filter((l) => l.status !== 'reviewed').length,
        recoveredDollars: recoveredTotal,
        hoursSaved: Number((vaultItems.length * 0.65).toFixed(1)),
      },
      recentLeads,
      recentVault: vaultItems.slice(0, 5),
      integrations: {
        gmailConnected: Boolean(conn.gmail?.accessToken),
        xeroConnected: Boolean(conn.xero?.accessToken),
        qboConnected: Boolean(conn.qbo?.accessToken && conn.qbo?.realmId),
      },
      billing: computeBillingSummary(u, isLocalRequest(req)),
    });
  }

  // =========================================================================
  // BACKEND ACCESS GUARD (Card Required for 7-Day Free Trial on Live Site)
  // =========================================================================
  if (
    Boolean((process.env.STRIPE_SECRET_KEY || '').trim()) &&
    !isLocalRequest(req) &&
    urlPath.startsWith('/api/') &&
    !urlPath.startsWith('/api/health') &&
    !urlPath.startsWith('/api/public-config') &&
    !urlPath.startsWith('/api/feedback/public') &&
    !urlPath.startsWith('/api/auth/') &&
    !urlPath.startsWith('/api/billing/') &&
    !urlPath.startsWith('/api/pay/') &&
    !urlPath.startsWith('/api/connect/status') &&
    !urlPath.startsWith('/api/connect/payouts/status') &&
    !urlPath.startsWith('/api/oauth/') &&
    !urlPath.startsWith('/api/intake/submit/') &&
    !/^\/api\/share\/[^/]+\/(approve|status)$/.test(urlPath) &&
    !/^\/api\/variation\/[^/]+\/respond$/.test(urlPath)
  ) {
    const activeBilling = computeBillingSummary(getActiveUser());
    if (!activeBilling.hasAccess) {
      return sendJson(res, 402, {
        ok: false,
        code: 'TRIAL_CARD_REQUIRED',
        error: 'Add a credit card to start your 7-day free trial ($0 due today, cancel anytime in 1 click).',
      });
    }
  }

  // Live Connection Tester
  if (req.method === 'POST' && urlPath === '/api/test-ai') {
    try {
      const body = await readJsonBody(req);
      const aiConfig = resolveAiConfig(body);
      const testModel = aiConfig.provider === 'gemini' && aiConfig.model === 'auto-pro-router' ? 'gemini-4-neon' : aiConfig.model;
      const result = await callVisionJson({
        ...aiConfig,
        model: testModel,
        promptText: 'Return ONLY JSON: {"status":"connected","message":"Live Vision AI is online"}',
        images: [],
      });
      return sendJson(res, 200, {
        ok: true,
        reply: result.message || 'SnapTrades AI is online',
      });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  const COMPOSIO_API_V3 = 'https://backend.composio.dev/api/v3';
  const COMPOSIO_API_V31 = 'https://backend.composio.dev/api/v3.1';
  const DEFAULT_COMPOSIO_MCP_URL = process.env.COMPOSIO_MCP_URL || 'https://connect.composio.dev/mcp';

  async function composioMcpCall({ mcpUrl, consumerKey, method, params = {}, sessionId = null }) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'x-consumer-api-key': consumerKey,
      ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
    };
    const res = await fetch(mcpUrl || DEFAULT_COMPOSIO_MCP_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params }),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`Composio MCP (${res.status}): ${text.slice(0, 260)}`);
    const sid = res.headers.get('mcp-session-id') || sessionId;
    // Handle both plain JSON and SSE-framed "data: {...}" responses
    let parsed = {};
    const sseLines = text.split(/\r?\n/).filter((l) => l.startsWith('data:'));
    if (sseLines.length) {
      parsed = JSON.parse(sseLines[sseLines.length - 1].replace(/^data:\s*/, ''));
    } else if (text.trim()) {
      parsed = JSON.parse(text);
    }
    if (parsed.error) throw new Error(`Composio MCP error: ${parsed.error.message || JSON.stringify(parsed.error)}`);
    return { result: parsed.result, sessionId: sid };
  }

  async function composioFetch(baseUrl, endpoint, apiKey, options = {}) {
    const res = await fetch(`${baseUrl}${endpoint}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        ...(options.headers || {}),
      },
    });
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
    if (!res.ok) {
      const msg = data?.error?.message || data?.message || data?.detail || text.slice(0, 260) || `HTTP ${res.status}`;
      throw new Error(`Composio (${res.status}): ${msg}`);
    }
    return data;
  }

  async function composioEnsureAuthConfig(apiKey, toolkitSlug) {
    const list = await composioFetch(
      COMPOSIO_API_V3,
      `/auth_configs?toolkit_slug=${encodeURIComponent(toolkitSlug)}`,
      apiKey
    );
    const items = Array.isArray(list.items) ? list.items : Array.isArray(list) ? list : [];
    const existing = items.find((c) => {
      const slug = (c.toolkit?.slug || c.toolkit_slug || '').toLowerCase();
      return slug === toolkitSlug.toLowerCase() && (c.status || 'ENABLED').toUpperCase() !== 'DISABLED';
    });
    if (existing?.id) return existing.id;

    const created = await composioFetch(COMPOSIO_API_V3, '/auth_configs', apiKey, {
      method: 'POST',
      body: JSON.stringify({
        toolkit: { slug: toolkitSlug },
        auth_config: {
          name: `SiteSnap ${toolkitSlug}`,
          type: 'use_composio_managed_auth',
        },
      }),
    });
    const id = created?.auth_config?.id || created?.id;
    if (!id) throw new Error(`Could not create Composio auth config for ${toolkitSlug}.`);
    return id;
  }

  async function composioListConnections(apiKey, userId) {
    const data = await composioFetch(
      COMPOSIO_API_V3,
      `/connected_accounts?user_ids=${encodeURIComponent(userId)}`,
      apiKey
    );
    const items = Array.isArray(data.items) ? data.items : Array.isArray(data) ? data : [];
    const byToolkit = {};
    for (const acc of items) {
      const slug = (acc.toolkit?.slug || acc.toolkit_slug || acc.appName || '').toLowerCase();
      if (!slug) continue;
      const status = String(acc.status || '').toUpperCase();
      if (!byToolkit[slug] || status === 'ACTIVE') {
        byToolkit[slug] = {
          id: acc.id,
          status: status || 'UNKNOWN',
          connected: status === 'ACTIVE',
        };
      }
    }
    return byToolkit;
  }

  // Live 2-Stage 4-Agent Vision Analyzer
  if (req.method === 'POST' && urlPath === '/api/analyze') {
    try {
      const body = await readJsonBody(req);
      const aiConfig = resolveAiConfig(body);
      const {
        mode = 'all_in_one',
        audience = 'property_manager',
        paperworkImages = [],
        sitePhotos = [],
        voiceNote = '',
        profile = {},
      } = body;

      if (!paperworkImages.length && !sitePhotos.length && !String(voiceNote).trim()) {
        return sendJson(res, 400, { ok: false, error: 'Upload paperwork, site photos, or enter a job note first.' });
      }

      const report = await runLiveMultiAgentPipeline({
        aiConfig,
        mode,
        audience,
        paperworkImages,
        sitePhotos,
        voiceNote,
        profile,
      });

      return sendJson(res, 200, {
        ok: true,
        report,
      });
    } catch (err) {
      const status = err.message.includes('not configured') ? 400 : 502;
      return sendJson(res, status, { ok: false, error: err.message || 'Live AI analysis failed.' });
    }
  }

  // Live Nano Banana 3 Image Studio (Trade Logo, Visual Upsell Preview, Pro Before/After Ad Graphic)
  if (req.method === 'POST' && urlPath === '/api/image/generate') {
    try {
      const body = await readJsonBody(req);
      const apiKey = String(body.apiKey || process.env.GEMINI_API_KEY || '').trim();
      if (!apiKey) {
        return sendJson(res, 400, { ok: false, error: 'AI service key is required to generate graphics.' });
      }
      const { kind = 'logo', profile = {}, report = {}, images = [], customPrompt = '' } = body;
      const biz = profile.businessName || 'Trade Services';
      const trade = profile.tradeType || 'Property Maintenance';
      const accent = profile.accentColor || '#d97706';

      let promptText = '';
      if (kind === 'logo') {
        const userIdea = String(customPrompt || '').trim();
        const isEditingExisting = Array.isArray(images) && images.length > 0;
        if (isEditingExisting && userIdea) {
          promptText = `USE THE ATTACHED UPLOADED/EXISTING LOGO AS THE STARTING DESIGN AND REDESIGN / EDIT IT EXACTLY AS REQUESTED BY THE USER.
STRICT USER INSTRUCTION (OBEY EVERY SINGLE DETAIL LITERALLY): "${userIdea}".
Keep the recognizable core brand identity of "${biz}" (${trade}) from the attached logo except for every change, upgrade, colour, icon, text, or style the user asked for. Produce an ultra-sharp, centered, high-resolution agency-grade logo suitable for invoices, work vans, uniforms, and websites.`;
        } else if (isEditingExisting) {
          promptText = `REDESIGN AND UPGRADE THE ATTACHED UPLOADED LOGO / SKETCH INTO AN ULTRA-SHARP, MODERN, STUDIO-QUALITY PROFESSIONAL LOGO for "${biz}" (${trade}).
Preserve the original logo's core symbol, concept, and readable text, but dramatically upgrade the line precision, geometry, lighting/contrast, typography, and polish to agency-grade vector quality. Centered square layout, razor-sharp edges, ready for invoices, work vans, uniforms, and client portals.`;
        } else if (userIdea) {
          promptText = `STRICT USER LOGO REQUEST — FOLLOW EVERY SINGLE DETAIL LITERALLY AND EXACTLY AS DESCRIBED:
"${userIdea}"

Context (ONLY use where the user didn't specify their own colours/text/style):
- Business Name: "${biz}"
- Trade: "${trade}"
- Fallback accent color (ONLY if user didn't pick colours): ${accent}

RULES:
1. Obey EVERY specific icon, animal/mascot, object, colour, background, shape, font style, and text requested by the user — NEVER ignore or replace what the user asked for with generic icons.
2. Clean, ultra-sharp, centered square professional logo design, studio vector quality, crisp edges, ready for invoices, work vans, uniforms, and websites.`;
        } else {
          promptText = `Design a clean, ultra-sharp, modern vector-style square emblem logo for an Australian "${trade}" trade company named "${biz}". Primary accent color ${accent} on a deep charcoal dark-navy background. Crisp industrial icon mark representing ${trade}, minimal geometric style, balanced composition, clean flat design, NO small unreadable text, suitable for invoices, work vans, and branded PDF headers.`;
        }
      } else if (kind === 'upsell_preview') {
        const upTitle = report.upsellOpportunity?.title || 'Recommended Trade Upgrade';
        const upReason = report.upsellOpportunity?.reason || '';
        promptText = `Using the attached real site photo, create a realistic, natural-lighting illustrative preview showing how this exact space/fixture would look AFTER completing the recommended upgrade: "${upTitle}" (${upReason}). Preserve the exact room, cabinetry, walls, and camera angle from the photo—only realistically upgrade the specific worn/old component to look newly installed, tidy, and professional. Photorealistic trade photography, no text overlays.`;
      } else if (kind === 'social_ad') {
        const headline = customPrompt || report.socialPost?.headline || report.jobTitle || 'Before & After Transformation';
        const suburb = report.suburbOnly || 'Local Area';
        const phone = profile.phone || '';
        promptText = `Create a sleek, high-converting 16:9 Before & After social media marketing graphic for "${biz}" (${trade}) serving ${suburb}. Incorporate the attached real Before and After job photos side-by-side cleanly with bold high-contrast "BEFORE" (red tag) and "AFTER" (emerald green tag) badges, modern industrial dark slate banner framing with ${accent} accent stripe, clean headline "${headline}", suburb badge "${suburb}" (DO NOT invent any street number), and clean bottom brand strip "${biz}${phone ? ' • ' + phone : ''}". Agency-quality Facebook & Google Business Profile ad design.`;
      } else {
        promptText = customPrompt || 'Create a clean professional trade showcase graphic.';
      }

      const generated = await callNanoBanana3({ apiKey, promptText, images });
      return sendJson(res, 200, { ok: true, ...generated });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message || 'AI logo studio generation failed.' });
    }
  }

  // Real Live AI Co-Pilot Refinement
  if (req.method === 'POST' && urlPath === '/api/refine') {
    try {
      const body = await readJsonBody(req);
      const aiConfig = resolveAiConfig(body);
      const { report, instruction = '', profile = {} } = body;
      if (!report || !instruction.trim()) {
        return sendJson(res, 400, { ok: false, error: 'Missing report or instruction.' });
      }
      const updated = await refineReportLive({ aiConfig, report, instruction, profile });
      return sendJson(res, 200, {
        ok: true,
        provider: aiConfig.provider,
        model: aiConfig.model,
        report: updated,
      });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message || 'Live AI refinement failed.' });
    }
  }

  // Real Live 5 PM Batch Multi-Job Processor
  if (req.method === 'POST' && urlPath === '/api/batch') {
    try {
      const body = await readJsonBody(req);
      const aiConfig = resolveAiConfig(body);
      const { jobs = [], profile = {}, audience = 'property_manager' } = body;
      if (!jobs.length) return sendJson(res, 400, { ok: false, error: 'Batch queue is empty.' });

      const results = [];
      for (const j of jobs) {
        const report = await runLiveMultiAgentPipeline({
          aiConfig,
          mode: j.mode || 'paperwork_only',
          audience: j.audience || audience,
          paperworkImages: j.paperworkImages || [],
          sitePhotos: j.sitePhotos || [],
          voiceNote: j.voiceNote || '',
          profile,
          isBatch: true,
        });
        results.push({
          tempId: j.tempId,
          report,
          sitePhotos: j.sitePhotos || [],
          paperworkImages: j.paperworkImages || [],
        });
      }
      return sendJson(res, 200, {
        ok: true,
        provider: aiConfig.provider,
        model: aiConfig.model,
        results,
      });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message || 'Batch processing failed.' });
    }
  }

  // =========================================================================
  // 7 SUPER-ADVANCED LIVE GEMINI 4 NEON TRADE TIME-SAVERS
  // =========================================================================

  // 1. Single "Can't Resist" Quote Engine (with Checklist + AI Live Editing)
  if (req.method === 'POST' && urlPath === '/api/tools/quote') {
    try {
      const body = await readJsonBody(req);
      const aiConfig = resolveAiConfig(body);
      const {
        inquiryNote = '',
        scopeItems = [],
        images = [],
        profile = {},
        audience = 'homeowner',
        targetPrice = '',
        bonusOffer = '',
        availability = '',
        tone = 'warm_closer',
        existingQuote = null,
        instruction = '',
      } = body;

      // Live AI Edit / Refine mode for an existing generated quote
      if (existingQuote && String(instruction || '').trim()) {
        const refinePrompt = `You are Australia's #1 Trade Quote Copywriter editing an existing single professional quote for "${profile.businessName || 'Trade Services'}".
EXISTING QUOTE JSON:
${JSON.stringify(existingQuote)}

TRADIE'S EXACT EDIT INSTRUCTION:
"${String(instruction).trim()}"

RULES:
- Apply ONLY the edits requested (keep lineItems qty & unitPrice accurate in AUD ex GST).
- Keep all other untouched fields, quoteRef, and client details intact.
- Never invent fake reviews, ratings, testimonials, awards, or street addresses.
Return ONLY the complete updated JSON object matching the exact same schema.`;
        const updated = await callVisionJson({ ...aiConfig, promptText: refinePrompt, images: [] });
        return sendJson(res, 200, { ok: true, quote: updated });
      }

      const cleanScopeItems = Array.isArray(scopeItems)
        ? scopeItems
          .map((it) => ({
            task: String(it?.task || '').trim(),
            price: it?.price !== '' && it?.price !== null && it?.price !== undefined ? Number(String(it.price).replace(/[^0-9.]/g, '')) || 0 : 0,
          }))
          .filter((it) => it.task)
        : [];
      const scopeSum = cleanScopeItems.reduce((s, it) => s + (it.price > 0 ? it.price : 0), 0);

      if (!inquiryNote.trim() && !cleanScopeItems.length && !images.length) {
        return sendJson(res, 400, { ok: false, error: 'Add items to your list, drop customer photos, or enter your quote notes first.' });
      }
      const markup = Number(profile.materialMarkupPct ?? 35);
      const hourly = Number(profile.hourlyRate ?? 125);
      const callout = Number(profile.calloutFee ?? 95);
      const today = new Date().toISOString().slice(0, 10);
      const cleanTarget = String(targetPrice || '').trim();
      const targetNum = Number(cleanTarget.replace(/[^0-9.]/g, '')) || 0;
      const bizName = profile.businessName || 'Our Trade Team';
      const tradeType = profile.tradeType || 'Trade Services';
      const licenseText = profile.license ? `Licence/ABN: ${profile.license}` : 'Qualified Australian Tradesperson';

      const scopeListText = cleanScopeItems.length
        ? `\nTRADIE'S EXACT JOB LIST (MANDATORY — TURN EVERY SINGLE ITEM INTO A PROFESSIONAL, OUTCOME-FOCUSED LINE ITEM):\n${cleanScopeItems.map((it, idx) => `${idx + 1}. ${it.task}${it.price > 0 ? ` — EXACT UNIT PRICE $${it.price.toFixed(2)} ex GST` : ' — (estimate realistic AUD ex GST price)'}`).join('\n')}${scopeSum > 0 ? `\nChecklist Priced Subtotal: $${scopeSum.toFixed(2)} ex GST` : ''}\n`
        : '';

      const toneGuide = {
        warm_closer: 'Warm, reassuring, plain-English Australian tone that makes a homeowner feel completely safe and excited to say YES today — zero pushy salesman jargon.',
        straight_shooter: 'Sharp, direct, no-fluff tradie tone — crystal-clear scope, fixed prices, fast turnaround, instant confidence.',
        premium_white_glove: 'Refined, high-end service tone emphasizing craftsmanship, longevity, spotless handover, and peace of mind.',
        strata_corporate: 'Crisp, accountable, compliance-focused tone built to get fast approval from property managers, strata committees, and facility managers.',
      }[tone] || 'Warm, reassuring, plain-English Australian tone.';

      const qRule = getCountryRule(profile.country || getActiveCountry(profile));
      const priceRule = targetNum > 0
        ? `EXACT TOTAL PRICE ANCHOR (MANDATORY): Make the sum of lineItems (qty × unitPrice ex ${qRule.taxName}) equal EXACTLY ${qRule.symbol}${targetNum.toFixed(2)} ex ${qRule.taxName} (${qRule.symbol}${(targetNum * (1 + qRule.defaultTaxRate / 100)).toFixed(2)} inc ${qRule.defaultTaxRate}% ${qRule.taxName}). Never undercut or exceed this target.`
        : scopeSum > 0
          ? `KEEP EVERY PRICED ITEM FROM THE ${qRule.tradieWord.toUpperCase()}'S LIST AT ITS EXACT DOLLAR/POUND PRICE (ex ${qRule.taxName}). Only estimate realistic ${qRule.name} (${qRule.currency} ex ${qRule.taxName}) prices for items left unpriced.`
          : `No fixed target price given — price realistically for ${qRule.name} (${qRule.currency} ex ${qRule.taxName}) using Callout ${qRule.symbol}${callout}, Labour ${qRule.symbol}${hourly}/hr, Material Markup ${markup}%. If a price was written in notes, make lineItems total match it.`;

      const promptText = `You are ${qRule.name}'s #1 High-Converting Trade Quote Copywriter for "${bizName}" (${tradeType}).
Country: ${qRule.name} | Currency: ${qRule.currency} (${qRule.symbol}) | Tax: ${qRule.taxName} (${qRule.defaultTaxRate}% default)
${licenseText} | Phone: ${profile.phone || ''} | Email: ${profile.email || ''} | Audience: ${audience} | Date: ${today}.
Writing Style: ${toneGuide}
${buildStrictTradeRule(tradeType)}
${scopeListText}
TRADIE'S ROUGH QUOTE / EXTRA NOTES:
${inquiryNote ? `"${inquiryNote}"` : cleanScopeItems.length ? '(Use the job list above!)' : '(Read directly from attached customer photos/screenshots)'}

${priceRule}
${bonusOffer.trim() ? `REAL BONUS / SWEETENER TO FEATURE (exact, do not exaggerate): "${bonusOffer.trim()}"` : ''}
${availability.trim() ? `REAL AVAILABILITY / SCHEDULE NOTE: "${availability.trim()}"` : ''}

YOUR MISSION:
Turn the tradie's job list into **ONE single, clear, professional, "CAN'T RESIST" quote** (NOT multiple tiers/options!) that wins the job fast — using honest sales psychology (clarity, outcome benefits, risk reversal, spotless professionalism, effortless 1-line YES approval).

CRITICAL INTEGRITY RULES:
- Return ONE single quote with itemized "lineItems" — NO "tiers" array!
- NEVER invent fake star ratings, fake review counts, fake testimonials, fake "20 years experience", fake awards, or fake street addresses (use "To be confirmed" if absent).
- NEVER invent discounts or warranties that contradict what the tradie wrote.
- Rewrite every rough task into crisp, **outcome-focused line item descriptions** matching ${tradeType} (what it DOES for the client — e.g. "Supply & complete requested ${tradeType} work with clean, durable finish & full handover check" instead of rough shorthand).
- Make accepting absurdly easy (1 short line to reply YES).

Return ONLY valid JSON:
{
  "quoteRef": "Q-${today.replace(/-/g, '').slice(2)}-01",
  "date": "${today}",
  "validDays": 14,
  "clientName": "Extracted client name or 'Valued Client'",
  "clientContact": "Extracted email/phone or ''",
  "propertyAddress": "Extracted address or 'To be confirmed'",
  "jobTitle": "Magnetic outcome-focused headline tailored strictly to ${tradeType}",
  "heroPitch": "2-3 warm, persuasive sentences reflecting the client's exact job, the clean result they'll enjoy, and why getting it sorted properly saves money & headaches.",
  "costOfWaiting": "1 honest, practical sentence explaining why delaying this job typically causes bigger disruption, damage, or higher repair costs later.",
  "estimatedTime": "e.g. 2-3 hrs",
  "warranty": "e.g. 2-Year Workmanship",
  "taxRate": 10,
  "lineItems": [
    { "description": "Professional outcome-focused line item", "qty": 1, "unitPrice": 280.00 }
  ],
  "whyUs": [
    { "icon": "🛡️", "title": "Short trust title", "detail": "1 crisp factual line (e.g. fixed written price, licensed Aussie workmanship, zero mess left behind, clear communication)" }
  ],
  "guaranteeTitle": "Our Straight-Up No-Headache Guarantee",
  "guaranteeText": "2 short sentences promising fixed-price transparency (no surprise charges without approval), tidy site clean-up, and solid workmanship backing.",
  "bonusBanner": "${bonusOffer.trim() ? bonusOffer.trim() : 'Fixed-Price Protection — Any unexpected extra work is always discussed & approved with you FIRST.'}",
  "nextStepCta": "Simply reply YES to this quote — we'll confirm your booking time straight away.",
  "inclusions": ["Clean-up and removal of old fittings/packaging", "Full safety & function test before handover", "Fixed transparent pricing as quoted"],
  "exclusions": ["Hidden structural, asbestos, or concealed issues outside the visible work area", "Extra work requested on-site (always quoted clearly first before starting)"],
  "clientEmail": {
    "subject": "Irresistible, clear email subject line with job outcome & client name",
    "body": "Punchy, warm, easy-to-scan email (short paragraphs!) summarizing the work, exact total (ex & inc GST), any bonus/availability, and ending with a 1-line easy YES reply CTA."
  },
  "clientSms": "SUPER-ADVANCED, IRRESISTIBLE, READY-TO-PASTE AUSSIE QUOTE SMS formatted cleanly for a phone screen (short lines + line breaks using \\n + ✓ checkmarks — NEVER a wall of text!). Include: (1) Warm greeting using client name, (2) Short outcome hook, (3) 2-4 crisp ✓ benefit bullets covering EVERY item from the tradie's list, (4) Exact fixed price ($ ex GST / $ inc GST), (5) Real guarantee + bonus/availability if provided, (6) Frictionless 1-word close ('Reply YES to lock it in 👍'), (7) Sign-off with business name & phone/licence if provided. ZERO fake reviews, ratings or spammy hype!",
  "quickSms": "Ultra-punchy 3-4 line SMS version (short, natural Aussie tradie voice) with the exact job scope, fixed total (inc GST), workmanship guarantee, and frictionless 'Reply YES to book it in' close.",
  "followUpSms": "Warm, zero-pressure 48-hour Aussie follow-up SMS that rescues ghosted quotes — mentions their specific job briefly, offers to answer any quick question, and gently notes next week's schedule is filling up."
}`;

      const fairUse = checkAiFairUse(req, 'jobs');
      if (!fairUse.ok) return sendJson(res, 429, { ok: false, error: fairUse.error });
      const formattedImgs = images.map((img, i) => ({ dataUrl: img.dataUrl, contextLabel: `INQUIRY IMAGE #${i + 1} (${img.name || 'photo.jpg'})` }));
      const quote = await callVisionJson({ ...aiConfig, promptText, images: formattedImgs });
      const billing = consumeFreeSandboxJob(req);
      return sendJson(res, 200, { ok: true, quote, ...(billing ? { billing } : {}) });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  // 2. Morning Crew Run Sheet & Combined Wholesaler Pick-List
  if (req.method === 'POST' && urlPath === '/api/tools/runsheet') {
    try {
      const body = await readJsonBody(req);
      const aiConfig = resolveAiConfig(body);
      const { crews = 'Van 1 (Lead Tech)', notes = '', images = [], date = '' } = body;
      if (!notes.trim() && !images.length) {
        return sendJson(res, 400, { ok: false, error: 'Drop tomorrow’s work order photos/screenshots or paste job details first.' });
      }
      const runDate = date || new Date(Date.now() + 86400000).toISOString().slice(0, 10);
      const promptText = `You are SiteSnap's Trade Dispatch & Operations AI.
Available Crews / Vans: ${crews}
Run Date: ${runDate}
Work Orders / Notes: ${notes ? `"${notes}"` : '(Extract all jobs from the attached work order images)'}

Read EVERY job from the images and notes. Group and sequence jobs logically by suburb/geography to minimize driving, balance stops evenly across the listed crews, pull every gate code, tenant phone, special warning, and pre-approved cap, and compile ONE combined Morning Wholesaler Pick-List across all jobs so nobody makes a second hardware-store trip.

Return ONLY valid JSON:
{
  "runDate": "${runDate}",
  "dispatchSummary": "1-2 sentence overview of total stops, routing logic & key alerts.",
  "masterPickList": [
    { "item": "Material / part", "totalQty": "Qty", "forJobs": "WO#s", "supplierHint": "Wholesaler / Van Stock" }
  ],
  "crewSheets": [
    {
      "crewName": "Van 1",
      "stops": [
        {
          "order": 1,
          "timeWindow": "8:00 AM – 9:30 AM",
          "workOrderRef": "WO#",
          "address": "Full address",
          "suburb": "Suburb",
          "contactAndAccess": "Tenant name, phone, gate/lockbox code",
          "scope": "Clear brief of job",
          "partsNeeded": ["Part 1", "Part 2"],
          "watchOuts": "Spending cap, pets, parking, shut-off note"
        }
      ],
      "smsBrief": "Clean ready-to-paste WhatsApp/SMS morning rundown for this tech."
    }
  ]
}`;
      const formattedImgs = images.map((img, i) => ({ dataUrl: img.dataUrl, contextLabel: `WORK ORDER #${i + 1} (${img.name || 'wo.jpg'})` }));
      const runsheet = await callVisionJson({ ...aiConfig, promptText, images: formattedImgs });
      return sendJson(res, 200, { ok: true, runsheet });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  // 3. Blueprint / Scope -> Material Takeoff & Wastage Calculator
  if (req.method === 'POST' && urlPath === '/api/tools/takeoff') {
    try {
      const body = await readJsonBody(req);
      const aiConfig = resolveAiConfig(body);
      const { tradeType = 'General Trade', scope = '', wastagePct = 10, supplier = 'Trade Desk', images = [] } = body;
      if (!scope.trim() && !images.length) {
        return sendJson(res, 400, { ok: false, error: 'Upload a plan/sketch/photo or enter room/fence dimensions first.' });
      }
      const promptText = `You are SiteSnap's Quantity Surveyor & Material Takeoff AI for ${tradeType}.
Wastage Buffer: ${wastagePct}% | Target Supplier: ${supplier}
Job Dimensions / Scope: ${scope ? `"${scope}"` : '(Read measurements & counts directly from attached floorplan/photo)'}

Calculate exact primary materials with ${wastagePct}% wastage included, PLUS catch every commonly forgotten secondary consumable (fixings, screws, primer, adhesive, tape, sealant, clips, spacers) so the tradie does ZERO extra hardware-store runs. Flag any missing dimensions clearly under "assumptionsToVerify".

Return ONLY valid JSON:
{
  "projectTitle": "Short title",
  "wastagePct": ${Number(wastagePct) || 10},
  "measurementSummary": "Clear breakdown of area/linear lengths calculated.",
  "primaryMaterials": [
    { "item": "Material description", "netQty": "10", "withWastageQty": "11", "unit": "sheets/m/L/boxes", "notes": "Spec / colour / grade" }
  ],
  "forgottenConsumables": [
    { "item": "Consumable often missed", "qty": "1", "whyNeeded": "Prevents extra trip" }
  ],
  "assumptionsToVerify": ["Any dimension or spec the tradie should double-check before ordering"],
  "supplierOrderText": "Clean copy-paste SMS/email order ready to send straight to ${supplier}.",
  "orderCsv": "Item,Quantity,Unit,Notes\\n..."
}`;
      const formattedImgs = images.map((img, i) => ({ dataUrl: img.dataUrl, contextLabel: `PLAN / SITE PHOTO #${i + 1} (${img.name || 'plan.jpg'})` }));
      const takeoff = await callVisionJson({ ...aiConfig, promptText, images: formattedImgs });
      return sendJson(res, 200, { ok: true, takeoff });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  // 4. 15-Second "While You're Here..." Scope Variation + Live Approval Link
  if (req.method === 'POST' && urlPath === '/api/tools/variation') {
    try {
      const body = await readJsonBody(req);
      const aiConfig = resolveAiConfig(body);
      const { clientName = '', propertyAddress = '', extraWork = '', extraPrice = '', scheduleImpact = '', photoDataUrl = '', profile = {} } = body;
      if (!extraWork.trim()) {
        return sendJson(res, 400, { ok: false, error: 'Describe the extra work requested on site first.' });
      }
      const varRef = `VAR-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const promptText = `You are SiteSnap's Trade Variation Protector AI for "${profile.businessName || 'Trade Business'}".
Client: ${clientName || 'Client'} | Property: ${propertyAddress || 'Current Job Site'} | Extra Price: ${extraPrice || 'TBC'} | Schedule Impact: ${scheduleImpact || 'Same visit'}
Extra Work Requested On-Site: "${extraWork}"

Turn this into a crystal-clear, polite, zero-ambiguity Scope Variation Confirmation that protects the tradie from end-of-job billing disputes.

Return ONLY valid JSON:
{
  "variationRef": "${varRef}",
  "title": "Short title of extra work",
  "clientName": "${clientName || 'Client'}",
  "propertyAddress": "${propertyAddress || 'Current Job Site'}",
  "scopeDescription": "Clear 2-3 sentence plain-English confirmation of the extra work requested outside the original quote.",
  "extraPrice": "${extraPrice || 'To be confirmed'}",
  "priceNote": "Fixed addition ex GST (outside original quote)",
  "scheduleImpact": "${scheduleImpact || 'Completed during current visit'}",
  "exclusions": "Any brief boundary clarification.",
  "approvalSms": "Polite 2-sentence SMS asking the client to reply YES or tap the link to approve before proceeding.",
  "approvalEmail": { "subject": "Confirmation of Extra Work — ${varRef}", "body": "Crisp polite email confirmation." }
}`;
      const imgs = photoDataUrl ? [{ dataUrl: photoDataUrl, contextLabel: 'ON-SITE VARIATION PHOTO' }] : [];
      const variation = await callVisionJson({ ...aiConfig, promptText, images: imgs });

      // Automatically save live shareable approval link /v/:id
      const store = loadJsonFile(VARIATIONS_FILE, {});
      store[varRef] = {
        varId: varRef,
        createdAt: new Date().toISOString(),
        approvedAt: null,
        approvedBy: null,
        declinedAt: null,
        variation,
        profile,
        photoDataUrl: photoDataUrl || '',
      };
      saveJsonFile(VARIATIONS_FILE, store);
      const baseUrl = getPublicBaseUrl(req);
      const bizSlug = slugifyBusiness(profile?.businessName);
      const approvalUrl = bizSlug ? `${baseUrl}/${bizSlug}/variation/${varRef}` : `${baseUrl}/v/${varRef}`;
      variation.approvalSms = `${variation.approvalSms}\nApprove in 1 tap: ${approvalUrl}`;

      const varPhotos = photoDataUrl ? persistVaultImages(varRef, [{ name: 'variation.jpg', tag: 'Variation', dataUrl: photoDataUrl }], 'var') : [];
      upsertVaultEntry({
        id: varRef,
        kind: 'variation_link',
        title: variation.title || 'Scope Variation',
        ref: varRef,
        clientName: variation.clientName || 'Client',
        address: variation.propertyAddress || '',
        amount: variation.extraPrice || '',
        status: 'Awaiting Approval',
        sentLinks: [{ label: 'Variation Approval Link', url: approvalUrl }],
        photos: varPhotos,
        summary: variation.scopeDescription || '',
      });

      return sendJson(res, 200, { ok: true, varId: varRef, approvalUrl, variation });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  // Live Variation Portal (/:biz/variation/:varId or /v/:varId), Respond & Status
  const varPortalMatch = urlPath.match(/^(?:\/[a-z0-9-]+\/variation|\/v)\/([^/]+)$/);
  if (req.method === 'GET' && varPortalMatch) {
    const varId = decodeURIComponent(varPortalMatch[1]);
    const entry = loadJsonFile(VARIATIONS_FILE, {})[varId];
    if (!entry) return sendHtml(res, 404, '<h1>Variation link not found.</h1>');
    return sendHtml(res, 200, renderVariationPortalHtml(varId, entry));
  }
  const varRespondMatch = urlPath.match(/^\/api\/variation\/([^/]+)\/respond$/);
  if (req.method === 'POST' && varRespondMatch) {
    const varId = decodeURIComponent(varRespondMatch[1]);
    const body = await readJsonBody(req);
    const store = loadJsonFile(VARIATIONS_FILE, {});
    const entry = store[varId];
    if (!entry) return sendJson(res, 404, { ok: false, error: 'Variation not found' });
    if (body.decision === 'approved') {
      entry.approvedAt = new Date().toISOString();
      entry.approvedBy = String(body.name || 'Client').slice(0, 80);
    } else {
      entry.declinedAt = new Date().toISOString();
    }
    saveJsonFile(VARIATIONS_FILE, store);
    return sendJson(res, 200, { ok: true, approvedAt: entry.approvedAt, approvedBy: entry.approvedBy, declinedAt: entry.declinedAt });
  }
  const varStatusMatch = urlPath.match(/^\/api\/variation\/([^/]+)\/status$/);
  if (req.method === 'GET' && varStatusMatch) {
    const varId = decodeURIComponent(varStatusMatch[1]);
    const entry = loadJsonFile(VARIATIONS_FILE, {})[varId];
    if (!entry) return sendJson(res, 404, { ok: false, error: 'Not found' });
    return sendJson(res, 200, { ok: true, approvedAt: entry.approvedAt, approvedBy: entry.approvedBy, declinedAt: entry.declinedAt });
  }

  // 5. Customer Photo Request Portal (/:bizSlug/request/:linkId — photos & details stay saved inside the link!)
  if (req.method === 'POST' && urlPath === '/api/intake/config') {
    try {
      const body = await readJsonBody(req);
      const bizName = String(body.businessName || '').trim();
      const slug = slugifyBusiness(body.slug || bizName);
      if (!slug) {
        return sendJson(res, 400, { ok: false, error: 'Enter your Business Name first so it appears in your customer link.' });
      }
      const store = loadJsonFile(INTAKE_FILE, { configs: {}, links: {}, leads: [] });
      if (!store.links) store.links = {};
      store.configs[slug] = {
        slug,
        businessName: bizName || slug,
        tradeType: body.tradeType || 'General Trade',
        accentColor: body.accentColor || '#d97706',
        logoDataUrl: typeof body.logoDataUrl === 'string' && body.logoDataUrl.startsWith('data:image/') ? body.logoDataUrl : '',
        priceBands: body.priceBands || 'Small repair: $180–$380 | Medium job: $450–$1,400 | Major install: $1,500–$4,500+',
        minBudget: Number(body.minBudget || 200),
      };

      const baseUrl = getPublicBaseUrl(req);
      const isMissedCall = Boolean(body.isMissedCall);
      const customerFor = isMissedCall ? '' : String(body.customerName || '').trim();
      const custPart = isMissedCall ? 'callback' : (slugifyBusiness(customerFor).slice(0, 18) || 'job');
      // Guarantee a brand-new, unique link ID every single time Generate Link is clicked
      let linkId = '';
      do {
        const uniqueSuffix = `${Date.now().toString(36).slice(-4)}${crypto.randomBytes(3).toString('hex')}`;
        linkId = `${custPart}-${uniqueSuffix}`.toLowerCase();
      } while (store.links[linkId]);
      const intakeUrl = `${baseUrl}/${slug}/request/${linkId}`;
      const smsInvite = `Hi${customerFor ? ' ' + customerFor : ''}! To save you time and get you an accurate quote fast, tap this link to drop a few photos & tell us what you need done:\n${intakeUrl}\n— ${store.configs[slug].businessName}`;

      store.links[linkId] = {
        linkId,
        slug,
        ownerUserId: getActiveUser()?.id || '',
        ...store.configs[slug],
        isMissedCall,
        label: isMissedCall ? 'Missed-Call Auto-Reply Link' : '',
        customerName: customerFor,
        url: intakeUrl,
        smsInvite,
        createdAt: new Date().toISOString(),
        submissions: [],
      };
      saveJsonFile(INTAKE_FILE, store);

      // Save every generated customer link permanently into the Job Vault
      upsertVaultEntry({
        id: linkId,
        kind: 'customer_link',
        title: isMissedCall
          ? `${store.configs[slug].businessName} — Missed-Call Photo Link`
          : (customerFor ? `${customerFor} — Customer Job Link` : `${store.configs[slug].businessName} — Customer Job Link`),
        ref: linkId.toUpperCase(),
        clientName: isMissedCall ? 'Missed Call Auto-Reply' : (customerFor || 'Awaiting Customer'),
        address: '',
        status: 'Link Sent (Awaiting Customer)',
        sentLinks: [{ label: 'Customer Job Link (Photos & Details Stay Inside)', url: intakeUrl }],
        smsInvite,
        photos: [],
        summary: 'Waiting for customer to add photos & describe what they need done.',
      });

      return sendJson(res, 200, {
        ok: true,
        slug,
        linkId,
        vaultId: linkId,
        intakeUrl,
        smsInvite,
        whatsappUrl: `https://wa.me/?text=${encodeURIComponent(smsInvite)}`,
        config: store.configs[slug],
      });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (req.method === 'GET' && urlPath === '/api/intake/leads') {
    const store = loadJsonFile(INTAKE_FILE, { configs: {}, links: {}, leads: [] });
    const leads = (store.leads || []).filter((l) => belongsToActiveUser(l.ownerUserId));
    const links = Object.fromEntries(Object.entries(store.links || {}).filter(([, lnk]) => belongsToActiveUser(lnk.ownerUserId)));
    return sendJson(res, 200, { ok: true, leads, configs: store.configs || {}, links });
  }

  if (req.method === 'GET' && urlPath === '/api/intake/links') {
    const store = loadJsonFile(INTAKE_FILE, { configs: {}, links: {}, leads: [] });
    const links = Object.values(store.links || {})
      .filter((lnk) => belongsToActiveUser(lnk.ownerUserId))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return sendJson(res, 200, { ok: true, links });
  }

  const delLinkMatch = urlPath.match(/^\/api\/intake\/links\/([^/]+)$/);
  if (req.method === 'DELETE' && delLinkMatch) {
    const linkId = safeDecode(delLinkMatch[1]);
    const store = loadJsonFile(INTAKE_FILE, { configs: {}, links: {}, leads: [] });
    const existingLink = store.links?.[linkId] || null;
    if (existingLink && !belongsToActiveUser(existingLink.ownerUserId)) {
      return sendJson(res, 403, { ok: false, error: 'You do not have permission to delete this link.' });
    }
    const removedLink = existingLink;
    const removedLeads = (store.leads || []).filter((l) => l.linkId === linkId);
    if (store.links && store.links[linkId]) {
      delete store.links[linkId];
    }
    store.leads = (store.leads || []).filter((l) => l.linkId !== linkId);
    saveJsonFile(INTAKE_FILE, store);
    if (removedLink) {
      moveToRecycleBin({
        binType: 'intake_link',
        title: removedLink.label || `Customer Link (${linkId})`,
        subtitle: [removedLink.businessName, removedLeads.length ? `${removedLeads.length} submission(s)` : ''].filter(Boolean).join(' • '),
        category: 'Customer Link',
        icon: '🔗',
        originalId: linkId,
        payload: { linkId, link: removedLink, leads: removedLeads },
      });
    }
    // Keep saved Vault record intact until tradie deletes it in Vault
    const vList = loadVaultIndex();
    const vItem = vList.find((x) => x.id === linkId);
    if (vItem) {
      vItem.status = 'Link Closed (Saved in Vault)';
      vItem.updatedAt = new Date().toISOString();
      saveVaultIndex(vList);
    }
    return sendJson(res, 200, { ok: true, deleted: linkId, movedToBin: Boolean(removedLink) });
  }

  const delLeadMatch = urlPath.match(/^\/api\/intake\/leads\/([^/]+)$/);
  if (req.method === 'DELETE' && delLeadMatch) {
    const leadId = safeDecode(delLeadMatch[1]);
    const store = loadJsonFile(INTAKE_FILE, { configs: {}, links: {}, leads: [] });
    const existingLead = (store.leads || []).find((l) => l.id === leadId) || null;
    if (existingLead && !belongsToActiveUser(existingLead.ownerUserId)) {
      return sendJson(res, 403, { ok: false, error: 'You do not have permission to delete this request.' });
    }
    const removedLead = existingLead;
    store.leads = (store.leads || []).filter((l) => l.id !== leadId);
    saveJsonFile(INTAKE_FILE, store);
    if (removedLead) {
      moveToRecycleBin({
        binType: 'intake_lead',
        title: `${removedLead.clientName || removedLead.name || 'Customer'} — ${removedLead.address || removedLead.suburb || 'Job Request'}`,
        subtitle: (removedLead.description || '').slice(0, 110),
        category: 'Customer Request',
        icon: '📥',
        originalId: leadId,
        payload: { lead: removedLead },
      });
    }
    return sendJson(res, 200, { ok: true, deleted: leadId, movedToBin: Boolean(removedLead) });
  }

  // Per-job customer link where customer photos & text stay saved inside the link: /:bizSlug/request/:linkId
  const intakeLinkMatch = urlPath.match(/^\/([a-z0-9-]+)\/(?:request|intake)\/([a-z0-9-]+)$/);
  if (req.method === 'GET' && intakeLinkMatch) {
    const slug = decodeURIComponent(intakeLinkMatch[1]);
    const linkId = decodeURIComponent(intakeLinkMatch[2]);
    const store = loadJsonFile(INTAKE_FILE, { configs: {}, links: {}, leads: [] });
    const linkObj = store.links?.[linkId] || null;
    if (!linkObj) {
      return sendHtml(
        res,
        404,
        '<!DOCTYPE html><html><body style="margin:0;background:#0b0f14;color:#f3f6fa;font-family:Arial,sans-serif;display:grid;place-items:center;min-height:100vh;padding:24px"><div style="max-width:440px;text-align:center;background:#141c26;border:1px solid #253344;border-radius:14px;padding:28px"><h2 style="margin:0 0 8px">Link No Longer Active</h2><p style="color:#98a8bc;margin:0">This customer job link has been closed or deleted by the business.</p></div></body></html>'
      );
    }
    return sendHtml(res, 200, renderPublicIntakePortalHtml(slug, linkObj, linkObj.customerName || '', linkObj));
  }

  const intakePageMatch = urlPath.match(/^\/(?:intake|request)\/([^/]+)$/) || urlPath.match(/^\/([a-z0-9-]+)\/(?:request|intake)$/);
  if (req.method === 'GET' && intakePageMatch) {
    const slug = decodeURIComponent(intakePageMatch[1]);
    const parsedUrl = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
    const customerNameHint = (parsedUrl.searchParams.get('for') || '').slice(0, 60);
    const store = loadJsonFile(INTAKE_FILE, { configs: {}, links: {}, leads: [] });
    const cfg = store.configs[slug] || { businessName: 'Trade Services', priceBands: '' };
    return sendHtml(res, 200, renderPublicIntakePortalHtml(slug, cfg, customerNameHint, null));
  }

  const intakeSubmitMatch = urlPath.match(/^\/api\/intake\/([^/]+)\/submit$/);
  if (req.method === 'POST' && intakeSubmitMatch) {
    try {
      const slug = decodeURIComponent(intakeSubmitMatch[1]);
      const body = await readJsonBody(req);
      const linkId = String(body.linkId || '').trim();
      const store = loadJsonFile(INTAKE_FILE, { configs: {}, links: {}, leads: [] });
      if (!store.links) store.links = {};
      const linkObj = linkId ? store.links[linkId] : null;
      const cfg = linkObj || store.configs[slug] || { businessName: 'Trade Services', tradeType: 'Trade', priceBands: '', minBudget: 200 };
      const aiConfig = resolveAiConfig({});
      const promptText = `You are SiteSnap's PRIVATE Internal Job Reviewer AI assisting the tradie at "${cfg.businessName}" (${cfg.tradeType}).
IMPORTANT: Nothing you write is sent to the customer automatically — the tradie will review the customer's photos, their text, and your private notes FIRST before deciding what to reply or quote.

Tradie's Internal Price Bands: ${cfg.priceBands} (Min economical budget: $${cfg.minBudget}).
Customer Submission:
- Name: ${body.name} | Suburb/Address: ${body.suburb || 'Unspecified'} | Contact: ${body.contact || 'Unspecified'}
- Budget Stated: ${body.budget || 'Not stated'} | Preferred Time: ${body.preferredSlot || 'Flexible'}
- What Customer Wrote: "${body.description}"

Inspect EVERY attached customer photo and their description carefully. Give the tradie:
1. A PRIVATE internal rough estimate range (for the tradie's eyes only).
2. Specific questions or risks the tradie should check before quoting (e.g., access, hidden damage, dimensions, materials).
3. A polite DRAFT reply for the tradie to review/edit/approve before sending.
4. A polite "Decline / Pass" draft in case the tradie decides not to take the job.

Return ONLY valid JSON:
{
  "privateBallparkForTradie": "$350 – $650 (private AI suggestion for tradie review)",
  "qualification": "Strong Lead" | "Needs Tradie Check" | "Low Budget / Tire-Kicker Risk",
  "urgency": "High" | "Medium" | "Low",
  "tradieBrief": "2-3 sentence private summary of what is visible in the photos, scope, and likely time/parts.",
  "questionsForTradieToConfirm": ["Question/check 1 before quoting", "Question/check 2"],
  "draftReplyForApproval": "Polite draft SMS/WhatsApp reply for the tradie to approve before sending to the customer.",
  "politeDeclineDraft": "Polite 2-sentence decline message if the tradie chooses to pass."
}`;
      const imgs = (body.photos || []).map((p, i) => ({ dataUrl: p.dataUrl, contextLabel: `CUSTOMER PHOTO #${i + 1}` }));
      const aiAssessment = await callVisionJson({ ...aiConfig, promptText, images: imgs });

      const savedPhotos = (body.photos || []).slice(0, 6).map((p, i) => ({
        name: p.name || `customer-photo-${i + 1}.jpg`,
        dataUrl: p.dataUrl,
      }));
      const vaultId = linkId || `lead-${Date.now().toString(36)}`;
      const ownerUid = String(linkObj?.ownerUserId || getActiveUser()?.id || '').trim();
      const runInOwner = (fn) => (ownerUid ? requestContext.run({ userId: ownerUid, user: null }, fn) : fn());
      const uniquePrefix = `customer-${Date.now().toString(36)}`;
      const vaultPhotos = runInOwner(() => persistVaultImages(vaultId, savedPhotos, uniquePrefix));
      const baseUrl = getPublicBaseUrl(req);
      const linkUrl = linkObj?.url || (linkId ? `${baseUrl}/${slug}/request/${linkId}` : `${baseUrl}/${slug}/request`);

      const submissionRecord = {
        submittedAt: new Date().toISOString(),
        name: body.name,
        contact: body.contact || '',
        suburb: body.suburb || '',
        description: body.description || '',
        budget: body.budget || '',
        preferredSlot: body.preferredSlot || '',
        photos: vaultPhotos,
      };

      // Keep images & what the customer needs permanently INSIDE the link itself!
      if (linkObj) {
        if (!Array.isArray(linkObj.submissions)) linkObj.submissions = [];
        linkObj.submissions.push(submissionRecord);
        linkObj.customerName = body.name || linkObj.customerName;
      }

      const lead = {
        id: `lead-${Date.now().toString(36)}`,
        ownerUserId: ownerUid,
        linkId: linkId || '',
        linkUrl,
        createdAt: new Date().toISOString(),
        status: 'awaiting_tradie_approval',
        slug,
        name: body.name,
        contact: body.contact || '',
        suburb: body.suburb || '',
        description: body.description,
        budget: body.budget || '',
        preferredSlot: body.preferredSlot || '',
        photoCount: vaultPhotos.length,
        photos: vaultPhotos.map((vp, i) => ({ ...vp, dataUrl: savedPhotos[i]?.dataUrl || vp.url })),
        aiAssessment,
      };
      store.leads.unshift(lead);
      saveJsonFile(INTAKE_FILE, store);

      // Update the owning tradie's private Vault entry so link, photos & text live together securely
      runInOwner(() => {
        const existingVault = loadVaultIndex().find((x) => x.id === vaultId);
        const combinedPhotos = [...(existingVault?.photos || []), ...vaultPhotos];
        const combinedSummary = linkObj
          ? linkObj.submissions.map((s) => s.description).filter(Boolean).join('\n\n')
          : lead.description;

        upsertVaultEntry({
          id: vaultId,
          kind: linkId ? 'customer_link' : 'customer_submission',
          title: `${lead.name} — ${lead.suburb || 'Customer Job Request'}`,
          ref: vaultId.toUpperCase(),
          clientName: lead.name,
          contact: lead.contact,
          address: lead.suburb || '',
          status: `Customer Submitted (${combinedPhotos.length} photo${combinedPhotos.length === 1 ? '' : 's'})`,
          sentLinks: [{ label: 'Customer Job Link (Photos & Details Inside)', url: linkUrl }],
          smsInvite: linkObj?.smsInvite || existingVault?.smsInvite || '',
          photos: combinedPhotos,
          summary: combinedSummary,
          aiBrief: aiAssessment.tradieBrief || '',
          amount: aiAssessment.privateBallparkForTradie || '',
        });
      });

      // Do NOT expose private AI ballpark or assessment to the customer response
      return sendJson(res, 200, { ok: true, id: lead.id, linkId, linkUrl, status: 'received_for_tradie_review' });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/intake/leads/status') {
    try {
      const body = await readJsonBody(req);
      const store = loadJsonFile(INTAKE_FILE, { configs: {}, leads: [] });
      const lead = (store.leads || []).find((l) => l.id === body.id);
      if (!lead) return sendJson(res, 404, { ok: false, error: 'Lead not found' });
      if (!belongsToActiveUser(lead.ownerUserId)) {
        return sendJson(res, 403, { ok: false, error: 'Not authorized to update this lead.' });
      }
      lead.status = String(body.status || 'approved_by_tradie');
      lead.reviewedAt = new Date().toISOString();
      saveJsonFile(INTAKE_FILE, store);
      return sendJson(res, 200, { ok: true, lead });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // 7. Branded Invoice Creator (Receipt / Notes -> Structured Editable Invoice + Exact Totals + Email/SMS)
  if (req.method === 'POST' && urlPath === '/api/tools/invoice') {
    try {
      const fairUseInv = checkAiFairUse(req, 'jobs');
      if (!fairUseInv.ok) return sendJson(res, 429, { ok: false, error: fairUseInv.error });
      const body = await readJsonBody(req);
      const aiConfig = resolveAiConfig(body);
      const {
        notes = '',
        images = [],
        profile = {},
        clientName = '',
        clientEmail = '',
        propertyAddress = '',
        invoiceNumber = '',
        issueDate = new Date().toISOString().slice(0, 10),
        dueDays = 7,
        taxRate = 10,
        payment = null,
        paymentDetails = '',
      } = body;
      if (!notes.trim() && !images.length) {
        return sendJson(res, 400, { ok: false, error: 'Drop receipts/work orders or enter job notes to build an invoice.' });
      }
      const markup = Number(profile.materialMarkupPct ?? 35);
      const hourly = Number(profile.hourlyRate ?? 125);
      const callout = Number(profile.calloutFee ?? 95);
      const invRule = getCountryRule(profile.country || getActiveCountry(profile));
      const invNo = invoiceNumber.trim() || `INV-${Date.now().toString().slice(-5)}`;
      const promptText = `You are SnapTrades's Trade Invoice Assistant for "${profile.businessName || 'Trade Services'}" (${profile.tradeType || 'Trade'}, tech: ${profile.techName || 'Technician'}) operating in ${invRule.name} (${invRule.currency}, ${invRule.symbol}, ${invRule.taxName}, ${invRule.bizIdLabel}).
${buildStrictTradeRule(profile.tradeType || 'Trade Services')}
Pricing defaults: Callout Fee ${invRule.symbol}${callout}, Hourly Labour ${invRule.symbol}${hourly}/hr, Parts Markup +${markup}%.
Known inputs (use if provided, or extract from receipts/notes):
- Invoice #: ${invNo} | Issue Date: ${issueDate} | Due in: ${dueDays} days | ${invRule.taxName} Rate: ${taxRate}%
- Client: ${clientName || 'extract if visible'} | Email: ${clientEmail || 'extract if visible'} | Address: ${propertyAddress || 'extract if visible'}
- Payment details: ${paymentDetails || profile.paymentDetails || 'Include on invoice'}
- Rough Notes / Job Details: "${notes || '(See attached receipt / work order images)'}"

Read EVERY attached receipt/work order photo and the tradie's rough description.
1. Rewrite the tradie's rough notes into a crisp, clear, professional "workDescription" (2–4 client-ready sentences describing what was diagnosed, supplied, installed/repaired, tested, and handed over cleanly — zero slang or typos, sounding like an established trade business).
2. Extract every billable line item (callout, labour hours, parts/materials with +${markup}% markup applied to receipt costs, consumables/disposal if mentioned) with clean professional trade wording for every line item description.

Return ONLY valid JSON:
{
  "invoiceNumber": "${invNo}",
  "jobTitle": "Short clear professional job title for invoice header",
  "workDescription": "Clear, professional client-ready summary of all work carried out, tested, and completed on site.",
  "clientName": "Client or agency name",
  "clientEmail": "client@email.com or empty string",
  "propertyAddress": "Job site address",
  "issueDate": "${issueDate}",
  "dueDate": "YYYY-MM-DD",
  "lineItems": [
    { "description": "Service callout, site attendance & fault diagnostics", "qty": 1, "unitPrice": ${callout} },
    { "description": "Licensed trade labour — repair, installation & handover testing", "qty": 2, "unitPrice": ${hourly} }
  ],
  "notes": "Thank you for your business. Please use invoice number as payment reference.",
  "clientEmailDraft": {
    "subject": "Invoice ${invNo} — ...",
    "body": "Polite, clear email with job summary, total due, due date, and payment reference."
  },
  "clientSmsDraft": "Short polite SMS with invoice #, total, and due date."
}`;
      const imgs = images.map((img, i) => ({ dataUrl: img.dataUrl, contextLabel: `INVOICE SOURCE #${i + 1}` }));
      const raw = await callVisionJson({ ...aiConfig, promptText, images: imgs });
      const items = (Array.isArray(raw.lineItems) ? raw.lineItems : []).map((li) => ({
        description: String(li.description || 'Trade Item').trim(),
        qty: Math.max(0, Number(li.qty ?? 1) || 0),
        unitPrice: Math.max(0, parseMoney(li.unitPrice)),
      }));
      const subtotal = items.reduce((s, li) => s + li.qty * li.unitPrice, 0);
      const rate = Math.max(0, Number(taxRate ?? 10) || 0);
      const taxAmount = Number(((subtotal * rate) / 100).toFixed(2));
      const total = Number((subtotal + taxAmount).toFixed(2));

      const dueDt = new Date(issueDate + 'T00:00:00');
      if (!Number.isNaN(dueDt.getTime())) dueDt.setDate(dueDt.getDate() + (Number(dueDays) || 7));
      const fallbackDue = Number.isNaN(dueDt.getTime()) ? issueDate : dueDt.toISOString().slice(0, 10);

      const invoice = {
        invoiceNumber: raw.invoiceNumber || invNo,
        jobTitle: raw.jobTitle || 'Trade Services Invoice',
        workDescription: raw.workDescription || '',
        clientName: clientName || raw.clientName || '',
        clientEmail: clientEmail || raw.clientEmail || '',
        propertyAddress: propertyAddress || raw.propertyAddress || '',
        issueDate: raw.issueDate || issueDate,
        dueDate: raw.dueDate || fallbackDue,
        taxRate: rate,
        lineItems: items,
        subtotal: Number(subtotal.toFixed(2)),
        taxAmount,
        total,
        paymentDetails: paymentDetails || profile.paymentDetails || '',
        notes: raw.notes || `Please use ${invNo} as your payment reference. Thank you for your business!`,
        clientEmailDraft: raw.clientEmailDraft || {
          subject: `Invoice ${invNo} — ${raw.jobTitle || 'Completed Work'}`,
          body: `Hi ${clientName || raw.clientName || 'there'},\n\nPlease find attached Invoice ${invNo} for ${formatMoney(total)} (due ${raw.dueDate || fallbackDue}).\n\nThanks,\n${profile.businessName || ''}`,
        },
        clientSmsDraft: raw.clientSmsDraft || `Hi ${clientName || raw.clientName || 'there'}, your invoice ${invNo} for ${formatMoney(total)} is ready (due ${raw.dueDate || fallbackDue}). Thanks — ${profile.businessName || ''}`,
      };
      const billingInv = consumeFreeSandboxJob(req);
      return sendJson(res, 200, { ok: true, invoice, ...(billingInv ? { billing: billingInv } : {}) });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  // =========================================================================
  // 10. SUPER-ADVANCED AUTONOMOUS AI TRADE AGENT (MULTI-STEP TOOL EXECUTOR)
  // =========================================================================
  // =========================================================================
  // 12B. 1-CLICK "PAY INVOICE NOW" (STRIPE CONNECT EXPRESS — AU & US)
  // =========================================================================
  function loadPayLinks() {
    const d = loadJsonFile(PAY_LINKS_FILE, {});
    return d && typeof d === 'object' ? d : {};
  }
  function savePayLinks(map) {
    saveJsonFile(PAY_LINKS_FILE, map);
  }
  function getConnectFeePct() {
    const raw = process.env.STRIPE_CONNECT_FEE_PCT;
    if (raw === undefined || String(raw).trim() === '') return 1.0;
    const n = Number(raw);
    if (!Number.isFinite(n)) return 1.0;
    return Math.min(10, Math.max(0, n));
  }
  function getActiveConnectAccountRecord() {
    const active = getActiveUser();
    if (active) {
      return {
        mode: 'user',
        userId: active.id,
        country: normalizeCountry(active.country || active.profile?.country || 'AU'),
        email: active.email || '',
        businessName: active.businessName || active.profile?.businessName || 'Trade Business',
        accountId: active.stripeConnectAccountId || '',
        chargesEnabled: Boolean(active.stripeConnectChargesEnabled),
        payoutsEnabled: Boolean(active.stripeConnectPayoutsEnabled),
        detailsSubmitted: Boolean(active.stripeConnectDetailsSubmitted),
      };
    }
    const conn = loadConnections();
    return {
      mode: 'local',
      userId: '',
      country: getActiveCountry(),
      email: '',
      businessName: 'Trade Business',
      accountId: conn.stripeConnectAccountId || '',
      chargesEnabled: Boolean(conn.stripeConnectChargesEnabled),
      payoutsEnabled: Boolean(conn.stripeConnectPayoutsEnabled),
      detailsSubmitted: Boolean(conn.stripeConnectDetailsSubmitted),
    };
  }
  function saveConnectAccountRecord(patch) {
    const active = getActiveUser();
    if (active) {
      const users = loadUsers();
      const target = users.find((u) => u.id === active.id);
      if (target) {
        Object.assign(target, patch);
        saveUsers(users);
        backupUserToStripe(target).catch(() => { });
      }
      return;
    }
    const conn = loadConnections();
    Object.assign(conn, patch);
    saveConnections(conn);
  }

  if (req.method === 'GET' && urlPath === '/api/connect/payouts/status') {
    const stripeKey = (process.env.STRIPE_SECRET_KEY || '').trim();
    const rec = getActiveConnectAccountRecord();
    const rule = getCountryRule(rec.country);
    let { accountId, chargesEnabled, payoutsEnabled, detailsSubmitted } = rec;
    if (accountId && stripeKey) {
      try {
        const sRes = await fetch(`https://api.stripe.com/v1/accounts/${encodeURIComponent(accountId)}`, {
          headers: { Authorization: `Bearer ${stripeKey}` },
        });
        const sData = await sRes.json().catch(() => ({}));
        if (sRes.ok && sData.id) {
          chargesEnabled = Boolean(sData.charges_enabled);
          payoutsEnabled = Boolean(sData.payouts_enabled);
          detailsSubmitted = Boolean(sData.details_submitted);
          saveConnectAccountRecord({
            stripeConnectChargesEnabled: chargesEnabled,
            stripeConnectPayoutsEnabled: payoutsEnabled,
            stripeConnectDetailsSubmitted: detailsSubmitted,
          });
        }
      } catch { /* keep cached flags */ }
    }
    return sendJson(res, 200, {
      ok: true,
      stripeConfigured: Boolean(stripeKey),
      connected: Boolean(accountId && chargesEnabled),
      accountId: accountId || '',
      chargesEnabled,
      payoutsEnabled,
      detailsSubmitted,
      feePct: getConnectFeePct(),
      country: rule.code,
      currency: rule.currency,
    });
  }

  if (req.method === 'POST' && urlPath === '/api/connect/payouts/onboard') {
    try {
      const stripeKey = (process.env.STRIPE_SECRET_KEY || '').trim();
      if (!stripeKey) {
        return sendJson(res, 400, {
          ok: false,
          code: 'STRIPE_NOT_CONFIGURED',
          error: 'Card & Apple Pay is temporarily unavailable — please try again shortly.',
        });
      }
      const active = getActiveUser();
      if (!active && !isLocalRequest(req)) {
        return sendJson(res, 401, { ok: false, error: 'Please sign in first to enable Card & Apple Pay.' });
      }
      const rec = getActiveConnectAccountRecord();
      let accountId = rec.accountId;
      if (!accountId) {
        const createParams = new URLSearchParams({
          type: 'standard',
          country: rec.country === 'US' ? 'US' : 'AU',
        });
        if (rec.email) createParams.set('email', rec.email);
        const aRes = await fetch('https://api.stripe.com/v1/accounts', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${stripeKey}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: createParams,
        });
        const aData = await aRes.json().catch(() => ({}));
        if (!aRes.ok || !aData.id) {
          return sendJson(res, 502, { ok: false, error: aData.error?.message || 'Could not start payout setup.' });
        }
        accountId = aData.id;
        saveConnectAccountRecord({
          stripeConnectAccountId: accountId,
          stripeConnectChargesEnabled: Boolean(aData.charges_enabled),
          stripeConnectPayoutsEnabled: Boolean(aData.payouts_enabled),
          stripeConnectDetailsSubmitted: Boolean(aData.details_submitted),
        });
      }
      const baseUrl = getPublicBaseUrl(req);
      const linkParams = new URLSearchParams({
        account: accountId,
        refresh_url: `${baseUrl}/?connect_payouts=refresh`,
        return_url: `${baseUrl}/?connect_payouts=return`,
        type: 'account_onboarding',
      });
      const lRes = await fetch('https://api.stripe.com/v1/account_links', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${stripeKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: linkParams,
      });
      const lData = await lRes.json().catch(() => ({}));
      if (!lRes.ok || !lData.url) {
        return sendJson(res, 502, { ok: false, error: lData.error?.message || 'Could not create Stripe onboarding link.' });
      }
      return sendJson(res, 200, { ok: true, url: lData.url, accountId });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/connect/payouts/dashboard') {
    try {
      const stripeKey = (process.env.STRIPE_SECRET_KEY || '').trim();
      const rec = getActiveConnectAccountRecord();
      if (!stripeKey || !rec.accountId) {
        return sendJson(res, 400, { ok: false, error: 'Card & Apple Pay is not connected yet.' });
      }
      const baseUrl = getPublicBaseUrl(req);
      const lRes = await fetch('https://api.stripe.com/v1/account_links', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${stripeKey}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          account: rec.accountId,
          refresh_url: `${baseUrl}/?connect_payouts=refresh`,
          return_url: `${baseUrl}/?connect_payouts=return`,
          type: 'account_onboarding',
        }),
      });
      const lData = await lRes.json().catch(() => ({}));
      if (!lRes.ok || !lData.url) {
        return sendJson(res, 502, { ok: false, error: lData.error?.message || 'Could not open payout dashboard.' });
      }
      return sendJson(res, 200, { ok: true, url: lData.url });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/pay-links/create') {
    try {
      const body = await readJsonBody(req);
      const inv = body.invoice && typeof body.invoice === 'object' ? body.invoice : {};
      const profile = body.profile && typeof body.profile === 'object' ? body.profile : {};
      const total = Number(inv.total || 0);
      if (!Number.isFinite(total) || total < 1) {
        return sendJson(res, 400, { ok: false, error: 'Invoice total must be at least $1.00 to create a Pay Now link.' });
      }
      const acct = getActiveConnectAccountRecord();
      if (!acct.accountId || !acct.chargesEnabled) {
        return sendJson(res, 400, {
          ok: false,
          code: 'PAYOUTS_NOT_CONNECTED',
          error: 'Enable Card & Apple Pay in Business Profile first (takes 2 minutes).',
        });
      }
      const invCountry = normalizeCountry(inv.country || profile.country || acct.country || 'AU');
      const rule = getCountryRule(invCountry);
      const amountCents = Math.round(total * 100);
      const feePct = getConnectFeePct();
      const applicationFeeCents = Math.round(amountCents * (feePct / 100));
      const payId = `pay_${crypto.randomBytes(8).toString('hex')}`;
      const lineItems = (Array.isArray(inv.lineItems) ? inv.lineItems : []).map((li) => ({
        description: String(li.description || 'Trade Work').trim(),
        qty: Number(li.qty || 1),
        unitPrice: Number(li.unitPrice || 0),
      }));
      const all = loadPayLinks();
      all[payId] = {
        payId,
        ownerUserId: acct.userId || '',
        stripeConnectAccountId: acct.accountId,
        businessName: String(profile.businessName || acct.businessName || 'Trade Business').trim(),
        businessContact: [profile.phone, profile.email].filter(Boolean).join(' · '),
        invoiceNumber: String(inv.invoiceNumber || payId).trim(),
        jobTitle: String(inv.jobTitle || 'Trade Services Invoice').trim(),
        clientName: String(inv.clientName || '').trim(),
        propertyAddress: String(inv.propertyAddress || '').trim(),
        issueDate: String(inv.issueDate || new Date().toISOString().slice(0, 10)),
        dueDate: String(inv.dueDate || '').trim(),
        lineItems,
        subtotal: Number(inv.subtotal || total),
        taxRate: Number(inv.taxRate || 0),
        taxAmount: Number(inv.taxAmount || 0),
        total: Number(total.toFixed(2)),
        amountCents,
        feePct,
        applicationFeeCents,
        country: rule.code,
        currency: rule.stripeCurrency,
        currencyCode: rule.currency,
        status: 'unpaid',
        paidAt: null,
        createdAt: new Date().toISOString(),
      };
      savePayLinks(all);
      const payUrl = `${getPublicBaseUrl(req)}/pay/${payId}`;
      return sendJson(res, 200, {
        ok: true,
        payId,
        payUrl,
        status: 'unpaid',
        amountCents,
        currency: rule.currency,
        feePct,
      });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  const payStatusMatch = urlPath.match(/^\/api\/pay-links\/([a-zA-Z0-9_-]+)\/status$/);
  if (req.method === 'GET' && payStatusMatch) {
    const payId = payStatusMatch[1];
    const all = loadPayLinks();
    const rec = all[payId];
    if (!rec) return sendJson(res, 404, { ok: false, error: 'Payment link not found.' });
    const active = getActiveUser();
    if (rec.ownerUserId && rec.ownerUserId !== active?.id && !isLocalRequest(req)) {
      return sendJson(res, 403, { ok: false, error: 'Not authorised for this payment link.' });
    }
    return sendJson(res, 200, {
      ok: true,
      payId: rec.payId,
      status: rec.status || 'unpaid',
      paidAt: rec.paidAt || null,
      total: rec.total,
      currency: rec.currencyCode || String(rec.currency || 'AUD').toUpperCase(),
      invoiceNumber: rec.invoiceNumber,
    });
  }

  const payPageMatch = urlPath.match(/^\/pay\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'GET' && payPageMatch) {
    const payId = payPageMatch[1];
    const all = loadPayLinks();
    const rec = all[payId];
    if (!rec) {
      return sendHtml(
        res,
        404,
        '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment Link Not Found</title></head><body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#f1f5f9;padding:40px 18px;text-align:center"><div style="max-width:440px;margin:0 auto;background:#fff;padding:28px;border-radius:14px;border:1px solid #cbd5e1"><h2 style="margin:0 0 8px">Invoice Link Not Found</h2><p style="color:#475569;margin:0">Please contact your contractor for an updated payment link.</p></div></body></html>',
      );
    }
    const parsedUrl = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
    const paidFlag = parsedUrl.searchParams.get('paid');
    const sessionId = parsedUrl.searchParams.get('session_id');
    const stripeKey = (process.env.STRIPE_SECRET_KEY || '').trim();
    if (paidFlag === '1' && sessionId && stripeKey && rec.status !== 'paid') {
      try {
        const sRes = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
          headers: {
            Authorization: `Bearer ${stripeKey}`,
            'Stripe-Account': rec.stripeConnectAccountId,
          },
        });
        const sData = await sRes.json().catch(() => ({}));
        if (sRes.ok && sData.payment_status === 'paid' && (!sData.metadata?.payId || sData.metadata.payId === payId)) {
          rec.status = 'paid';
          rec.paidAt = new Date().toISOString();
          rec.stripeSessionId = sessionId;
          savePayLinks(all);
        }
      } catch { /* ignore verify failure */ }
    }
    const rule = getCountryRule(rec.country || 'AU');
    const money = (n) => `${rule.symbol}${(Number(n) || 0).toFixed(2)}`;
    const isPaid = rec.status === 'paid';
    const cancelled = parsedUrl.searchParams.get('cancelled') === '1';
    const linesHtml = (rec.lineItems || [])
      .map(
        (li) =>
          `<tr><td style="padding:10px 8px;border-bottom:1px solid #e2e8f0">${escapeHtml(li.description)}</td><td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;text-align:right">${escapeHtml(li.qty)}</td><td style="padding:10px 8px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700">${money((Number(li.qty) || 0) * (Number(li.unitPrice) || 0))}</td></tr>`,
      )
      .join('');
    return sendHtml(
      res,
      200,
      `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Pay Invoice ${escapeHtml(rec.invoiceNumber)} — ${escapeHtml(rec.businessName)}</title>
  <style>
    body{margin:0;background:#f1f5f9;color:#0f172a;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Inter,Arial,sans-serif;padding:24px 14px}
    .card{max-width:560px;margin:0 auto;background:#fff;border:1px solid #cbd5e1;border-radius:16px;padding:24px;box-shadow:0 12px 30px rgba(15,23,42,.08)}
    .head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;border-bottom:2px solid #f59e0b;padding-bottom:14px;margin-bottom:16px}
    .biz{font-size:20px;font-weight:800;margin:0}
    .meta{font-size:12.5px;color:#475569;margin-top:3px}
    .inv-badge{text-align:right}
    .inv-badge .t{font-size:11px;font-weight:800;color:#92400e;letter-spacing:.06em;text-transform:uppercase}
    .inv-badge .n{font-size:16px;font-weight:800}
    table{width:100%;border-collapse:collapse;font-size:13.5px;margin:12px 0}
    th{text-align:left;font-size:11px;text-transform:uppercase;color:#64748b;padding:8px;border-bottom:1px solid #cbd5e1}
    th.r{text-align:right}
    .totals{margin-left:auto;max-width:240px;font-size:13.5px;display:grid;gap:6px;margin-top:8px}
    .totals div{display:flex;justify-content:space-between}
    .totals .grand{font-size:18px;font-weight:900;border-top:2px solid #0f172a;padding-top:8px;margin-top:4px}
    .pay-btn{width:100%;border:none;background:#16a34a;color:#fff;font-size:16px;font-weight:800;padding:15px 18px;border-radius:12px;cursor:pointer;margin-top:18px}
    .pay-btn:disabled{opacity:.65;cursor:not-allowed}
    .paid-box{margin-top:18px;background:#ecfdf5;border:1px solid #10b981;color:#065f46;border-radius:12px;padding:14px;text-align:center;font-weight:800;font-size:15px}
    .warn-box{margin-top:12px;background:#fffbeb;border:1px solid #f59e0b;color:#92400e;border-radius:10px;padding:10px 12px;font-size:13px}
    .err{margin-top:10px;color:#b91c1c;font-size:13px;font-weight:600;display:none;text-align:center}
    .foot{margin-top:20px;padding-top:12px;border-top:1px solid #e2e8f0;text-align:center;font-size:11.5px;color:#64748b}
  </style>
</head>
<body>
  <div class="card">
    <div class="head">
      <div>
        <h1 class="biz">${escapeHtml(rec.businessName)}</h1>
        ${rec.businessContact ? `<div class="meta">${escapeHtml(rec.businessContact)}</div>` : ''}
      </div>
      <div class="inv-badge">
        <div class="t">${escapeHtml(rule.invoiceDocTitle)}</div>
        <div class="n">${escapeHtml(rec.invoiceNumber)}</div>
        ${rec.dueDate ? `<div class="meta">Due ${escapeHtml(rec.dueDate)}</div>` : ''}
      </div>
    </div>
    ${rec.clientName || rec.propertyAddress ? `<div style="font-size:13px;color:#334155;margin-bottom:10px"><strong>Bill To:</strong> ${escapeHtml([rec.clientName, rec.propertyAddress].filter(Boolean).join(' — '))}</div>` : ''}
    ${rec.jobTitle ? `<div style="font-size:14.5px;font-weight:700;margin-bottom:6px">${escapeHtml(rec.jobTitle)}</div>` : ''}
    ${linesHtml ? `<table><thead><tr><th>Description</th><th class="r">Qty</th><th class="r">Amount</th></tr></thead><tbody>${linesHtml}</tbody></table>` : ''}
    <div class="totals">
      <div><span>Subtotal</span><strong>${money(rec.subtotal)}</strong></div>
      ${Number(rec.taxRate) > 0 ? `<div><span>${escapeHtml(rule.taxName)} (${escapeHtml(rec.taxRate)}%)</span><strong>${money(rec.taxAmount)}</strong></div>` : ''}
      <div class="grand"><span>Total Due (${escapeHtml(rule.currency)})</span><span>${money(rec.total)}</span></div>
    </div>
    ${cancelled && !isPaid ? '<div class="warn-box">Payment was cancelled — you can try again anytime below.</div>' : ''}
    ${isPaid
        ? `<div class="paid-box">✅ PAID — Thank you for your payment!${rec.paidAt ? `<div style="font-size:12px;font-weight:600;margin-top:4px">${escapeHtml(new Date(rec.paidAt).toLocaleString(rule.locale))}</div>` : ''}</div>`
        : `<button class="pay-btn" id="btn-pay-now" type="button">💳 Pay Now ${money(rec.total)} (Card / Apple Pay / Google Pay)</button>
           <div style="text-align:center;font-size:11.5px;color:#64748b;margin-top:8px">Secured by Stripe · Instant receipt</div>
           <div class="err" id="pay-err"></div>`
      }
    <div class="foot">Powered by SnapTrades (snaptrades.io)</div>
  </div>
  ${isPaid
        ? ''
        : `<script>
    const btn = document.getElementById('btn-pay-now');
    const err = document.getElementById('pay-err');
    btn?.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Opening secure checkout...';
      err.style.display = 'none';
      try {
        const res = await fetch('/api/pay/${encodeURIComponent(payId)}/checkout', { method: 'POST' });
        const data = await res.json();
        if (!res.ok || !data.ok || !data.url) throw new Error(data.error || 'Could not start payment.');
        location.href = data.url;
      } catch (e) {
        err.textContent = e.message;
        err.style.display = 'block';
        btn.disabled = false;
        btn.textContent = '💳 Pay Now ${money(rec.total)} (Card / Apple Pay / Google Pay)';
      }
    });
  </script>`
      }
</body>
</html>`,
    );
  }

  const payCheckoutMatch = urlPath.match(/^\/api\/pay\/([a-zA-Z0-9_-]+)\/checkout$/);
  if (req.method === 'POST' && payCheckoutMatch) {
    try {
      const payId = payCheckoutMatch[1];
      const all = loadPayLinks();
      const rec = all[payId];
      if (!rec) return sendJson(res, 404, { ok: false, error: 'Payment link not found.' });
      if (rec.status === 'paid') return sendJson(res, 400, { ok: false, error: 'This invoice has already been paid.' });
      const stripeKey = (process.env.STRIPE_SECRET_KEY || '').trim();
      if (!stripeKey) {
        return sendJson(res, 400, { ok: false, error: 'Online card payments are not available right now. Please contact your contractor.' });
      }
      const baseUrl = getPublicBaseUrl(req);
      const params = new URLSearchParams({
        mode: 'payment',
        success_url: `${baseUrl}/pay/${payId}?paid=1&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${baseUrl}/pay/${payId}?cancelled=1`,
        'line_items[0][price_data][currency]': rec.currency || 'aud',
        'line_items[0][price_data][unit_amount]': String(rec.amountCents),
        'line_items[0][price_data][product_data][name]': `Invoice ${rec.invoiceNumber} — ${rec.businessName}`,
        'line_items[0][price_data][product_data][description]': rec.jobTitle || 'Trade Services',
        'line_items[0][quantity]': '1',
        'metadata[payId]': payId,
        'payment_intent_data[metadata][payId]': payId,
      });
      if (Number(rec.applicationFeeCents) > 0) {
        params.set('payment_intent_data[application_fee_amount]', String(rec.applicationFeeCents));
      }
      const sRes = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${stripeKey}`,
          'Stripe-Account': rec.stripeConnectAccountId,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params,
      });
      const sData = await sRes.json().catch(() => ({}));
      if (!sRes.ok || !sData.url) {
        return sendJson(res, 502, { ok: false, error: sData.error?.message || 'Could not start Stripe Checkout.' });
      }
      return sendJson(res, 200, { ok: true, url: sData.url });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  // =========================================================================
  // 12. DIRECT OFFICIAL GMAIL + XERO OAUTH 2.0 CONNECTIONS & LIVE ACTIONS
  // =========================================================================
  if (req.method === 'GET' && urlPath === '/api/connect/status') {
    const conn = loadConnections();
    const creds = getOAuthCredentials();
    const baseUrl = getPublicBaseUrl(req);
    return sendJson(res, 200, {
      ok: true,
      gmail: {
        configured: Boolean(creds.googleClientId && creds.googleClientSecret),
        connected: Boolean(conn.gmail?.accessToken),
        email: conn.gmail?.email || '',
        resendFallback: Boolean(String(process.env.RESEND_API_KEY || '').trim()),
        redirectUri: `${baseUrl}/api/oauth/google/callback`,
      },
      xero: {
        configured: Boolean(creds.xeroClientId && creds.xeroClientSecret),
        connected: Boolean(conn.xero?.accessToken && conn.xero?.tenantId),
        orgName: conn.xero?.orgName || '',
        tenantId: conn.xero?.tenantId || '',
        redirectUri: `${baseUrl}/api/oauth/xero/callback`,
      },
      qbo: {
        configured: Boolean(creds.qboClientId && creds.qboClientSecret),
        connected: Boolean(conn.qbo?.accessToken && conn.qbo?.realmId),
        companyName: conn.qbo?.companyName || '',
        realmId: conn.qbo?.realmId || '',
        sandbox: Boolean(creds.qboSandbox),
        redirectUri: `${baseUrl}/api/oauth/qbo/callback`,
      },
    });
  }

  if (req.method === 'POST' && urlPath === '/api/connect/config') {
    try {
      const body = await readJsonBody(req);
      const conn = loadConnections();
      conn.oauthConfig = conn.oauthConfig || {};
      if (body.googleClientId !== undefined && String(body.googleClientId).trim()) conn.oauthConfig.googleClientId = String(body.googleClientId).trim();
      if (body.googleClientSecret !== undefined && String(body.googleClientSecret).trim()) conn.oauthConfig.googleClientSecret = String(body.googleClientSecret).trim();
      if (body.xeroClientId !== undefined && String(body.xeroClientId).trim()) conn.oauthConfig.xeroClientId = String(body.xeroClientId).trim();
      if (body.xeroClientSecret !== undefined && String(body.xeroClientSecret).trim()) conn.oauthConfig.xeroClientSecret = String(body.xeroClientSecret).trim();
      if (body.qboClientId !== undefined && String(body.qboClientId).trim()) conn.oauthConfig.qboClientId = String(body.qboClientId).trim();
      if (body.qboClientSecret !== undefined && String(body.qboClientSecret).trim()) conn.oauthConfig.qboClientSecret = String(body.qboClientSecret).trim();
      if (body.qboSandbox !== undefined) conn.oauthConfig.qboSandbox = Boolean(body.qboSandbox);
      saveConnections(conn);
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // Gmail OAuth Start -> Google Consent Screen
  if (req.method === 'GET' && (urlPath === '/api/oauth/gmail/start' || urlPath === '/api/oauth/google/start')) {
    const { googleClientId, googleClientSecret } = getOAuthCredentials();
    if (!googleClientId || !googleClientSecret) {
      return sendHtml(res, 400, '<h2>Gmail connection is temporarily unavailable.</h2><p>Please try again shortly or contact SnapTrades support.</p><p><a href="/">Return to SnapTrades</a></p>');
    }
    const redirectUri = `${getPublicBaseUrl(req)}/api/oauth/google/callback`;
    const authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: googleClientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      access_type: 'offline',
      prompt: 'consent',
      scope: 'https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/userinfo.email',
    }).toString()}`;
    res.writeHead(302, { Location: authUrl });
    res.end();
    return;
  }

  // Gmail OAuth Callback (accepts both /google/callback and legacy /gmail/callback)
  if (req.method === 'GET' && (urlPath === '/api/oauth/google/callback' || urlPath === '/api/oauth/gmail/callback')) {
    try {
      const parsed = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
      const code = parsed.searchParams.get('code');
      const errParam = parsed.searchParams.get('error');
      if (errParam) return sendHtml(res, 400, `<h2>Gmail connection cancelled: ${escapeHtml(errParam)}</h2><p><a href="/">Return to SnapTrades</a></p>`);
      if (!code) return sendHtml(res, 400, '<h2>Missing authorization code.</h2><p><a href="/">Return to SnapTrades</a></p>');

      const { googleClientId, googleClientSecret } = getOAuthCredentials();
      const redirectUri = `${getPublicBaseUrl(req)}${urlPath}`;
      const tokRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: googleClientId,
          client_secret: googleClientSecret,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        }),
      });
      const tok = await tokRes.json();
      if (!tokRes.ok || !tok.access_token) {
        return sendHtml(res, 400, `<h2>Gmail token error</h2><pre>${escapeHtml(JSON.stringify(tok))}</pre><p><a href="/">Return to SnapTrades</a></p>`);
      }

      let email = '';
      try {
        const uiRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
          headers: { Authorization: `Bearer ${tok.access_token}` },
        });
        const ui = await uiRes.json();
        email = ui.email || '';
      } catch { /* ignore */ }

      const conn = loadConnections();
      conn.gmail = {
        accessToken: tok.access_token,
        refreshToken: tok.refresh_token || conn.gmail?.refreshToken || '',
        expiresAt: Date.now() + Number(tok.expires_in || 3500) * 1000,
        email,
        connectedAt: new Date().toISOString(),
      };
      saveConnections(conn);
      res.writeHead(302, { Location: '/?connected=gmail' });
      res.end();
      return;
    } catch (err) {
      return sendHtml(res, 500, `<h2>Gmail connection error</h2><p>${escapeHtml(err.message)}</p><p><a href="/">Return to SnapTrades</a></p>`);
    }
  }

  if (req.method === 'POST' && urlPath === '/api/oauth/gmail/disconnect') {
    const conn = loadConnections();
    conn.gmail = null;
    saveConnections(conn);
    return sendJson(res, 200, { ok: true });
  }

  // Send Live Email via Connected Gmail, with automatic Resend fallback (supports real A4 Invoice PDF attachment!)
  if (req.method === 'POST' && urlPath === '/api/gmail/send') {
    try {
      const body = await readJsonBody(req);
      const { to = '', subject = '', text = '', invoice = null, profile = {}, ccSelf = false, kind = '' } = body;
      const toTrim = String(to || '').trim();
      if (!toTrim || !toTrim.includes('@') || !toTrim.includes('.')) {
        return sendJson(res, 400, { ok: false, error: 'Enter a valid client email address.' });
      }
      if (!String(subject || '').trim()) {
        return sendJson(res, 400, { ok: false, error: 'Enter recipient email address and subject first.' });
      }
      let attachment = null;
      if (invoice) {
        const pdfBuf = buildInvoicePdfBuffer(invoice, profile);
        const safeName = String(invoice.invoiceNumber || 'Invoice').replace(/[^a-zA-Z0-9-_]/g, '_');
        attachment = {
          filename: `Invoice-${safeName}.pdf`,
          mimeType: 'application/pdf',
          base64: pdfBuf.toString('base64'),
        };
      }
      let accessToken = '';
      let gmailErr = null;
      try {
        accessToken = await getValidGmailToken();
      } catch (err) {
        gmailErr = err;
      }
      if (accessToken) {
        const conn = loadConnections();
        const raw = buildMimeEmailRaw({
          from: conn.gmail?.email || '',
          to: toTrim,
          subject: String(subject).trim(),
          text,
          attachment,
        });
        const resG = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({ raw }),
        });
        const data = await resG.json().catch(() => ({}));
        if (!resG.ok) {
          return sendJson(res, 502, { ok: false, error: data.error?.message || `Gmail send failed (${resG.status})` });
        }
        return sendJson(res, 200, { ok: true, id: data.id || 'sent', from: conn.gmail?.email || '', via: 'gmail' });
      }
      const resendKey = String(process.env.RESEND_API_KEY || '').trim();
      if (!resendKey) {
        return sendJson(res, 400, { ok: false, error: gmailErr?.message || 'Connect Gmail in Business Profile first.' });
      }
      const rawFrom = String(process.env.RESEND_FROM || 'SnapTrades <noreply@snaptrades.io>').trim();
      const angleMatch = rawFrom.match(/<([^>]+)>/);
      const fromAddr = angleMatch ? angleMatch[1].trim() : (rawFrom.includes('@') ? rawFrom : 'noreply@snaptrades.io');
      const resendUrl = String(process.env.RESEND_API_URL || 'https://api.resend.com/emails').trim();
      const activeU = getActiveUser();
      const isUS = normalizeCountry(profile?.country || activeU?.country || 'AU') === 'US';
      const bizName = String(profile?.businessName || activeU?.profile?.businessName || activeU?.businessName || '').replace(/["<>]/g, '').trim();
      const bizPhone = String(profile?.phone || activeU?.profile?.phone || '').trim();
      const accent = /^#[0-9a-fA-F]{6}$/.test(String(profile?.accentColor || '').trim()) ? String(profile.accentColor).trim() : '#f59e0b';
      const fromHeader = bizName ? `${bizName} via SnapTrades <${fromAddr}>` : rawFrom;
      const replyToEmail = String(profile?.email || activeU?.email || activeU?.profile?.email || '').trim();
      const docKind = String(kind || (invoice ? 'invoice' : 'message')).trim().toLowerCase();
      const badgeLabel = docKind === 'invoice'
        ? (isUS ? 'INVOICE' : 'TAX INVOICE')
        : docKind === 'quote'
          ? 'QUOTE'
          : docKind === 'booking'
            ? 'BOOKING CONFIRMED'
            : docKind === 'report'
              ? 'JOB REPORT'
              : 'MESSAGE';
      const contactLine = [bizPhone, replyToEmail].filter(Boolean).join(' · ');
      const safeText = String(text || '');
      let invoiceBlockHtml = '';
      if (invoice) {
        const invNum = String(invoice.invoiceNumber || '').trim();
        const invTitle = String(invoice.jobTitle || '').trim();
        const invDue = String(invoice.dueDate || '').trim();
        const invTotalNum = Number(invoice.total || 0);
        const invTotalStr = `$${invTotalNum.toFixed(2)} ${isUS ? 'USD' : 'AUD'}`;
        const payUrlRaw = String(invoice.payUrl || '').trim();
        const hasSafePayUrl = /^https?:\/\//i.test(payUrlRaw);
        const payBtnHtml = hasSafePayUrl
          ? `<div style="margin-top:14px;text-align:center"><a href="${escapeHtml(payUrlRaw)}" style="display:inline-block;background:#16a34a;color:#ffffff;text-decoration:none;font-weight:800;font-size:15px;padding:13px 24px;border-radius:10px">💳 Pay Now — $${invTotalNum.toFixed(2)} (Card &amp; Apple Pay)</a></div>`
          : '';
        const attachNote = attachment
          ? `<div style="margin-top:12px;font-size:12.5px;color:#475569">📎 Your itemized ${isUS ? 'PDF invoice' : 'A4 Tax Invoice PDF'} (${escapeHtml(attachment.filename)}) is attached.</div>`
          : '';
        invoiceBlockHtml = `<div style="margin-top:20px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:12px;padding:16px">
          <table style="width:100%;border-collapse:collapse;font-size:13.5px;color:#0f172a">
            ${invNum ? `<tr><td style="padding:3px 0;color:#64748b">Invoice #</td><td style="padding:3px 0;text-align:right;font-weight:700">${escapeHtml(invNum)}</td></tr>` : ''}
            ${invTitle ? `<tr><td style="padding:3px 0;color:#64748b">Job</td><td style="padding:3px 0;text-align:right;font-weight:600">${escapeHtml(invTitle)}</td></tr>` : ''}
            ${invDue ? `<tr><td style="padding:3px 0;color:#64748b">Due Date</td><td style="padding:3px 0;text-align:right;font-weight:600">${escapeHtml(invDue)}</td></tr>` : ''}
            <tr><td style="padding:8px 0 2px;border-top:1px solid #cbd5e1;font-weight:800;font-size:15px">Total Due</td><td style="padding:8px 0 2px;border-top:1px solid #cbd5e1;text-align:right;font-weight:900;font-size:17px">${escapeHtml(invTotalStr)}</td></tr>
          </table>
          ${payBtnHtml}
          ${attachNote}
        </div>`;
      }
      const htmlBody = `<div style="background:#f1f5f9;padding:20px 12px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif">
        <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden">
          <div style="background:#0f172a;padding:20px 24px;border-bottom:4px solid ${escapeHtml(accent)};color:#ffffff">
            <table style="width:100%;border-collapse:collapse"><tr>
              <td style="vertical-align:top">
                <div style="font-size:19px;font-weight:800;color:#ffffff">${escapeHtml(bizName || 'SnapTrades')}</div>
                ${contactLine ? `<div style="font-size:12.5px;color:#cbd5e1;margin-top:3px">${escapeHtml(contactLine)}</div>` : ''}
              </td>
              <td style="vertical-align:top;text-align:right;white-space:nowrap">
                <span style="display:inline-block;background:${escapeHtml(accent)};color:#0f172a;font-size:11px;font-weight:800;letter-spacing:.05em;padding:4px 9px;border-radius:999px">${escapeHtml(badgeLabel)}</span>
              </td>
            </tr></table>
          </div>
          <div style="padding:22px 24px;color:#0f172a;font-size:15px;line-height:1.6">
            ${escapeHtml(safeText).replace(/\r?\n/g, '<br/>')}
            ${invoiceBlockHtml}
          </div>
          <div style="padding:14px 24px;background:#f8fafc;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b">
            Sent via SnapTrades on behalf of ${escapeHtml(bizName || 'your tradesperson')}.${replyToEmail.includes('@') ? ` Replies go directly to ${escapeHtml(replyToEmail)}.` : ''}
          </div>
        </div>
      </div>`;
      const resendPayload = {
        from: fromHeader,
        to: [toTrim],
        subject: String(subject).trim(),
        text: safeText,
        html: htmlBody,
      };
      if (replyToEmail.includes('@')) resendPayload.reply_to = replyToEmail;
      if (Boolean(ccSelf) && replyToEmail.includes('@') && replyToEmail.toLowerCase() !== toTrim.toLowerCase()) {
        resendPayload.bcc = [replyToEmail];
      }
      if (attachment) {
        resendPayload.attachments = [{ filename: attachment.filename, content: attachment.base64 }];
      }
      const rResend = await fetch(resendUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(resendPayload),
      });
      const rData = await rResend.json().catch(() => ({}));
      if (!rResend.ok) {
        console.error('[SnapTrades Resend Send]', rResend.status, rData);
        return sendJson(res, 502, { ok: false, error: rData.message || rData.error?.message || `Email send failed (${rResend.status})` });
      }
      return sendJson(res, 200, { ok: true, id: rData.id || 'sent', from: fromHeader, via: 'resend', replyTo: replyToEmail, bccSelf: Boolean(resendPayload.bcc) });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // Xero OAuth Start -> Official Xero Login
  if (req.method === 'GET' && urlPath === '/api/oauth/xero/start') {
    const { xeroClientId, xeroClientSecret } = getOAuthCredentials();
    if (!xeroClientId || !xeroClientSecret) {
      return sendHtml(res, 400, '<h2>Xero connection is temporarily unavailable.</h2><p>Please try again shortly or contact SnapTrades support.</p><p><a href="/">Return to SnapTrades</a></p>');
    }
    const redirectUri = `${getPublicBaseUrl(req)}/api/oauth/xero/callback`;
    const authUrl = `https://login.xero.com/identity/connect/authorize?${new URLSearchParams({
      response_type: 'code',
      client_id: xeroClientId,
      redirect_uri: redirectUri,
      scope: 'openid profile email accounting.invoices accounting.contacts offline_access',
      state: crypto.randomBytes(6).toString('hex'),
    }).toString()}`;
    res.writeHead(302, { Location: authUrl });
    res.end();
    return;
  }

  // Xero OAuth Callback
  if (req.method === 'GET' && urlPath === '/api/oauth/xero/callback') {
    try {
      const parsed = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
      const code = parsed.searchParams.get('code');
      const errParam = parsed.searchParams.get('error');
      if (errParam) return sendHtml(res, 400, `<h2>Xero connection cancelled: ${escapeHtml(errParam)}</h2><p><a href="/">Return to SnapTrades</a></p>`);
      if (!code) return sendHtml(res, 400, '<h2>Missing authorization code.</h2><p><a href="/">Return to SnapTrades</a></p>');

      const { xeroClientId, xeroClientSecret } = getOAuthCredentials();
      const redirectUri = `${getPublicBaseUrl(req)}/api/oauth/xero/callback`;
      const basicAuth = Buffer.from(`${xeroClientId}:${xeroClientSecret}`).toString('base64');
      const tokRes = await fetch('https://identity.xero.com/connect/token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Authorization: `Basic ${basicAuth}`,
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
        }),
      });
      const tok = await tokRes.json();
      if (!tokRes.ok || !tok.access_token) {
        return sendHtml(res, 400, `<h2>Xero token error</h2><pre>${escapeHtml(JSON.stringify(tok))}</pre><p><a href="/">Return to SnapTrades</a></p>`);
      }

      // Fetch connected Xero Organisation / Tenant ID
      const tenantsRes = await fetch('https://api.xero.com/connections', {
        headers: { Authorization: `Bearer ${tok.access_token}` },
      });
      const tenants = await tenantsRes.json().catch(() => []);
      const org = Array.isArray(tenants) && tenants.length ? tenants[0] : null;
      if (!org?.tenantId) {
        return sendHtml(res, 400, '<h2>No Xero organisation was authorised.</h2><p><a href="/">Return to SnapTrades</a></p>');
      }

      const conn = loadConnections();
      conn.xero = {
        accessToken: tok.access_token,
        refreshToken: tok.refresh_token || '',
        expiresAt: Date.now() + Number(tok.expires_in || 1700) * 1000,
        tenantId: org.tenantId,
        orgName: org.tenantName || 'Connected Xero Org',
        connectedAt: new Date().toISOString(),
      };
      saveConnections(conn);
      res.writeHead(302, { Location: '/?connected=xero' });
      res.end();
      return;
    } catch (err) {
      return sendHtml(res, 500, `<h2>Xero connection error</h2><p>${escapeHtml(err.message)}</p><p><a href="/">Return to SnapTrades</a></p>`);
    }
  }

  if (req.method === 'POST' && urlPath === '/api/oauth/xero/disconnect') {
    const conn = loadConnections();
    conn.xero = null;
    saveConnections(conn);
    return sendJson(res, 200, { ok: true });
  }

  // Push Invoice Directly to Connected Xero Account (Draft ACCREC Invoice with AU GST)
  if (req.method === 'POST' && urlPath === '/api/xero/invoice') {
    try {
      const body = await readJsonBody(req);
      const { invoice = {} } = body;
      const { accessToken, tenantId } = await getValidXeroToken();
      const taxRate = Number(invoice.taxRate ?? 10);
      const taxType = taxRate > 0 ? 'OUTPUT' : 'EXEMPTOUTPUT';
      const xeroLines = (invoice.lineItems || []).map((li) => ({
        Description: String(li.description || 'Trade Work').trim(),
        Quantity: Math.max(0.01, Number(li.qty || 1)),
        UnitAmount: Number(li.unitPrice || 0),
        AccountCode: '200',
        TaxType: taxType,
      }));
      if (!xeroLines.length) {
        return sendJson(res, 400, { ok: false, error: 'Invoice needs at least one line item before pushing to Xero.' });
      }
      const xeroPayload = {
        Invoices: [
          {
            Type: 'ACCREC',
            Contact: {
              Name: String(invoice.clientName || 'Trade Client').trim(),
              ...(invoice.clientEmail ? { EmailAddress: String(invoice.clientEmail).trim() } : {}),
            },
            Date: invoice.issueDate || new Date().toISOString().slice(0, 10),
            DueDate: invoice.dueDate || invoice.issueDate || new Date().toISOString().slice(0, 10),
            InvoiceNumber: invoice.invoiceNumber || undefined,
            Reference: invoice.jobTitle || invoice.propertyAddress || invoice.invoiceNumber || '',
            LineAmountTypes: 'Exclusive',
            Status: 'DRAFT',
            LineItems: xeroLines,
          },
        ],
      };

      const resX = await fetch('https://api.xero.com/api.xro/2.0/Invoices', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
          'xero-tenant-id': tenantId,
        },
        body: JSON.stringify(xeroPayload),
      });
      const data = await resX.json().catch(() => ({}));
      if (!resX.ok) {
        const msg = data?.Elements?.[0]?.ValidationErrors?.[0]?.Message || data?.Message || `Xero error (${resX.status})`;
        return sendJson(res, 502, { ok: false, error: msg });
      }
      const created = data?.Invoices?.[0] || {};
      return sendJson(res, 200, {
        ok: true,
        xeroInvoiceId: created.InvoiceID || '',
        invoiceNumber: created.InvoiceNumber || invoice.invoiceNumber,
        status: created.Status || 'DRAFT',
        total: created.Total,
      });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // QuickBooks Online OAuth 2.0 Start -> Official Intuit Login
  if (req.method === 'GET' && urlPath === '/api/oauth/qbo/start') {
    const { qboClientId, qboClientSecret } = getOAuthCredentials();
    if (!qboClientId || !qboClientSecret) {
      return sendHtml(res, 400, '<h2>QuickBooks connection is temporarily unavailable.</h2><p>Please try again shortly or contact SnapTrades support.</p><p><a href="/">Return to SnapTrades</a></p>');
    }
    const redirectUri = `${getPublicBaseUrl(req)}/api/oauth/qbo/callback`;
    const authUrl = `https://appcenter.intuit.com/connect/oauth2?${new URLSearchParams({
      client_id: qboClientId,
      response_type: 'code',
      scope: 'com.intuit.quickbooks.accounting',
      redirect_uri: redirectUri,
      state: crypto.randomBytes(8).toString('hex'),
    }).toString()}`;
    res.writeHead(302, { Location: authUrl });
    res.end();
    return;
  }

  // QuickBooks Online OAuth 2.0 Callback
  if (req.method === 'GET' && urlPath === '/api/oauth/qbo/callback') {
    try {
      const parsed = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
      const code = parsed.searchParams.get('code');
      const realmId = parsed.searchParams.get('realmId');
      const errParam = parsed.searchParams.get('error');
      if (errParam) return sendHtml(res, 400, `<h2>QuickBooks connection cancelled: ${escapeHtml(errParam)}</h2><p><a href="/">Return to SnapTrades</a></p>`);
      if (!code || !realmId) return sendHtml(res, 400, '<h2>Missing authorization code or company ID (realmId).</h2><p><a href="/">Return to SnapTrades</a></p>');

      const { qboClientId, qboClientSecret } = getOAuthCredentials();
      const redirectUri = `${getPublicBaseUrl(req)}/api/oauth/qbo/callback`;
      const basicAuth = Buffer.from(`${qboClientId}:${qboClientSecret}`).toString('base64');
      const tokRes = await fetch('https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          Authorization: `Basic ${basicAuth}`,
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
        }),
      });
      const tok = await tokRes.json().catch(() => ({}));
      if (!tokRes.ok || !tok.access_token) {
        return sendHtml(res, 400, `<h2>QuickBooks token error</h2><pre>${escapeHtml(JSON.stringify(tok))}</pre><p><a href="/">Return to SnapTrades</a></p>`);
      }

      let companyName = 'QuickBooks Company';
      try {
        const apiBase = getQboApiBase(realmId);
        const ciRes = await fetch(`${apiBase}/companyinfo/${encodeURIComponent(realmId)}?minorversion=65`, {
          headers: { Authorization: `Bearer ${tok.access_token}`, Accept: 'application/json' },
        });
        const ciData = await ciRes.json().catch(() => ({}));
        if (ciRes.ok && ciData?.CompanyInfo?.CompanyName) {
          companyName = ciData.CompanyInfo.CompanyName;
        }
      } catch { /* non-fatal */ }

      const conn = loadConnections();
      conn.qbo = {
        accessToken: tok.access_token,
        refreshToken: tok.refresh_token || '',
        expiresAt: Date.now() + Number(tok.expires_in || 3500) * 1000,
        realmId: String(realmId),
        companyName,
        connectedAt: new Date().toISOString(),
      };
      saveConnections(conn);
      res.writeHead(302, { Location: '/?connected=qbo' });
      res.end();
      return;
    } catch (err) {
      return sendHtml(res, 500, `<h2>QuickBooks connection error</h2><p>${escapeHtml(err.message)}</p><p><a href="/">Return to SnapTrades</a></p>`);
    }
  }

  if (req.method === 'POST' && urlPath === '/api/oauth/qbo/disconnect') {
    const conn = loadConnections();
    conn.qbo = null;
    saveConnections(conn);
    return sendJson(res, 200, { ok: true });
  }

  // Push Invoice Directly to Connected QuickBooks Online Account (Review-First / Unsent)
  if (req.method === 'POST' && urlPath === '/api/qbo/invoice') {
    try {
      const body = await readJsonBody(req);
      const { invoice = {} } = body;
      const lineItems = Array.isArray(invoice.lineItems) ? invoice.lineItems : [];
      if (!lineItems.length) {
        return sendJson(res, 400, { ok: false, error: 'Invoice needs at least one line item before pushing to QuickBooks.' });
      }
      const { accessToken, realmId } = await getValidQboToken();
      const apiBase = getQboApiBase(realmId);
      const qboHeaders = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${accessToken}`,
      };
      const escQbo = (v) => String(v || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");

      // 1) Find or create Customer in QuickBooks
      const customerName = String(invoice.clientName || 'Trade Client').trim().slice(0, 100) || 'Trade Client';
      let customerId = '';
      const custQuery = `SELECT Id, DisplayName FROM Customer WHERE DisplayName = '${escQbo(customerName)}' MAXRESULTS 1`;
      const qCustRes = await fetch(`${apiBase}/query?query=${encodeURIComponent(custQuery)}&minorversion=65`, { headers: qboHeaders });
      const qCustData = await qCustRes.json().catch(() => ({}));
      const foundCust = qCustData?.QueryResponse?.Customer?.[0];
      if (foundCust?.Id) {
        customerId = String(foundCust.Id);
      } else {
        const custPayload = {
          DisplayName: customerName,
          ...(invoice.clientEmail ? { PrimaryEmailAddr: { Address: String(invoice.clientEmail).trim() } } : {}),
          ...(invoice.clientPhone ? { PrimaryPhone: { FreeFormNumber: String(invoice.clientPhone).trim() } } : {}),
        };
        const cCustRes = await fetch(`${apiBase}/customer?minorversion=65`, {
          method: 'POST',
          headers: qboHeaders,
          body: JSON.stringify(custPayload),
        });
        const cCustData = await cCustRes.json().catch(() => ({}));
        if (!cCustRes.ok || !cCustData?.Customer?.Id) {
          const msg = cCustData?.Fault?.Error?.[0]?.Detail || cCustData?.Fault?.Error?.[0]?.Message || `Could not create QuickBooks customer (${cCustRes.status})`;
          return sendJson(res, 502, { ok: false, error: msg });
        }
        customerId = String(cCustData.Customer.Id);
      }

      // 2) Find a Service/NonInventory Item (falls back to '1' which QBO defaults to Services)
      let serviceItemId = '1';
      try {
        const itemQuery = `SELECT Id, Name, Type FROM Item WHERE Type IN ('Service', 'NonInventory') AND Active = true MAXRESULTS 1`;
        const qItemRes = await fetch(`${apiBase}/query?query=${encodeURIComponent(itemQuery)}&minorversion=65`, { headers: qboHeaders });
        const qItemData = await qItemRes.json().catch(() => ({}));
        const foundItem = qItemData?.QueryResponse?.Item?.[0];
        if (foundItem?.Id) serviceItemId = String(foundItem.Id);
      } catch { /* fallback to '1' */ }

      // 3) Build QuickBooks Invoice (EmailStatus: 'NotSet' keeps it review-first / unsent)
      const taxRate = Number(invoice.taxRate ?? 0);
      const taxCodeValue = taxRate > 0 ? 'TAX' : 'NON';
      const qboLines = lineItems.map((li) => {
        const qty = Math.max(0.01, Number(li.qty || 1));
        const unitPrice = Number(li.unitPrice || 0);
        const amount = Number((qty * unitPrice).toFixed(2));
        return {
          Amount: amount,
          DetailType: 'SalesItemLineDetail',
          Description: String(li.description || 'Trade Work').trim().slice(0, 4000),
          SalesItemLineDetail: {
            ItemRef: { value: serviceItemId },
            Qty: qty,
            UnitPrice: unitPrice,
            TaxCodeRef: { value: taxCodeValue },
          },
        };
      });

      const docNumber = invoice.invoiceNumber ? String(invoice.invoiceNumber).trim().slice(0, 21) : undefined;
      const qboPayload = {
        CustomerRef: { value: customerId, name: customerName },
        ...(docNumber ? { DocNumber: docNumber } : {}),
        TxnDate: invoice.issueDate || new Date().toISOString().slice(0, 10),
        DueDate: invoice.dueDate || invoice.issueDate || new Date().toISOString().slice(0, 10),
        EmailStatus: 'NotSet',
        ...(invoice.clientEmail ? { BillEmail: { Address: String(invoice.clientEmail).trim() } } : {}),
        ...(invoice.jobTitle || invoice.propertyAddress
          ? { CustomerMemo: { value: String(invoice.jobTitle || invoice.propertyAddress).trim().slice(0, 1000) } }
          : {}),
        Line: qboLines,
      };

      const resQ = await fetch(`${apiBase}/invoice?minorversion=65`, {
        method: 'POST',
        headers: qboHeaders,
        body: JSON.stringify(qboPayload),
      });
      const data = await resQ.json().catch(() => ({}));
      if (!resQ.ok || !data?.Invoice?.Id) {
        const msg = data?.Fault?.Error?.[0]?.Detail || data?.Fault?.Error?.[0]?.Message || `QuickBooks error (${resQ.status})`;
        return sendJson(res, 502, { ok: false, error: msg });
      }
      const created = data.Invoice;
      return sendJson(res, 200, {
        ok: true,
        qboInvoiceId: String(created.Id),
        invoiceNumber: created.DocNumber || invoice.invoiceNumber || '',
        total: created.TotalAmt,
        emailStatus: created.EmailStatus || 'NotSet',
      });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }
  // =========================================================================
  if (req.method === 'GET' && urlPath === '/api/calendar/events') {
    const events = loadCalendarEvents().sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`));
    return sendJson(res, 200, { ok: true, events });
  }

  if (req.method === 'POST' && urlPath === '/api/calendar/events') {
    try {
      const body = await readJsonBody(req);
      const events = loadCalendarEvents();
      const id = String(body.id || `cal-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`);
      const recurrence = String(body.recurrence || 'none').trim().toLowerCase();
      const recurrenceCount = Math.min(24, Math.max(1, Number(body.recurrenceCount || 1)));
      const isNew = !events.some((x) => x.id === id);
      const seriesId = String(body.seriesId || (isNew && recurrence !== 'none' && recurrenceCount > 1 ? `ser-${Date.now().toString(36)}` : '')).trim();

      const makeEvent = (evId, dateStr, seq = 1) => ({
        id: evId,
        seriesId,
        recurrence: seriesId ? recurrence : 'none',
        recurrenceIndex: seriesId ? seq : 1,
        createdAt: body.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        title: String(body.title || 'Trade Job').trim(),
        clientName: String(body.clientName || '').trim(),
        clientEmail: String(body.clientEmail || '').trim(),
        phone: String(body.phone || '').trim(),
        address: String(body.address || '').trim(),
        suburb: String(body.suburb || '').trim(),
        date: String(dateStr || new Date().toISOString().slice(0, 10)).slice(0, 10),
        startTime: String(body.startTime || '08:30').slice(0, 5),
        durationMins: Math.max(15, Number(body.durationMins || 60)),
        crew: String(body.crew || 'Van 1').trim(),
        status: String(body.status || 'booked').trim(),
        estValue: String(body.estValue || '').trim(),
        accessNotes: String(body.accessNotes || '').trim(),
        partsNeeded: String(body.partsNeeded || '').trim(),
        notes: String(body.notes || '').trim(),
        trackedMins: Math.max(0, Number(body.trackedMins || 0)),
        timerStartedAt: body.timerStartedAt || null,
      });

      const addRecurrenceStep = (baseIso, stepIdx) => {
        const [y, m, d] = baseIso.split('-').map(Number);
        const dt = new Date(y, (m || 1) - 1, d || 1);
        if (recurrence === 'weekly') dt.setDate(dt.getDate() + stepIdx * 7);
        else if (recurrence === 'fortnightly') dt.setDate(dt.getDate() + stepIdx * 14);
        else if (recurrence === 'monthly') dt.setMonth(dt.getMonth() + stepIdx);
        else if (recurrence === 'quarterly') dt.setMonth(dt.getMonth() + stepIdx * 3);
        else if (recurrence === 'yearly') dt.setFullYear(dt.getFullYear() + stepIdx);
        const p2 = (n) => String(n).padStart(2, '0');
        return `${dt.getFullYear()}-${p2(dt.getMonth() + 1)}-${p2(dt.getDate())}`;
      };

      const baseDate = String(body.date || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const createdList = [];
      let allConflicts = [];

      if (isNew && recurrence !== 'none' && recurrenceCount > 1) {
        for (let i = 0; i < recurrenceCount; i++) {
          const evId = i === 0 ? id : `cal-${Date.now().toString(36)}-${i}-${crypto.randomBytes(2).toString('hex')}`;
          const ev = makeEvent(evId, addRecurrenceStep(baseDate, i), i + 1);
          const conf = findCalendarConflicts(events, ev);
          if (conf.length) allConflicts.push(...conf);
          events.push(ev);
          createdList.push(ev);
        }
      } else {
        const ev = makeEvent(id, baseDate, 1);
        allConflicts = findCalendarConflicts(events, ev);
        const idx = events.findIndex((x) => x.id === id);
        if (idx >= 0) events[idx] = { ...events[idx], ...ev };
        else events.push(ev);
        createdList.push(ev);
      }

      saveCalendarEvents(events);
      return sendJson(res, 200, {
        ok: true,
        event: createdList[0],
        createdCount: createdList.length,
        conflicts: allConflicts,
        events,
      });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  const calDelMatch = urlPath.match(/^\/api\/calendar\/events\/([^/]+)$/);
  if (req.method === 'DELETE' && calDelMatch) {
    const id = decodeURIComponent(calDelMatch[1]);
    const parsed = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
    const scope = parsed.searchParams.get('scope') || 'single';
    const all = loadCalendarEvents();
    const target = all.find((x) => x.id === id);
    const removed =
      scope === 'series' && target?.seriesId
        ? all.filter((x) => x.seriesId === target.seriesId)
        : all.filter((x) => x.id === id);
    const next =
      scope === 'series' && target?.seriesId
        ? all.filter((x) => x.seriesId !== target.seriesId)
        : all.filter((x) => x.id !== id);
    saveCalendarEvents(next);
    if (removed.length) {
      const first = target || removed[0];
      moveToRecycleBin({
        binType: 'calendar_event',
        title: removed.length > 1 ? `${first.title || 'Recurring Job'} (${removed.length} bookings)` : (first.title || 'Calendar Job'),
        subtitle: [first.clientName, first.address || first.suburb, `${first.date || ''} ${first.startTime || ''}`.trim(), first.crew].filter(Boolean).join(' • '),
        category: removed.length > 1 ? 'Calendar Series' : 'Calendar Job',
        icon: '📅',
        originalId: id,
        payload: { events: removed },
      });
    }
    return sendJson(res, 200, { ok: true, deleted: id, scope, movedToBin: removed.length > 0, events: next });
  }

  // Smart Open-Slot & Urgent Callout Finder (scans next 14 days, scores suburb proximity!)
  if (req.method === 'POST' && urlPath === '/api/tools/calendar/find-slot') {
    try {
      const body = await readJsonBody(req);
      const durationMins = Math.max(30, Math.min(480, Number(body.durationMins || 90)));
      const targetSuburb = String(body.suburb || '').trim().toLowerCase();
      const preferredCrew = String(body.crew || 'all').trim();
      const startIso = /^\d{4}-\d{2}-\d{2}$/.test(String(body.startDate || ''))
        ? body.startDate
        : new Date().toISOString().slice(0, 10);
      const events = loadCalendarEvents();
      const knownCrews = Array.from(new Set(['Van 1', 'Van 2', ...events.map((e) => e.crew).filter(Boolean)]));
      const crewsToCheck = preferredCrew && preferredCrew !== 'all' ? [preferredCrew] : knownCrews;

      const [sy, sm, sd] = startIso.split('-').map(Number);
      const p2 = (n) => String(n).padStart(2, '0');
      const toHHMM = (mins) => `${p2(Math.floor(mins / 60))}:${p2(mins % 60)}`;
      const slots = [];

      for (let dayOffset = 0; dayOffset < 14; dayOffset++) {
        const dt = new Date(sy, (sm || 1) - 1, (sd || 1) + dayOffset);
        if (dt.getDay() === 0) continue; // skip Sundays by default
        const iso = `${dt.getFullYear()}-${p2(dt.getMonth() + 1)}-${p2(dt.getDate())}`;
        const dayLabel = dt.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });

        for (const crew of crewsToCheck) {
          const crewDay = events
            .filter((e) => e.date === iso && String(e.crew || '').toLowerCase() === crew.toLowerCase() && e.status !== 'completed')
            .map((e) => {
              const s = timeToMinutes(e.startTime);
              return { ...e, s, e: s + Math.max(15, Number(e.durationMins || 60)) };
            })
            .sort((a, b) => a.s - b.s);

          const sameSuburbHit = targetSuburb
            ? crewDay.find((j) => `${j.suburb} ${j.address}`.toLowerCase().includes(targetSuburb))
            : null;

          // Scan work window 07:30 (450) to 17:30 (1050) in 30-min increments
          let cursor = 450;
          const workEnd = 1050;
          const gaps = [];
          for (const job of crewDay) {
            if (job.s - cursor >= durationMins) {
              gaps.push({ start: cursor, end: job.s, nearJob: job });
            }
            cursor = Math.max(cursor, job.e + 15); // 15-min travel buffer
          }
          if (workEnd - cursor >= durationMins) {
            gaps.push({ start: cursor, end: workEnd, nearJob: crewDay[crewDay.length - 1] || null });
          }

          if (gaps.length) {
            const bestGap = gaps[0];
            let score = 100 - dayOffset * 4 - crewDay.length * 3;
            let reason = crewDay.length === 0 ? 'Wide-open day' : `Fits cleanly around ${crewDay.length} booked stop${crewDay.length === 1 ? '' : 's'}`;
            if (sameSuburbHit) {
              score += 45;
              reason = `📍 Already in ${sameSuburbHit.suburb || body.suburb} that day — minimal drive time!`;
            } else if (bestGap.nearJob?.suburb) {
              reason = `Next to ${bestGap.nearJob.suburb} stop (${crewDay.length} job${crewDay.length === 1 ? '' : 's'} on ${crew})`;
            }
            slots.push({
              date: iso,
              dayLabel,
              crew,
              startTime: toHHMM(bestGap.start),
              endTime: toHHMM(bestGap.start + durationMins),
              durationMins,
              score,
              sameSuburb: Boolean(sameSuburbHit),
              reason,
            });
          }
        }
      }

      slots.sort((a, b) => b.score - a.score || a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
      return sendJson(res, 200, { ok: true, slots: slots.slice(0, 6) });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // Google-Maps-grade live Address Autocomplete proxy (Recent Jobs + Esri ArcGIS rooftop + Photon + Nominatim fallback, $0 API keys)
  if (req.method === 'GET' && urlPath === '/api/address/suggest') {
    try {
      const parsedUrl = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
      const q = String(parsedUrl.searchParams.get('q') || '').trim().slice(0, 120);
      const country = normalizeCountry(parsedUrl.searchParams.get('country') || getActiveCountry());
      const geoRule = getCountryRule(country);
      if (q.length < 3) {
        return sendJson(res, 200, { ok: true, suggestions: [] });
      }

      const AU_STATES = {
        'new south wales': 'NSW',
        'victoria': 'VIC',
        'queensland': 'QLD',
        'south australia': 'SA',
        'western australia': 'WA',
        'tasmania': 'TAS',
        'northern territory': 'NT',
        'australian capital territory': 'ACT',
      };
      const US_STATES = {
        'alabama': 'AL', 'alaska': 'AK', 'arizona': 'AZ', 'arkansas': 'AR', 'california': 'CA',
        'colorado': 'CO', 'connecticut': 'CT', 'delaware': 'DE', 'district of columbia': 'DC',
        'florida': 'FL', 'georgia': 'GA', 'hawaii': 'HI', 'idaho': 'ID', 'illinois': 'IL',
        'indiana': 'IN', 'iowa': 'IA', 'kansas': 'KS', 'kentucky': 'KY', 'louisiana': 'LA',
        'maine': 'ME', 'maryland': 'MD', 'massachusetts': 'MA', 'michigan': 'MI', 'minnesota': 'MN',
        'mississippi': 'MS', 'missouri': 'MO', 'montana': 'MT', 'nebraska': 'NE', 'nevada': 'NV',
        'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY',
        'north carolina': 'NC', 'north dakota': 'ND', 'ohio': 'OH', 'oklahoma': 'OK', 'oregon': 'OR',
        'pennsylvania': 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD',
        'tennessee': 'TN', 'texas': 'TX', 'utah': 'UT', 'vermont': 'VT', 'virginia': 'VA',
        'washington': 'WA', 'west virginia': 'WV', 'wisconsin': 'WI', 'wyoming': 'WY',
      };
      const abbrState = (st) => {
        const s = String(st || '').trim();
        if (!s) return '';
        if (s.length <= 3) return s.toUpperCase();
        const low = s.toLowerCase();
        return (country === 'US' ? US_STATES[low] : AU_STATES[low]) || s;
      };

      const parseLeadingAddressNumber = (rawQ) => {
        const s = String(rawQ || '').trim();
        // Match: "Unit 2, 14 King St", "Apt 4B 412 Oak Rd", "2/14 King St", "14A King St", "14-16 King St"
        const unitHouseRe = /^((?:unit|apt|suite|ste|flat|lot|shop)\s*[a-z0-9-]+[\s,/]+|[a-z0-9]+\s*\/\s*)(\d+[a-z]?(?:-\d+[a-z]?)?)\s+(.+)$/i;
        const mUH = s.match(unitHouseRe);
        if (mUH) {
          const unitPrefix = mUH[1].replace(/\s*\/\s*$/, '/').trim();
          const sep = unitPrefix.endsWith('/') ? '' : (unitPrefix.endsWith(',') ? ' ' : ', ');
          return {
            unitPrefix,
            houseNumber: mUH[2].trim(),
            fullPrefix: `${unitPrefix}${sep}${mUH[2].trim()}`,
            streetQuery: mUH[3].trim(),
          };
        }
        const houseOnlyRe = /^(\d+[a-z]?(?:-\d+[a-z]?)?)\s+(.+)$/i;
        const mH = s.match(houseOnlyRe);
        if (mH) {
          return {
            unitPrefix: '',
            houseNumber: mH[1].trim(),
            fullPrefix: mH[1].trim(),
            streetQuery: mH[2].trim(),
          };
        }
        return { unitPrefix: '', houseNumber: '', fullPrefix: '', streetQuery: s };
      };

      const applyTypedNumber = (street, typed) => {
        const st = String(street || '').trim();
        if (!st || !typed?.fullPrefix) return st;
        const stLow = st.toLowerCase();
        const hasUnit = /^(?:unit|apt|suite|ste|flat|lot|shop)\s*[a-z0-9-]+|^[a-z0-9]+\//i.test(st);
        const leadingNumMatch = st.match(/^(\d+[a-z]?(?:-\d+[a-z]?)?)\b/i);
        if (typed.unitPrefix) {
          if (hasUnit) return st;
          const sep = typed.unitPrefix.endsWith('/') ? '' : (typed.unitPrefix.endsWith(',') ? ' ' : ', ');
          if (leadingNumMatch && leadingNumMatch[1].toLowerCase() === typed.houseNumber.toLowerCase()) {
            return `${typed.unitPrefix}${sep}${st}`;
          }
          if (!leadingNumMatch) {
            return `${typed.fullPrefix} ${st}`;
          }
          return st;
        }
        if (!leadingNumMatch && !hasUnit) {
          return `${typed.fullPrefix} ${st}`;
        }
        return st;
      };

      const typed = parseLeadingAddressNumber(q);
      const qTokens = q.toLowerCase().split(/[\s,]+/).filter(Boolean);

      // Layer 1: Instant active-user recent saved addresses (0ms, NEVER stored in shared cache!)
      const recentMatches = [];
      const recentSeen = new Set();
      const addRecent = (rawFull, rawStreet = '', rawSuburb = '') => {
        const fullClean = String(rawFull || '').trim().replace(/\s+/g, ' ');
        if (!fullClean || fullClean.length < 5) return;
        const low = fullClean.toLowerCase();
        if (recentSeen.has(low)) return;
        if (!qTokens.every((t) => low.includes(t))) return;
        recentSeen.add(low);
        const commaIdx = fullClean.indexOf(',');
        const street = String(rawStreet || (commaIdx > 0 ? fullClean.slice(0, commaIdx) : fullClean)).trim();
        const suburb = String(rawSuburb || (commaIdx > 0 ? fullClean.slice(commaIdx + 1) : '')).trim();
        recentMatches.push({ full: fullClean, street, suburb, lat: null, lng: null, isRecent: true });
      };
      try {
        const calEvents = loadCalendarEvents();
        for (let i = calEvents.length - 1; i >= 0 && recentMatches.length < 2; i--) {
          const ev = calEvents[i];
          const full = [ev?.address, ev?.suburb].filter(Boolean).join(', ');
          if (full) addRecent(full, ev?.address || '', ev?.suburb || '');
        }
        if (recentMatches.length < 2) {
          const vaultItems = loadVaultIndex();
          for (let i = vaultItems.length - 1; i >= 0 && recentMatches.length < 2; i--) {
            const v = vaultItems[i];
            if (v?.address) addRecent(v.address);
          }
        }
      } catch { /* ignore recent lookup issues */ }

      const parseArcGisText = (rawText) => {
        let cleaned = String(rawText || '').trim();
        if (!cleaned) return null;
        cleaned = cleaned.replace(/,\s*(?:AUS|Australia|USA|United States(?: of America)?)\s*$/i, '').trim();
        const parts = cleaned.split(/\s*,\s*/).filter(Boolean);
        if (!parts.length) return null;

        let street = '';
        let suburb = '';
        const isPostcode = (val) => /^\d{4,5}(?:-\d{4})?$/.test(String(val || '').trim());

        if (parts.length >= 4) {
          street = applyTypedNumber(parts[0], typed);
          const city = parts[1];
          const state = abbrState(parts[2]);
          const pc = parts[3];
          suburb = country === 'US'
            ? [city, [state, pc].filter(Boolean).join(' ')].filter(Boolean).join(', ')
            : [city, state, pc].filter(Boolean).join(' ');
        } else if (parts.length === 3) {
          if (isPostcode(parts[2]) && abbrState(parts[1]).length <= 3) {
            const city = parts[0];
            const state = abbrState(parts[1]);
            const pc = parts[2];
            suburb = country === 'US'
              ? [city, [state, pc].filter(Boolean).join(' ')].filter(Boolean).join(', ')
              : [city, state, pc].filter(Boolean).join(' ');
          } else {
            street = applyTypedNumber(parts[0], typed);
            const city = parts[1];
            const third = abbrState(parts[2]);
            suburb = country === 'US'
              ? [city, third].filter(Boolean).join(', ')
              : [city, third].filter(Boolean).join(' ');
          }
        } else if (parts.length === 2) {
          street = applyTypedNumber(parts[0], typed);
          suburb = abbrState(parts[1]);
        } else {
          street = applyTypedNumber(parts[0], typed);
        }
        const full = [street, suburb].filter(Boolean).join(', ');
        if (!full) return null;
        return { full, street: street || suburb, suburb: street ? suburb : '', lat: null, lng: null };
      };

      const formatStructuredAddress = ({ houseNumber, road, name, city, state, postcode, lat, lng }) => {
        const streetRaw = [houseNumber, road || (name && name.toLowerCase() !== String(city || '').toLowerCase() ? name : '')]
          .filter(Boolean)
          .join(' ')
          .trim();
        const cityPart = String(city || '').trim();
        const stateAbbr = abbrState(state);
        const pc = String(postcode || '').trim();
        const suburb = country === 'US'
          ? [cityPart, [stateAbbr, pc].filter(Boolean).join(' ')].filter(Boolean).join(', ')
          : [cityPart, stateAbbr, pc].filter(Boolean).join(' ');
        const baseStreet = streetRaw && cityPart && streetRaw.toLowerCase() === cityPart.toLowerCase() ? '' : streetRaw;
        const street = baseStreet ? applyTypedNumber(baseStreet, typed) : '';
        const full = [street, suburb].filter(Boolean).join(', ');
        if (!full) return null;
        return {
          full,
          street: street || cityPart,
          suburb: street ? suburb : '',
          lat: Number.isFinite(Number(lat)) ? Number(lat) : null,
          lng: Number.isFinite(Number(lng)) ? Number(lng) : null,
        };
      };

      // Cache ONLY remote suggestions (non-user-specific) so accounts never leak into each other
      if (!globalThis.__addrSuggestCache) globalThis.__addrSuggestCache = new Map();
      const cache = globalThis.__addrSuggestCache;
      const cacheKey = `${country}:${q.toLowerCase()}`;
      const cached = cache.get(cacheKey);
      let remoteSuggestions = null;

      if (cached && Date.now() - cached.ts < 10 * 60 * 1000) {
        remoteSuggestions = cached.suggestions;
      } else {
        const seen = new Set();
        remoteSuggestions = [];
        const pushUnique = (item) => {
          if (!item || !item.full) return;
          const k = item.full.toLowerCase();
          if (seen.has(k) || remoteSuggestions.length >= 6) return;
          seen.add(k);
          remoteSuggestions.push(item);
        };

        // Layer 2: Primary commercial-grade rooftop autocomplete — Esri ArcGIS World Geocoder (free, no key)
        try {
          const arcCC = country === 'US' ? 'USA' : 'AUS';
          const arcUrl = `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/suggest?text=${encodeURIComponent(q)}&countryCode=${arcCC}&category=Address,Subaddress,Street%20Address,Postal,Populated%20Place&maxSuggestions=7&f=json`;
          const ar = await fetch(arcUrl, {
            headers: {
              'User-Agent': 'SnapTrades/2.0 (https://snaptrades.io)',
              Accept: 'application/json',
            },
            signal: AbortSignal.timeout(3000),
          });
          if (ar.ok) {
            const aj = await ar.json();
            for (const s of Array.isArray(aj?.suggestions) ? aj.suggestions : []) {
              if (s?.isCollection) continue;
              pushUnique(parseArcGisText(s?.text));
            }
          }
        } catch { /* fallback below */ }

        // Layer 3A: Fallback — Photon fast fuzzy search (+ street-only retry to preserve house numbers)
        if (remoteSuggestions.length < 4) {
          const fetchPhoton = async (queryText) => {
            const bbox = country === 'US' ? '-125.0,24.4,-66.9,49.4' : '112.9,-43.7,153.7,-10.0';
            const pUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(queryText)}&limit=8&lang=en&bbox=${bbox}`;
            const pr = await fetch(pUrl, {
              headers: {
                'User-Agent': 'SnapTrades/2.0 (https://snaptrades.io)',
                Accept: 'application/json',
              },
              signal: AbortSignal.timeout(3000),
            });
            if (!pr.ok) return 0;
            const pj = await pr.json();
            const wantCC = country === 'US' ? 'US' : 'AU';
            let added = 0;
            for (const feat of Array.isArray(pj?.features) ? pj.features : []) {
              const p = feat?.properties || {};
              const cc = String(p.countrycode || '').toUpperCase();
              if (cc && cc !== wantCC) continue;
              const coords = Array.isArray(feat?.geometry?.coordinates) ? feat.geometry.coordinates : [];
              const city = country === 'AU'
                ? (p.district || p.suburb || p.locality || p.city || p.town || p.village || '')
                : (p.city || p.town || p.village || p.locality || p.district || p.county || '');
              const before = remoteSuggestions.length;
              pushUnique(formatStructuredAddress({
                houseNumber: p.housenumber || '',
                road: p.street || '',
                name: p.name || '',
                city,
                state: p.state || '',
                postcode: p.postcode || '',
                lat: coords[1],
                lng: coords[0],
              }));
              if (remoteSuggestions.length > before) added++;
            }
            return added;
          };
          try {
            const added = await fetchPhoton(q);
            if (added === 0 && typed.fullPrefix && typed.streetQuery.length >= 3) {
              await fetchPhoton(typed.streetQuery);
            }
          } catch { /* fallback below */ }
        }

        // Layer 3B: Fallback — Nominatim (with street-only retry if house number isn't indexed)
        if (remoteSuggestions.length < 3) {
          const fetchNominatim = async (queryText) => {
            const nUrl = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&countrycodes=${geoRule.geoCode}&limit=6&q=${encodeURIComponent(queryText)}`;
            const nr = await fetch(nUrl, {
              headers: {
                'User-Agent': 'SnapTrades/2.0 (https://snaptrades.io)',
                Accept: 'application/json',
              },
              signal: AbortSignal.timeout(3000),
            });
            if (!nr.ok) return 0;
            const arr = await nr.json();
            let added = 0;
            for (const hit of Array.isArray(arr) ? arr : []) {
              const a = hit?.address || {};
              const city = country === 'AU'
                ? (a.suburb || a.locality || a.town || a.city || a.village || a.hamlet || '')
                : (a.city || a.town || a.village || a.suburb || a.hamlet || a.county || '');
              const before = remoteSuggestions.length;
              pushUnique(formatStructuredAddress({
                houseNumber: a.house_number || '',
                road: a.road || '',
                name: hit.name || '',
                city,
                state: a.state || '',
                postcode: a.postcode || '',
                lat: hit.lat,
                lng: hit.lon,
              }));
              if (remoteSuggestions.length > before) added++;
            }
            return added;
          };
          try {
            const added = await fetchNominatim(q);
            if (added === 0 && typed.fullPrefix && typed.streetQuery.length >= 3) {
              await fetchNominatim(typed.streetQuery);
            }
          } catch { /* fail gracefully with empty list */ }
        }

        if (cache.size >= 500) {
          const oldestKey = cache.keys().next().value;
          if (oldestKey) cache.delete(oldestKey);
        }
        cache.set(cacheKey, { ts: Date.now(), suggestions: remoteSuggestions });
      }

      // Merge recent saved addresses first, deduplicated against live suggestions, max 7 total
      const merged = [];
      const mergedSeen = new Set();
      for (const item of [...recentMatches, ...(remoteSuggestions || [])]) {
        const k = String(item?.full || '').toLowerCase();
        if (!k || mergedSeen.has(k)) continue;
        mergedSeen.add(k);
        merged.push(item);
        if (merged.length >= 7) break;
      }

      return sendJson(res, 200, { ok: true, suggestions: merged });
    } catch {
      return sendJson(res, 200, { ok: true, suggestions: [] });
    }
  }

  // Australian GPS Geocoder with Permanent Disk Cache (zero paid map API bills!)
  if (req.method === 'POST' && urlPath === '/api/tools/calendar/geocode') {
    try {
      const body = await readJsonBody(req);
      const queries = Array.isArray(body.queries) ? body.queries.slice(0, 25) : [];
      const cacheFile = path.join(DATA_DIR, 'geocode-cache.json');
      const cache = loadJsonFile(cacheFile, {});
      let cacheDirty = false;
      const results = {};

      const geoRule = getCountryRule(body.country || getActiveCountry());
      const lookupOne = async (qStr) => {
        const key = `${geoRule.geoCode}:${qStr.trim().toLowerCase()}`;
        if (!qStr.trim()) return null;
        if (cache[key]) return cache[key];
        try {
          const url = `https://nominatim.openstreetmap.org/search?format=json&countrycodes=${geoRule.geoCode}&limit=1&q=${encodeURIComponent(qStr)}`;
          const r = await fetch(url, {
            headers: {
              'User-Agent': 'SnapTrades/2.0 (https://snaptrades.io)',
              Accept: 'application/json',
            },
          });
          if (!r.ok) return null;
          const arr = await r.json();
          if (Array.isArray(arr) && arr[0]?.lat && arr[0]?.lon) {
            const hit = {
              lat: Number(arr[0].lat),
              lng: Number(arr[0].lon),
              displayName: String(arr[0].display_name || qStr),
            };
            cache[key] = hit;
            cacheDirty = true;
            return hit;
          }
        } catch { /* ignore network hiccup */ }
        return null;
      };

      const events = loadCalendarEvents();
      let eventsDirty = false;

      for (const item of queries) {
        const id = String(item.id || '').trim();
        const addr = String(item.address || '').trim();
        const sub = String(item.suburb || '').trim();
        if (!id || (!addr && !sub)) continue;

        const existingEv = events.find((e) => e.id === id);
        if (existingEv && Number.isFinite(existingEv.lat) && Number.isFinite(existingEv.lng)) {
          results[id] = { lat: existingEv.lat, lng: existingEv.lng, displayName: `${addr} ${sub}`.trim() };
          continue;
        }

        const fullQ = [addr, sub, geoRule.geoName].filter(Boolean).join(', ');
        let hit = await lookupOne(fullQ);
        if (!hit && addr) {
          const cleanStreet = addr.replace(/^(?:unit|apt|suite|shop|lot|flat)\s*[a-z0-9-]+\s*[/,]?\s*/i, '').replace(/^[a-z0-9]+\s*\/\s*/i, '').trim();
          if (cleanStreet && cleanStreet !== addr) {
            hit = await lookupOne([cleanStreet, sub, geoRule.geoName].filter(Boolean).join(', '));
          }
        }
        if (!hit && sub) {
          hit = await lookupOne(`${sub}, ${geoRule.geoName}`);
        }
        if (hit) {
          results[id] = hit;
          if (existingEv) {
            existingEv.lat = hit.lat;
            existingEv.lng = hit.lng;
            eventsDirty = true;
          }
        }
      }

      if (cacheDirty) saveJsonFile(cacheFile, cache);
      if (eventsDirty) saveCalendarEvents(events);
      return sendJson(res, 200, { ok: true, results });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // AI Natural-Language & Screenshot Job Scheduler (detects clashes + books 1 or multiple jobs!)
  if (req.method === 'POST' && urlPath === '/api/tools/calendar/ai-schedule') {
    try {
      const body = await readJsonBody(req);
      const aiConfig = resolveAiConfig(body);
      const { prompt = '', images = [], referenceDate = new Date().toISOString().slice(0, 10), profile = {} } = body;
      if (!prompt.trim() && !images.length) {
        return sendJson(res, 400, { ok: false, error: 'Describe the booking(s) or drop a screenshot of a client text/work order.' });
      }
      const existing = loadCalendarEvents();
      const dayName = new Date(referenceDate + 'T00:00:00').toLocaleDateString('en-AU', { weekday: 'long' });
      const promptText = `You are SnapTrades's Smart Australian Trade Dispatch Scheduler for "${profile.businessName || 'Trade Services'}" (${profile.tradeType || 'Trade'}).
Today's date is ${referenceDate} (${dayName}).
Existing upcoming bookings (check for clashes on the same crew/van!):
${JSON.stringify(existing.slice(-30).map((e) => ({ date: e.date, startTime: e.startTime, durationMins: e.durationMins, crew: e.crew, suburb: e.suburb, title: e.title })))}

Tradie's scheduling request / pasted SMS / email:
"${prompt || '(Extract booking details from attached screenshot/work order)'}"

Extract ALL jobs to schedule (1 or more). Convert relative dates like "tomorrow", "this Friday", "next Monday" accurately from ${referenceDate}.
If a requested time clashes with an existing booking on the same crew, note it clearly in "clashWarning" and suggest a clean alternative time slot.

Return ONLY valid JSON:
{
  "summary": "Short confirmation of what was scheduled",
  "clashWarning": "Empty string if no clashes, or clear warning + suggested open time slot",
  "bookings": [
    {
      "title": "Clear short job title",
      "clientName": "Client name",
      "clientEmail": "Email if mentioned",
      "phone": "Phone if mentioned",
      "address": "Street address",
      "suburb": "Suburb",
      "date": "YYYY-MM-DD",
      "startTime": "HH:MM (24h, e.g. 09:00 or 13:30)",
      "durationMins": 90,
      "crew": "Van 1",
      "status": "booked|urgent|quoted",
      "estValue": "$380 or empty string",
      "accessNotes": "Gate code, lockbox, tenant contact, dogs, parking",
      "partsNeeded": "Parts/materials to load on the van",
      "notes": "Any extra details"
    }
  ]
}`;
      const imgs = images.map((img, i) => ({ dataUrl: img.dataUrl, contextLabel: `BOOKING SCREENSHOT #${i + 1}` }));
      let aiRes = {};
      try {
        aiRes = await callVisionJson({ ...aiConfig, promptText, images: imgs });
      } catch (aiErr) {
        if (!prompt.trim()) throw aiErr;
        // Graceful local NLP fallback if AI temporarily times out/errors on a plain-text booking
        aiRes = { summary: '', clashWarning: '', bookings: [] };
      }

      let newBookings = Array.isArray(aiRes.bookings)
        ? aiRes.bookings
        : aiRes.booking && typeof aiRes.booking === 'object'
          ? [aiRes.booking]
          : aiRes.title
            ? [aiRes]
            : [];

      // Deterministic smart fallback if AI returned empty bookings for a text prompt
      if (!newBookings.length && prompt.trim()) {
        const raw = prompt.trim();
        const lower = raw.toLowerCase();
        const [ry, rm, rd] = referenceDate.split('-').map(Number);
        const targetDt = new Date(ry, (rm || 1) - 1, rd || 1);
        if (/\btomorrow\b/.test(lower)) {
          targetDt.setDate(targetDt.getDate() + 1);
        } else {
          const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
          const foundDayIdx = dayNames.findIndex((dn) => new RegExp(`\\b${dn}\\b`).test(lower));
          if (foundDayIdx >= 0) {
            let diff = (foundDayIdx - targetDt.getDay() + 7) % 7;
            if (diff === 0) diff = 7;
            targetDt.setDate(targetDt.getDate() + diff);
          }
        }
        const p2 = (n) => String(n).padStart(2, '0');
        const isoDate = `${targetDt.getFullYear()}-${p2(targetDt.getMonth() + 1)}-${p2(targetDt.getDate())}`;

        let startTime = '09:00';
        const tm = lower.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/);
        if (tm) {
          let h = Number(tm[1]);
          const min = Number(tm[2] || 0);
          if (tm[3] === 'pm' && h < 12) h += 12;
          if (tm[3] === 'am' && h === 12) h = 0;
          startTime = `${p2(h)}:${p2(min)}`;
        }
        let durationMins = 90;
        const hrM = lower.match(/(\d+(?:\.\d+)?)\s*(?:hr|hrs|hour|hours)\b/);
        const minM = lower.match(/(\d+)\s*(?:min|mins|minutes)\b/);
        if (hrM) durationMins = Math.max(30, Math.round(Number(hrM[1]) * 60));
        else if (minM) durationMins = Math.max(15, Number(minM[1]));

        const valM = raw.match(/\$\s*[\d,]+(?:\.\d{2})?/);
        const crewM = raw.match(/\b(Van\s*\d+|Crew\s*\d+)\b/i);
        const phoneM = raw.match(/\b04\d{2}[\s-]?\d{3}[\s-]?\d{3}\b/);
        const gateM = raw.match(/(?:gate|code|pin|lockbox)[^,.\n]*/i);
        const clientM = raw.match(/(?:book|for)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/);

        newBookings = [
          {
            title: raw.slice(0, 72),
            clientName: clientM ? clientM[1] : '',
            phone: phoneM ? phoneM[0] : '',
            address: '',
            suburb: '',
            date: isoDate,
            startTime,
            durationMins,
            crew: crewM ? crewM[1] : 'Van 1',
            status: /\b(urgent|emergency|asap|burst|leak)\b/i.test(raw) ? 'urgent' : 'booked',
            estValue: valM ? valM[0].replace(/\s+/g, '') : '',
            accessNotes: gateM ? gateM[0].trim() : '',
            partsNeeded: '',
            notes: raw,
          },
        ];
      }

      if (!newBookings.length) {
        return sendJson(res, 400, { ok: false, error: 'Could not extract a booking — include a job title, day, or time.' });
      }

      const created = [];
      const allConflicts = [];

      newBookings.forEach((b) => {
        const ev = {
          id: `cal-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          title: String(b.title || 'Booked Trade Job').trim(),
          clientName: String(b.clientName || '').trim(),
          clientEmail: String(b.clientEmail || '').trim(),
          phone: String(b.phone || '').trim(),
          address: String(b.address || '').trim(),
          suburb: String(b.suburb || '').trim(),
          date: /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || '')) ? b.date : referenceDate,
          startTime: /^\d{2}:\d{2}$/.test(String(b.startTime || '')) ? b.startTime : '09:00',
          durationMins: Math.max(15, Number(b.durationMins || 90)),
          crew: String(b.crew || 'Van 1').trim(),
          status: String(b.status || 'booked').trim(),
          estValue: String(b.estValue || '').trim(),
          accessNotes: String(b.accessNotes || '').trim(),
          partsNeeded: String(b.partsNeeded || '').trim(),
          notes: String(b.notes || '').trim(),
        };
        const clashes = findCalendarConflicts(existing, ev);
        if (clashes.length) allConflicts.push({ booking: ev.title, clashesWith: clashes.map((c) => `${c.title} (${c.startTime})`) });
        existing.push(ev);
        created.push(ev);
      });
      saveCalendarEvents(existing);

      return sendJson(res, 200, {
        ok: true,
        summary: aiRes.summary || `Scheduled ${created.length} job(s).`,
        clashWarning: aiRes.clashWarning || '',
        conflicts: allConflicts,
        created,
        events: existing,
      });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  // AI Smart Day Route Optimizer & Gap Finder
  if (req.method === 'POST' && urlPath === '/api/tools/calendar/optimize') {
    try {
      const body = await readJsonBody(req);
      const aiConfig = resolveAiConfig(body);
      const { date = new Date().toISOString().slice(0, 10), profile = {} } = body;
      const all = loadCalendarEvents();
      const dayJobs = all.filter((e) => e.date === date);
      if (!dayJobs.length) {
        return sendJson(res, 400, { ok: false, error: `No jobs booked on ${date} to optimize.` });
      }
      const promptText = `You are SnapTrades's Australian Trade Route & Day Optimizer for "${profile.businessName || 'Trade Services'}".
Optimize the stop order & schedule for ${date} to minimise driving between suburbs, group nearby jobs, highlight any open time gaps where an extra urgent callout can fit, and generate a crisp Morning Crew SMS Brief + combined van parts checklist.

BOOKED JOBS ON ${date}:
${JSON.stringify(dayJobs)}

Return ONLY valid JSON:
{
  "headline": "Short optimization summary (e.g. Suburb-clustered 4 stops, saves ~35 mins drive time)",
  "orderedIds": ["cal-..."],
  "suggestedTimes": { "cal-...": "08:00" },
  "openGaps": ["e.g. 12:30 PM – 2:00 PM open window near Norwood (good for 1 quick repair)"],
  "vanPartsChecklist": ["Combined part 1", "Combined part 2"],
  "crewSmsBrief": "Crisp ready-to-text morning run sheet for the crew"
}`;
      const opt = await callVisionJson({ ...aiConfig, promptText, images: [] });
      // Optionally apply suggested start times if requested
      if (body.applyTimes && opt.suggestedTimes && typeof opt.suggestedTimes === 'object') {
        all.forEach((ev) => {
          const t = opt.suggestedTimes[ev.id];
          if (t && /^\d{2}:\d{2}$/.test(String(t))) ev.startTime = t;
        });
        saveCalendarEvents(all);
      }
      return sendJson(res, 200, { ok: true, optimization: opt, dayJobs, events: all });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  // Live AI Voice Transcription for Speak / Dictate Buttons (works in every browser!)
  if (req.method === 'POST' && urlPath === '/api/transcribe') {
    try {
      const body = await readJsonBody(req);
      const aiConfig = resolveAiConfig(body);
      const parsed = parseDataUrl(body.audioDataUrl || '');
      if (!parsed) {
        return sendJson(res, 400, { ok: false, error: 'No audio recording received.' });
      }
      const prevTail = String(body.contextTail || '').trim().slice(-140);
      const isUS = getActiveCountry() === 'US';
      const promptText = `You are an ultra-fast live ${isUS ? 'US contractor' : 'Australian trade'} speech-to-text engine.
Transcribe ONLY clear spoken human speech from this short audio clip into clean English.
- Format ${isUS ? 'US trade terms naturally (inches, ft, $, EIN, Zelle, Venmo, Home Depot, Lowe\'s, Ferguson, ZIP codes).' : 'Australian trade terms naturally (mm, m, $, BSB, PayID, ABN, Reece, Bunnings, Clipsal, Colorbond, suburb names).'}
- ${prevTail ? `The previous spoken words ended with: "${prevTail}". Do NOT repeat those previous words — output ONLY the NEW words spoken in this clip.` : 'Output ONLY the exact words spoken.'}
- If the audio is silent, breathing, clicks, or background noise with no clear spoken words, return {"text":""}.
Return ONLY valid JSON: {"text":""}`;

      // Use ultra-fast flash-lite for sub-second live streaming (falls back to default model if needed)
      const fastModel = aiConfig.provider === 'gemini' ? 'gemini-3.5-flash-lite' : aiConfig.model;
      let out;
      try {
        out = await callVisionJson({
          ...aiConfig,
          model: fastModel,
          promptText,
          images: [{ dataUrl: `data:${parsed.mimeType};base64,${parsed.data}` }],
        });
      } catch {
        out = await callVisionJson({
          ...aiConfig,
          promptText,
          images: [{ dataUrl: `data:${parsed.mimeType};base64,${parsed.data}` }],
        });
      }
      const cleanTxt = String(out.text || '').trim();
      // Guard against non-speech filler hallucinations
      const filtered = /^(\(silence\)|\[silence\]|silence|no speech\.?|there is no speech.*)$/i.test(cleanTxt) ? '' : cleanTxt;
      return sendJson(res, 200, { ok: true, text: filtered });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/agent/run') {
    try {
      const fairUseAgent = checkAiFairUse(req, 'jobs');
      if (!fairUseAgent.ok) return sendJson(res, 429, { ok: false, error: fairUseAgent.error });
      const body = await readJsonBody(req);
      const aiConfig = resolveAiConfig(body);
      const { command = '', images = [], history = [], profile = {} } = body;
      if (!command.trim() && !images.length) {
        return sendJson(res, 400, { ok: false, error: 'Tell the AI Assistant what you want done (or attach a photo).' });
      }

      const existingFolders = loadVaultFolders();
      const existingItems = loadVaultIndex();
      const allExpenses = loadExpenses();
      const nowCountry = getActiveCountry();
      const nowFy = getFinancialYear(new Date().toISOString().slice(0, 10), nowCountry);
      const fyExpenses = allExpenses.filter((e) => getFinancialYear(e.date, nowCountry).fyLabel === nowFy.fyLabel);
      const qExpenses = fyExpenses.filter((e) => getFinancialYear(e.date, nowCountry).quarter === nowFy.quarter);
      const sumExp = (list) => ({
        count: list.length,
        totalIncGst: Number(list.reduce((s, x) => s + (Number(x.totalIncGst) || 0), 0).toFixed(2)),
        gstClaimable: Number(list.reduce((s, x) => s + (x.hasGst !== false ? (Number(x.gstAmount) || 0) : 0), 0).toFixed(2)),
        exGst: Number(list.reduce((s, x) => s + (Number(x.exGst) || 0), 0).toFixed(2)),
      });
      const binItems = loadRecycleBin();
      const upcomingCal = loadCalendarEvents()
        .filter((e) => (e.date || '') >= new Date().toISOString().slice(0, 10))
        .sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`))
        .slice(0, 15);

      const vaultSnapshot = {
        folders: existingFolders.map((f) => ({ id: f.id, name: f.name })),
        recentItems: existingItems.slice(0, 25).map((it) => ({
          id: it.id,
          kind: it.kind,
          title: it.title,
          ref: it.ref,
          clientName: it.clientName,
          amount: it.amount || '',
          folderId: it.folderId || '',
        })),
        upcomingCalendarJobs: upcomingCal.map((e) => ({
          id: e.id,
          title: e.title,
          clientName: e.clientName,
          date: e.date,
          startTime: e.startTime,
          crew: e.crew,
          suburb: e.suburb,
        })),
        basTracker: {
          currentFy: nowFy.fyLabel,
          currentQuarter: nowFy.quarter,
          thisQuarterTotals: sumExp(qExpenses),
          thisFyTotals: sumExp(fyExpenses),
          allTimeTotals: sumExp(allExpenses),
          recentReceipts: allExpenses.slice(0, 15).map((r) => ({
            id: r.id,
            date: r.date,
            supplier: r.supplier,
            totalIncGst: r.totalIncGst,
            gstAmount: r.gstAmount,
            hasGst: r.hasGst !== false,
            category: r.category,
            jobTag: r.jobTag || '',
          })),
        },
        recycleBin: binItems.slice(0, 25).map((b) => ({
          binId: b.binId,
          binType: b.binType,
          category: b.category,
          title: b.title,
          subtitle: b.subtitle,
          deletedAt: b.deletedAt,
        })),
      };

      const markup = Number(profile.materialMarkupPct ?? 35);
      const hourly = Number(profile.hourlyRate ?? 125);
      const callout = Number(profile.calloutFee ?? 95);
      const today = new Date().toISOString().slice(0, 10);

      const plannerPrompt = `You are SnapTrades's Super-Advanced Autonomous Trade Operations Agent for a trade business ("${profile.businessName || 'My Trade Business'}", Trade: ${profile.tradeType || 'Trade'}, Rates: Callout $${callout}, Labour $${hourly}/hr, Parts Markup +${markup}%, Today: ${today}).
${buildStrictTradeRule(profile.tradeType || 'Trade Services')}

You can ACTUALLY EXECUTE real actions across EVERY SINGLE feature in SnapTrades in sequence. Whatever the tradie asks you to do, plan and return the exact ordered list of actions to carry it out completely in one pass!

STRICT SAFETY RULE: You NEVER permanently delete anything. When the tradie asks to delete something, use "move_to_bin" so it moves safely to the Recycle Bin where they can restore it anytime (or permanently delete it manually inside the Recycle Bin).

LIVE APP STATE (Vault, Calendar, BAS Receipts & Recycle Bin):
${JSON.stringify(vaultSnapshot)}

RECENT CONVERSATION:
${JSON.stringify((history || []).slice(-6))}

TRADIE'S COMMAND:
"${command || 'Process the attached photo(s) cleanly and tell me what you did.'}"
(Attached photos count: ${images.length})

AVAILABLE ACTIONS (you may chain as many as needed in exact execution order):
1. "create_folder": { "name": "Exact folder name requested" }
2. "create_invoice": {
     "clientName": "...", "clientEmail": "...", "propertyAddress": "...",
     "jobTitle": "Crisp professional invoice title",
     "workDescription": "Professional 2-4 sentence summary of what work was carried out & tested (rewrite rough notes professionally!)",
     "lineItems": [{ "description": "Professional line item wording", "qty": 1, "unitPrice": 125 }],
     "taxRate": 10, "dueDays": 7, "paymentMethod": "${profile.paymentMethod || 'both'}",
     "folderName": "Optional folder name to save into"
   }
3. "create_quote": { "clientName": "...", "propertyAddress": "...", "audience": "homeowner|property_manager|commercial", "tone": "warm_closer|straight_shooter|premium_white_glove|strata_corporate", "targetPrice": "Optional exact $ ex GST if tradie stated a price", "bonusOffer": "Optional real sweetener/bonus", "availability": "Optional schedule note", "inquiryNote": "Full scope to quote", "folderName": "Optional folder name" }
4. "create_customer_link": { "businessName": "${profile.businessName || ''}", "customerName": "Client name (optional)", "priceBands": "Optional guide", "folderName": "Optional folder name" }
5. "create_variation": { "clientName": "...", "propertyAddress": "...", "extraWork": "...", "extraPrice": "+$...", "scheduleImpact": "...", "folderName": "Optional folder name" }
6. "clean_paperwork": { "instruction": "Any specific cleanup instruction", "folderName": "Optional folder name" }
7. "find_parts": { "query": "Materials/parts needed", "tradeType": "${profile.tradeType || 'All Trades'}", "folderName": "Optional folder name" }
8. "create_takeoff": { "scope": "Dimensions & scope", "wastagePct": 10, "supplier": "Trade Desk", "folderName": "Optional folder name" }
9. "create_invoice_chaser": { "clientName": "...", "invoiceRef": "...", "amount": "$...", "daysOverdue": "14", "jobDesc": "..." }
10. "save_note": { "title": "...", "note": "...", "folderName": "Optional folder name" }
11. "save_link": { "title": "...", "url": "https://...", "folderName": "Optional folder name" }
12. "move_item": { "query": "Title, ref, or client name of existing Vault item", "targetFolderName": "Target folder name" }
13. "schedule_job": { "title": "Job title", "clientName": "...", "phone": "...", "address": "...", "suburb": "...", "date": "YYYY-MM-DD", "startTime": "09:00", "durationMins": 90, "crew": "Van 1", "status": "booked|urgent|quoted", "estValue": "$350", "accessNotes": "Gate code / keys", "partsNeeded": "...", "notes": "..." }
14. "generate_logo": { "prompt": "EXACT detailed description of the logo or logo edit/upgrade the tradie asked for — keep EVERY detail, colour, icon, mascot, text, and style they requested!", "editExisting": false, "businessName": "Optional business name", "folderName": "Optional Vault folder name to save logo into" } (Set "editExisting": true if the tradie attached a logo image OR asked to improve/upgrade/edit/redesign their current logo!)
15. "log_receipt": { "supplier": "Store name (if known)", "supplierAbn": "ABN if visible", "date": "YYYY-MM-DD", "totalIncGst": 0, "hasGst": true, "category": "Materials & Parts|Fuel & Vehicle|Tools & Equipment|Subcontractors|Workwear & PPE|Software & Phone|Insurance & Rego|Disposal & Tip Fees|Parking & Tolls|Meals & Crew|Other", "paymentMethod": "Business Card|Personal Card|Cash|Trade Account|Bank Transfer / EFT", "jobTag": "Optional job/client tag", "notes": "Items bought / summary", "saveToVault": true, "folderName": "Optional Vault folder name to save receipt into" } (Use this whenever the tradie attaches a supplier/fuel receipt photo OR tells you they bought/spent money on materials/fuel/tools!)
16. "export_bas_csv": { "period": "fy_current|q1|q2|q3|q4|fy_prev|all", "category": "all or exact category name" } (Use when the tradie asks for their BAS summary, GST claimable total, or accountant CSV export!)
17. "move_to_bin": { "targetType": "vault_item|vault_folder|calendar_event|expense", "query": "Title, supplier, client, ref or ID to safely move to Recycle Bin" }
18. "restore_from_bin": { "query": "Title, client, supplier, category or binId of deleted item currently inside recycleBin to restore" }
19. "open_screen": { "tab": "home|calendar|intake|invoices|quotes|variations|chaser|expenses|vault|recycle|settings", "label": "Short button label" }

RULES:
- If the tradie asks to create a folder AND save something into it (e.g. "log this receipt into a folder called Tax 2026"), include BOTH "create_folder" and "log_receipt" with "folderName": "Tax 2026"!
- When creating an invoice from rough details, apply standard rates ($${callout} callout if applicable, $${hourly}/hr labour if hours mentioned, +${markup}% markup on wholesale part cost if cost is mentioned — or use the exact price if the tradie stated a fixed price). ALWAYS rewrite workDescription and lineItems into spotless professional trade wording!
- When the tradie asks to create a quote, craft ONE single, high-converting, "Can't Resist" itemized quote (NO 3-tier options! Never fake reviews/ratings/awards — match exact prices if stated!).
- If the tradie only asks a question about their Vault, Calendar, BAS/GST totals, spending, or Recycle Bin contents, return "actions": [] and answer accurately using the LIVE APP STATE above in "reply".

Return ONLY valid JSON:
{
  "actions": [
    { "type": "create_folder", "args": { "name": "..." } },
    { "type": "create_invoice", "args": { ... } }
  ],
  "reply": "Short, confident, friendly plain-English confirmation of everything done (do NOT mention AI model names)."
}`;

      const planImgs = images.map((img, i) => ({ dataUrl: img.dataUrl, contextLabel: `ATTACHED PHOTO #${i + 1}` }));
      const plan = await callVisionJson({ ...aiConfig, promptText: plannerPrompt, images: planImgs });
      const plannedActions = Array.isArray(plan.actions) ? plan.actions : [];

      const steps = [];
      const openActions = [];
      let lastFolder = null;
      const baseUrl = getPublicBaseUrl(req);

      const resolveFolder = (folderNameArg) => {
        if (folderNameArg && String(folderNameArg).trim()) {
          const resF = ensureVaultFolderByName(folderNameArg);
          if (resF) {
            lastFolder = resF.folder;
            return resF.folder;
          }
        }
        return lastFolder;
      };

      for (const act of plannedActions.slice(0, 10)) {
        const type = String(act?.type || '').trim();
        const args = act?.args || {};

        if (type === 'create_folder') {
          const resF = ensureVaultFolderByName(args.name);
          if (resF) {
            lastFolder = resF.folder;
            steps.push({
              ok: true,
              icon: '📁',
              label: resF.created ? `Created folder "${resF.folder.name}"` : `Selected existing folder "${resF.folder.name}"`,
            });
            openActions.push({ kind: 'open_folder', label: `📁 Open "${resF.folder.name}"`, folderId: resF.folder.id, folderName: resF.folder.name });
          }
        } else if (type === 'create_invoice') {
          const targetFolder = resolveFolder(args.folderName);
          const invNo = `INV-${Date.now().toString().slice(-5)}`;
          const issueDate = today;
          const dueDays = Number(args.dueDays ?? 7);
          const dueDt = new Date(issueDate + 'T00:00:00');
          dueDt.setDate(dueDt.getDate() + dueDays);
          const dueDate = dueDt.toISOString().slice(0, 10);
          const items = (Array.isArray(args.lineItems) ? args.lineItems : []).map((li) => ({
            description: String(li.description || 'Trade Work').trim(),
            qty: Math.max(0, Number(li.qty ?? 1) || 0),
            unitPrice: Math.max(0, parseMoney(li.unitPrice)),
          }));
          if (!items.length) items.push({ description: args.jobTitle || 'Trade Services Completed', qty: 1, unitPrice: callout });
          const invCountry = getActiveCountry(profile);
          const invRule = getCountryRule(invCountry);
          const isUS = invCountry === 'US';
          const subtotal = Number(items.reduce((s, li) => s + li.qty * li.unitPrice, 0).toFixed(2));
          const taxRate = Math.max(0, Number(args.taxRate ?? invRule.defaultTaxRate) || 0);
          const taxAmount = Number(((subtotal * taxRate) / 100).toFixed(2));
          const total = Number((subtotal + taxAmount).toFixed(2));
          const rawMethod = args.paymentMethod || profile.paymentMethod || (isUS ? 'payid' : 'both');
          const payObj = isUS
            ? {
              method: rawMethod === 'cash' ? 'cash' : 'payid',
              accountName: '',
              bsb: '',
              accountNumber: '',
              payId: profile.payId || '',
            }
            : {
              method: rawMethod,
              accountName: profile.bankAccountName || profile.businessName || '',
              bsb: profile.bankBsb || '',
              accountNumber: profile.bankAccountNumber || '',
              payId: profile.payId || '',
            };
          const invoice = {
            country: invCountry,
            invoiceNumber: invNo,
            jobTitle: args.jobTitle || 'Trade Services Invoice',
            workDescription: args.workDescription || '',
            clientName: args.clientName || '',
            clientEmail: args.clientEmail || '',
            propertyAddress: args.propertyAddress || '',
            issueDate,
            dueDate,
            taxRate,
            lineItems: items,
            subtotal,
            taxAmount,
            total,
            payment: payObj,
            notes: `Please use ${invNo} as your payment reference. Thank you for your business!`,
            clientEmailDraft: {
              subject: `Invoice ${invNo} — ${args.jobTitle || 'Completed Work'}`,
              body: `Hi ${args.clientName || 'there'},\n\nPlease find attached Invoice ${invNo} for ${formatMoney(total)} (due ${dueDate}).\n\nThanks,\n${profile.businessName || ''}`,
            },
            clientSmsDraft: `Hi ${args.clientName || 'there'}, your invoice ${invNo} for ${formatMoney(total)} is ready (due ${dueDate}). Thanks — ${profile.businessName || ''}`,
          };
          const savedInvId = `inv-${invNo.toLowerCase()}`;
          upsertVaultEntry({
            id: savedInvId,
            kind: 'invoice',
            folderId: targetFolder?.id || '',
            title: `${invNo} — ${invoice.jobTitle}`,
            ref: invNo,
            clientName: invoice.clientName,
            address: invoice.propertyAddress,
            amount: formatMoney(total),
            status: `Invoice (${formatMoney(total)})`,
            paperworkPhotos: images.length ? persistVaultImages(savedInvId, images, 'receipt') : [],
            summary: `${items.length} line item(s) • Due ${dueDate}`,
            report: invoice,
          });
          steps.push({
            ok: true,
            icon: '🧾',
            label: `Created Invoice ${invNo} (${formatMoney(total)} incl. ${taxRate}% GST)${targetFolder ? ` and saved into 📁 "${targetFolder.name}"` : ' and saved to Job Vault'}`,
          });
          openActions.push({ kind: 'open_invoice', label: `🧾 Open ${invNo}`, data: invoice });
          openActions.push({ kind: 'download_invoice_pdf', label: `⬇️ Download ${invNo} PDF`, data: invoice });
        } else if (type === 'create_customer_link') {
          const targetFolder = resolveFolder(args.folderName);
          const bizName = String(args.businessName || profile.businessName || 'My Trade Services').trim();
          const slug = slugifyBusiness(bizName) || 'trade-services';
          const customerFor = String(args.customerName || '').trim();
          const custPart = slugifyBusiness(customerFor).slice(0, 18) || 'job';
          const linkId = `${custPart}-${crypto.randomBytes(2).toString('hex')}`;
          const intakeUrl = `${baseUrl}/${slug}/request/${linkId}`;
          const smsInvite = `Hi${customerFor ? ' ' + customerFor : ''}! To save you time and get you an accurate quote fast, tap this link to drop a few photos & tell us what you need done:\n${intakeUrl}\n— ${bizName}`;
          const store = loadJsonFile(INTAKE_FILE, { configs: {}, links: {}, leads: [] });
          if (!store.links) store.links = {};
          store.configs[slug] = {
            slug,
            businessName: bizName,
            tradeType: profile.tradeType || 'General Trade',
            accentColor: profile.accentColor || '#d97706',
            priceBands: args.priceBands || 'Small repair: $180–$380 | Medium job: $450–$1,400 | Major install: $1,500–$4,500+',
            minBudget: 200,
          };
          store.links[linkId] = {
            linkId,
            slug,
            ownerUserId: getActiveUser()?.id || '',
            ...store.configs[slug],
            customerName: customerFor,
            url: intakeUrl,
            smsInvite,
            createdAt: new Date().toISOString(),
            submissions: [],
          };
          saveJsonFile(INTAKE_FILE, store);
          upsertVaultEntry({
            id: linkId,
            kind: 'customer_link',
            folderId: targetFolder?.id || '',
            title: customerFor ? `${customerFor} — Customer Job Link` : `${bizName} — Customer Job Link`,
            ref: linkId.toUpperCase(),
            clientName: customerFor || 'Awaiting Customer',
            status: 'Link Sent (Awaiting Customer)',
            sentLinks: [{ label: 'Customer Job Link (Photos & Details Inside)', url: intakeUrl }],
            smsInvite,
            photos: [],
            summary: 'Customer photos & details stay saved inside this link.',
          });
          steps.push({
            ok: true,
            icon: '🔗',
            label: `Created customer link ${intakeUrl}${targetFolder ? ` and saved into 📁 "${targetFolder.name}"` : ''}`,
          });
          openActions.push({ kind: 'copy_text', label: '📋 Copy Customer Link', text: intakeUrl });
          openActions.push({ kind: 'open_url', label: '↗️ Open Link', url: intakeUrl });
        } else if (type === 'create_quote') {
          const targetFolder = resolveFolder(args.folderName);
          const targetNum = Number(String(args.targetPrice || '').replace(/[^0-9.]/g, '')) || 0;
          const priceGuide = targetNum > 0
            ? `Make lineItems total EXACTLY $${targetNum.toFixed(2)} ex GST ($${(targetNum * 1.1).toFixed(2)} inc 10% GST).`
            : `Price realistically in AUD ex GST using Callout $${callout}, Labour $${hourly}/hr, Markup +${markup}%. If notes state a price, make lineItems total match it!`;
          const qPrompt = `You are Australia's #1 High-Converting Trade Quote Copywriter for "${profile.businessName || 'Trade Services'}" (${profile.tradeType || 'Trade'}).
Client: ${args.clientName || 'Valued Client'} | Address: ${args.propertyAddress || 'To be confirmed'} | Audience: ${args.audience || 'homeowner'} | Tone: ${args.tone || 'warm_closer'}.
${priceGuide}
${args.bonusOffer ? `Real Bonus: "${args.bonusOffer}"` : ''} ${args.availability ? `Real Availability: "${args.availability}"` : ''}
Job list / scope: "${args.inquiryNote || command}"
Create ONE single clear itemized Can't-Resist quote (NO tiers!). Rewrite every item into outcome-focused wording. NEVER invent fake reviews, ratings, testimonials, years, or street addresses.
Return ONLY valid JSON:
{"quoteRef":"Q-${Date.now().toString().slice(-4)}","date":"${today}","validDays":14,"clientName":"${args.clientName || 'Valued Client'}","propertyAddress":"${args.propertyAddress || 'To be confirmed'}","jobTitle":"Magnetic outcome headline","heroPitch":"2-3 persuasive sentences","costOfWaiting":"1 practical sentence on why delaying costs more","estimatedTime":"2-3 hrs","warranty":"2-Year Workmanship","taxRate":10,"lineItems":[{"description":"Outcome-focused item","qty":1,"unitPrice":250}],"whyUs":[{"icon":"🛡️","title":"...","detail":"..."}],"guaranteeTitle":"Our Straight-Up No-Headache Guarantee","guaranteeText":"...","bonusBanner":"...","nextStepCta":"Simply reply YES to this quote — we'll lock in your spot straight away.","inclusions":["..."],"exclusions":["..."],"clientEmail":{"subject":"...","body":"..."},"clientSms":"Formatted mobile-ready Aussie quote SMS with \\n line breaks, ✓ benefit bullets, exact fixed price (ex & inc GST), guarantee/bonus, 'Reply YES to lock it in', and business sign-off.","quickSms":"Punchy 3-4 line SMS with exact scope, fixed price inc GST, guarantee & 'Reply YES'.","followUpSms":"Friendly zero-pressure 48-hour check-in SMS mentioning the specific job."}`;
          const quote = await callVisionJson({ ...aiConfig, promptText: qPrompt, images: planImgs });
          const qSub = (Array.isArray(quote.lineItems) ? quote.lineItems : []).reduce((s, li) => s + (Number(li.qty) || 1) * (Number(li.unitPrice) || 0), 0);
          const qId = `quote-${(quote.quoteRef || Date.now().toString(36)).toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`;
          upsertVaultEntry({
            id: qId,
            kind: 'quote',
            folderId: targetFolder?.id || '',
            title: quote.jobTitle || 'Quote',
            ref: quote.quoteRef || 'QUOTE',
            clientName: quote.clientName || '',
            address: quote.propertyAddress || '',
            amount: qSub > 0 ? `$${(qSub * 1.1).toFixed(2)} inc GST` : '',
            status: 'Quote Saved',
            photos: images.length ? persistVaultImages(qId, images, 'quote') : [],
            summary: quote.heroPitch || quote.summary || '',
            report: quote,
          });
          steps.push({
            ok: true,
            icon: '💰',
            label: `Built Can't-Resist Quote "${quote.jobTitle}" (${quote.quoteRef})${targetFolder ? ` and saved into 📁 "${targetFolder.name}"` : ''}`,
          });
          openActions.push({ kind: 'open_quote', label: `💰 Open Quote ${quote.quoteRef || ''}`, data: quote });
        } else if (type === 'create_variation') {
          const targetFolder = resolveFolder(args.folderName);
          const varRef = `VAR-${Date.now().toString().slice(-4)}`;
          const bizSlug = slugifyBusiness(profile.businessName);
          const approvalUrl = bizSlug ? `${baseUrl}/${bizSlug}/variation/${varRef}` : `${baseUrl}/v/${varRef}`;
          const variation = {
            variationRef: varRef,
            title: `Extra Work — ${String(args.extraWork || 'On-Site Addition').slice(0, 55)}`,
            clientName: args.clientName || 'Client',
            propertyAddress: args.propertyAddress || 'Job Site',
            extraPrice: args.extraPrice || 'TBC ex GST',
            priceNote: 'Additional agreed cost outside original quote (ex GST)',
            scheduleImpact: args.scheduleImpact || 'Completed during current visit',
            scopeDescription: args.extraWork || command,
            exclusions: 'Covers only the additional work described above.',
            approvalSms: `Hi ${args.clientName || 'there'}, confirming the extra work requested on site (${args.extraWork}) for ${args.extraPrice || 'agreed rate'}.\nApprove in 1 tap: ${approvalUrl}`,
            approvalEmail: {
              subject: `Scope Variation Approval (${varRef})`,
              body: `Hi ${args.clientName || 'there'},\n\nPlease confirm approval for the extra work: ${args.extraWork} (${args.extraPrice || 'agreed rate'}).\n\nApprove in 1 tap: ${approvalUrl}`,
            },
          };
          const vStore = loadJsonFile(VARIATIONS_FILE, {});
          vStore[varRef] = { varId: varRef, createdAt: new Date().toISOString(), approvedAt: null, approvedBy: null, declinedAt: null, variation, profile, photoDataUrl: images[0]?.dataUrl || '' };
          saveJsonFile(VARIATIONS_FILE, vStore);
          upsertVaultEntry({
            id: varRef,
            kind: 'variation_link',
            folderId: targetFolder?.id || '',
            title: variation.title,
            ref: varRef,
            clientName: variation.clientName,
            address: variation.propertyAddress,
            amount: variation.extraPrice,
            status: 'Awaiting Approval',
            sentLinks: [{ label: 'Variation Approval Link', url: approvalUrl }],
            photos: images[0]?.dataUrl ? persistVaultImages(varRef, [images[0]], 'var') : [],
            summary: variation.scopeDescription,
          });
          steps.push({
            ok: true,
            icon: '✍️',
            label: `Created Variation Link ${varRef} (${variation.extraPrice})${targetFolder ? ` and saved into 📁 "${targetFolder.name}"` : ''}`,
          });
          openActions.push({ kind: 'copy_text', label: '📋 Copy Approval SMS', text: variation.approvalSms });
          openActions.push({ kind: 'open_url', label: '↗️ Open Approval Page', url: approvalUrl });
        } else if (type === 'clean_paperwork') {
          const targetFolder = resolveFolder(args.folderName);
          const cpPrompt = `Clean the attached messy paperwork / notes into a spotless Australian trade document for "${profile.businessName || 'Trade Services'}". Instruction: "${args.instruction || command}".
Return ONLY valid JSON:
{"documentType":"Cleaned Document","title":"...","date":"${today}","clientName":"","propertyAddress":"","cleanSummary":"...","keyFields":[{"label":"...","value":"..."}],"sections":[{"heading":"...","body":"","bullets":["..."]}],"lineItems":[{"item":"...","qty":"1","amount":"","notes":""}],"totalAmount":"","actionItems":[],"unclearToVerify":[],"cleanPlainText":"..."}`;
          const doc = await callVisionJson({ ...aiConfig, promptText: cpPrompt, images: planImgs });
          const cId = `clean-${Date.now().toString(36)}`;
          upsertVaultEntry({
            id: cId,
            kind: 'cleaned_doc',
            folderId: targetFolder?.id || '',
            title: doc.title || 'Cleaned Paperwork',
            ref: (doc.documentType || 'CLEAN DOC').toUpperCase().slice(0, 18),
            clientName: doc.clientName || '',
            address: doc.propertyAddress || '',
            amount: doc.totalAmount || '',
            status: 'Cleaned & Saved',
            paperworkPhotos: images.length ? persistVaultImages(cId, images, 'clean') : [],
            summary: doc.cleanSummary || '',
            report: doc,
          });
          steps.push({
            ok: true,
            icon: '✨',
            label: `Cleaned paperwork into "${doc.title}"${targetFolder ? ` and saved into 📁 "${targetFolder.name}"` : ''}`,
          });
          openActions.push({ kind: 'open_clean_doc', label: '✨ Open Cleaned Document', data: doc });
        } else if (type === 'find_parts') {
          const targetFolder = resolveFolder(args.folderName);
          const effectiveTrade = args.tradeType || profile.tradeType || 'All Trades';
          const tradeSups = getTradeSuppliersForPrompt(effectiveTrade, nowCountry);
          const spPrompt = `Identify trade parts/materials & best suppliers (${tradeSups}) for: "${args.query || command}" (Trade: ${effectiveTrade}).
${buildStrictTradeRule(effectiveTrade)}
Return ONLY valid JSON:
{"summaryTitle":"...","identificationNotes":"...","parts":[{"name":"...","specs":"...","qty":"1","searchQuery":"2-5 word search term","estTradePrice":"$...","bestSupplier":"<exact supplier from list above>","alternative":"..."}],"pairedConsumables":[{"name":"...","qty":"1","searchQuery":"...","whyNeeded":"..."}],"tradeDeskOrderText":"..."}`;
          const sfRes = await callVisionJson({ ...aiConfig, promptText: spPrompt, images: planImgs });
          if (targetFolder) {
            upsertVaultEntry({
              id: `parts-${Date.now().toString(36)}`,
              kind: 'saved_parts_list',
              folderId: targetFolder.id,
              title: sfRes.summaryTitle || 'Parts & Supplier List',
              ref: 'PARTS',
              status: `${(sfRes.parts || []).length} Part(s)`,
              summary: sfRes.tradeDeskOrderText || sfRes.identificationNotes || '',
            });
          }
          steps.push({
            ok: true,
            icon: '🛒',
            label: `Found ${(sfRes.parts || []).length} trade part(s) with live AU wholesaler links${targetFolder ? ` and saved into 📁 "${targetFolder.name}"` : ''}`,
          });
          openActions.push({ kind: 'open_parts', label: '🛒 Open Parts & Buy Links', data: sfRes });
        } else if (type === 'create_takeoff') {
          const targetFolder = resolveFolder(args.folderName);
          const toPrompt = `Calculate Australian material takeoff with +${args.wastagePct || 10}% wastage for: "${args.scope || command}" (Trade: ${profile.tradeType || 'Building'}).
Return ONLY valid JSON:
{"projectTitle":"...","wastagePct":${Number(args.wastagePct || 10)},"measurementSummary":"...","assumptionsToVerify":[],"primaryMaterials":[{"item":"...","netQty":"...","withWastageQty":"...","unit":"...","notes":"..."}],"forgottenConsumables":[{"item":"...","qty":"...","whyNeeded":"..."}],"supplierOrderText":"...","orderCsv":"Item,OrderQty,Unit\\n"}`;
          const takeoff = await callVisionJson({ ...aiConfig, promptText: toPrompt, images: planImgs });
          upsertVaultEntry({
            id: `takeoff-${Date.now().toString(36)}`,
            kind: 'takeoff',
            folderId: targetFolder?.id || '',
            title: takeoff.projectTitle || 'Material Takeoff',
            ref: 'TAKEOFF',
            status: `+${takeoff.wastagePct || 10}% Wastage`,
            summary: takeoff.measurementSummary || '',
            report: takeoff,
          });
          steps.push({
            ok: true,
            icon: '📐',
            label: `Built Material Takeoff "${takeoff.projectTitle}"${targetFolder ? ` and saved into 📁 "${targetFolder.name}"` : ''}`,
          });
          openActions.push({ kind: 'open_takeoff', label: '📐 Open Material Takeoff', data: takeoff });
        } else if (type === 'create_invoice_chaser') {
          const chPrompt = `Write a 3-stage Polite -> Firm -> Final overdue invoice follow-up pack for "${profile.businessName || 'Trade Services'}": Client ${args.clientName}, Invoice ${args.invoiceRef || ''}, Amount ${args.amount || ''}, Days overdue: ${args.daysOverdue || 14}, Job: ${args.jobDesc || ''}.
Return ONLY valid JSON:
{"stages":[{"stage":"Stage 1 — Friendly Nudge","whenToSend":"3-7 days","sms":"...","emailSubject":"...","emailBody":"..."},{"stage":"Stage 2 — Firm Reminder","whenToSend":"14-21 days","sms":"...","emailSubject":"...","emailBody":"..."},{"stage":"Stage 3 — Final Notice","whenToSend":"30+ days","sms":"...","emailSubject":"...","emailBody":"..."}]}`;
          const chase = await callVisionJson({ ...aiConfig, promptText: chPrompt, images: [] });
          steps.push({
            ok: true,
            icon: '💸',
            label: `Generated 3-stage overdue invoice follow-up pack for ${args.clientName || 'client'}`,
          });
          openActions.push({ kind: 'copy_text', label: '💬 Copy Stage 1 SMS', text: chase.stages?.[0]?.sms || '' });
          openActions.push({ kind: 'copy_text', label: '💬 Copy Stage 2 SMS', text: chase.stages?.[1]?.sms || '' });
        } else if (type === 'save_note') {
          const targetFolder = resolveFolder(args.folderName);
          upsertVaultEntry({
            id: `note-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
            kind: 'saved_note',
            folderId: targetFolder?.id || '',
            title: args.title || 'Saved Note',
            ref: 'NOTE',
            status: 'Saved Note',
            summary: args.note || '',
            photos: [],
            files: [],
          });
          steps.push({
            ok: true,
            icon: '📝',
            label: `Saved note "${args.title || 'Note'}"${targetFolder ? ` into 📁 "${targetFolder.name}"` : ' to Job Vault'}`,
          });
        } else if (type === 'save_link') {
          const targetFolder = resolveFolder(args.folderName);
          upsertVaultEntry({
            id: `link-${Date.now().toString(36)}`,
            kind: 'saved_link',
            folderId: targetFolder?.id || '',
            title: args.title || args.url || 'Saved Link',
            ref: 'LINK',
            status: 'Saved Link',
            sentLinks: [{ label: args.title || 'Saved Link', url: args.url || '' }],
            summary: targetFolder ? `Saved in folder "${targetFolder.name}".` : 'Saved in Job Vault.',
          });
          steps.push({
            ok: true,
            icon: '🔗',
            label: `Saved link "${args.title || args.url}"${targetFolder ? ` into 📁 "${targetFolder.name}"` : ''}`,
          });
        } else if (type === 'move_item') {
          const targetFolder = resolveFolder(args.targetFolderName);
          const q = String(args.query || '').toLowerCase();
          const all = loadVaultIndex();
          const hit = all.find((x) => `${x.title} ${x.ref} ${x.clientName} ${x.address}`.toLowerCase().includes(q));
          if (hit && targetFolder) {
            hit.folderId = targetFolder.id;
            hit.updatedAt = new Date().toISOString();
            saveVaultIndex(all);
            steps.push({ ok: true, icon: '📂', label: `Moved "${hit.title}" into 📁 "${targetFolder.name}"` });
          }
        } else if (type === 'schedule_job') {
          const events = loadCalendarEvents();
          const ev = {
            id: `cal-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
            createdAt: new Date().toISOString(),
            title: String(args.title || 'Booked Trade Job').trim(),
            clientName: String(args.clientName || '').trim(),
            phone: String(args.phone || '').trim(),
            address: String(args.address || '').trim(),
            suburb: String(args.suburb || '').trim(),
            date: String(args.date || today).slice(0, 10),
            startTime: String(args.startTime || '09:00').slice(0, 5),
            durationMins: Math.max(15, Number(args.durationMins || 90)),
            crew: String(args.crew || 'Van 1').trim(),
            status: String(args.status || 'booked').trim(),
            estValue: String(args.estValue || '').trim(),
            accessNotes: String(args.accessNotes || '').trim(),
            partsNeeded: String(args.partsNeeded || '').trim(),
            notes: String(args.notes || '').trim(),
          };
          const conflicts = findCalendarConflicts(events, ev);
          events.push(ev);
          saveCalendarEvents(events);
          steps.push({
            ok: true,
            icon: '📅',
            label: `Booked "${ev.title}" on ${ev.date} at ${ev.startTime} (${ev.crew})${conflicts.length ? ` — ⚠️ overlaps "${conflicts[0].title}"` : ''}`,
          });
          openActions.push({ kind: 'open_calendar', label: `📅 Open Calendar (${ev.date})`, date: ev.date });
        } else if (type === 'generate_logo') {
          const apiKey = String(body.apiKey || process.env.GEMINI_API_KEY || '').trim();
          const biz = String(args.businessName || profile.businessName || 'Trade Services').trim();
          const trade = String(profile.tradeType || 'Trade Services').trim();
          const userIdea = String(args.prompt || command || '').trim();
          const wantsEditCurrent = Boolean(args.editExisting) || /\b(upgrade|improve|better version|redesign|edit|tweak|clean up|moderni[sz]e|fix)\b.{0,30}\b(my |this |current |existing |uploaded )?logo\b/i.test(command);
          const logoImages = images.length > 0
            ? images
            : (wantsEditCurrent && profile.logoDataUrl ? [{ name: 'current-logo.jpg', dataUrl: profile.logoDataUrl }] : []);
          const isEditingExisting = logoImages.length > 0;
          const logoPrompt = isEditingExisting
            ? `USE THE ATTACHED UPLOADED/EXISTING LOGO AS THE STARTING DESIGN AND REDESIGN / UPGRADE / EDIT IT EXACTLY AS REQUESTED BY THE USER.
STRICT USER INSTRUCTION (OBEY EVERY SINGLE DETAIL LITERALLY): "${userIdea || 'Make a sharper, cleaner, ultra-professional agency-grade version of this logo while preserving its core symbol and identity.'}"
Business context: "${biz}" (${trade}). Preserve the recognizable core brand identity from the attached logo except for every change, upgrade, colour, icon, text, or style the user asked for. Crisp centered square professional logo, studio vector quality, ready for invoices, work vans, uniforms, and websites.`
            : `STRICT USER LOGO REQUEST — FOLLOW EVERY SINGLE DETAIL LITERALLY AND EXACTLY AS DESCRIBED:
"${userIdea}"

Context (ONLY use where the user didn't specify their own colours/text/style):
- Business Name: "${biz}"
- Trade: "${trade}"
- Fallback accent color: ${profile.accentColor || '#d97706'}

Obey EVERY specific icon, animal/mascot, colour, background, shape, text, and style requested by the user. Crisp centered square professional logo, studio vector quality, ready for invoices, vans, and websites.`;
          const generated = await callNanoBanana3({ apiKey, promptText: logoPrompt, images: logoImages });
          const targetFolder = resolveFolder(args.folderName);
          const logoId = `logo-${Date.now().toString(36)}`;
          const savedImgs = persistVaultImages(logoId, [{ name: `${biz.replace(/[^a-zA-Z0-9-_]/g, '_') || 'Business'}-Logo.png`, tag: 'Business Logo', dataUrl: generated.dataUrl }], 'logo');
          upsertVaultEntry({
            id: logoId,
            kind: 'logo',
            folderId: targetFolder ? targetFolder.id : '',
            title: `${biz} — AI Business Logo`,
            ref: 'LOGO',
            status: 'Logo Ready',
            photos: savedImgs,
            summary: `Generated from your brief: ${userIdea}`,
          });
          steps.push({
            ok: true,
            icon: '🎨',
            label: `Generated your custom logo & saved${targetFolder ? ` into 📁 "${targetFolder.name}"` : ' in Job Vault'}`,
          });
          openActions.push({ kind: 'apply_logo', label: '✅ Set as Business Logo', dataUrl: generated.dataUrl, previewUrl: savedImgs[0]?.url || generated.dataUrl });
        } else if (type === 'log_receipt') {
          const targetFolder = resolveFolder(args.folderName);
          let extracted = args;
          if (images.length > 0 && (!args.totalIncGst || Number(args.totalIncGst) <= 0)) {
            const scanPrompt = `Extract EXACT Australian receipt details from the attached photo(s). Note: "${command}".
Return ONLY valid JSON: {"supplier":"","supplierAbn":"","date":"${today}","invoiceRef":"","totalIncGst":0,"gstAmount":0,"hasGst":true,"isTaxInvoice":true,"category":"Materials & Parts","paymentMethod":"Business Card","jobTag":"","notes":""}`;
            try {
              const ocr = await callVisionJson({ ...aiConfig, promptText: scanPrompt, images: planImgs });
              extracted = { ...ocr, ...Object.fromEntries(Object.entries(args).filter(([, v]) => v !== '' && v !== 0 && v !== null && v !== undefined)) };
            } catch { /* fallback to args */ }
          }
          const expId = `exp-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
          const date = /^\d{4}-\d{2}-\d{2}$/.test(String(extracted.date || '')) ? extracted.date : today;
          const nums = normalizeExpenseNumbers({
            totalIncGst: extracted.totalIncGst,
            gstAmount: extracted.gstAmount,
            hasGst: extracted.hasGst,
          }, nowCountry);
          const fy = getFinancialYear(date, nowCountry);
          const receiptPhotos = images.length ? persistVaultImages(expId, images.slice(0, 4), 'receipt') : [];
          const expEntry = {
            id: expId,
            supplier: String(extracted.supplier || 'Supplier Receipt').trim(),
            supplierAbn: String(extracted.supplierAbn || '').trim(),
            date,
            fyLabel: fy.fyLabel,
            quarter: fy.quarter,
            invoiceRef: String(extracted.invoiceRef || '').trim(),
            ...nums,
            isTaxInvoice: extracted.isTaxInvoice !== false,
            category: String(extracted.category || 'Materials & Parts').trim(),
            paymentMethod: String(extracted.paymentMethod || 'Business Card').trim(),
            jobTag: String(extracted.jobTag || '').trim(),
            notes: String(extracted.notes || command).trim().slice(0, 240),
            lineItems: [],
            receiptPhotos,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          if (args.saveToVault !== false) {
            const vEntry = upsertVaultEntry({
              id: `v-${expId}`,
              kind: 'receipt',
              folderId: targetFolder?.id || '',
              title: `Receipt: ${expEntry.supplier} ($${expEntry.totalIncGst.toFixed(2)})`,
              ref: expEntry.invoiceRef || `${expEntry.fyLabel} ${expEntry.quarter}`,
              clientName: expEntry.jobTag || expEntry.category,
              amount: `$${expEntry.totalIncGst.toFixed(2)} (GST $${expEntry.gstAmount.toFixed(2)})`,
              dateCompleted: expEntry.date,
              summary: `${expEntry.category} • ${expEntry.supplierAbn ? `ABN ${expEntry.supplierAbn} • ` : ''}${expEntry.notes}`.trim(),
              status: 'BAS Logged',
              photos: receiptPhotos,
            });
            expEntry.vaultItemId = vEntry.id;
            expEntry.vaultFolderId = targetFolder?.id || '';
          }
          const curExps = loadExpenses();
          curExps.unshift(expEntry);
          saveExpenses(curExps);
          steps.push({
            ok: true,
            icon: '🧤',
            label: `Logged receipt "${expEntry.supplier}" ($${expEntry.totalIncGst.toFixed(2)} inc GST • GST 1B: $${expEntry.gstAmount.toFixed(2)})${args.saveToVault !== false ? (targetFolder ? ` & saved to 📁 "${targetFolder.name}"` : ' & saved to Job Vault') : ''}`,
          });
          openActions.push({ kind: 'open_expenses', label: '🧤 Open Receipts & GST' });
        } else if (type === 'export_bas_csv') {
          const period = String(args.period || 'fy_current').toLowerCase();
          const category = String(args.category || 'all').trim();
          const prevFyLabel = `${nowFy.startYear - 1}-${String(nowFy.startYear % 100).padStart(2, '0')}`;
          const matched = loadExpenses().filter((item) => {
            if (category && category !== 'all' && item.category !== category) return false;
            const fy = getFinancialYear(item.date, nowCountry);
            if (period === 'all') return true;
            if (period === 'fy_current') return fy.fyLabel === nowFy.fyLabel;
            if (period === 'fy_prev') return fy.fyLabel === prevFyLabel;
            if (['q1', 'q2', 'q3', 'q4'].includes(period)) return fy.fyLabel === nowFy.fyLabel && fy.quarter.toLowerCase() === period;
            return true;
          });
          const s = sumExp(matched);
          steps.push({
            ok: true,
            icon: '📊',
            label: `BAS (${period.toUpperCase()}): ${s.count} receipts • G11 $${s.totalIncGst.toFixed(2)} • GST 1B $${s.gstClaimable.toFixed(2)} • Ex-GST $${s.exGst.toFixed(2)}`,
          });
          openActions.push({
            kind: 'download_bas_csv',
            label: `⬇️ Download BAS CSV (${period.toUpperCase()})`,
            url: `/api/expenses/export-csv?period=${encodeURIComponent(period)}&fy=${encodeURIComponent(nowFy.fyLabel)}&category=${encodeURIComponent(category)}`,
          });
          openActions.push({ kind: 'open_expenses', label: '🧤 Open Receipts & GST' });
        } else if (type === 'move_to_bin') {
          const q = String(args.query || '').toLowerCase().trim();
          const tType = String(args.targetType || '').trim();
          let movedLabel = '';
          if (q) {
            if (tType === 'vault_folder') {
              const allF = loadVaultFolders();
              const fHit = allF.find((f) => f.id === q || (f.name || '').toLowerCase().includes(q));
              if (fHit) {
                saveVaultFolders(allF.filter((f) => f.id !== fHit.id));
                const allI = loadVaultIndex();
                const memberItemIds = allI.filter((it) => it.folderId === fHit.id).map((it) => it.id);
                saveVaultIndex(allI.map((it) => (it.folderId === fHit.id ? { ...it, folderId: '' } : it)));
                moveToRecycleBin({ binType: 'vault_folder', title: fHit.name, subtitle: `${memberItemIds.length} item(s) inside kept safe`, category: 'Vault Folder', icon: '📁', originalId: fHit.id, payload: { folder: fHit, memberItemIds } });
                movedLabel = `folder "${fHit.name}"`;
              }
            } else if (tType === 'calendar_event') {
              const allE = loadCalendarEvents();
              const eHit = allE.find((e) => e.id === q || `${e.title} ${e.clientName} ${e.suburb} ${e.date}`.toLowerCase().includes(q));
              if (eHit) {
                saveCalendarEvents(allE.filter((e) => e.id !== eHit.id));
                moveToRecycleBin({ binType: 'calendar_event', title: eHit.title, subtitle: `${eHit.date} ${eHit.startTime} • ${eHit.clientName || ''}`, category: 'Calendar Job', icon: '📅', originalId: eHit.id, payload: { events: [eHit] } });
                movedLabel = `booking "${eHit.title}"`;
              }
            } else if (tType === 'expense') {
              const allX = loadExpenses();
              const xHit = allX.find((x) => x.id === q || `${x.supplier} ${x.jobTag} ${x.notes} ${x.date}`.toLowerCase().includes(q));
              if (xHit) {
                saveExpenses(allX.filter((x) => x.id !== xHit.id));
                moveToRecycleBin({ binType: 'expense', title: `${xHit.supplier} — $${(Number(xHit.totalIncGst) || 0).toFixed(2)}`, subtitle: `${xHit.date} • ${xHit.category}`, category: 'Receipt / BAS', icon: '🧤', originalId: xHit.id, payload: { expense: xHit } });
                movedLabel = `receipt "${xHit.supplier}"`;
              }
            } else {
              const allV = loadVaultIndex();
              const vHit = allV.find((v) => v.id === q || `${v.title} ${v.ref} ${v.clientName} ${v.address}`.toLowerCase().includes(q));
              if (vHit) {
                saveVaultIndex(allV.filter((v) => v.id !== vHit.id));
                const intakeStore = loadJsonFile(INTAKE_FILE, { configs: {}, links: {}, leads: [] });
                let linkedIntake = null;
                let linkedLeads = [];
                if (intakeStore.links && intakeStore.links[vHit.id]) {
                  linkedIntake = intakeStore.links[vHit.id];
                  linkedLeads = (intakeStore.leads || []).filter((l) => l.linkId === vHit.id);
                  delete intakeStore.links[vHit.id];
                  intakeStore.leads = (intakeStore.leads || []).filter((l) => l.linkId !== vHit.id);
                  saveJsonFile(INTAKE_FILE, intakeStore);
                }
                moveToRecycleBin({ binType: 'vault_item', title: vHit.title, subtitle: [vHit.clientName, vHit.amount, vHit.ref].filter(Boolean).join(' • '), category: vHit.kind, icon: '📄', originalId: vHit.id, payload: { item: vHit, linkedIntake, linkedLeads } });
                movedLabel = `Vault item "${vHit.title}"`;
              }
            }
          }
          if (movedLabel) {
            steps.push({ ok: true, icon: '🗑️', label: `Moved ${movedLabel} safely to Recycle Bin (restore anytime)` });
            openActions.push({ kind: 'open_recycle_bin', label: '🗑️ Open Recycle Bin' });
          } else {
            steps.push({ ok: false, icon: '⚠️', label: `Could not find a matching item for "${args.query || ''}" to move to Recycle Bin` });
          }
        } else if (type === 'restore_from_bin') {
          const q = String(args.query || '').toLowerCase().trim();
          const curBin = loadRecycleBin();
          const bHit = curBin.find((b) => b.binId.toLowerCase() === q || `${b.title} ${b.subtitle} ${b.category}`.toLowerCase().includes(q));
          if (bHit) {
            if (bHit.binType === 'vault_item' && bHit.payload?.item) {
              const ri = { ...bHit.payload.item, updatedAt: new Date().toISOString() };
              const fIds = new Set(loadVaultFolders().map((f) => f.id));
              if (ri.folderId && !fIds.has(ri.folderId)) ri.folderId = '';
              saveVaultIndex([ri, ...loadVaultIndex().filter((x) => x.id !== ri.id)]);
              if (bHit.payload.linkedIntake) {
                const st = loadJsonFile(INTAKE_FILE, { configs: {}, links: {}, leads: [] });
                st.links = st.links || {};
                st.links[ri.id] = bHit.payload.linkedIntake;
                if (Array.isArray(bHit.payload.linkedLeads) && bHit.payload.linkedLeads.length) {
                  const existingLeadIds = new Set((st.leads || []).map((l) => l.id));
                  st.leads = [...bHit.payload.linkedLeads.filter((l) => !existingLeadIds.has(l.id)), ...(st.leads || [])];
                }
                saveJsonFile(INTAKE_FILE, st);
              }
            } else if (bHit.binType === 'vault_folder' && bHit.payload?.folder) {
              const folder = bHit.payload.folder;
              const fl = loadVaultFolders();
              if (!fl.some((f) => f.id === folder.id)) { fl.push(folder); saveVaultFolders(fl); }
              const ms = new Set(bHit.payload.memberItemIds || []);
              if (ms.size) saveVaultIndex(loadVaultIndex().map((it) => (ms.has(it.id) && !it.folderId ? { ...it, folderId: folder.id } : it)));
            } else if (bHit.binType === 'calendar_event' && Array.isArray(bHit.payload?.events)) {
              const evs = loadCalendarEvents();
              const ids = new Set(evs.map((e) => e.id));
              saveCalendarEvents([...bHit.payload.events.filter((e) => !ids.has(e.id)), ...evs]);
            } else if (bHit.binType === 'expense' && bHit.payload?.expense) {
              const ex = bHit.payload.expense;
              saveExpenses([ex, ...loadExpenses().filter((x) => x.id !== ex.id)]);
            } else if (bHit.binType === 'intake_link' && bHit.payload?.link) {
              const st = loadJsonFile(INTAKE_FILE, { configs: {}, links: {}, leads: [] });
              st.links = st.links || {};
              st.links[bHit.payload.linkId] = bHit.payload.link;
              if (Array.isArray(bHit.payload.leads) && bHit.payload.leads.length) {
                const existingLeadIds = new Set((st.leads || []).map((l) => l.id));
                st.leads = [...bHit.payload.leads.filter((l) => !existingLeadIds.has(l.id)), ...(st.leads || [])];
              }
              saveJsonFile(INTAKE_FILE, st);
              const vList = loadVaultIndex();
              const vIt = vList.find((x) => x.id === bHit.payload.linkId);
              if (vIt) { vIt.status = 'Active Link'; vIt.updatedAt = new Date().toISOString(); saveVaultIndex(vList); }
            } else if (bHit.binType === 'intake_lead' && bHit.payload?.lead) {
              const st = loadJsonFile(INTAKE_FILE, { configs: {}, links: {}, leads: [] });
              if (!(st.leads || []).some((l) => l.id === bHit.payload.lead.id)) {
                st.leads = [bHit.payload.lead, ...(st.leads || [])];
                saveJsonFile(INTAKE_FILE, st);
              }
            }
            saveRecycleBin(curBin.filter((x) => x.binId !== bHit.binId));
            steps.push({ ok: true, icon: '♻️', label: `Restored "${bHit.title}" from the Recycle Bin!` });
            if (bHit.binType === 'expense') openActions.push({ kind: 'open_expenses', label: '🧤 Open Receipts & GST' });
            else if (bHit.binType === 'calendar_event') openActions.push({ kind: 'open_calendar', label: '📅 Open Calendar' });
            else openActions.push({ kind: 'open_tab', tab: 'vault', label: '🔐 Open Job Vault' });
          } else {
            steps.push({ ok: false, icon: '⚠️', label: `No deleted item matching "${args.query || ''}" found in Recycle Bin` });
            openActions.push({ kind: 'open_recycle_bin', label: '🗑️ Open Recycle Bin' });
          }
        } else if (type === 'open_screen' && args.tab) {
          openActions.push({ kind: 'open_tab', tab: String(args.tab), label: args.label || `↗️ Open ${args.tab}` });
        }
      }

      // Deduplicate open_folder action if created multiple times
      if (lastFolder && !openActions.some((a) => a.kind === 'open_folder' && a.folderId === lastFolder.id)) {
        openActions.unshift({ kind: 'open_folder', label: `📁 Open Folder "${lastFolder.name}"`, folderId: lastFolder.id, folderName: lastFolder.name });
      }

      const billingAgent = consumeFreeSandboxJob(req);
      return sendJson(res, 200, {
        ok: true,
        reply: plan.reply || 'Done! All requested tasks have been completed.',
        steps,
        openActions,
        ...(billingAgent ? { billing: billingAgent } : {}),
      });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  // 9. Universal Messy Paperwork Cleaner (ANY photo -> spotless structured trade document + PDF + handoff)
  if (req.method === 'POST' && urlPath === '/api/tools/clean-paperwork') {
    try {
      const body = await readJsonBody(req);
      const aiConfig = resolveAiConfig(body);
      const { images = [], instruction = '', existingDoc = null, profile = {} } = body;
      if (!images.length && !instruction.trim() && !existingDoc) {
        return sendJson(res, 400, { ok: false, error: 'Upload or paste a photo of your messy paperwork first.' });
      }
      const promptText = existingDoc
        ? `You are SiteSnap's Paperwork Cleaner AI for "${profile.businessName || 'Australian Trade Business'}" (${profile.tradeType || 'Trade'}).
Update the already-cleaned document JSON below based on the tradie's instruction:
"${instruction}"
Keep the exact same JSON schema and return ONLY valid JSON.
CURRENT DOCUMENT:
${JSON.stringify(existingDoc)}`
        : `You are SiteSnap's Master Australian Trade Paperwork Cleaner AI for "${profile.businessName || 'Australian Trade Business'}" (${profile.tradeType || 'Trade'}, AU metric/AUD/GST).

The tradie just snapped a photo of messy paperwork — it could be ANYTHING: handwritten notebook scribble, crumpled job card, coffee-stained supplier docket/receipt, hand-drawn sketch/measurements, rough quote notes, work order, materials shopping list, site diary, warranty card, safety checklist, or client info sheet.
${instruction.trim() ? `Tradie's extra instruction: "${instruction.trim()}"` : ''}

Your job:
1. Decipher EVERY handwritten word, margin note, crossed-out correction, receipt line, phone number, address, date, and measurement across ALL attached images.
2. Clean it up into a spotless, ultra-professional, well-organized trade document with zero typos, zero slang, and crystal-clear formatting.
3. NEVER invent facts, prices, or names not present in the images. If a word or number is genuinely smudged or illegible, list it in "unclearToVerify" so the tradie can double-check it.
4. Detect what kind of document it is (e.g. "Job Sheet & Notes", "Supplier Receipt Breakdown", "Handwritten Quote", "Materials & Measurements List", "Work Order Summary", "Site Diary", "Trade Document").
5. Extract any items/parts/costs/measurements into clean "lineItems" AND calculate "totalAmount" if costs appear.
6. Also generate a clean ready-to-paste "cleanPlainText" version and optional "clientEmail" + "clientSms" if it's something they might send to a client or bookkeeper.

Return ONLY valid JSON:
{
  "documentType": "Job Sheet & Notes",
  "title": "Crisp professional title for this cleaned document",
  "date": "${new Date().toISOString().slice(0, 10)}",
  "clientName": "Client or supplier name if present (or empty string)",
  "propertyAddress": "Address if present (or empty string)",
  "cleanSummary": "2-3 crystal-clear professional sentences summarizing everything on the messy paperwork.",
  "keyFields": [
    { "label": "Client / Supplier", "value": "..." },
    { "label": "Reference / Docket #", "value": "..." }
  ],
  "sections": [
    {
      "heading": "Clear Section Heading (e.g. Work Details / Measurements / Site Notes)",
      "body": "Optional clean paragraph",
      "bullets": ["Clean, typo-free bullet point 1", "Clean bullet point 2"]
    }
  ],
  "lineItems": [
    { "item": "Clean part, labour, or measurement item", "qty": "1", "amount": "$85.00 or empty string", "notes": "" }
  ],
  "totalAmount": "$420.00 or empty string if no prices on document",
  "actionItems": ["Follow-up or next step noticed in the notes (e.g. Order replacement seal, Invoice client)"],
  "unclearToVerify": ["Only include genuinely smudged/hard-to-read parts, or empty array [] if everything was clear"],
  "cleanPlainText": "Full spotless plain-text version ready to copy-paste anywhere",
  "clientEmail": { "subject": "...", "body": "..." },
  "clientSms": "Short polite summary text if needed"
}`;
      const imgs = images.map((img, i) => ({ dataUrl: img.dataUrl, contextLabel: `MESSY PAPERWORK PAGE #${i + 1}` }));
      const cleaned = await callVisionJson({ ...aiConfig, promptText, images: imgs });
      return sendJson(res, 200, { ok: true, doc: cleaned });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  // 9B. Direct Branded A4 PDF Download for Cleaned Paperwork
  if (req.method === 'POST' && urlPath === '/api/tools/clean-paperwork/pdf') {
    try {
      const body = await readJsonBody(req);
      const { doc = {}, profile = {} } = body;
      const pdfBuf = buildCleanDocPdfBuffer(doc, profile);
      const safeName = String(doc.title || 'Cleaned-Document').replace(/[^a-zA-Z0-9-_ ]/g, '').trim().replace(/\s+/g, '-').slice(0, 48) || 'Cleaned-Document';
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${safeName}.pdf"`,
        'Content-Length': pdfBuf.length,
        'Cache-Control': 'no-store',
      });
      res.end(pdfBuf);
      return;
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // 8. Super-Advanced AI Photo-to-Part Identifier & Trade Supplier Sourcing Engine
  if (req.method === 'POST' && urlPath === '/api/tools/supply-finder') {
    try {
      const body = await readJsonBody(req);
      const aiConfig = resolveAiConfig(body);
      const { query = '', images = [], tradeType = 'All Trades', profile = {} } = body;
      if (!query.trim() && !images.length) {
        return sendJson(res, 400, { ok: false, error: 'Upload a photo of the part/fitting or describe what materials you need.' });
      }
      const supCountry = normalizeCountry(profile.country || getActiveCountry(profile));
      const supRule = getCountryRule(supCountry);
      const effectiveTrade = tradeType || profile.tradeType || 'All Trades';
      const tradeSuppliers = getTradeSuppliersForPrompt(effectiveTrade, supCountry);

      const promptText = `You are SiteSnap's Master Trade Parts & Wholesaler Sourcing AI for a ${effectiveTrade} business ("${profile.businessName || 'Trade Services'}") operating in ${supRule.name} (${supRule.currency}).
${buildStrictTradeRule(effectiveTrade)}
Approved suppliers ONLY for ${effectiveTrade} in ${supRule.name}: ${tradeSuppliers}.

Tradie's request / rough part description: "${query || '(Identify every part/material visible in the attached photos)'}"

Inspect EVERY attached photo and the text carefully:
1. Identify the exact ${effectiveTrade} parts/materials needed with proper trade terminology and sizing.
2. For EVERY part, produce a CLEAN, SHORT 2–5 word "searchQuery" that actually gets real hits on the approved supplier websites above (NO long sentences or filler words!).
3. Provide a practical backup/alternative part in case the main item is out of stock.
4. List every paired consumable/accessory needed for ${effectiveTrade} to finish the job properly.
5. Write a crisp Trade Desk SMS/Email Click & Collect order list.

Return ONLY valid JSON:
{
  "summaryTitle": "Short clear parts kit title",
  "identificationNotes": "2 sentences explaining what was identified from the photo/notes, key sizing to double-check before ordering.",
  "parts": [
    {
      "name": "Exact Trade Part Name",
      "specs": "Sizing / material / grade / finish spec",
      "qty": "1",
      "searchQuery": "2-5 word part name",
      "estTradePrice": "$85 - $115",
      "bestSupplier": "<choose strictly from approved suppliers above>",
      "alternative": "Compatible brand/model or substitute if out of stock"
    }
  ],
  "pairedConsumables": [
    {
      "name": "Paired consumable for this ${effectiveTrade} job",
      "qty": "1",
      "searchQuery": "short consumable query",
      "whyNeeded": "Why it's needed for this job"
    }
  ],
  "tradeDeskOrderText": "Ready-to-SMS/Email trade desk Click & Collect pick-list"
}`;
      const imgs = images.map((img, i) => ({ dataUrl: img.dataUrl, contextLabel: `PART / JOB PHOTO #${i + 1}` }));
      const result = await callVisionJson({ ...aiConfig, promptText, images: imgs });
      return sendJson(res, 200, { ok: true, result });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  // Custom Local Trade Suppliers Persistence
  if (req.method === 'GET' && urlPath === '/api/suppliers/custom') {
    const list = loadJsonFile(getScopedDirs().customSuppliersFile, []);
    return sendJson(res, 200, { ok: true, suppliers: Array.isArray(list) ? list : [] });
  }

  if (req.method === 'POST' && urlPath === '/api/suppliers/custom') {
    try {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim().slice(0, 50);
      const urlTemplate = String(body.urlTemplate || '').trim();
      const trade = String(body.trade || 'All Trades').trim();
      if (!name || !urlTemplate) {
        return sendJson(res, 400, { ok: false, error: 'Enter supplier name and search URL.' });
      }
      if (!/^https?:\/\//i.test(urlTemplate)) {
        return sendJson(res, 400, { ok: false, error: 'URL must start with https:// or http://' });
      }
      const supFile = getScopedDirs().customSuppliersFile;
      const list = loadJsonFile(supFile, []);
      const entry = {
        id: `sup-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
        name,
        urlTemplate,
        trade,
        createdAt: new Date().toISOString(),
      };
      list.push(entry);
      saveJsonFile(supFile, list);
      return sendJson(res, 200, { ok: true, supplier: entry, suppliers: list });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  const delSupMatch = urlPath.match(/^\/api\/suppliers\/custom\/([^/]+)$/);
  if (req.method === 'DELETE' && delSupMatch) {
    const id = decodeURIComponent(delSupMatch[1]);
    const supFile = getScopedDirs().customSuppliersFile;
    const next = loadJsonFile(supFile, []).filter((s) => s.id !== id);
    saveJsonFile(supFile, next);
    return sendJson(res, 200, { ok: true, suppliers: next });
  }

  // 7C. Direct Branded A4 Invoice PDF Download (zero print dialog!)
  if (req.method === 'POST' && urlPath === '/api/tools/invoice/pdf') {
    try {
      const body = await readJsonBody(req);
      const { invoice = {}, profile = {} } = body;
      const pdfBuf = buildInvoicePdfBuffer(invoice, profile);
      const safeName = String(invoice.invoiceNumber || 'Invoice').replace(/[^a-zA-Z0-9-_]/g, '_');
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="Invoice-${safeName}.pdf"`,
        'Content-Length': pdfBuf.length,
        'Cache-Control': 'no-store',
      });
      res.end(pdfBuf);
      return;
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // 7B. AI Professional Description Polisher for Invoice Creator (works on rough notes or live invoice!)
  if (req.method === 'POST' && urlPath === '/api/tools/invoice/polish') {
    try {
      const body = await readJsonBody(req);
      const aiConfig = resolveAiConfig(body);
      const { description = '', jobTitle = '', lineItems = [], profile = {} } = body;
      if (!description.trim() && !lineItems.length) {
        return sendJson(res, 400, { ok: false, error: 'Type a rough description of what you did first.' });
      }
      const promptText = `You are a professional Trade Invoice Copywriter for "${profile.businessName || 'Trade Services'}" (${profile.tradeType || 'Trade'}).
${buildStrictTradeRule(profile.tradeType || 'Trade Services')}
Turn the tradie's rough shorthand into clear, confident, client-ready invoice wording that justifies the bill and prevents disputes — never invent work or parts that weren't mentioned, and NEVER change any line item quantities or prices.

Tradie's rough notes / description:
"${description}"
Current Job Title: "${jobTitle}"
Current Line Items: ${JSON.stringify(lineItems)}

Return ONLY valid JSON:
{
  "jobTitle": "Crisp professional invoice title (5-10 words)",
  "workDescription": "2-4 clear, professional sentences summarizing the work carried out, parts fitted, testing performed, and tidy handover.",
  "lineItemDescriptions": ["Polished description matching lineItems[0]", "..."]
}`;
      const polished = await callVisionJson({ ...aiConfig, promptText, images: [] });
      return sendJson(res, 200, {
        ok: true,
        jobTitle: String(polished.jobTitle || jobTitle || '').trim(),
        workDescription: String(polished.workDescription || description || '').trim(),
        lineItemDescriptions: Array.isArray(polished.lineItemDescriptions) ? polished.lineItemDescriptions : [],
      });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  // 6. Overdue Invoice Chaser (Polite -> Firm -> Final Notice Copy Pack — Zero Payment Custody)
  if (req.method === 'POST' && urlPath === '/api/tools/chase') {
    try {
      const body = await readJsonBody(req);
      const aiConfig = resolveAiConfig(body);
      const { clientName = '', invoiceRef = '', amount = '', daysOverdue = '14', jobDesc = '', profile = {} } = body;
      if (!clientName.trim() || !amount.trim()) {
        return sendJson(res, 400, { ok: false, error: 'Enter client name and overdue amount first.' });
      }
      const promptText = `You are SiteSnap's Trade Accounts Comms AI for "${profile.businessName || 'Trade Business'}" (sign-off: ${profile.techName || 'Accounts'}, phone: ${profile.phone || ''}).
Client: ${clientName} | Invoice #: ${invoiceRef || 'Recent Invoice'} | Amount: ${amount} | Days Overdue: ${daysOverdue} | Job: ${jobDesc || 'Completed trade work'}

Write a 3-stage overdue payment follow-up pack (each stage has both an SMS and an Email) that gets tradies paid quickly WITHOUT sounding aggressive or burning good relationships (zero legal threats—just clear, confident, respectful business communication):
- Stage 1: Friendly Nudge (assumes it slipped through the cracks)
- Stage 2: Firm Reminder (clear due date / asks for remittance date today)
- Stage 3: Final Polite Notice (pauses future bookings until settled, requests immediate confirmation)

Return ONLY valid JSON:
{
  "stages": [
    { "stage": "Stage 1 — Friendly Nudge", "whenToSend": "3–7 days overdue", "sms": "...", "emailSubject": "...", "emailBody": "..." },
    { "stage": "Stage 2 — Firm Reminder", "whenToSend": "14–21 days overdue", "sms": "...", "emailSubject": "...", "emailBody": "..." },
    { "stage": "Stage 3 — Final Notice", "whenToSend": "30+ days overdue", "sms": "...", "emailSubject": "...", "emailBody": "..." }
  ]
}`;
      const chase = await callVisionJson({ ...aiConfig, promptText, images: [] });
      return sendJson(res, 200, { ok: true, chase });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  // Composio: List live connected accounts (supports both Developer REST v3 ak_ keys & Connect MCP ck_ keys)
  if (req.method === 'POST' && urlPath === '/api/composio/status') {
    try {
      const body = await readJsonBody(req);
      const apiKey = String(body.composioApiKey || process.env.COMPOSIO_API_KEY || '').trim();
      const userId = String(body.userId || process.env.COMPOSIO_USER_ID || 'sitesnap-owner').trim();
      const mcpUrl = String(body.mcpUrl || process.env.COMPOSIO_MCP_URL || DEFAULT_COMPOSIO_MCP_URL).trim();
      if (!apiKey) {
        return sendJson(res, 400, { ok: false, error: 'Add your Composio API key first.' });
      }
      if (apiKey.startsWith('ck_')) {
        const init = await composioMcpCall({
          mcpUrl,
          consumerKey: apiKey,
          method: 'initialize',
          params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'sitesnap', version: '1.0.0' } },
        });
        const listed = await composioMcpCall({
          mcpUrl,
          consumerKey: apiKey,
          method: 'tools/list',
          params: {},
          sessionId: init.sessionId,
        });
        const tools = listed.result?.tools || [];
        return sendJson(res, 200, { ok: true, mode: 'mcp', mcpUrl, userId, toolCount: tools.length, connections: {} });
      }
      const connections = await composioListConnections(apiKey, userId);
      return sendJson(res, 200, { ok: true, mode: 'rest_v3', userId, connections });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  // Composio: Generate 1-click OAuth Connect Link for any supported app
  if (req.method === 'POST' && urlPath === '/api/composio/connect') {
    try {
      const body = await readJsonBody(req);
      const apiKey = String(body.composioApiKey || process.env.COMPOSIO_API_KEY || '').trim();
      const userId = String(body.userId || process.env.COMPOSIO_USER_ID || 'sitesnap-owner').trim();
      const toolkit = String(body.toolkit || '').trim().toLowerCase();
      const callbackUrl = String(body.callbackUrl || `http://${req.headers.host || `127.0.0.1:${PORT}`}/?composio_connected=${encodeURIComponent(toolkit)}`);

      if (!apiKey) return sendJson(res, 400, { ok: false, error: 'Add your Composio API key first.' });
      if (!toolkit) return sendJson(res, 400, { ok: false, error: 'Missing toolkit slug.' });

      const authConfigId = await composioEnsureAuthConfig(apiKey, toolkit);
      const link = await composioFetch(COMPOSIO_API_V3, '/connected_accounts/link', apiKey, {
        method: 'POST',
        body: JSON.stringify({
          auth_config_id: authConfigId,
          user_id: userId,
          callback_url: callbackUrl,
        }),
      });
      const redirectUrl = link.redirect_url || link.redirectUrl || link.url;
      if (!redirectUrl) throw new Error('Composio did not return a redirect_url.');
      return sendJson(res, 200, { ok: true, toolkit, authConfigId, redirectUrl });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message });
    }
  }

  // Composio: Execute real tool actions (Gmail Send, Google Drive Upload, Xero/QuickBooks Draft, Calendar)
  if (req.method === 'POST' && urlPath === '/api/composio/execute') {
    try {
      const body = await readJsonBody(req);
      const apiKey = String(body.composioApiKey || process.env.COMPOSIO_API_KEY || '').trim();
      const userId = String(body.userId || process.env.COMPOSIO_USER_ID || 'sitesnap-owner').trim();
      const action = String(body.action || '').trim();
      const data = body.data || {};

      if (!apiKey) return sendJson(res, 400, { ok: false, error: 'Add your Composio API key in Connected Apps first.' });

      const connections = await composioListConnections(apiKey, userId);

      let toolSlug = '';
      let toolkit = '';
      let payload = { user_id: userId };

      if (action === 'gmail_send') {
        toolkit = 'gmail';
        toolSlug = 'GMAIL_SEND_EMAIL';
        if (!data.to || !data.subject) {
          return sendJson(res, 400, { ok: false, error: 'Recipient email (To) and Subject are required.' });
        }
        payload.arguments = {
          recipient_email: data.to,
          subject: data.subject,
          body: data.body || '',
        };
      } else if (action === 'drive_upload') {
        toolkit = 'googledrive';
        toolSlug = 'GOOGLEDRIVE_CREATE_FILE_FROM_TEXT';
        const ref = String(data.workOrderRef || 'SiteSnap-Report').replace(/[^a-zA-Z0-9-_]/g, '_');
        payload.arguments = {
          file_name: `${ref}-Report.html`,
          text_content: data.reportHtml || data.summary || '',
          mime_type: 'text/html',
        };
      } else if (action === 'xero_draft') {
        toolkit = 'xero';
        toolSlug = 'XERO_CREATE_INVOICE';
        const r = data.report || {};
        const pa = r.profitAudit || {};
        const lines = [
          { Description: 'Service Callout & Attendance', Quantity: 1, UnitAmount: Number(pa.calloutFee || 0), AccountCode: '200' },
          { Description: `Trade Labour (${pa.laborHours || 1.5} hrs)`, Quantity: Number(pa.laborHours || 1.5), UnitAmount: Number(pa.hourlyRate || 0), AccountCode: '200' },
          ...(r.materialsUsed || []).map((m) => ({
            Description: `${m.item} (${m.source || 'Job'})`,
            Quantity: 1,
            UnitAmount: Number(m.sellPriceNum || m.costNum || 0),
            AccountCode: '200',
          })),
        ];
        payload.arguments = {
          Type: 'ACCREC',
          Status: 'DRAFT',
          Reference: `${r.workOrderRef || 'JOB'} — ${r.propertyAddress || ''}`.slice(0, 120),
          Contact: { Name: r.clientName || 'Trade Client' },
          LineItems: lines,
        };
      } else if (action === 'quickbooks_draft') {
        toolkit = 'quickbooks';
        toolSlug = 'QUICKBOOKS_CREATE_INVOICE';
        const r = data.report || {};
        const pa = r.profitAudit || {};
        const summary = [
          `Create a DRAFT invoice for customer "${r.clientName || 'Trade Client'}" referencing "${r.workOrderRef || 'JOB'}" at "${r.propertyAddress || ''}".`,
          `Line items: Callout $${pa.calloutFee || 0}, Labour ${pa.laborHours || 1.5} hrs @ $${pa.hourlyRate || 0}/hr, and materials: ${(r.materialsUsed || []).map((m) => `${m.item} ${m.sellPrice || m.cost}`).join(', ')}.`,
        ].join(' ');
        payload.text = summary;
      } else if (action === 'calendar_followup') {
        toolkit = 'googlecalendar';
        toolSlug = 'GOOGLECALENDAR_CREATE_EVENT';
        const r = data.report || {};
        const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
        nextWeek.setHours(9, 0, 0, 0);
        const startIso = nextWeek.toISOString();
        payload.arguments = {
          summary: `Follow-Up: ${r.upsellOpportunity?.title || r.jobTitle || r.workOrderRef}`,
          location: r.propertyAddress || '',
          description: `${r.upsellOpportunity?.reason || r.followUpNotes || ''}\nRef: ${r.workOrderRef || ''}\nClient: ${r.clientName || ''}`,
          start_datetime: startIso,
          event_duration_hour: 1,
        };
      } else {
        return sendJson(res, 400, { ok: false, error: `Unknown Composio action: ${action}` });
      }

      const conn = connections[toolkit];
      if (!conn?.connected) {
        return sendJson(res, 400, {
          ok: false,
          error: `${toolkit.toUpperCase()} is not connected yet. Open Connected Apps and click "Connect ${toolkit.toUpperCase()}" first.`,
        });
      }
      payload.connected_account_id = conn.id;

      const result = await composioFetch(
        COMPOSIO_API_V31,
        `/tools/execute/${encodeURIComponent(toolSlug)}`,
        apiKey,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        }
      );

      if (result.successful === false) {
        return sendJson(res, 502, { ok: false, error: result.error || `Composio ${toolSlug} failed.` });
      }
      return sendJson(res, 200, { ok: true, toolSlug, result: result.data || result });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message || 'Composio action failed.' });
    }
  }

  // Universal Webhook Connector (Zapier / Make / n8n -> Gmail, Xero, Drive, Slack, ServiceM8)
  if (req.method === 'POST' && urlPath === '/api/webhook/send') {
    try {
      const body = await readJsonBody(req);
      const webhookUrl = String(body.webhookUrl || process.env.WEBHOOK_URL || '').trim();
      if (!webhookUrl || !/^https?:\/\//i.test(webhookUrl)) {
        return sendJson(res, 400, { ok: false, error: 'Enter a valid http(s) Webhook URL in Connected Apps first.' });
      }
      const headers = { 'Content-Type': 'application/json', 'User-Agent': 'SiteSnap-Pro/1.0' };
      const secret = String(body.secretHeader || process.env.WEBHOOK_SECRET || '').trim();
      if (secret) headers['X-SiteSnap-Secret'] = secret;

      const payload = body.payload || { event: 'sitesnap.job_completed', sentAt: new Date().toISOString() };
      const upstream = await fetch(webhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      const respText = (await upstream.text()).slice(0, 300);
      if (!upstream.ok) {
        return sendJson(res, 502, { ok: false, status: upstream.status, error: `Webhook returned ${upstream.status}: ${respText}` });
      }
      return sendJson(res, 200, { ok: true, status: upstream.status, response: respText || 'Accepted' });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message || 'Webhook delivery failed.' });
    }
  }

  // Direct 1-Click Email Sender via Resend API (Zero Google CASA Audit)
  if (req.method === 'POST' && urlPath === '/api/email/send') {
    try {
      const body = await readJsonBody(req);
      const apiKey = String(body.resendApiKey || process.env.RESEND_API_KEY || '').trim();
      const from = String(body.from || process.env.RESEND_FROM || '').trim();
      const to = String(body.to || '').trim();
      const subject = String(body.subject || '').trim();
      const text = String(body.text || '').trim();
      const replyTo = String(body.replyTo || '').trim();

      if (!apiKey) return sendJson(res, 400, { ok: false, error: 'Add your Resend API key in Connected Apps first.' });
      if (!from) return sendJson(res, 400, { ok: false, error: 'Set your verified Resend From address in Connected Apps.' });
      if (!to || !subject) return sendJson(res, 400, { ok: false, error: 'Recipient email (To) and Subject are required.' });

      const attachments = [];
      if (body.reportHtml) {
        attachments.push({
          filename: `${(body.workOrderRef || 'SiteSnap-Report').replace(/[^a-zA-Z0-9-_]/g, '_')}.html`,
          content: Buffer.from(body.reportHtml, 'utf8').toString('base64'),
        });
      }
      if (body.billingCsv) {
        attachments.push({
          filename: `${(body.workOrderRef || 'SiteSnap').replace(/[^a-zA-Z0-9-_]/g, '_')}-Billing.csv`,
          content: Buffer.from(body.billingCsv, 'utf8').toString('base64'),
        });
      }

      const resResend = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          from,
          to: [to],
          ...(replyTo ? { reply_to: replyTo } : {}),
          subject,
          text,
          ...(attachments.length ? { attachments } : {}),
        }),
      });
      const data = await resResend.json().catch(() => ({}));
      if (!resResend.ok) {
        return sendJson(res, 502, { ok: false, error: data.message || `Resend error (${resResend.status})` });
      }
      return sendJson(res, 200, { ok: true, id: data.id || 'sent' });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message || 'Email send failed.' });
    }
  }

  // Auto-Archive Complete Job Folder to PC / Synced Google Drive / OneDrive Folder
  if (req.method === 'POST' && urlPath === '/api/archive/save') {
    try {
      const body = await readJsonBody(req);
      const { report, reportHtml = '', sitePhotos = [], paperworkImages = [], targetDir = '' } = body;
      if (!report) return sendJson(res, 400, { ok: false, error: 'Missing report data.' });

      const baseDir = String(targetDir || process.env.ARCHIVE_DIR || ARCHIVE_DIR).trim();
      const year = String(report.dateCompleted || new Date().toISOString().slice(0, 10)).slice(0, 4);
      const safeRef = String(report.workOrderRef || 'JOB').replace(/[^a-zA-Z0-9-_]/g, '_');
      const safeLoc = String(report.suburbOnly || report.propertyAddress || 'Site').replace(/[^a-zA-Z0-9-_ ]/g, '').trim().slice(0, 40).replace(/\s+/g, '_') || 'Site';
      const jobDir = path.join(baseDir, year, `${safeRef}-${safeLoc}`);
      fs.mkdirSync(jobDir, { recursive: true });

      const filesWritten = [];
      if (reportHtml) {
        fs.writeFileSync(path.join(jobDir, `${safeRef}-Report.html`), reportHtml, 'utf8');
        filesWritten.push(`${safeRef}-Report.html`);
      }
      if (report.profitAudit?.billingCsv) {
        fs.writeFileSync(path.join(jobDir, `${safeRef}-Billing.csv`), report.profitAudit.billingCsv, 'utf8');
        filesWritten.push(`${safeRef}-Billing.csv`);
      }
      if (report.clientEmail) {
        const emailTxt = `To: ${report.clientEmail.to || ''}\nSubject: ${report.clientEmail.subject || ''}\n\n${report.clientEmail.body || ''}`;
        fs.writeFileSync(path.join(jobDir, 'Client-Email.txt'), emailTxt, 'utf8');
        filesWritten.push('Client-Email.txt');
      }
      if (report.reviewSms) {
        fs.writeFileSync(path.join(jobDir, 'Review-SMS.txt'), report.reviewSms, 'utf8');
        filesWritten.push('Review-SMS.txt');
      }
      fs.writeFileSync(path.join(jobDir, 'Job-Data.json'), JSON.stringify(report, null, 2), 'utf8');
      filesWritten.push('Job-Data.json');

      sitePhotos.forEach((p, idx) => {
        const parsed = parseDataUrl(p.dataUrl);
        if (!parsed) return;
        const ext = parsed.mimeType.includes('png') ? 'png' : 'jpg';
        const tag = String(report.photoLabels?.[idx]?.tag || p.tag || 'Site').replace(/[^a-zA-Z0-9-]/g, '');
        const fname = `photo-${String(idx + 1).padStart(2, '0')}-${tag}.${ext}`;
        fs.writeFileSync(path.join(jobDir, fname), Buffer.from(parsed.data, 'base64'));
        filesWritten.push(fname);
      });

      paperworkImages.forEach((p, idx) => {
        const parsed = parseDataUrl(p.dataUrl);
        if (!parsed) return;
        const ext = parsed.mimeType.includes('png') ? 'png' : 'jpg';
        const fname = `paperwork-${String(idx + 1).padStart(2, '0')}.${ext}`;
        fs.writeFileSync(path.join(jobDir, fname), Buffer.from(parsed.data, 'base64'));
        filesWritten.push(fname);
      });

      return sendJson(res, 200, { ok: true, folderPath: jobDir, filesWritten });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message || 'Archive failed.' });
    }
  }

  // =========================================================================
  // PERSISTENT SERVER-SIDE JOB VAULT (Jobs, Photos, Sent Links & Custom Folders)
  // =========================================================================
  if (req.method === 'GET' && urlPath === '/api/vault') {
    const items = loadVaultIndex();
    const folders = loadVaultFolders();
    return sendJson(res, 200, { ok: true, items, folders });
  }

  if (req.method === 'POST' && urlPath === '/api/vault/folders') {
    try {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim().slice(0, 80);
      if (!name) return sendJson(res, 400, { ok: false, error: 'Enter a folder name first.' });
      const folders = loadVaultFolders();
      const id = `fld-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
      const safeDir = `${name.replace(/[^a-zA-Z0-9-_ ]/g, '').trim().replace(/\s+/g, '_').slice(0, 40) || 'Folder'}-${id.slice(-4)}`;
      fs.mkdirSync(path.join(getScopedDirs().vaultFoldersDir, safeDir), { recursive: true });
      const folder = {
        id,
        name,
        dirName: safeDir,
        createdAt: new Date().toISOString(),
      };
      folders.push(folder);
      saveVaultFolders(folders);
      return sendJson(res, 200, { ok: true, folder, folders });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  const folderIdMatch = urlPath.match(/^\/api\/vault\/folders\/([^/]+)$/);
  if (req.method === 'PATCH' && folderIdMatch) {
    try {
      const fid = decodeURIComponent(folderIdMatch[1]);
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim().slice(0, 80);
      if (!name) return sendJson(res, 400, { ok: false, error: 'Folder name cannot be empty.' });
      const folders = loadVaultFolders();
      const target = folders.find((f) => f.id === fid);
      if (!target) return sendJson(res, 404, { ok: false, error: 'Folder not found.' });
      target.name = name;
      if (!target.dirName) {
        const safeDir = `${name.replace(/[^a-zA-Z0-9-_ ]/g, '').trim().replace(/\s+/g, '_').slice(0, 40) || 'Folder'}-${fid.slice(-4)}`;
        fs.mkdirSync(path.join(getScopedDirs().vaultFoldersDir, safeDir), { recursive: true });
        target.dirName = safeDir;
      }
      saveVaultFolders(folders);
      return sendJson(res, 200, { ok: true, folder: target, folders });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (req.method === 'DELETE' && folderIdMatch) {
    const fid = decodeURIComponent(folderIdMatch[1]);
    const allFolders = loadVaultFolders();
    const doomedFolder = allFolders.find((f) => f.id === fid) || null;
    const folders = allFolders.filter((f) => f.id !== fid);
    saveVaultFolders(folders);
    const allItems = loadVaultIndex();
    const memberItemIds = allItems.filter((item) => item.folderId === fid).map((item) => item.id);
    // Keep items safely in Unfiled while folder sits in Recycle Bin
    const items = allItems.map((item) => (item.folderId === fid ? { ...item, folderId: '' } : item));
    saveVaultIndex(items);
    if (doomedFolder) {
      moveToRecycleBin({
        binType: 'vault_folder',
        title: doomedFolder.name || 'Vault Folder',
        subtitle: memberItemIds.length ? `${memberItemIds.length} item(s) will return to this folder if restored` : 'Empty folder',
        category: 'Vault Folder',
        icon: '📁',
        originalId: fid,
        payload: { folder: doomedFolder, memberItemIds },
      });
    }
    return sendJson(res, 200, { ok: true, folders, movedToBin: Boolean(doomedFolder) });
  }

  // Upload ANY file type (PDF, plan, receipt, doc, spreadsheet, photo, video, etc.) permanently into a Vault folder
  if (req.method === 'POST' && urlPath === '/api/vault/upload-file') {
    try {
      const body = await readJsonBody(req);
      const { files = [], folderId = '', title = '', notes = '' } = body;
      if (!Array.isArray(files) || !files.length) {
        return sendJson(res, 400, { ok: false, error: 'Select at least one file to upload.' });
      }
      const scoped = getScopedDirs();
      const folders = loadVaultFolders();
      const folder = folders.find((f) => f.id === folderId) || null;
      const itemId = `file-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
      const targetDir = folder?.dirName
        ? path.join(scoped.vaultFoldersDir, folder.dirName)
        : path.join(scoped.vaultDir, itemId);
      fs.mkdirSync(targetDir, { recursive: true });

      const savedFiles = [];
      const savedPhotos = [];
      files.forEach((f, idx) => {
        const parsed = parseDataUrl(f.dataUrl || '');
        if (!parsed) return;
        const origName = String(f.name || `file-${idx + 1}`).replace(/[^a-zA-Z0-9._ -]/g, '_').trim() || `file-${idx + 1}`;
        const uniqueName = `${Date.now().toString(36)}-${idx + 1}-${origName.replace(/\s+/g, '_')}`;
        const buf = Buffer.from(parsed.data, 'base64');
        fs.writeFileSync(path.join(targetDir, uniqueName), buf);
        const relPath = folder?.dirName
          ? `${scoped.filesPrefix}/folders/${encodeURIComponent(folder.dirName)}/${encodeURIComponent(uniqueName)}`
          : `${scoped.filesPrefix}/${encodeURIComponent(itemId)}/${encodeURIComponent(uniqueName)}`;
        const rec = {
          id: `${itemId}-${idx + 1}`,
          name: origName,
          mimeType: parsed.mimeType,
          size: buf.length,
          url: relPath,
        };
        if (parsed.mimeType.startsWith('image/')) {
          savedPhotos.push({ id: rec.id, name: origName, tag: 'Saved Photo', url: relPath });
        } else {
          savedFiles.push(rec);
        }
      });

      if (!savedFiles.length && !savedPhotos.length) {
        return sendJson(res, 400, { ok: false, error: 'Could not read uploaded file(s).' });
      }

      const isOnlyImages = savedPhotos.length > 0 && savedFiles.length === 0;
      const defaultTitle =
        title.trim() ||
        (files.length === 1 ? String(files[0].name || 'Saved File') : `${files.length} Saved Files`);

      const entry = upsertVaultEntry({
        id: itemId,
        kind: isOnlyImages ? 'saved_photos' : 'saved_file',
        title: defaultTitle,
        ref: isOnlyImages ? 'PHOTOS' : 'FILE',
        folderId: folder ? folder.id : '',
        status: `${savedPhotos.length + savedFiles.length} File${savedPhotos.length + savedFiles.length === 1 ? '' : 's'} Saved`,
        photos: savedPhotos,
        files: savedFiles,
        summary: notes.trim() || (folder ? `Stored in folder "${folder.name}".` : 'Stored permanently in Job Vault.'),
      });

      return sendJson(res, 200, { ok: true, entry });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // Save a permanent text note (gate codes, paint colours, client specs, serial numbers) into any Vault folder
  if (req.method === 'POST' && urlPath === '/api/vault/save-note') {
    try {
      const body = await readJsonBody(req);
      const title = String(body.title || '').trim();
      const note = String(body.note || '').trim();
      const folderId = String(body.folderId || '').trim();
      if (!title && !note) {
        return sendJson(res, 400, { ok: false, error: 'Enter a note title or text first.' });
      }
      const entry = upsertVaultEntry({
        id: `note-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
        kind: 'saved_note',
        title: title || note.slice(0, 60),
        ref: 'NOTE',
        folderId,
        status: 'Saved Note',
        summary: note,
        photos: [],
        files: [],
      });
      return sendJson(res, 200, { ok: true, entry });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  const moveItemMatch = urlPath.match(/^\/api\/vault\/([^/]+)\/folder$/);
  if (req.method === 'POST' && moveItemMatch) {
    try {
      const itemId = decodeURIComponent(moveItemMatch[1]);
      const body = await readJsonBody(req);
      const folderId = String(body.folderId || '').trim();
      const items = loadVaultIndex();
      const target = items.find((x) => x.id === itemId);
      if (!target) return sendJson(res, 404, { ok: false, error: 'Vault item not found.' });
      target.folderId = folderId;
      target.updatedAt = new Date().toISOString();
      saveVaultIndex(items);
      return sendJson(res, 200, { ok: true, item: target });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (req.method === 'POST' && urlPath === '/api/vault/save') {
    try {
      const body = await readJsonBody(req);
      const {
        id = `job-${Date.now().toString(36)}`,
        kind = 'completed_job',
        report = null,
        sitePhotos = [],
        paperworkImages = [],
        sentLinks = [],
        status = 'Saved',
        upsellPreviewDataUrl = '',
        socialAdDataUrl = '',
      } = body;

      const savedSite = persistVaultImages(id, sitePhotos, 'site');
      const savedPw = persistVaultImages(id, paperworkImages, 'paperwork');
      const extraImgs = [];
      if (upsellPreviewDataUrl) {
        const upObj = upsellPreviewDataUrl.startsWith('data:')
          ? { name: 'upgrade-preview.jpg', tag: 'Upgrade Preview', dataUrl: upsellPreviewDataUrl }
          : { name: 'upgrade-preview.jpg', tag: 'Upgrade Preview', url: upsellPreviewDataUrl };
        extraImgs.push(...persistVaultImages(id, [upObj], 'upgrade'));
      }
      if (socialAdDataUrl) {
        const adObj = socialAdDataUrl.startsWith('data:')
          ? { name: 'marketing-graphic.jpg', tag: 'Marketing Graphic', dataUrl: socialAdDataUrl }
          : { name: 'marketing-graphic.jpg', tag: 'Marketing Graphic', url: socialAdDataUrl };
        extraImgs.push(...persistVaultImages(id, [adObj], 'social'));
      }

      const existing = loadVaultIndex().find((x) => x.id === id);
      const mergedLinks = [];
      const seenUrls = new Set();
      [...(existing?.sentLinks || []), ...(sentLinks || [])].forEach((lnk) => {
        if (!lnk?.url || seenUrls.has(lnk.url)) return;
        seenUrls.add(lnk.url);
        mergedLinks.push(lnk);
      });

      const entry = upsertVaultEntry({
        id,
        kind,
        title: report?.jobTitle || body.title || existing?.title || 'Saved Job',
        ref: report?.workOrderRef || body.ref || existing?.ref || id.toUpperCase(),
        clientName: report?.clientName || body.clientName || existing?.clientName || '',
        address: report?.propertyAddress || body.address || existing?.address || '',
        dateCompleted: report?.dateCompleted || existing?.dateCompleted || new Date().toISOString().slice(0, 10),
        amount: report?.profitAudit?.subtotalExGst != null ? formatMoney(report.profitAudit.subtotalExGst) : (body.amount || existing?.amount || ''),
        recoveredDollars: Number(report?.profitAudit?.recoveredDollars ?? existing?.recoveredDollars ?? 0),
        folderId: body.folderId !== undefined ? String(body.folderId || '') : (existing?.folderId || ''),
        status: existing?.photos?.length && kind === 'customer_link' ? existing.status : status,
        sent: Boolean(body.sent || existing?.sent),
        share: body.share || existing?.share || null,
        sentLinks: mergedLinks,
        smsInvite: body.smsInvite || existing?.smsInvite || '',
        photos: savedSite.length ? savedSite : (existing?.photos || []),
        paperworkPhotos: savedPw.length ? savedPw : (existing?.paperworkPhotos || []),
        extraPhotos: extraImgs.length ? extraImgs : (existing?.extraPhotos || []),
        files: existing?.files || [],
        summary: report?.executiveSummary || (existing?.photos?.length && kind === 'customer_link' ? existing.summary : (body.summary || existing?.summary || '')),
        report: report || existing?.report || null,
      });

      return sendJson(res, 200, { ok: true, entry });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  const vaultDelMatch = urlPath.match(/^\/api\/vault\/([^/]+)$/);
  if (req.method === 'DELETE' && vaultDelMatch) {
    const id = decodeURIComponent(vaultDelMatch[1]);
    const allItems = loadVaultIndex();
    const doomed = allItems.find((x) => x.id === id);
    const next = allItems.filter((x) => x.id !== id);
    saveVaultIndex(next);

    // If this Vault entry was a Customer Link, temporarily deactivate it and snapshot into Recycle Bin so restore brings it right back!
    const intakeStore = loadJsonFile(INTAKE_FILE, { configs: {}, links: {}, leads: [] });
    let linkedIntake = null;
    let linkedLeads = [];
    if (intakeStore.links && intakeStore.links[id]) {
      linkedIntake = intakeStore.links[id];
      linkedLeads = (intakeStore.leads || []).filter((l) => l.linkId === id);
      delete intakeStore.links[id];
      intakeStore.leads = (intakeStore.leads || []).filter((l) => l.linkId !== id);
      saveJsonFile(INTAKE_FILE, intakeStore);
    }

    if (doomed) {
      const kindLabels = {
        completed_job: { label: 'Job Report', icon: '📋' },
        cleaned_doc: { label: 'Cleaned Paperwork', icon: '✨' },
        receipt: { label: 'Receipt / BAS', icon: '🧤' },
        invoice: { label: 'Invoice', icon: '🧾' },
        quote: { label: 'Quote', icon: '💰' },
        variation: { label: 'Variation', icon: '🛡️' },
        customer_link: { label: 'Customer Link', icon: '🔗' },
        customer_submission: { label: 'Customer Photos', icon: '📥' },
        file: { label: 'Vault File', icon: '📎' },
        note: { label: 'Note', icon: '📝' },
        link: { label: 'Saved Link', icon: '🌐' },
        logo: { label: 'Business Logo', icon: '🎨' },
      };
      const km = kindLabels[doomed.kind] || { label: 'Vault Item', icon: '📄' };
      moveToRecycleBin({
        binType: 'vault_item',
        title: doomed.title || 'Vault Item',
        subtitle: [doomed.clientName, doomed.address, doomed.amount, doomed.ref].filter(Boolean).join(' • ') || (doomed.summary || '').slice(0, 110),
        category: km.label,
        icon: km.icon,
        originalId: id,
        payload: { item: doomed, linkedIntake, linkedLeads },
      });
    }
    return sendJson(res, 200, { ok: true, movedToBin: Boolean(doomed) });
  }

  // =========================================================================
  // RECYCLE BIN — LIST, RESTORE, PERMANENT DELETE SINGLE, EMPTY BIN
  // =========================================================================
  if (req.method === 'GET' && urlPath === '/api/recycle-bin') {
    const items = loadRecycleBin();
    return sendJson(res, 200, { ok: true, items });
  }

  // =========================================================================
  // GLOVEBOX RECEIPT & GST SUMMARY (AI SCAN, CRUD, CSV EXPORT)
  // =========================================================================
  if (req.method === 'POST' && urlPath === '/api/expenses/scan') {
    try {
      const body = await readJsonBody(req);
      const aiConfig = resolveAiConfig(body);
      const { images = [], voiceNote = '' } = body;
      if ((!Array.isArray(images) || !images.length) && !String(voiceNote || '').trim()) {
        return sendJson(res, 400, { ok: false, error: 'Snap or upload a receipt photo (or add a quick note) first.' });
      }
      const expCountry = getActiveCountry();
      const expRule = getCountryRule(expCountry);
      const todayIso = new Date().toISOString().slice(0, 10);
      const promptText = `You are a ${expRule.name} Trade Bookkeeping Receipt OCR assistant (${expRule.currency}, ${expRule.symbol}, ${expRule.taxName}).
Extract the EXACT real details from the attached ${expRule.name} receipt / invoice photo(s) (and optional spoken note below).
Today's date (fallback ONLY if no date is visible): ${todayIso}.
Optional note: "${String(voiceNote || '').trim()}"

CRITICAL RULES:
- NEVER invent numbers, tax IDs, or items you cannot read. Leave unreadable fields blank or 0.
- Watch carefully for ${expRule.name} ${expRule.taxName}: standard default rate is ${expRule.defaultTaxRate}%. If the receipt explicitly shows tax = 0 or exempt, set "hasGst": false and "gstAmount": 0.
- If the receipt shows a valid ${expRule.bizIdLabel} / tax invoice details (or states "Tax Invoice" / "VAT Invoice"), set "isTaxInvoice": true.
- Pick the single best category from this EXACT list:
  "Materials & Parts", "Fuel & Vehicle", "Tools & Equipment", "Subcontractors", "Workwear & PPE", "Software & Phone", "Insurance & Rego", "Disposal & Tip Fees", "Parking & Tolls", "Meals & Crew", "Other"
- Pick the best paymentMethod from:
  "Business Card", "Personal Card", "Cash", "Trade Account", "Bank Transfer / EFT"

Return ONLY valid JSON:
{
  "supplier": "Exact store/supplier name (e.g. ${expRule.supplierExamples})",
  "supplierAbn": "${expRule.bizIdLabel} if visible, else empty string",
  "date": "YYYY-MM-DD",
  "invoiceRef": "Receipt / invoice number if visible",
  "totalIncGst": 0.00,
  "gstAmount": 0.00,
  "hasGst": true,
  "isTaxInvoice": true,
  "category": "Materials & Parts",
  "paymentMethod": "Business Card",
  "jobTag": "Job or client name if mentioned in note or receipt PO",
  "notes": "Short helpful summary of what was bought",
  "lineItems": ["Up to 6 short item descriptions from receipt"],
  "confidenceNote": "Short plain-English warning ONLY if part of the receipt is faded, blurry or unreadable"
}`;
      const fairUseExp = checkAiFairUse(req, 'receipts');
      if (!fairUseExp.ok) return sendJson(res, 429, { ok: false, error: fairUseExp.error });
      const scanImgs = (Array.isArray(images) ? images : []).slice(0, 4).map((img, i) => ({
        dataUrl: img.dataUrl,
        contextLabel: `RECEIPT PHOTO #${i + 1}`,
      }));
      const parsed = await callVisionJson({ ...aiConfig, promptText, images: scanImgs });
      const nums = normalizeExpenseNumbers({
        totalIncGst: parsed.totalIncGst,
        gstAmount: parsed.gstAmount,
        hasGst: parsed.hasGst,
      }, expCountry);
      const validDate = /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.date || '')) ? parsed.date : todayIso;
      return sendJson(res, 200, {
        ok: true,
        receipt: {
          supplier: String(parsed.supplier || '').trim(),
          supplierAbn: String(parsed.supplierAbn || '').trim(),
          date: validDate,
          invoiceRef: String(parsed.invoiceRef || '').trim(),
          ...nums,
          isTaxInvoice: parsed.isTaxInvoice !== false,
          category: String(parsed.category || 'Materials & Parts').trim(),
          paymentMethod: String(parsed.paymentMethod || 'Business Card').trim(),
          jobTag: String(parsed.jobTag || '').trim(),
          notes: String(parsed.notes || '').trim(),
          lineItems: Array.isArray(parsed.lineItems) ? parsed.lineItems.slice(0, 10).map((x) => String(x)) : [],
          confidenceNote: String(parsed.confidenceNote || '').trim(),
        },
      });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: err.message || 'Could not read receipt photo.' });
    }
  }

  if (req.method === 'GET' && urlPath === '/api/expenses') {
    const items = loadExpenses().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const cCode = getActiveCountry();
    return sendJson(res, 200, { ok: true, items, country: cCode, currentFy: getFinancialYear(new Date().toISOString().slice(0, 10), cCode) });
  }

  if (req.method === 'GET' && urlPath === '/api/expenses/export-csv') {
    const parsed = new URL(req.url, `http://${req.headers.host || `127.0.0.1:${PORT}`}`);
    const period = String(parsed.searchParams.get('period') || 'all').toLowerCase();
    const category = String(parsed.searchParams.get('category') || 'all').trim();
    const expCountry = getActiveCountry();
    const expRule = getCountryRule(expCountry);
    const nowFy = getFinancialYear(new Date().toISOString().slice(0, 10), expCountry);
    const targetFy = String(parsed.searchParams.get('fy') || nowFy.fyLabel);
    const prevFyLabel = expRule.fyStartMonth === 1
      ? String(nowFy.startYear - 1)
      : `${nowFy.startYear - 1}-${String(nowFy.startYear % 100).padStart(2, '0')}`;

    const all = loadExpenses();
    const filtered = all
      .filter((item) => {
        if (category && category !== 'all' && item.category !== category) return false;
        const fy = getFinancialYear(item.date, expCountry);
        if (period === 'all') return true;
        if (period === 'fy_current') return fy.fyLabel === nowFy.fyLabel;
        if (period === 'fy_prev') return fy.fyLabel === prevFyLabel;
        if (['q1', 'q2', 'q3', 'q4'].includes(period)) {
          return fy.fyLabel === targetFy && fy.quarter.toLowerCase() === period;
        }
        if (/^\d{4}-\d{2}$/.test(period)) return String(item.date || '').startsWith(period);
        return true;
      })
      .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

    const totalInc = filtered.reduce((s, x) => s + (Number(x.totalIncGst) || 0), 0);
    const totalGstClaimable = filtered.reduce((s, x) => s + (x.hasGst !== false ? (Number(x.gstAmount) || 0) : 0), 0);
    const totalExGst = filtered.reduce((s, x) => s + (Number(x.exGst) || 0), 0);
    const threshold = expRule.receiptTaxThreshold;
    const missingTaxInvCount = filtered.filter((x) => x.hasGst !== false && Number(x.totalIncGst) >= threshold && x.isTaxInvoice === false).length;

    const lines = [
      [expRule.csvTitle].map(csvCell).join(','),
      ['Export Period', period === 'all' ? 'All Time' : `${period.toUpperCase()} (${targetFy})`, 'Category Filter', category === 'all' ? 'All Categories' : category].map(csvCell).join(','),
      ['Generated Date', new Date().toISOString().slice(0, 10), 'Total Receipts', filtered.length].map(csvCell).join(','),
      [`Total Purchases (inc ${expRule.taxName})`, totalInc.toFixed(2), expRule.csvTaxSummaryLabel, totalGstClaimable.toFixed(2)].map(csvCell).join(','),
      [`Total Ex-${expRule.taxName} Deductions`, totalExGst.toFixed(2), `Missing Tax Receipts (>= ${expRule.symbol}${threshold.toFixed(2)})`, missingTaxInvCount].map(csvCell).join(','),
      '',
      ['Date', expRule.fyColumnLabel, expRule.quarterColumnLabel, 'Supplier', `Supplier ${expRule.bizIdLabel}`, 'Receipt / Inv #', 'Category', 'Valid Tax Receipt', `${expRule.taxName} Status`, `Ex-${expRule.taxName} (${expRule.currency})`, `${expRule.taxName} (${expRule.currency})`, `Total Inc ${expRule.taxName} (${expRule.currency})`, 'Payment Method', 'Job / Client Tag', 'Notes'].map(csvCell).join(','),
    ];

    filtered.forEach((it) => {
      const fy = getFinancialYear(it.date, expCountry);
      lines.push([
        it.date || '',
        fy.fyLabel,
        fy.quarter,
        it.supplier || '',
        it.supplierAbn || '',
        it.invoiceRef || '',
        it.category || 'Other',
        it.isTaxInvoice === false ? 'NO' : 'YES',
        it.hasGst === false ? expRule.csvTaxFreeLabel : expRule.csvTaxRateLabel,
        (Number(it.exGst) || 0).toFixed(2),
        (it.hasGst === false ? 0 : (Number(it.gstAmount) || 0)).toFixed(2),
        (Number(it.totalIncGst) || 0).toFixed(2),
        it.paymentMethod || '',
        it.jobTag || '',
        it.notes || '',
      ].map(csvCell).join(','));
    });

    lines.push([
      'TOTALS', '', '', `${filtered.length} receipts`, '', '', '', '', '',
      totalExGst.toFixed(2), totalGstClaimable.toFixed(2), totalInc.toFixed(2), '', '', '',
    ].map(csvCell).join(','));

    const csv = `\uFEFF${lines.join('\r\n')}`;
    const fname = `SnapTrades-${expCountry}-Expenses-${period}-${new Date().toISOString().slice(0, 10)}.csv`;
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${fname}"`,
      'Cache-Control': 'no-store',
    });
    res.end(csv);
    return;
  }

  if (req.method === 'POST' && urlPath === '/api/expenses') {
    try {
      const body = await readJsonBody(req);
      const id = `exp-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || '')) ? body.date : new Date().toISOString().slice(0, 10);
      const cCode = getActiveCountry();
      const nums = normalizeExpenseNumbers({
        totalIncGst: body.totalIncGst,
        gstAmount: body.gstAmount,
        hasGst: body.hasGst,
      }, cCode);
      const receiptPhotos = Array.isArray(body.receiptPhotos) && body.receiptPhotos.length
        ? persistVaultImages(id, body.receiptPhotos.slice(0, 4), 'receipt')
        : [];
      const fy = getFinancialYear(date, cCode);
      const entry = {
        id,
        supplier: String(body.supplier || 'Unknown Supplier').trim(),
        supplierAbn: String(body.supplierAbn || '').trim(),
        date,
        fyLabel: fy.fyLabel,
        quarter: fy.quarter,
        invoiceRef: String(body.invoiceRef || '').trim(),
        ...nums,
        isTaxInvoice: body.isTaxInvoice !== false,
        category: String(body.category || 'Materials & Parts').trim(),
        paymentMethod: String(body.paymentMethod || 'Business Card').trim(),
        jobTag: String(body.jobTag || '').trim(),
        notes: String(body.notes || '').trim(),
        lineItems: Array.isArray(body.lineItems) ? body.lineItems.slice(0, 15).map((x) => String(x)) : [],
        receiptPhotos,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const all = loadExpenses();
      all.unshift(entry);
      saveExpenses(all);

      if (body.saveToVault !== false) {
        const vEntry = upsertVaultEntry({
          id: `v-${id}`,
          kind: 'receipt',
          title: `Receipt: ${entry.supplier} ($${entry.totalIncGst.toFixed(2)})`,
          ref: entry.invoiceRef || `${entry.fyLabel} ${entry.quarter}`,
          clientName: entry.jobTag || entry.category,
          amount: `$${entry.totalIncGst.toFixed(2)} (GST $${entry.gstAmount.toFixed(2)})`,
          dateCompleted: entry.date,
          summary: `${entry.category} • ${entry.supplierAbn ? `ABN ${entry.supplierAbn} • ` : ''}${entry.notes || entry.lineItems.join(', ')}`.trim(),
          status: 'BAS Logged',
          photos: receiptPhotos,
          folderId: String(body.folderId || ''),
        });
        entry.vaultItemId = vEntry.id;
        entry.vaultFolderId = String(body.folderId || '');
        const idxSaved = all.findIndex((x) => x.id === id);
        if (idxSaved !== -1) {
          all[idxSaved] = entry;
          saveExpenses(all);
        }
      }

      return sendJson(res, 200, { ok: true, expense: entry });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message || 'Could not save receipt expense.' });
    }
  }

  const expVaultMatch = urlPath.match(/^\/api\/expenses\/([^/]+)\/save-to-vault$/);
  if (req.method === 'POST' && expVaultMatch) {
    const id = decodeURIComponent(expVaultMatch[1]);
    const body = await readJsonBody(req);
    const folderId = String(body.folderId || '');
    const all = loadExpenses();
    const idx = all.findIndex((x) => x.id === id);
    if (idx === -1) return sendJson(res, 404, { ok: false, error: 'Expense not found.' });
    const entry = all[idx];
    const vEntry = upsertVaultEntry({
      id: `v-${entry.id}`,
      kind: 'receipt',
      title: `Receipt: ${entry.supplier} ($${(Number(entry.totalIncGst) || 0).toFixed(2)})`,
      ref: entry.invoiceRef || `${entry.fyLabel || ''} ${entry.quarter || ''}`.trim(),
      clientName: entry.jobTag || entry.category,
      amount: `$${(Number(entry.totalIncGst) || 0).toFixed(2)} (GST $${(Number(entry.gstAmount) || 0).toFixed(2)})`,
      dateCompleted: entry.date,
      summary: `${entry.category || 'Other'} • ${entry.supplierAbn ? `ABN ${entry.supplierAbn} • ` : ''}${entry.notes || (entry.lineItems || []).join(', ')}`.trim(),
      status: 'BAS Logged',
      photos: entry.receiptPhotos || [],
      folderId,
    });
    all[idx] = { ...entry, vaultItemId: vEntry.id, vaultFolderId: folderId, updatedAt: new Date().toISOString() };
    saveExpenses(all);
    return sendJson(res, 200, { ok: true, expense: all[idx], vaultItem: vEntry });
  }

  const expenseIdMatch = urlPath.match(/^\/api\/expenses\/([^/]+)$/);
  if (req.method === 'PATCH' && expenseIdMatch) {
    try {
      const id = decodeURIComponent(expenseIdMatch[1]);
      const body = await readJsonBody(req);
      const all = loadExpenses();
      const idx = all.findIndex((x) => x.id === id);
      if (idx === -1) return sendJson(res, 404, { ok: false, error: 'Expense not found.' });
      const prev = all[idx];
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || prev.date)) ? (body.date || prev.date) : prev.date;
      const cCode = getActiveCountry();
      const fy = getFinancialYear(date, cCode);
      const nums = normalizeExpenseNumbers({
        totalIncGst: body.totalIncGst ?? prev.totalIncGst,
        gstAmount: body.gstAmount ?? prev.gstAmount,
        hasGst: body.hasGst ?? prev.hasGst,
      }, cCode);
      all[idx] = {
        ...prev,
        supplier: body.supplier !== undefined ? String(body.supplier).trim() : prev.supplier,
        supplierAbn: body.supplierAbn !== undefined ? String(body.supplierAbn).trim() : prev.supplierAbn,
        date,
        fyLabel: fy.fyLabel,
        quarter: fy.quarter,
        invoiceRef: body.invoiceRef !== undefined ? String(body.invoiceRef).trim() : prev.invoiceRef,
        ...nums,
        isTaxInvoice: body.isTaxInvoice !== undefined ? Boolean(body.isTaxInvoice) : prev.isTaxInvoice,
        category: body.category !== undefined ? String(body.category).trim() : prev.category,
        paymentMethod: body.paymentMethod !== undefined ? String(body.paymentMethod).trim() : prev.paymentMethod,
        jobTag: body.jobTag !== undefined ? String(body.jobTag).trim() : prev.jobTag,
        notes: body.notes !== undefined ? String(body.notes).trim() : prev.notes,
        updatedAt: new Date().toISOString(),
      };
      saveExpenses(all);
      return sendJson(res, 200, { ok: true, expense: all[idx] });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message || 'Could not update expense.' });
    }
  }

  if (req.method === 'DELETE' && expenseIdMatch) {
    const id = decodeURIComponent(expenseIdMatch[1]);
    const all = loadExpenses();
    const doomed = all.find((x) => x.id === id);
    const next = all.filter((x) => x.id !== id);
    saveExpenses(next);
    if (doomed) {
      moveToRecycleBin({
        binType: 'expense',
        title: `${doomed.supplier || 'Receipt'} — $${(Number(doomed.totalIncGst) || 0).toFixed(2)}`,
        subtitle: [doomed.date, doomed.category, `GST $${(Number(doomed.gstAmount) || 0).toFixed(2)}`, doomed.jobTag].filter(Boolean).join(' • '),
        category: 'Receipt / BAS',
        icon: '🧾',
        originalId: id,
        payload: { expense: doomed },
      });
    }
    return sendJson(res, 200, { ok: true, deleted: id, movedToBin: Boolean(doomed) });
  }

  const binRestoreMatch = urlPath.match(/^\/api\/recycle-bin\/([^/]+)\/restore$/);
  if (req.method === 'POST' && binRestoreMatch) {
    const binId = decodeURIComponent(binRestoreMatch[1]);
    const bin = loadRecycleBin();
    const entry = bin.find((x) => x.binId === binId);
    if (!entry) return sendJson(res, 404, { ok: false, error: 'Item not found in Recycle Bin.' });

    if (entry.binType === 'vault_item' && entry.payload?.item) {
      const restoredItem = { ...entry.payload.item, updatedAt: new Date().toISOString() };
      // If its old folder was also deleted and not yet restored, safely place in Unfiled
      const folders = loadVaultFolders();
      if (restoredItem.folderId && !folders.some((f) => f.id === restoredItem.folderId)) {
        restoredItem.folderId = '';
      }
      const list = loadVaultIndex().filter((x) => x.id !== restoredItem.id);
      list.unshift(restoredItem);
      saveVaultIndex(list);
      if (entry.payload.linkedIntake) {
        const intakeStore = loadJsonFile(INTAKE_FILE, { configs: {}, links: {}, leads: [] });
        intakeStore.links = intakeStore.links || {};
        intakeStore.links[restoredItem.id] = entry.payload.linkedIntake;
        if (Array.isArray(entry.payload.linkedLeads) && entry.payload.linkedLeads.length) {
          const existingIds = new Set((intakeStore.leads || []).map((l) => l.id));
          intakeStore.leads = [...entry.payload.linkedLeads.filter((l) => !existingIds.has(l.id)), ...(intakeStore.leads || [])];
        }
        saveJsonFile(INTAKE_FILE, intakeStore);
      }
    } else if (entry.binType === 'vault_folder' && entry.payload?.folder) {
      const folder = entry.payload.folder;
      const folders = loadVaultFolders();
      if (!folders.some((f) => f.id === folder.id)) {
        folders.push(folder);
        saveVaultFolders(folders);
      }
      const memberSet = new Set(entry.payload.memberItemIds || []);
      if (memberSet.size) {
        const items = loadVaultIndex().map((it) => (memberSet.has(it.id) && !it.folderId ? { ...it, folderId: folder.id } : it));
        saveVaultIndex(items);
      }
    } else if (entry.binType === 'calendar_event' && Array.isArray(entry.payload?.events)) {
      const events = loadCalendarEvents();
      const existingIds = new Set(events.map((e) => e.id));
      const toRestore = entry.payload.events.filter((e) => e && !existingIds.has(e.id));
      saveCalendarEvents([...toRestore, ...events]);
    } else if (entry.binType === 'intake_link' && entry.payload?.link) {
      const store = loadJsonFile(INTAKE_FILE, { configs: {}, links: {}, leads: [] });
      store.links = store.links || {};
      store.links[entry.payload.linkId] = entry.payload.link;
      if (Array.isArray(entry.payload.leads) && entry.payload.leads.length) {
        const existingIds = new Set((store.leads || []).map((l) => l.id));
        store.leads = [...entry.payload.leads.filter((l) => !existingIds.has(l.id)), ...(store.leads || [])];
      }
      saveJsonFile(INTAKE_FILE, store);
      const vList = loadVaultIndex();
      const vItem = vList.find((x) => x.id === entry.payload.linkId);
      if (vItem) {
        vItem.status = 'Active Link';
        vItem.updatedAt = new Date().toISOString();
        saveVaultIndex(vList);
      }
    } else if (entry.binType === 'intake_lead' && entry.payload?.lead) {
      const store = loadJsonFile(INTAKE_FILE, { configs: {}, links: {}, leads: [] });
      const lead = entry.payload.lead;
      if (!(store.leads || []).some((l) => l.id === lead.id)) {
        store.leads = [lead, ...(store.leads || [])];
        saveJsonFile(INTAKE_FILE, store);
      }
    } else if (entry.binType === 'expense' && entry.payload?.expense) {
      const exp = entry.payload.expense;
      const all = loadExpenses().filter((x) => x.id !== exp.id);
      all.unshift({ ...exp, updatedAt: new Date().toISOString() });
      saveExpenses(all);
    }

    const remaining = bin.filter((x) => x.binId !== binId);
    saveRecycleBin(remaining);
    return sendJson(res, 200, { ok: true, restored: entry, items: remaining });
  }

  const binDelMatch = urlPath.match(/^\/api\/recycle-bin\/([^/]+)$/);
  if (req.method === 'DELETE' && binDelMatch) {
    const binId = decodeURIComponent(binDelMatch[1]);
    const bin = loadRecycleBin();
    const doomed = bin.find((x) => x.binId === binId);
    if (doomed) permanentlyPurgeBinEntryFiles(doomed);
    const remaining = bin.filter((x) => x.binId !== binId);
    saveRecycleBin(remaining);
    return sendJson(res, 200, { ok: true, permanentlyDeleted: binId, items: remaining });
  }

  if (req.method === 'DELETE' && urlPath === '/api/recycle-bin') {
    const bin = loadRecycleBin();
    bin.forEach((entry) => permanentlyPurgeBinEntryFiles(entry));
    saveRecycleBin([]);
    return sendJson(res, 200, { ok: true, emptied: bin.length, items: [] });
  }

  // Serve ANY saved Vault file securely (supports both root and per-account /vault-files/u_<uid>/...)
  if (req.method === 'GET' && urlPath.startsWith('/vault-files/')) {
    const relRaw = safeDecode(urlPath.slice('/vault-files/'.length));
    let rootDir = VAULT_DIR;
    let rel = relRaw;
    const acctMatch = relRaw.match(/^u_([a-zA-Z0-9_-]+)\/(.+)$/);
    if (acctMatch) {
      rootDir = path.join(ACCOUNTS_DIR, acctMatch[1], 'vault');
      rel = acctMatch[2];
    }
    const filePath = path.resolve(rootDir, rel);
    if (!filePath.startsWith(rootDir + path.sep) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'public, max-age=86400',
    });
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  // Serve saved vault images securely (supports both root and per-account /vault-media/u_<uid>/...)
  const mediaAcctMatch = urlPath.match(/^\/vault-media\/u_([a-zA-Z0-9_-]+)\/([a-zA-Z0-9-_]+)\/([a-zA-Z0-9-_.]+)$/);
  if (req.method === 'GET' && mediaAcctMatch) {
    const acctVault = path.join(ACCOUNTS_DIR, mediaAcctMatch[1], 'vault');
    const filePath = path.resolve(acctVault, mediaAcctMatch[2], mediaAcctMatch[3]);
    if (!filePath.startsWith(acctVault + path.sep) || !fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'image/jpeg', 'Cache-Control': 'public, max-age=86400' });
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  const mediaMatch = urlPath.match(/^\/vault-media\/([a-zA-Z0-9-_]+)\/([a-zA-Z0-9-_.]+)$/);
  if (req.method === 'GET' && mediaMatch) {
    const filePath = path.resolve(VAULT_DIR, mediaMatch[1], mediaMatch[2]);
    if (!filePath.startsWith(VAULT_DIR + path.sep) || !fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'image/jpeg', 'Cache-Control': 'public, max-age=86400' });
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  // Publish Live Shareable Portal Link
  if (req.method === 'POST' && urlPath === '/api/share') {
    try {
      const body = await readJsonBody(req);
      const { report, profile, sitePhotos = [] } = body;
      if (!report) return sendJson(res, 400, { ok: false, error: 'Missing report.' });
      const slug = `${(report.workOrderRef || 'job').replace(/[^a-zA-Z0-9-]/g, '')}-${crypto.randomBytes(3).toString('hex')}`;
      const store = loadSharedStore();
      store[slug] = {
        shareId: slug,
        createdAt: new Date().toISOString(),
        views: 0,
        lastViewedAt: null,
        approvedAt: null,
        approvedBy: null,
        report,
        profile,
        sitePhotos,
      };
      saveSharedStore(store);
      const baseUrl = getPublicBaseUrl(req);
      const bizSlug = slugifyBusiness(profile?.businessName);
      const portalUrl = bizSlug ? `${baseUrl}/${bizSlug}/report/${slug}` : `${baseUrl}/r/${slug}`;
      return sendJson(res, 200, { ok: true, shareId: slug, url: portalUrl, views: 0, approvedAt: null });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  const statusMatch = urlPath.match(/^\/api\/share\/([^/]+)\/status$/);
  if (req.method === 'GET' && statusMatch) {
    const shareId = decodeURIComponent(statusMatch[1]);
    const entry = loadSharedStore()[shareId];
    if (!entry) return sendJson(res, 404, { ok: false, error: 'Share link not found' });
    return sendJson(res, 200, {
      ok: true,
      shareId,
      views: entry.views,
      lastViewedAt: entry.lastViewedAt,
      approvedAt: entry.approvedAt,
      approvedBy: entry.approvedBy,
    });
  }

  const approveMatch = urlPath.match(/^\/api\/share\/([^/]+)\/approve$/);
  if (req.method === 'POST' && approveMatch) {
    const shareId = decodeURIComponent(approveMatch[1]);
    const body = await readJsonBody(req);
    const store = loadSharedStore();
    const entry = store[shareId];
    if (!entry) return sendJson(res, 404, { ok: false, error: 'Share link not found' });
    entry.approvedAt = new Date().toISOString();
    entry.approvedBy = String(body.approvedBy || 'Client').slice(0, 80);
    saveSharedStore(store);
    return sendJson(res, 200, { ok: true, approvedAt: entry.approvedAt, approvedBy: entry.approvedBy });
  }

  const portalMatch = urlPath.match(/^(?:\/[a-z0-9-]+\/report|\/r)\/([^/]+)$/);
  if (req.method === 'GET' && portalMatch) {
    const shareId = decodeURIComponent(portalMatch[1]);
    const store = loadSharedStore();
    const entry = store[shareId];
    if (!entry) return sendHtml(res, 404, '<h1>Report link not found or expired.</h1>');
    entry.views = (entry.views || 0) + 1;
    entry.lastViewedAt = new Date().toISOString();
    saveSharedStore(store);
    return sendHtml(res, 200, renderPublicPortalHtml(shareId, entry));
  }

  return serveStatic(req, res);
}

hydrateDataFromCloud().finally(() => {
  server.listen(PORT, HOST, () => {
    console.log(`SnapTrades (snaptrades.io) running at http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`);
  });
});
