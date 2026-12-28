// CSV import for the food database: parsing, row validation and the add/skip plan.
export const FOOD_COLUMNS = ['name', 'category', 'servingSize', 'servingUnit', 'carbs', 'protein', 'fat', 'kcal', 'sodiumMg', 'fluidMl'];
export const FOOD_CATEGORIES = ['Grains', 'Fruit', 'Vegetables', 'Dairy', 'Protein', 'Snacks', 'Drinks', 'Sports nutrition', 'Other'];
export const MAX_ROWS = 2000;

// Per-serving ceilings: anything above is treated as a typing mistake, not a food.
export const LIMITS = { servingSize: 5000, carbs: 300, protein: 300, fat: 300, kcal: 3000, sodiumMg: 10000, fluidMl: 5000 };

const ALIASES = {
  name: ['name', 'food', 'foodname'],
  category: ['category', 'group', 'type'],
  servingSize: ['servingsize', 'serving', 'size', 'portion', 'portionsize'],
  servingUnit: ['servingunit', 'unit', 'portionunit'],
  carbs: ['carbs', 'carb', 'carbsg', 'carbohydrate', 'carbohydrates', 'carbohydrateg'],
  protein: ['protein', 'proteing'],
  fat: ['fat', 'fatg'],
  kcal: ['kcal', 'calories', 'energy', 'energykcal'],
  sodiumMg: ['sodiummg', 'sodium', 'na', 'namg'],
  fluidMl: ['fluidml', 'fluid', 'water', 'waterml'],
};
const headerKey = (h) => {
  const k = String(h).replace(/^\uFEFF/, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return Object.keys(ALIASES).find((col) => ALIASES[col].includes(k)) ?? null;
};

export const nameKey = (s) => String(s ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

const esc = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Template with a UTF-8 BOM so Excel opens Thai text correctly. */
export function foodTemplateCSV() {
  const rows = [
    FOOD_COLUMNS,
    ['Cooked rice (example)', 'Grains', 150, 'g', 42, 4, 0.4, 195, 2, ''],
    ['น้ำเกลือแร่ (ตัวอย่าง)', 'Sports nutrition', 500, 'ml', 13, 0, 0, 50, 500, 500],
  ];
  return '\uFEFF' + rows.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
}

/**
 * RFC 4180 style parser. Handles quoted fields with commas, doubled quotes and line breaks,
 * CRLF/LF, a UTF-8 BOM, and a semicolon or tab delimiter (picked from the header line).
 * Returns { rows: string[][], error?: string }.
 */
export function parseCSV(text) {
  let s = String(text ?? '');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  const firstLine = s.split(/\r\n|\n|\r/, 1)[0] ?? '';
  let delim = ',';
  if (!firstLine.includes(',')) delim = firstLine.includes('\t') ? '\t' : firstLine.includes(';') ? ';' : ',';

  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let wasQuoted = false;
  const endField = () => { row.push(field); field = ''; wasQuoted = false; };
  const endRow = () => {
    endField();
    if (row.length > 1 || row[0].trim() !== '' || wasQuoted) rows.push(row); // skip blank lines
    row = [];
  };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"' && field === '') { inQuotes = true; wasQuoted = true; }
    else if (ch === delim) endField();
    else if (ch === '\r') { if (s[i + 1] === '\n') i++; endRow(); }
    else if (ch === '\n') endRow();
    else field += ch;
  }
  if (inQuotes) return { rows, error: 'A quoted field is never closed (missing ").' };
  if (field !== '' || row.length) endRow();
  return { rows };
}

const numOrNaN = (raw) => {
  const t = String(raw).trim().replace(/,/g, '');
  if (t === '' || !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) return NaN;
  return Number(t);
};
const round1 = (n) => Math.round(n * 10) / 10;

/** Validate one row (object keyed by FOOD_COLUMNS). Returns { food } or { errors }, plus warnings. */
export function validateFoodRow(raw) {
  const errors = [];
  const warnings = [];
  const get = (k) => String(raw[k] ?? '').trim();
  const name = get('name').replace(/\s+/g, ' ');
  if (!name) errors.push('Name is missing');
  else if (name.length > 120) errors.push('Name is longer than 120 characters');

  const num = (k, { required = false, positive = false } = {}) => {
    const t = get(k);
    if (t === '') { if (required) errors.push(`${k} is missing`); return null; }
    const n = numOrNaN(t);
    if (Number.isNaN(n)) { errors.push(`${k} "${t}" is not a number`); return null; }
    if (n < 0) { errors.push(`${k} is negative`); return null; }
    if (positive && n === 0) { errors.push(`${k} must be greater than 0`); return null; }
    if (n > LIMITS[k]) { errors.push(`${k} ${n} is unrealistically large (max ${LIMITS[k]})`); return null; }
    return n;
  };
  const servingSize = num('servingSize', { required: true, positive: true });
  const carbs = num('carbs', { required: true });
  const protein = num('protein');
  const fat = num('fat');
  const kcal = num('kcal');
  const sodiumMg = num('sodiumMg');
  const fluidMl = num('fluidMl');

  const servingUnit = get('servingUnit') || 'g';
  if (servingUnit.length > 20) errors.push('servingUnit is longer than 20 characters');

  const catRaw = get('category');
  let category = 'Other';
  if (catRaw) {
    const match = FOOD_CATEGORIES.find((c) => c.toLowerCase() === catRaw.toLowerCase());
    if (match) category = match; else warnings.push(`Category "${catRaw}" is not known, using Other`);
  }

  if (errors.length === 0 && /^(g|ml)$/i.test(servingUnit) && carbs + (protein ?? 0) + (fat ?? 0) > servingSize + 0.5) {
    errors.push('carbs + protein + fat is more than the serving itself');
  }
  if (errors.length) return { errors, warnings };

  const p = protein ?? 0;
  const f = fat ?? 0;
  let kc = kcal;
  if (kc == null) { kc = Math.round(4 * carbs + 4 * p + 9 * f); warnings.push('kcal was empty, estimated from macros'); }
  return {
    errors,
    warnings,
    food: {
      name, category, servingSize: round1(servingSize), servingUnit,
      carbs: round1(carbs), protein: round1(p), fat: round1(f), kcal: Math.round(kc),
      sodiumMg: sodiumMg == null ? '' : Math.round(sodiumMg), fluidMl: fluidMl == null ? '' : Math.round(fluidMl),
    },
  };
}

/**
 * Parse + validate a whole file against the current library.
 * Returns { fatal?, rows: [{ line, status: 'add'|'skip'|'error', food?, errors, warnings, reason? }],
 *           counts: { add, skip, error }, ignoredColumns }.
 */
export function planFoodImport(text, existingFoods = []) {
  const { rows: table, error } = parseCSV(text);
  if (error) return { fatal: error, rows: [], counts: { add: 0, skip: 0, error: 0 }, ignoredColumns: [] };
  if (table.length === 0) return { fatal: 'The file is empty.', rows: [], counts: { add: 0, skip: 0, error: 0 }, ignoredColumns: [] };

  const header = table[0].map(headerKey);
  const ignoredColumns = table[0].filter((_, i) => header[i] == null).map((h) => h.trim()).filter(Boolean);
  const missing = ['name', 'servingSize', 'carbs'].filter((c) => !header.includes(c));
  if (missing.length) {
    return { fatal: `Missing required column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. Download the template to see the expected columns.`, rows: [], counts: { add: 0, skip: 0, error: 0 }, ignoredColumns };
  }
  const dataRows = table.slice(1);
  if (dataRows.length === 0) return { fatal: 'The file has a header but no food rows.', rows: [], counts: { add: 0, skip: 0, error: 0 }, ignoredColumns };
  if (dataRows.length > MAX_ROWS) return { fatal: `Too many rows (${dataRows.length}). Import at most ${MAX_ROWS} at a time.`, rows: [], counts: { add: 0, skip: 0, error: 0 }, ignoredColumns };

  const seen = new Set(existingFoods.map((f) => nameKey(f.name)));
  const counts = { add: 0, skip: 0, error: 0 };
  const rows = dataRows.map((cells, i) => {
    const obj = {};
    header.forEach((col, ci) => { if (col && obj[col] === undefined) obj[col] = cells[ci] ?? ''; });
    const line = i + 2;
    const v = validateFoodRow(obj);
    if (v.errors.length) { counts.error++; return { line, status: 'error', name: String(obj.name ?? '').trim(), errors: v.errors, warnings: v.warnings }; }
    const key = nameKey(v.food.name);
    if (seen.has(key)) { counts.skip++; return { line, status: 'skip', food: v.food, errors: [], warnings: v.warnings, reason: 'Already in the food database (or earlier in this file)' }; }
    seen.add(key);
    counts.add++;
    return { line, status: 'add', food: v.food, errors: [], warnings: v.warnings };
  });
  return { rows, counts, ignoredColumns };
}
