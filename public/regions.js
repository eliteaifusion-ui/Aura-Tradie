// Shared Country / Region Rules for AuraTradie (AU preserved + US, CA, UK)

export const COUNTRY_LIST = ['AU', 'US'];

export const COUNTRY_RULES = {
  AU: {
    code: 'AU',
    name: 'Australia',
    shortLabel: 'AU',
    currency: 'AUD',
    symbol: '$',
    locale: 'en-AU',
    geoCode: 'au',
    priceAmount: 49,
    unitAmountCents: 4900,
    stripeCurrency: 'aud',
    stripePriceEnv: 'STRIPE_PRICE_SOLO',
    priceDisplay: '$49 AUD/mo',
    taxName: 'GST',
    taxShort: 'GST',
    defaultTaxRate: 10,
    taxInclusiveDefault: true,
    defaultExpenseTaxDivisor: 11,
    invoiceDocTitle: 'TAX INVOICE',
    bizIdLabel: 'ABN / License #',
    bizIdPlaceholder: 'e.g. ABN 12 345 678 901',
    bankCodeLabel: 'BSB',
    bankCodePlaceholder: 'e.g. 062-000',
    bankAccLabel: 'Account Number',
    bankAccPlaceholder: 'e.g. 1234 5678',
    instantPayLabel: 'PayID',
    instantPayPlaceholder: 'e.g. 0400 123 456',
    cashLabel: 'Cash or EFTPOS / Card on Site',
    payBothLabel: 'BSB + PayID',
    payBankLabel: 'BSB & Acc',
    payInstantLabel: 'PayID Only',
    payCashLabel: 'On Site',
    fyStartMonth: 7,
    fyPrefix: 'FY',
    taxBody: 'ATO / Registered BAS Agent',
    receiptTaxThreshold: 82.5,
    receiptThresholdNote: 'ATO requires a valid tax invoice for purchases of $82.50+ inc GST.',
    supplierExamples: 'Bunnings, Reece, BP',
    tradieWord: 'Tradie',
    tradiePlural: 'Tradies',
    vehicleWord: 'ute',
    sampleAddress: '14 King St, Norwood SA 5067',
    sampleSuburb: 'Norwood SA',
    sampleBizMeta: 'Plumbing & Gas · ABN: XX XXX XXX XXX · Lic #123456 · 04XX XXX XXX',
    samplePayLine1: 'BSB: 062-000 · Acc: 1234 5678',
    samplePayLine2: 'PayID: 04XX XXX XXX (Ref: INV-1042)',
    privacyLaw: 'Australian Privacy Principles (Privacy Act 1988)',
    consumerLaw: 'Australian Consumer Law',
    taxLabelShort: '10% AU GST · BSB · PayID',
  },
  US: {
    code: 'US',
    name: 'United States',
    shortLabel: 'US',
    currency: 'USD',
    symbol: '$',
    locale: 'en-US',
    geoCode: 'us',
    priceAmount: 49,
    unitAmountCents: 4900,
    stripeCurrency: 'usd',
    stripePriceEnv: 'STRIPE_PRICE_SOLO_US',
    priceDisplay: '$49 USD/mo',
    taxName: 'Sales Tax',
    taxShort: 'Tax',
    defaultTaxRate: 0,
    taxInclusiveDefault: false,
    defaultExpenseTaxDivisor: 0,
    invoiceDocTitle: 'INVOICE',
    bizIdLabel: 'State License / EIN #',
    bizIdPlaceholder: 'e.g. Lic #123456 · EIN 12-3456789',
    bankCodeLabel: 'ACH Routing #',
    bankCodePlaceholder: 'e.g. 021000021',
    bankAccLabel: 'Account Number',
    bankAccPlaceholder: 'e.g. 123456789',
    instantPayLabel: 'Zelle / Venmo / Cash App',
    instantPayPlaceholder: 'e.g. (512) 555-0142, pay@yourbiz.com or @yourbiz',
    cashLabel: 'Check, Cash or Card on Site',
    payBothLabel: 'ACH + Zelle',
    payBankLabel: 'ACH Bank',
    payInstantLabel: 'Zelle / Venmo / Cash App',
    payCashLabel: 'On Site',
    fyStartMonth: 1,
    fyPrefix: 'Tax Yr',
    taxBody: 'IRS / CPA',
    receiptTaxThreshold: 75,
    receiptThresholdNote: 'IRS record-keeping generally requires receipts for business expenses of $75+.',
    supplierExamples: "Home Depot, Lowe's, Ferguson",
    tradieWord: 'Contractor',
    tradiePlural: 'Contractors',
    vehicleWord: 'truck',
    sampleAddress: '412 Oak Ridge Rd, Austin TX 78704',
    sampleSuburb: 'Austin TX',
    sampleBizMeta: 'Plumbing & HVAC · Lic #123456 · EIN: XX-XXXXXXX · (512) 555-0142',
    samplePayLine1: 'Zelle / Venmo: pay@yourtrade.com (Ref: INV-1042)',
    samplePayLine2: 'Or pay via Check, Cash or Card on site',
    privacyLaw: 'applicable US state and federal privacy laws (including CCPA/CPRA)',
    consumerLaw: 'applicable US state and federal consumer protection laws',
    taxLabelShort: 'Sales Tax · Zelle · Venmo',
  },
};

export function normalizeCountry(code) {
  const c = String(code || '').trim().toUpperCase();
  if (c === 'US' || c === 'USA' || c === 'UNITED STATES') return 'US';
  return 'AU';
}

export function getCountryRule(code) {
  return COUNTRY_RULES[normalizeCountry(code)] || COUNTRY_RULES.AU;
}

export function detectBrowserCountry() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const lang = String(navigator.language || '');
    if (/^(America|US|Pacific\/Honolulu)\//i.test(tz) || /en-US/i.test(lang)) return 'US';
  } catch { /* ignore */ }
  return 'AU';
}

export function formatCountryMoney(amount, code) {
  const rule = getCountryRule(code);
  const n = Number(amount) || 0;
  return `${rule.symbol}${n.toLocaleString(rule.locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function getFiscalYearInfo(dateStr, code) {
  const rule = getCountryRule(code);
  const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  const dt = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date();
  const year = dt.getFullYear();
  const month = dt.getMonth() + 1;

  if (rule.fyStartMonth === 7) {
    // AU: Jul-Jun
    const startYear = month >= 7 ? year : year - 1;
    const fyLabel = `${startYear}-${String((startYear + 1) % 100).padStart(2, '0')}`;
    let quarter = 'Q4';
    if (month >= 7 && month <= 9) quarter = 'Q1';
    else if (month >= 10 && month <= 12) quarter = 'Q2';
    else if (month >= 1 && month <= 3) quarter = 'Q3';
    return {
      fyLabel,
      quarter,
      startYear,
      qLabels: { Q1: 'Q1 (Jul–Sep)', Q2: 'Q2 (Oct–Dec)', Q3: 'Q3 (Jan–Mar)', Q4: 'Q4 (Apr–Jun)' },
    };
  }
  // US: Jan-Dec
  const fyLabel = String(year);
  let quarter = 'Q4';
  if (month >= 1 && month <= 3) quarter = 'Q1';
  else if (month >= 4 && month <= 6) quarter = 'Q2';
  else if (month >= 7 && month <= 9) quarter = 'Q3';
  return {
    fyLabel,
    quarter,
    startYear: year,
    qLabels: { Q1: 'Q1 (Jan–Mar)', Q2: 'Q2 (Apr–Jun)', Q3: 'Q3 (Jul–Sep)', Q4: 'Q4 (Oct–Dec)' },
  };
}
