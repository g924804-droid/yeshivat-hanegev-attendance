import { useEffect, useMemo, useState } from 'react';
import { Printer, Save, X, RotateCcw } from 'lucide-react';
import { api } from '../lib/api';

type DebtStudent = {
  id: string;
  name: string;
  idNumber: string;
  address: string;
  city: string;
  status: string;
  gradYear: string;
  balance: number;
  academic: { subject: string; schoolYear: string; description: string }[];
  needsCompletion: boolean;
};

type DebtData = {
  students: DebtStudent[];
  template: string;
  defaultTemplate: string;
  hebrewDate: string;
  logo: string;
  stamp: string;
  footer: string;
};

const DOW = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const money = (n: number) => n.toLocaleString('he-IL', { maximumFractionDigits: 2 });
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const hasMoney = (s: DebtStudent) => s.balance > 0;
const hasStudy = (s: DebtStudent) => s.academic.length > 0 || s.needsCompletion;

/** פירוט החובות של תלמידה — שורה לכל חוב */
function debtLines(s: DebtStudent, kinds: { money: boolean; study: boolean }): string[] {
  const out: string[] = [];
  if (kinds.money && hasMoney(s)) out.push(`• חוב כספי בסך ${money(s.balance)} ₪`);
  if (kinds.study) {
    for (const d of s.academic) {
      out.push(`• השלמה לימודית: ${d.subject}${d.schoolYear ? ` (${d.schoolYear})` : ''}${d.description ? ` — ${d.description}` : ''}`);
    }
    if (s.needsCompletion) out.push('• השלמות לימודיות');
  }
  return out;
}

/**
 * מכתבי חובות מרוכזים — כל הבנות (פעילות ובוגרות) שנשאר להן חוב כספי או לימודי, ישר מהנתונים בתיקי התלמידות.
 * בוחרים למי, עורכים את הנוסח (נשמר לפעם הבאה) ומדפיסים את כל המכתבים יחד — כל מכתב בעמוד משלו.
 */
