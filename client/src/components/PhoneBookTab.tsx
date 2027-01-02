import { useEffect, useMemo, useState } from 'react';
import { Printer, Search } from 'lucide-react';
import { api } from '../lib/api';
import { familyName, givenName } from '../lib/utils';
import { SortableTh, sortRows, useTableSort } from './SortableTh';

type Row = {
  id: string;
  name: string;
  firstName: string | null;
  lastName: string | null;
  idNumber: string | null;
  address: string | null;
  city: string | null;
  phone: string | null;
  workArea: string | null;
  employeeStatus: string;
};

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** ספר טלפונים — מורות סמינר מאיר (מנהלת בלבד) */
export function PhoneBookTab() {
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [onlyMissing, setOnlyMissing] = useState(false);
  const { sort, click } = useTableSort('psort');

  useEffect(() => {
    api
      .get<{ employees: Row[] }>('/employees/phoneBook')
      .then((r) => setRows(r.employees))
      .catch((e) => setError(e.message));
  }, []);

  const first = (r: Row) => r.firstName || givenName(r.name, r.lastName);
  const last = (r: Row) => r.lastName || familyName(r.name, r.lastName);
  const missing = (r: Row) => !r.address || !r.city || !r.phone || !r.idNumber;
  const shown = useMemo(() => {
    const q = search.trim();
    const list = rows.filter(
      (r) => (!onlyMissing || missing(r)) && (!q || [r.name, r.firstName, r.lastName, r.city, r.phone, r.workArea].some((v) => (v || '').includes(q)))
    );
    return sortRows(list, sort, (r, k) => (k === 'city' ? r.city : k === 'workArea' ? r.workArea : null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, search, onlyMissing, sort.key, sort.dir]);
  const missingCount = rows.filter(missing).length;

  function print() {
    const body = shown
      .map(
        (r) =>
          `<tr><td>${esc(last(r))}</td><td>${esc(first(r))}</td><td>${esc(r.idNumber || '')}</td><td>${esc(r.address || '')}</td><td>${esc(r.city || '')}</td><td dir="ltr">${esc(r.phone || '')}</td><td>${esc(r.workArea || '')}</td></tr>`
      )
      .join('');
    const w = window.open('', '_blank');
    if (!w) return;
    w.document.write(`<!doctype html><html dir="rtl" lang="he"><head><meta charset="utf-8"><title>ספר טלפונים — סמינר הרב מאיר</title>
<style>body{font-family:Calibri,Arial,sans-serif;margin:12mm}h1{font-size:18px;margin:0 0 8px}table{width:100%;border-collapse:collapse;font-size:12px}
th,td{border:1px solid #999;padding:4px 6px;text-align:right}th{background:#eee}@page{size:A4 landscape}</style></head>
<body><h1>ספר טלפונים — מורות סמינר הרב מאיר (${shown.length})</h1><table><thead><tr><th>שם משפחה</th><th>שם פרטי</th><th>ת.ז.</th><th>כתובת</th><th>עיר</th><th>פלאפון</th><th>תחום עיסוק</th></tr></thead><tbody>${body}</tbody></table>
<script>window.onload=()=>window.print()</script></body></html>`);
    w.document.close();
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <div className="relative flex-1 min-w-[200px] max-w-xs">
          <Search size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input className="input pr-9 py-2" placeholder="חיפוש שם, עיר, טלפון..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} />
          רק מי שעוד לא מילאה ({missingCount})
        </label>
        <button className="btn-outline py-2 mr-auto" onClick={print} disabled={!shown.length}>
          <Printer size={16} /> הדפסה
        </button>
      </div>
      <p className="text-sm text-slate-500 mb-3">
        {rows.length} מורות פעילות בסמינר מאיר. כל מורה שנכנסת למערכת ועוד לא מילאה — מתבקשת למלא את הפרטים.
      </p>
      {error && <p className="text-sm text-red-700 mb-3">{error}</p>}
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm text-right">
          <thead>
            <tr className="text-slate-500 border-b bg-slate-50">
              <SortableTh className="py-2.5 pr-4" label="שם" k="name" sort={sort} onClick={click} />
              <th>ת.ז.</th>
              <th>כתובת</th>
              <SortableTh label="עיר" k="city" sort={sort} onClick={click} />
              <th>פלאפון</th>
              <SortableTh label="תחום עיסוק" k="workArea" sort={sort} onClick={click} />
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.id} className={`border-b last:border-0 ${missing(r) ? 'bg-amber-50' : ''}`}>
                <td className="py-2 pr-4">
                  <span className="font-bold text-navy">{last(r)}</span> <span className="text-slate-600">{first(r)}</span>
                  {r.employeeStatus !== 'פעיל' && <span className="badge bg-amber-100 text-amber-800 text-[10px] mr-1">{r.employeeStatus}</span>}
                </td>
                <td>{r.idNumber || <span className="text-slate-400">—</span>}</td>
                <td>{r.address || <span className="text-amber-700">לא מולא</span>}</td>
                <td>{r.city || <span className="text-slate-400">—</span>}</td>
                <td dir="ltr" className="text-right">
                  {r.phone ? <a className="text-navy hover:underline" href={`tel:${r.phone}`}>{r.phone}</a> : <span className="text-slate-400">—</span>}
                </td>
                <td>{r.workArea || <span className="text-slate-400">—</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!shown.length && <p className="text-center text-slate-400 py-6">אין מורות להצגה</p>}
      </div>
    </div>
  );
}
