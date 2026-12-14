import { useEffect, useMemo, useState } from 'react';
import { Printer, RotateCcw, Search } from 'lucide-react';
import { Layout } from '../components/Layout';
import { api } from '../lib/api';
import { useAuth } from '../lib/permissions';

type Employee = {
  id: string;
  name: string;
  idNumber: string | null;
  role: string;
  department: string | null;
  workArea: string | null;
  employmentStart: string | null;
};
type LogRow = { id: string; employeeId: string; employeeName: string; kind: string; title: string; text: string; issuedBy: string; createdAt: string };

const KINDS = ['אישור העסקה', 'אישור ותק', 'אישור כללי'] as const;
type Kind = (typeof KINDS)[number];

const DEFAULT_PLACE = 'אהל חיה';
const DEFAULT_CODE = '770503';

/** מספר בגימטריה (לשנה עברית: 787 → תשפ"ז) */
function gematria(n: number): string {
  const ones = ['', 'א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט'];
  const tens = ['', 'י', 'כ', 'ל', 'מ', 'נ', 'ס', 'ע', 'פ', 'צ'];
  let out = '';
  let rest = n % 1000;
  while (rest >= 400) {
    out += 'ת';
    rest -= 400;
  }
  if (rest >= 100) {
    out += ['', 'ק', 'ר', 'ש'][Math.floor(rest / 100)];
    rest %= 100;
  }
  if (rest === 15) out += 'טו';
  else if (rest === 16) out += 'טז';
  else out += tens[Math.floor(rest / 10)] + ones[rest % 10];
  return out.length > 1 ? `${out.slice(0, -1)}"${out.slice(-1)}` : `${out}'`;
}

/** שנת הלימודים הנוכחית (מתחלפת בספטמבר) */
function currentSchoolYear(): string {
  const d = new Date();
  const year = d.getFullYear() + (d.getMonth() >= 8 ? 3761 : 3760);
  return gematria(year);
}

const heDate = (iso: string) => (iso ? iso.split('-').reverse().join('/') : '');

/** ותק מתאריך עד היום: "3 שנים ו-4 חודשים" */
function seniority(start: string): string {
  if (!start) return '';
  const s = new Date(start);
  const now = new Date();
  let months = (now.getFullYear() - s.getFullYear()) * 12 + (now.getMonth() - s.getMonth());
  if (now.getDate() < s.getDate()) months--;
  if (months < 0) return '';
  const y = Math.floor(months / 12);
  const m = months % 12;
  const yText = y === 0 ? '' : y === 1 ? 'שנה אחת' : y === 2 ? 'שנתיים' : `${y} שנים`;
  const mText = m === 0 ? '' : m === 1 ? 'חודש אחד' : m === 2 ? 'חודשיים' : `${m} חודשים`;
  return [yText, mText].filter(Boolean).join(' ו') || 'פחות מחודש';
}

