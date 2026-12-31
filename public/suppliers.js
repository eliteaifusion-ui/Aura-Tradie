// Australian Multi-Trade Wholesaler & Hardware Supplier Directory
// Covers every major Australian trade: Plumbing, Electrical & Solar, Carpentry/Building,
// Roofing/Steel, HVAC, Painting/Plastering, Tiling/Flooring, Landscaping/Fencing,
// Concreting/Civil, Welding/Metalwork, Mechanical/Auto, Tools/Fasteners/Safety.

export const TRADE_CATEGORIES = [
  'All Trades',
  'Plumbing & Gas',
  'Electrical & Solar',
  'Carpentry & Building',
  'Roofing & Steel',
  'HVAC & Refrigeration',
  'Painting & Plastering',
  'Tiling & Flooring',
  'Landscaping & Fencing',
  'Concreting & Civil',
  'Welding & Fabrication',
  'Mechanical & Automotive',
  'General Property Maintenance',
];

export const AU_SUPPLIERS = [
  // Plumbing & Gas
  { id: 'reece', name: 'Reece', category: 'Plumbing & HVAC', urlTemplate: 'https://www.reece.com.au/search?q={query}', trades: ['Plumbing & Gas', 'HVAC & Refrigeration', 'General Property Maintenance'] },
  { id: 'tradelink', name: 'Tradelink', category: 'Plumbing', urlTemplate: 'https://tradelink.com.au/search?q={query}', trades: ['Plumbing & Gas', 'General Property Maintenance'] },
  // Electrical & Solar
  { id: 'voltex', name: 'Voltex', category: 'Electrical', urlTemplate: 'https://voltexelectrical.com.au/search.aspx?SearchTerm={query}', trades: ['Electrical & Solar', 'Electrical'] },
  { id: 'middys', name: "Middy's", category: 'Electrical', urlTemplate: 'https://www.middys.com.au/search?q={query}', trades: ['Electrical & Solar', 'Electrical'] },
  { id: 'rexel', name: 'Rexel', category: 'Electrical', urlTemplate: 'https://www.rexelha.com.au/?s={query}', trades: ['Electrical & Solar', 'Electrical'] },
  { id: 'lh', name: 'L&H Electrical', category: 'Electrical', urlTemplate: 'https://www.lh.com.au/', trades: ['Electrical & Solar', 'Electrical'] },
  { id: 'jaycar', name: 'Jaycar', category: 'Electronics', urlTemplate: 'https://www.jaycar.com.au/search?q={query}', trades: ['Electrical & Solar', 'Electrical', 'Mechanical & Automotive'] },
  // Carpentry, Timber, Building & Roofing
  { id: 'bowens', name: 'Bowens', category: 'Timber & Building', urlTemplate: 'https://www.bowens.com.au/catalogsearch/result/?q={query}', trades: ['Carpentry & Building', 'Roofing & Steel', 'Roofing', 'Landscaping & Fencing', 'Concreting & Civil'] },
  { id: 'dahlsens', name: 'Dahlsens', category: 'Building', urlTemplate: 'https://www.dahlsens.com.au/?s={query}', trades: ['Carpentry & Building', 'Roofing & Steel', 'Roofing', 'Concreting & Civil'] },
  { id: 'mitre10', name: 'Mitre 10 Trade', category: 'Building & Hardware', urlTemplate: 'https://www.mitre10.com.au/catalogsearch/result/?q={query}', trades: ['Carpentry & Building', 'Landscaping & Fencing', 'Painting & Plastering', 'Concreting & Civil', 'General Property Maintenance'] },
  { id: 'stratco', name: 'Stratco', category: 'Roofing & Fencing', urlTemplate: 'https://www.stratco.com.au/search?q={query}', trades: ['Roofing & Steel', 'Roofing', 'Landscaping & Fencing', 'Carpentry & Building'] },
  // HVAC & Refrigeration
  { id: 'actrol', name: 'Actrol', category: 'HVAC & Refrig', urlTemplate: 'https://www.actrol.com.au/search?q={query}', trades: ['HVAC & Refrigeration'] },
  { id: 'kirby', name: 'Kirby HVACR', category: 'HVAC & Refrig', urlTemplate: 'https://smartaccess.kirbyhvacr.com.au/', trades: ['HVAC & Refrigeration'] },
  // Painting & Plastering
  { id: 'dulux', name: 'Dulux Trade', category: 'Painting', urlTemplate: 'https://www.dulux.com.au/search?q={query}', trades: ['Painting & Plastering', 'General Property Maintenance'] },
  { id: 'inspirations', name: 'Inspirations Paint', category: 'Painting', urlTemplate: 'https://www.inspirationspaint.com.au/search?q={query}', trades: ['Painting & Plastering'] },
  // Tiling & Flooring
  { id: 'beaumont', name: 'Beaumont Tiles', category: 'Tiling', urlTemplate: 'https://www.beaumont-tiles.com.au/search?q={query}', trades: ['Tiling & Flooring', 'General Property Maintenance'] },
  { id: 'nationaltiles', name: 'National Tiles', category: 'Tiling', urlTemplate: 'https://www.nationaltiles.com.au/catalogsearch/result/?q={query}', trades: ['Tiling & Flooring'] },
  // Welding, Metal, Industrial & Fasteners
  { id: 'boc', name: 'BOC Gas & Gear', category: 'Welding & Gas', urlTemplate: 'https://www.boc.com.au/shop/en/au/search/{query}', trades: ['Welding & Fabrication', 'HVAC & Refrigeration', 'Mechanical & Automotive'] },
  { id: 'blackwoods', name: 'Blackwoods', category: 'Industrial & Fasteners', urlTemplate: 'https://www.blackwoods.com.au/search?text={query}', trades: ['Welding & Fabrication', 'Concreting & Civil', 'Mechanical & Automotive', 'Carpentry & Building', 'Electrical & Solar', 'Plumbing & Gas', 'Roofing & Steel'] },
  { id: 'konnect', name: 'Konnect Fasteners', category: 'Fasteners', urlTemplate: 'https://www.konnectfasteningsystems.com.au/catalogsearch/result/?q={query}', trades: ['Welding & Fabrication', 'Carpentry & Building', 'Roofing & Steel', 'Roofing', 'Concreting & Civil', 'Landscaping & Fencing'] },
  // Mechanical & Automotive
  { id: 'repco', name: 'Repco', category: 'Automotive', urlTemplate: 'https://www.repco.com.au/en/search?text={query}', trades: ['Mechanical & Automotive'] },
  { id: 'supercheap', name: 'Supercheap Auto', category: 'Automotive', urlTemplate: 'https://www.supercheapauto.com.au/on/demandware.store/Sites-SupercheapAuto-AU-Site/en_AU/Search-Show?q={query}', trades: ['Mechanical & Automotive'] },
  // All-Trade Hardware, Tools & Safety
  { id: 'bunnings', name: 'Bunnings', category: 'All Trades', urlTemplate: 'https://www.bunnings.com.au/search/products?q={query}', trades: ['ALL'] },
  { id: 'totaltools', name: 'Total Tools', category: 'Tools', urlTemplate: 'https://www.totaltools.com.au/catalogsearch/result/?q={query}', trades: ['ALL'] },
  { id: 'sydneytools', name: 'Sydney Tools', category: 'Tools', urlTemplate: 'https://sydneytools.com.au/catalogsearch/result/?q={query}', trades: ['ALL'] },
  { id: 'tradetools', name: 'TradeTools', category: 'Tools', urlTemplate: 'https://www.tradetools.com/search?q={query}', trades: ['ALL'] },
  { id: 'rsea', name: 'RSEA Safety', category: 'Workwear & PPE', urlTemplate: 'https://www.rsea.com.au/catalogsearch/result/?q={query}', trades: ['ALL'] },
];

