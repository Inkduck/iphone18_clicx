import React, { useRef, useState } from 'react';
import { Badge, download } from './ui.jsx';
import { FOOD_COLUMNS, foodTemplateCSV, planFoodImport } from '../lib/foodImport.js';

/** Decode a file as UTF-8 (BOM or not); fall back to Thai Windows-874 for old Excel files. */
async function readText(file) {
  const buf = await file.arrayBuffer();
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), note: '' };
  } catch {
    try {
      return { text: new TextDecoder('windows-874').decode(buf), note: 'This file is not UTF-8, so it was read as Thai Windows-874. Check that the names look right, or save it as "CSV UTF-8".' };
    } catch {
      return { text: '', note: '', error: 'Could not read the file text. Save it as "CSV UTF-8" and try again.' };
    }
  }
}

export default function FoodImport({ foods, onImport, onClose }) {
  const input = useRef(null);
  const [fileName, setFileName] = useState('');
  const [plan, setPlan] = useState(null);
  const [note, setNote] = useState('');
  const [asEstimate, setAsEstimate] = useState(false);

  const onFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFileName(file.name);
    if (file.size > 2 * 1024 * 1024) { setPlan({ fatal: 'The file is larger than 2 MB. Split it into smaller files.', rows: [], counts: { add: 0, skip: 0, error: 0 } }); return; }
    const r = await readText(file);
    if (r.error) { setPlan({ fatal: r.error, rows: [], counts: { add: 0, skip: 0, error: 0 } }); return; }
    setNote(r.note);
    setPlan(planFoodImport(r.text, foods));
  };

  const toAdd = plan ? plan.rows.filter((r) => r.status === 'add').map((r) => ({ ...r.food, isEstimate: asEstimate })) : [];

  return (
    <div className="import-panel">
      <p className="small muted">
        Use the template (UTF-8, opens in Excel with Thai text). Columns: {FOOD_COLUMNS.join(', ')}. Required: name, servingSize, carbs. Foods already in the database (same name) are skipped, never overwritten.
      </p>
      <div className="row-actions">
        <button type="button" className="btn btn-small" onClick={() => download('food-import-template.csv', foodTemplateCSV(), 'text/csv;charset=utf-8')}>Download template</button>
        <button type="button" className="btn btn-small btn-primary" onClick={() => input.current?.click()}>Choose CSV file…</button>
        <button type="button" className="btn btn-small" onClick={onClose}>Close</button>
        <input ref={input} type="file" accept=".csv,text/csv" hidden onChange={onFile} aria-label="CSV file" />
      </div>
      {fileName && <p className="small muted">File: {fileName}</p>}
      {note && <p className="warn small">{note}</p>}
      {plan?.fatal && <p className="field-error">{plan.fatal}</p>}
      {plan && !plan.fatal && (
        <>
          <p className="small import-counts" role="status">
            <Badge tone="accent">{plan.counts.add} to add</Badge> <Badge>{plan.counts.skip} to skip</Badge> <Badge tone={plan.counts.error ? 'danger' : 'muted'}>{plan.counts.error} with errors</Badge>
            {plan.ignoredColumns.length > 0 && <span className="muted"> · ignored columns: {plan.ignoredColumns.join(', ')}</span>}
          </p>
          <div className="table-wrap import-table">
            <table className="table">
              <thead><tr><th>Line</th><th>Result</th><th>Name</th><th>Serving</th><th className="num">Carbs</th><th className="num">Protein</th><th className="num">Fat</th><th className="num">kcal</th><th>Notes</th></tr></thead>
              <tbody>
                {plan.rows.map((r) => (
                  <tr key={r.line} className={`import-${r.status}`}>
                    <td>{r.line}</td>
                    <td>{r.status === 'add' ? 'Add' : r.status === 'skip' ? 'Skip' : 'Error'}</td>
                    <td className="wrap">{r.food?.name ?? (r.name || '—')}</td>
                    <td>{r.food ? `${r.food.servingSize} ${r.food.servingUnit}` : ''}</td>
                    <td className="num">{r.food?.carbs}</td><td className="num">{r.food?.protein}</td><td className="num">{r.food?.fat}</td><td className="num">{r.food?.kcal}</td>
                    <td className="wrap small">{[...r.errors, ...(r.reason ? [r.reason] : []), ...r.warnings].join('; ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <label className="inline small"><input type="checkbox" checked={asEstimate} onChange={(e) => setAsEstimate(e.target.checked)} /> Mark imported values as estimates</label>
          {plan.counts.error > 0 && <p className="small muted">Rows with errors are not imported. Fix them in the file and choose it again, or import the valid rows now.</p>}
          <div className="form-actions">
            <button type="button" className="btn btn-primary" disabled={toAdd.length === 0} onClick={() => onImport(toAdd, plan.counts)}>
              {toAdd.length === 0 ? 'Nothing to import' : `Import ${toAdd.length} food${toAdd.length === 1 ? '' : 's'}`}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