const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function CertificatesPage() {
  const { user } = useAuth();
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [log, setLog] = useState<LogRow[]>([]);
  const [assets, setAssets] = useState<{ header: string[]; signature: string } | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [empId, setEmpId] = useState('');

  const [kind, setKind] = useState<Kind>('אישור העסקה');
  const [female, setFemale] = useState(true);
  const [name, setName] = useState('');
  const [idNumber, setIdNumber] = useState('');
  const [place, setPlace] = useState(DEFAULT_PLACE);
  const [code, setCode] = useState(DEFAULT_CODE);
  const [schoolYear, setSchoolYear] = useState(currentSchoolYear());
  const [jobTitle, setJobTitle] = useState('');
  const [start, setStart] = useState('');
  const [extra, setExtra] = useState('');
  const [withSignature, setWithSignature] = useState(true);
  const [text, setText] = useState('');
  const [edited, setEdited] = useState(false);

  const loadAssets = () =>
    api
      .get<{ header: string[]; signature: string }>('/certificates/assets')
      .then(setAssets)
      .catch((e) => setError(e.message));
  async function uploadAsset(kind: 'header' | 'signature', file?: File) {
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file);
    try {
      await api.postForm(`/certificates/assets/${kind}`, fd);
      await loadAssets();
    } catch (e: any) {
      setError(e.message);
    }
  }
  const loadLog = () =>
    api
      .get<{ log: LogRow[] }>('/certificates/log')
      .then((r) => setLog(r.log))
      .catch(() => {});

  useEffect(() => {
    api
      .get<{ employees: Employee[] }>('/certificates/employees')
      .then((r) => setEmployees(r.employees))
      .catch((e) => setError(e.message));
    loadAssets();
    loadLog();
  }, []);

  const emp = employees.find((e) => e.id === empId);
  const shown = useMemo(
    () => employees.filter((e) => !q.trim() || e.name.includes(q.trim()) || (e.idNumber || '').includes(q.trim())),
    [employees, q]
  );

  function pick(e: Employee) {
    setEmpId(e.id);
    setName(e.name);
    setIdNumber(e.idNumber || '');
    setStart(e.employmentStart || '');
    setJobTitle(e.role === 'מורה' ? 'מורה' : e.workArea || '');
    setEdited(false);
  }

  // הנוסח האוטומטי — מתעדכן כל עוד לא שינו אותו ידנית
  const autoText = useMemo(() => {
    const title = female ? "הגב'" : 'מר';
    const works = female ? 'עובדת' : 'עובד';
    const who = `${title} ${name || '________'} מ.ז. ${idNumber || '________'}`;
    const job = jobTitle.trim() ? ` בתפקיד ${jobTitle.trim()}` : '';
    const codeText = code.trim() ? ` סמל מוסד "${code.trim()}"` : '';
    if (kind === 'אישור ותק') {
      const sen = seniority(start);
      return `הרינו לאשר כי ${who} ${works} ב"${place}"${job} החל מתאריך ${heDate(start) || '________'} ועד היום${
        sen ? `, ותק של ${sen}` : ''
      }.${codeText}`;
    }
    if (kind === 'אישור כללי') return `הרינו לאשר כי ${who} ${works} ב"${place}"${job}.${codeText}\n${extra}`.trim();
    return `הרינו לאשר כי ${who} ${works} ב"${place}"${job} בשנת ${schoolYear}${codeText}`;
  }, [kind, female, name, idNumber, place, code, schoolYear, jobTitle, start, extra]);

  useEffect(() => {
    if (!edited) setText(autoText);
  }, [autoText, edited]);

  function printHtml(title: string, body: string) {
    if (!assets) return;
    const today = new Date().toLocaleDateString('en-GB');
    const header = assets.header.map((src) => `<img src="${src}" />`).join('');
    const html = `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><title>${esc(title)}</title>
      <style>
        @page { size: A4; margin: 8mm 8mm 15mm; }
        body { font-family: Arial, 'David', sans-serif; color: #000; margin: 0; }
        .header img { display: block; width: 100%; }
        .content { padding: 0 22mm; }
        .bsd { text-align: right; margin-top: 18px; font-size: 15px; }
        .date { text-align: left; font-size: 16px; margin-top: 6px; }
        h1 { text-align: center; font-size: 21px; text-decoration: underline; margin: 44px 0 24px; }
        .body { text-align: center; font-size: 18px; line-height: 1.7; white-space: pre-wrap; }
        .sign { width: 230px; margin: 80px auto 0 0; text-align: center; font-weight: bold; font-size: 17px; line-height: 1.5; }
        .sign img { display: block; width: 170px; margin: 6px auto 0; }
      </style></head><body>
      <div class="header">${header}</div>
      <div class="content">
      <div class="bsd">בס"ד</div>
      <div class="date">${today}</div>
      <h1>${esc(title)}</h1>
      <div class="body">${esc(body)}</div>
      <div class="sign">בברכה,<br>ישיבת הנגב${withSignature && assets.signature ? `<img src="${assets.signature}" />` : ''}</div>
      </div>
      </body></html>`;
    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;width:0;height:0;border:0;left:0;bottom:0;';
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument!;
    doc.open();
    doc.write(html);
    doc.close();
    setTimeout(() => {
      iframe.contentWindow!.focus();
      iframe.contentWindow!.print();
      setTimeout(() => iframe.remove(), 2000);
    }, 400);
  }

  async function issue() {
    if (!emp) return;
    setError('');
    try {
      // שומרים ת.ז. ותאריך תחילת עבודה אצל העובד לפעם הבאה
      if ((idNumber || '') !== (emp.idNumber || '') || (start || '') !== (emp.employmentStart || '')) {
        await api.put(`/certificates/employees/${emp.id}`, { idNumber, employmentStart: start });
        setEmployees((list) => list.map((e) => (e.id === emp.id ? { ...e, idNumber, employmentStart: start || null } : e)));
      }
      const title = kind === 'אישור כללי' ? 'אישור' : kind;
      await api.post('/certificates/log', { employeeId: emp.id, kind, title, text });
      printHtml(title, text);
      loadLog();
    } catch (e: any) {
      setError(e.message);
    }
  }

  if (user && user.role !== 'מנהל') {
    return (
      <Layout title="אישורים לעובדים">
        <div className="card">אין הרשאה למסך הזה</div>
      </Layout>
    );
  }

  return (
    <Layout title="אישורים לעובדים">
      {error && <div className="card bg-red-50 text-red-700 mb-4">{error}</div>}
      <div className="grid lg:grid-cols-[280px_1fr] gap-4">
        <div className="card space-y-2">
          <div className="font-bold text-navy">בחירת עובד/ת</div>
          <div className="relative">
            <Search size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input className="input pr-9 py-1.5" placeholder="חיפוש לפי שם או ת.ז." value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="max-h-[60vh] overflow-y-auto space-y-1">
            {shown.map((e) => (
              <button
                key={e.id}
                className={`w-full text-right rounded-lg px-3 py-1.5 text-sm border ${
                  e.id === empId ? 'bg-navy text-white border-navy' : 'hover:bg-slate-50'
                }`}
                onClick={() => pick(e)}
              >
                <div className="font-medium">{e.name}</div>
                <div className={`text-xs ${e.id === empId ? 'text-slate-200' : 'text-slate-500'}`}>
                  {[e.role, e.department].filter(Boolean).join(' · ')}
                  {!e.idNumber && <span className={e.id === empId ? 'text-amber-200' : 'text-amber-700'}> · חסרה ת.ז.</span>}
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="card space-y-4">
          {!emp ? (
            <p className="text-slate-500">בוחרים עובד/ת מהרשימה, ואז את סוג האישור.</p>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                {KINDS.map((k) => (
                  <button
                    key={k}
                    className={`rounded-full px-4 py-1.5 text-sm border ${kind === k ? 'bg-navy text-white border-navy' : 'hover:bg-slate-50'}`}
                    onClick={() => {
                      setKind(k);
                      setEdited(false);
                    }}
                  >
                    {k}
                  </button>
                ))}
              </div>

              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3 text-sm">
                <label>
                  פנייה
                  <select className="input mt-1" value={female ? 'f' : 'm'} onChange={(e) => setFemale(e.target.value === 'f')}>
                    <option value="f">הגב' (עובדת)</option>
                    <option value="m">מר (עובד)</option>
                  </select>
                </label>
                <label>
                  שם (כפי שיופיע באישור)
                  <input className="input mt-1" value={name} onChange={(e) => setName(e.target.value)} />
                </label>
                <label>
                  מ.ז.
                  <input className="input mt-1" value={idNumber} onChange={(e) => setIdNumber(e.target.value)} />
                </label>
                <label>
                  מקום העבודה
                  <input className="input mt-1" value={place} onChange={(e) => setPlace(e.target.value)} />
                </label>
                <label>
                  תפקיד (לא חובה)
                  <input className="input mt-1" value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} />
                </label>
                <label>
                  סמל מוסד
                  <input className="input mt-1" value={code} onChange={(e) => setCode(e.target.value)} />
                </label>
                {kind === 'אישור העסקה' && (
                  <label>
                    שנת לימודים
                    <input className="input mt-1" value={schoolYear} onChange={(e) => setSchoolYear(e.target.value)} />
                  </label>
                )}
                {kind === 'אישור ותק' && (
                  <label>
                    תאריך תחילת עבודה
                    <input type="date" className="input mt-1" value={start} onChange={(e) => setStart(e.target.value)} />
                    {start && <span className="text-xs text-slate-500">ותק: {seniority(start)}</span>}
                  </label>
                )}
              </div>
              {kind === 'אישור כללי' && (
                <label className="block text-sm">
                  מה לאשר (יתווסף לנוסח)
                  <textarea className="input mt-1" rows={2} value={extra} onChange={(e) => setExtra(e.target.value)} />
                </label>
              )}

              <label className="block text-sm">
                <span className="font-semibold text-navy">נוסח האישור</span>
                <span className="text-xs text-slate-500"> — אפשר לשנות כאן כל מילה לפני ההדפסה</span>
                <textarea
                  className="input mt-1 text-base leading-relaxed"
                  rows={4}
                  value={text}
                  onChange={(e) => {
                    setText(e.target.value);
                    setEdited(true);
                  }}
                />
              </label>
              {edited && (
                <button className="text-xs text-sky-700 hover:underline flex items-center gap-1" onClick={() => setEdited(false)}>
                  <RotateCcw size={12} /> חזרה לנוסח האוטומטי
                </button>
              )}

              <div className="flex flex-wrap items-center gap-4">
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={withSignature} onChange={(e) => setWithSignature(e.target.checked)} />
                  עם חתימה וחותמת
                </label>
                <button className="btn-primary flex items-center gap-2 mr-auto" disabled={!assets || !text.trim()} onClick={issue}>
                  <Printer size={18} /> הפקת האישור (הדפסה / שמירה כ-PDF)
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      <MissingIds employees={employees} />

      <div className="card mt-4 space-y-2">
        <div className="font-bold text-navy">נייר רשמי וחתימה</div>
        <div className="flex flex-wrap items-start gap-6 text-sm">
          <div className="space-y-1">
            <div>כותרת (הלוגו והפרטים בראש הדף)</div>
            <div className="border rounded bg-white w-80 min-h-[40px]">
              {assets?.header.length ? assets.header.map((src, i) => <img key={i} src={src} className="block w-full" />) : <span className="text-red-600 p-2 block">חסר</span>}
            </div>
            <label className="text-xs text-sky-700 hover:underline cursor-pointer">
              החלפה...
              <input type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => uploadAsset('header', e.target.files?.[0])} />
            </label>
          </div>
          <div className="space-y-1">
            <div>חתימה וחותמת</div>
            <div className="border rounded bg-white w-48 min-h-[40px]">
              {assets?.signature ? <img src={assets.signature} className="block w-full" /> : <span className="text-red-600 p-2 block">חסרה</span>}
            </div>
            <label className="text-xs text-sky-700 hover:underline cursor-pointer">
              החלפה...
              <input type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => uploadAsset('signature', e.target.files?.[0])} />
            </label>
          </div>
        </div>
      </div>

      <div className="card mt-4">
        <div className="font-bold text-navy mb-2">אישורים שהופקו</div>
        {!log.length ? (
          <p className="text-sm text-slate-500">עדיין לא הופקו אישורים.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-slate-500 border-b text-right">
                <th className="py-1.5">תאריך</th>
                <th>עובד/ת</th>
                <th>סוג</th>
                <th>הופק ע"י</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {log.map((r) => (
                <tr key={r.id} className="border-b">
                  <td className="py-1.5">{new Date(r.createdAt).toLocaleDateString('he-IL')}</td>
                  <td>{r.employeeName}</td>
                  <td>{r.kind}</td>
                  <td>{r.issuedBy}</td>
                  <td className="text-left">
                    <button className="p-1.5 rounded-lg hover:bg-slate-200 text-navy" title="הדפסה שוב" onClick={() => printHtml(r.title || r.kind, r.text)}>
                      <Printer size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Layout>
  );
}

/** מי עוד לא מילאה ת.ז. (כל עובדת שנכנסת לנוכחות מתבקשת למלא) */
function MissingIds({ employees }: { employees: Employee[] }) {
  const [open, setOpen] = useState(false);
  if (!employees.length) return null;
  const missing = employees.filter((e) => !(e.idNumber || '').trim());
  return (
    <div className="card mt-4 space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-bold text-navy">תעודות זהות</span>
        <span className="text-sm">
          מילאו: <b className="text-green-700">{employees.length - missing.length}</b> · חסר: <b className="text-amber-700">{missing.length}</b> מתוך {employees.length} עובדים פעילים
        </span>
        {missing.length > 0 && (
          <button className="text-sm text-sky-700 hover:underline" onClick={() => setOpen(!open)}>
            {open ? 'הסתרה' : 'מי חסרה?'}
          </button>
        )}
      </div>
      <p className="text-xs text-slate-500">כל עובד/ת בלי ת.ז. מתבקש/ת למלא אותה בחלון שנפתח במסך הנוכחות, ואי אפשר להמשיך בלי זה.</p>
      {open && (
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-1 text-sm">
          {missing.map((e) => (
            <div key={e.id} className="rounded border px-2 py-1">
              {e.name} <span className="text-xs text-slate-500">{e.department || ''}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