export const US_SUPPLIERS = [
  // Plumbing & Gas
  { id: 'ferguson', name: 'Ferguson', category: 'Plumbing & HVAC', urlTemplate: 'https://www.ferguson.com/search/{query}', trades: ['Plumbing & Gas', 'HVAC & Refrigeration', 'General Property Maintenance'] },
  { id: 'supplyhouse', name: 'SupplyHouse', category: 'Plumbing & HVAC', urlTemplate: 'https://www.supplyhouse.com/search?q={query}', trades: ['Plumbing & Gas', 'HVAC & Refrigeration'] },
  // Electrical & Solar
  { id: 'graybar', name: 'Graybar', category: 'Electrical', urlTemplate: 'https://www.graybar.com/search?text={query}', trades: ['Electrical & Solar', 'Electrical'] },
  { id: 'ced', name: 'CED Greentech', category: 'Electrical & Solar', urlTemplate: 'https://www.cedgreentech.com/search?q={query}', trades: ['Electrical & Solar', 'Electrical'] },
  // Carpentry, Building & Roofing
  { id: '84lumber', name: '84 Lumber', category: 'Lumber & Building', urlTemplate: 'https://www.84lumber.com/search?q={query}', trades: ['Carpentry & Building', 'Roofing & Steel', 'Roofing'] },
  { id: 'abcsupply', name: 'ABC Supply', category: 'Roofing & Siding', urlTemplate: 'https://www.abcsupply.com/search/?q={query}', trades: ['Roofing & Steel', 'Roofing', 'Carpentry & Building'] },
  // HVAC & Refrigeration
  { id: 'johnstone', name: 'Johnstone Supply', category: 'HVAC & Refrig', urlTemplate: 'https://www.johnstonesupply.com/search?q={query}', trades: ['HVAC & Refrigeration'] },
  // Painting & Plastering
  { id: 'sherwin', name: 'Sherwin-Williams', category: 'Painting', urlTemplate: 'https://www.sherwin-williams.com/search?query={query}', trades: ['Painting & Plastering', 'General Property Maintenance'] },
  { id: 'benjaminmoore', name: 'Benjamin Moore', category: 'Painting', urlTemplate: 'https://www.benjaminmoore.com/en-us/search?query={query}', trades: ['Painting & Plastering'] },
  { id: 'ppgpaints', name: 'PPG Paints', category: 'Painting', urlTemplate: 'https://www.ppgpaints.com/search?q={query}', trades: ['Painting & Plastering'] },
  // Tiling & Flooring
  { id: 'flooranddecor', name: 'Floor & Decor', category: 'Tile & Flooring', urlTemplate: 'https://www.flooranddecor.com/search?q={query}', trades: ['Tiling & Flooring', 'General Property Maintenance'] },
  // Landscaping & Fencing
  { id: 'siteone', name: 'SiteOne Landscape', category: 'Landscaping', urlTemplate: 'https://www.siteone.com/en/search?q={query}', trades: ['Landscaping & Fencing'] },
  // Concreting & Civil
  { id: 'whitecap', name: 'White Cap', category: 'Concrete & Civil', urlTemplate: 'https://www.whitecap.com/search?q={query}', trades: ['Concreting & Civil', 'Carpentry & Building'] },
  // Welding & Industrial
  { id: 'airgas', name: 'Airgas', category: 'Welding & Gas', urlTemplate: 'https://www.airgas.com/search/?text={query}', trades: ['Welding & Fabrication', 'HVAC & Refrigeration', 'Mechanical & Automotive'] },
  { id: 'grainger', name: 'Grainger', category: 'Industrial & Fasteners', urlTemplate: 'https://www.grainger.com/search?searchQuery={query}', trades: ['Welding & Fabrication', 'Concreting & Civil', 'Mechanical & Automotive', 'Electrical & Solar', 'Plumbing & Gas', 'Roofing & Steel'] },
  // Mechanical & Automotive
  { id: 'autozone', name: 'AutoZone', category: 'Automotive', urlTemplate: 'https://www.autozone.com/searchresult?searchText={query}', trades: ['Mechanical & Automotive'] },
  { id: 'oreilly', name: "O'Reilly Auto Parts", category: 'Automotive', urlTemplate: 'https://www.oreillyauto.com/search?q={query}', trades: ['Mechanical & Automotive'] },
  // All-Trade Hardware, Tools & Safety
  { id: 'homedepot', name: 'The Home Depot', category: 'All Trades', urlTemplate: 'https://www.homedepot.com/s/{query}', trades: ['ALL'] },
  { id: 'lowes', name: "Lowe's", category: 'All Trades', urlTemplate: 'https://www.lowes.com/search?searchTerm={query}', trades: ['ALL'] },
  { id: 'harborfreight', name: 'Harbor Freight', category: 'Tools', urlTemplate: 'https://www.harborfreight.com/search?q={query}', trades: ['ALL'] },
  { id: 'acehardware', name: 'Ace Hardware', category: 'Hardware', urlTemplate: 'https://www.acehardware.com/search?query={query}', trades: ['ALL'] },
];