export function DebtLettersModal({ onClose }: { onClose: () => void }) {
  const [data, setData] = useState<DebtData | null>(null);
  const [error, setError] = useState('');
  const [template, setTemplate] = useState('');
  const [savedTemplate, setSavedTemplate] = useState('');
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const [gradYear, setGradYear] = useState(''); // מחזור (שנת סיום); '-' = בלי מחזור
  const [kind, setKind] = useState<'' | 'money' | 'study'>('');
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());

  useEffect(() => {
    api
      .get<DebtData>('/studentFiles/debtLetters')
      .then((d) => {
        setData(d);
        setTemplate(d.template);
        setSavedTemplate(d.template);
      })
      .catch((e) => setError(e.message));
  }, []);

  const kinds = { money: kind !== 'study', study: kind !== 'money' };
  const shown = useMemo(
    () =>
      (data?.students || [])
        .filter((s) => !status || s.status === status)
        .filter((s) => !gradYear || (gradYear === '-' ? !s.gradYear : s.gradYear === gradYear))
        .filter((s) => (kind === 'money' ? hasMoney(s) : kind === 'study' ? hasStudy(s) : true)),
    [data, status, gradYear, kind]
  );
  const gradYears = useMemo(() => [...new Set((data?.students || []).map((s) => s.gradYear).filter(Boolean))].sort(), [data]);
  const chosen = shown.filter((s) => !unchecked.has(s.id));
  const toggle = (id: string) =>
    setUnchecked((u) => {
      const n = new Set(u);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const setAll = (on: boolean) => setUnchecked(on ? new Set() : new Set(shown.map((s) => s.id)));

  async function saveTemplate() {
    setSaving(true);
    try {
      await api.put('/studentFiles/debtLetterTemplate', { text: template });
      setSavedTemplate(template);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  function print() {
    if (!data || !chosen.length) return;
    const now = new Date();
    const dayLine = `יום ${DOW[now.getDay()]} ${data.hebrewDate}`;
    const letters = chosen
      .map((s) => {
        const text = template
          .replace(/\{שם\}/g, s.name)
          .replace(/\{ת"ז\}/g, s.idNumber || '')
          .replace(/\{פירוט החובות\}/g, debtLines(s, kinds).join('\n'));
        return `<section class="letter">
          <div class="bsd">בס"ד</div>
          <div class="top">
            ${data.logo ? `<div class="logo"><img src="${data.logo}" /></div>` : ''}
            <div class="dates">${esc(dayLine)}<br>${now.toLocaleDateString('en-GB')}</div>
          </div>
          <div class="body">${esc(text)}</div>
          <div class="sign">בברכה,<br>סמינר הרב מאיר נתיבות<br>שע"י עמותת ישיבת הנגב${data.stamp ? `<img src="${data.stamp}" />` : ''}</div>
        </section>`;
      })
      .join('');
    const html = `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><title>מכתבי חובות</title>
      <style>
        @page { size: A4; margin: 14mm 20mm 18mm; }
        body { font-family: Calibri, Carlito, Arial, sans-serif; color: #000; margin: 0; }
        .letter { page-break-after: always; break-after: page; }
        .letter:last-child { page-break-after: auto; break-after: auto; }
        .bsd { text-align: right; font-size: 14px; }
        .top { display: flex; flex-direction: column; align-items: flex-end; margin-top: 2mm; }
        .logo img { display: block; width: 46mm; }
        .dates { text-align: left; font-size: 16px; line-height: 1.5; margin-top: 3mm; }
        .body { font-size: 17px; line-height: 1.7; white-space: pre-wrap; margin-top: 10mm; }
        .sign { width: 90mm; margin: 16mm auto 0 0; text-align: center; font-size: 17px; line-height: 1.6; }
        .sign img { display: block; width: 42mm; margin: 4mm auto 0; }
        .footer { position: fixed; bottom: 0; left: 0; right: 0; text-align: center; font-size: 12px; border-top: 1px solid #000; padding-top: 2mm; }
      </style></head><body>
      ${data.footer ? `<div class="footer">${esc(data.footer)}</div>` : ''}
      ${letters}
      </body></html>`;
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;width:0;height:0;border:0;left:0;bottom:0;';
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument!;
    doc.open();
    doc.write(html);
    doc.close();
    const go = () => {
      iframe.contentWindow!.focus();
      iframe.contentWindow!.print();
      setTimeout(() => iframe.remove(), 60_000);
    };
    const imgs = Array.from(doc.images);
    Promise.all(imgs.map((img) => (img.complete ? Promise.resolve() : new Promise((ok) => (img.onload = img.onerror = ok))))).then(go);
  }

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-start justify-center overflow-y-auto p-4 print:hidden" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-4xl p-5 my-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-lg font-bold text-navy">מכתבי חובות — כספיים ולימודיים</h2>
          <button onClick={onClose} className="p-1 rounded hover:bg-slate-100" title="סגירה">
            <X size={20} />
          </button>
        </div>

        {error && <p className="text-red-700 text-sm mb-2">{error}</p>}
        {!data && !error && <p className="text-slate-500 animate-pulse">אוסף את כל החובות מתיקי התלמידות...</p>}

        {data && (
          <>
            <div className="flex flex-wrap gap-2 items-center mb-3">
              <select className="input w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">כולן</option>
                <option value="פעילה">תלמידות פעילות</option>
                <option value="בוגרת">בוגרות</option>
                <option value="הפסיקה ללמוד">הפסיקו ללמוד</option>
              </select>
              <select className="input w-auto" value={gradYear} onChange={(e) => setGradYear(e.target.value)} title="מחזור — שנת הסיום">
                <option value="">כל המחזורים</option>
                {gradYears.map((y) => (
                  <option key={y} value={y}>
                    מחזור {y}
                  </option>
                ))}
                {(data.students || []).some((s) => !s.gradYear) && <option value="-">בלי מחזור</option>}
              </select>
              <select className="input w-auto" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
                <option value="">חוב כספי או לימודי</option>
                <option value="money">רק חוב כספי</option>
                <option value="study">רק חוב לימודי</option>
              </select>
              <span className="text-sm text-slate-500">
                {shown.length} בנות עם חוב · נבחרו {chosen.length}
              </span>
              <button className="text-sm text-blue-700 hover:underline" onClick={() => setAll(true)}>
                סימון הכול
              </button>
              <button className="text-sm text-blue-700 hover:underline" onClick={() => setAll(false)}>
                ביטול הכול
              </button>
            </div>

            <div className="border rounded-xl max-h-[40vh] overflow-y-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-slate-50">
                  <tr className="text-right text-slate-500 border-b">
                    <th className="py-2 px-2 w-8"></th>
                    <th className="py-2 px-2">שם</th>
                    <th className="py-2 px-2">סטטוס</th>
                    <th className="py-2 px-2">חוב כספי</th>
                    <th className="py-2 px-2">חוב לימודי</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((s) => (
                    <tr key={s.id} className="border-b align-top">
                      <td className="py-2 px-2">
                        <input type="checkbox" className="w-4 h-4" checked={!unchecked.has(s.id)} onChange={() => toggle(s.id)} />
                      </td>
                      <td className="py-2 px-2">
                        <a href={`/student-files/${s.id}`} target="_blank" rel="noreferrer" className="font-semibold text-navy hover:underline">
                          {s.name}
                        </a>
                        {s.idNumber && <div className="text-xs text-slate-400">{s.idNumber}</div>}
                      </td>
                      <td className="py-2 px-2 text-slate-600">
                        {s.status}
                        {s.gradYear ? ` · מחזור ${s.gradYear}` : ''}
                      </td>
                      <td className="py-2 px-2">{hasMoney(s) ? <b className="text-red-700">{money(s.balance)} ₪</b> : '—'}</td>
                      <td className="py-2 px-2 text-slate-700">
                        {s.academic.map((d, i) => (
                          <div key={i}>
                            {d.subject}
                            {d.schoolYear ? ` (${d.schoolYear})` : ''}
                          </div>
                        ))}
                        {s.needsCompletion && <div>מסומנת "צריך השלמה"</div>}
                        {!hasStudy(s) && '—'}
                      </td>
                    </tr>
                  ))}
                  {!shown.length && (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-slate-400">
                        אין בנות עם חוב בסינון הזה
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="mt-4">
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <label className="label mb-0">נוסח המכתב</label>
                <span className="text-xs text-slate-400">
                  {'{שם}'}, {'{ת"ז}'} ו-{'{פירוט החובות}'} מתמלאים אוטומטית לכל תלמידה
                </span>
                <button className="text-xs text-blue-700 hover:underline mr-auto" onClick={() => setTemplate(data.defaultTemplate)}>
                  <RotateCcw size={12} className="inline" /> חזרה לנוסח המקורי
                </button>
              </div>
              <textarea className="input min-h-[260px] leading-relaxed" value={template} onChange={(e) => setTemplate(e.target.value)} />
              {template !== savedTemplate && (
                <button className="btn-outline text-sm py-1.5 mt-2" disabled={saving} onClick={saveTemplate}>
                  <Save size={16} /> {saving ? 'שומר...' : 'שמירת הנוסח לפעם הבאה'}
                </button>
              )}
            </div>

            <div className="flex justify-end gap-2 mt-5 pt-4 border-t">
              <button className="btn-outline" onClick={onClose}>
                סגירה
              </button>
              <button className="btn-primary" disabled={!chosen.length} onClick={print}>
                <Printer size={18} /> הדפסת {chosen.length} מכתבים
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
