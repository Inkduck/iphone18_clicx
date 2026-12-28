import { describe, it, expect } from 'vitest';
import { parseCSV, validateFoodRow, planFoodImport, foodTemplateCSV, FOOD_COLUMNS } from '../src/lib/foodImport.js';
import { STARTER_FOODS, starterFoodRecords } from '../src/lib/starterFoods.js';
import * as ops from '../src/lib/ops.js';
import { seedData } from '../src/lib/seed.js';
import { emptyData, normalizeData } from '../src/lib/storage.js';

const H = 'name,category,servingSize,servingUnit,carbs,protein,fat,kcal,sodiumMg,fluidMl';

describe('parseCSV', () => {
  it('handles quotes, commas, doubled quotes and line breaks in fields', () => {
    const r = parseCSV('a,b\r\n"x, y","say ""hi""\nthere"\r\n');
    expect(r.rows).toEqual([['a', 'b'], ['x, y', 'say "hi"\nthere']]);
  });
  it('strips a UTF-8 BOM, keeps Thai text, skips blank lines, accepts LF and no final newline', () => {
    const r = parseCSV('\uFEFFname,carbs\n\nข้าวสวย,42');
    expect(r.rows).toEqual([['name', 'carbs'], ['ข้าวสวย', '42']]);
  });
  it('detects semicolon and tab delimiters', () => {
    expect(parseCSV('a;b\n1;2').rows).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCSV('a\tb\n1\t2').rows).toEqual([['a', 'b'], ['1', '2']]);
  });
  it('reports an unclosed quote', () => {
    expect(parseCSV('a,b\n"oops,1').error).toMatch(/never closed/);
  });
});

describe('validateFoodRow', () => {
  const ok = { name: ' Rice ', servingSize: '150', servingUnit: 'g', carbs: '42', protein: '4', fat: '0.4' };
  it('accepts a good row, trims, fills defaults and estimates kcal', () => {
    const v = validateFoodRow(ok);
    expect(v.errors).toEqual([]);
    expect(v.food).toMatchObject({ name: 'Rice', category: 'Other', servingSize: 150, carbs: 42, kcal: 188, sodiumMg: '', fluidMl: '' });
    expect(v.warnings.join()).toMatch(/kcal/);
  });
  it('flags missing name, non-numeric, negative and absurd values', () => {
    expect(validateFoodRow({ ...ok, name: '' }).errors).toContain('Name is missing');
    expect(validateFoodRow({ ...ok, carbs: 'abc' }).errors[0]).toMatch(/not a number/);
    expect(validateFoodRow({ ...ok, protein: '-3' }).errors).toContain('protein is negative');
    expect(validateFoodRow({ ...ok, carbs: '9999' }).errors[0]).toMatch(/unrealistically/);
    expect(validateFoodRow({ ...ok, servingSize: '0' }).errors[0]).toMatch(/greater than 0/);
    expect(validateFoodRow({ ...ok, carbs: '' }).errors).toContain('carbs is missing');
    expect(validateFoodRow({ ...ok, servingSize: '10', carbs: '42' }).errors[0]).toMatch(/more than the serving/);
  });
  it('maps unknown categories to Other with a warning, matching known ones ignoring case', () => {
    expect(validateFoodRow({ ...ok, category: 'grains', kcal: '1' }).food.category).toBe('Grains');
    const v = validateFoodRow({ ...ok, category: 'Soup', kcal: '1' });
    expect(v.food.category).toBe('Other');
    expect(v.warnings[0]).toMatch(/Soup/);
  });
});

describe('planFoodImport', () => {
  const existing = [{ name: 'Banana (medium)' }];
  it('counts rows to add, skip and reject; skips duplicates against the library and within the file', () => {
    const csv = [H,
      'Rice,Grains,150,g,42,4,0.4,195,2,',
      'banana (MEDIUM),Fruit,118,g,27,1.3,0.4,105,1,',
      ',Fruit,100,g,10,1,1,60,,',
      'Rice ,Grains,150,g,42,4,0.4,195,2,',
      'Bad,Fruit,100,g,x,1,1,60,,',
      '"ข้าวเหนียว, นึ่ง",Grains,100,g,35,3,0.3,150,1,'].join('\n');
    const p = planFoodImport('\uFEFF' + csv, existing);
    expect(p.counts).toEqual({ add: 2, skip: 2, error: 2 });
    expect(p.rows.map((r) => r.status)).toEqual(['add', 'skip', 'error', 'skip', 'error', 'add']);
    expect(p.rows[5].food.name).toBe('ข้าวเหนียว, นึ่ง');
    expect(p.rows[2].line).toBe(4);
  });
  it('reports fatal problems: empty file, missing required column, header only', () => {
    expect(planFoodImport('', []).fatal).toMatch(/empty/);
    expect(planFoodImport('name,carbs\nA,1', []).fatal).toMatch(/servingSize/);
    expect(planFoodImport(H, []).fatal).toMatch(/no food rows/);
  });
  it('accepts header aliases and ignores unknown columns', () => {
    const p = planFoodImport('Food,Serving,Unit,Carbohydrate,Calories,Brand\nOat,40,g,27,150,X', []);
    expect(p.counts.add).toBe(1);
    expect(p.ignoredColumns).toEqual(['Brand']);
  });
  it('round-trips the downloadable template', () => {
    const t = foodTemplateCSV();
    expect(t.startsWith('\uFEFF')).toBe(true);
    expect(parseCSV(t).rows[0]).toEqual(FOOD_COLUMNS);
    const p = planFoodImport(t, []);
    expect(p.counts).toEqual({ add: 2, skip: 0, error: 0 });
  });
});

describe('ops.addFoods and the starter list', () => {
  it('has 80-150 estimate-flagged, valid, uniquely named foods', () => {
    expect(STARTER_FOODS.length).toBeGreaterThanOrEqual(80);
    expect(STARTER_FOODS.length).toBeLessThanOrEqual(150);
    expect(new Set(STARTER_FOODS.map((f) => f.name.toLowerCase())).size).toBe(STARTER_FOODS.length);
    for (const f of STARTER_FOODS) {
      expect(f.isEstimate).toBe(true);
      const v = validateFoodRow({ ...f });
      expect(v.errors, f.name).toEqual([]);
    }
  });
  it('adds to an empty library, skips existing names and never overwrites user foods', () => {
    const empty = normalizeData(emptyData());
    const r1 = ops.addFoods(empty, starterFoodRecords());
    expect(r1.added).toBe(STARTER_FOODS.length);
    expect(new Set(r1.data.foods.map((f) => f.id)).size).toBe(STARTER_FOODS.length);

    const mine = { ...r1.data.foods[0], carbs: 99, isEstimate: false };
    const d = { ...r1.data, foods: [mine, ...r1.data.foods.slice(1)] };
    const r2 = ops.addFoods(d, starterFoodRecords());
    expect(r2.added).toBe(0);
    expect(r2.data).toBe(d);
    expect(r2.data.foods[0]).toBe(mine);
  });
  it('works on top of the existing sample foods without duplicating them', () => {
    const d = normalizeData(seedData('2026-10-13'));
    const r = ops.addFoods(d, starterFoodRecords());
    expect(r.skipped).toBeGreaterThan(0);
    expect(r.data.foods.length).toBe(d.foods.length + r.added);
  });
});