export function cleanSearchTerm(raw) {
  return String(raw || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b\d+\s*[x×]\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

export function buildSupplierUrl(supplier, query) {
  const q = encodeURIComponent(cleanSearchTerm(query));
  const tpl = String(supplier?.urlTemplate || '');
  if (!q) {
    try {
      return new URL(tpl.replace('{query}', '')).origin;
    } catch {
      return tpl;
    }
  }
  if (tpl.includes('{query}')) return tpl.replace(/\{query\}/g, q);
  if (tpl.endsWith('/')) return tpl;
  return tpl + (tpl.includes('?') ? '&q=' : '?q=') + q;
}

export function getSuppliersForTrade(tradeType = 'All Trades', customSuppliers = [], country = 'AU') {
  const directory = String(country || 'AU').toUpperCase() === 'US' ? US_SUPPLIERS : AU_SUPPLIERS;
  const custom = (customSuppliers || []).map((c) => ({ ...c, category: 'Custom', isCustom: true }));
  if (!tradeType || tradeType === 'All Trades') {
    const mergedAll = [...custom, ...directory];
    const seen = new Set();
    return mergedAll.filter((s) => {
      const k = s.name.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  const exact = [];
  const general = [];
  const norm = tradeType.toLowerCase();
  directory.forEach((s) => {
    const matches = s.trades.some((t) => {
      if (t === 'ALL') return false;
      const tl = t.toLowerCase();
      return tl === norm || norm.includes(tl) || tl.includes(norm);
    });
    if (matches) exact.push(s);
    else if (s.trades.includes('ALL')) general.push(s);
  });

  const merged = [...custom, ...exact, ...general];
  const seen = new Set();
  return merged.filter((s) => {
    const key = s.name.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderSupplierBuyChipsHtml(query, { tradeType = 'All Trades', customSuppliers = [], bestSupplier = '', max = 4, country = 'AU' } = {}) {
  const list = getSuppliersForTrade(tradeType, customSuppliers, country);
  const ordered = [...list];
  if (bestSupplier) {
    const idx = ordered.findIndex((s) => s.name.toLowerCase().includes(bestSupplier.toLowerCase()));
    if (idx > 0) {
      const [hit] = ordered.splice(idx, 1);
      ordered.unshift(hit);
    }
    // Strict trade isolation: if bestSupplier is NOT in this trade's directory, ignore it!
  }
  return ordered
    .slice(0, max)
    .map((sup, i) => {
      const url = buildSupplierUrl(sup, query);
      return `<a class="sup-buy-chip ${i === 0 ? 'primary' : ''}" href="${esc(url)}" target="_blank" rel="noopener" title="Search ${esc(sup.name)} for ${esc(cleanSearchTerm(query))}">${esc(sup.name)} ↗</a>`;
    })
    .join('');
}
