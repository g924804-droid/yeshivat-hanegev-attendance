import { useEffect, useMemo, useState } from 'react';
import { Eye, FilePlus2 } from 'lucide-react';
import { api, FILTER_BLOCKED_MESSAGE } from '../lib/api';
import { compareByFamilyName } from '../lib/utils';

type Employee = {
  id: string;
  name: string;
  lastName: string | null;
  isActive: boolean;
  idNumber: string | null;
  workArea: string | null;
};

/** ממונות ישירות לפי תחום — מתוך התבנית של הסמינר; אפשר גם להקליד ממונה אחרת. */
const MANAGERS: { area: string; text: string }[] = [
  { area: 'אדריכלות', text: 'אדריכלות- לאה שוב' },
  { area: 'ספורט', text: 'ספורט- מיכל פיננהנדלר' },
  { area: 'סולם', text: 'סול"ם- מיכל אלימלך' },
  { area: 'הנהלת חשבונות', text: 'הנהלת חשבונות ויועוץ מס- עטרה אזולאי' },
];

const EMPTY = {
  employeeName: '',
  idNumber: '',
  address: '',
  startDate: '',
  role: '',
  manager: '',
  hourlyRate: '',
  payType: 'hourly',
  scope: '',
  travel: 'כחוק',
  approver: 'מיכל פיננהנדלר',
  extraNotes: '',
  // עובד כללי
  template: 'teacher',
  endDate: '',
  trialPeriod: '',
  duties: '',
  payBasis: 'משכורת חודשית',
  salary: '',
  workDays: '',
  dailyHours: '',
  restDay: 'שבת',
  pensionBody: '',
  pensionEmployee: '',
  pensionEmployerTagmulim: '',
  pensionEmployerPitzuyim: '',
  pensionStart: '',
};
const PAY_BASIS = ['משכורת חודשית', 'שכר שעה', 'שכר יום', 'שכר שבוע', 'אחר'];

/** יצירת "הודעה בדבר תנאי עבודה" מהתבנית — ממלאים רק את הפרטים המשתנים, והחוזה נשלח לעובדת לחתימה. */
export function TemplateContractModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [employeeId, setEmployeeId] = useState('');
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<{ employees: Employee[] }>('/employees/getEmployees')
      .then((r) => setEmployees(r.employees.filter((e) => e.isActive).sort(compareByFamilyName)));
  }, []);

  const set = (k: keyof typeof EMPTY, v: string) => setForm((f) => ({ ...f, [k]: v }));

  function pickEmployee(id: string) {
    setEmployeeId(id);
    const e = employees.find((x) => x.id === id);
    if (!e) return;
    const manager = MANAGERS.find((m) => e.workArea && m.area === e.workArea.replace(/"/g, ''))?.text;
    setForm((f) => ({
      ...f,
      employeeName: e.name,
      idNumber: e.idNumber || '',
      role: f.role || (e.workArea ? `מורה ל${e.workArea}` : ''),
      duties: f.duties || (f.template === 'general' && e.workArea ? e.workArea : ''),
      manager: f.manager || manager || '',
    }));
  }

  const general = form.template === 'general';
  const missing = useMemo(() => {
    const m: string[] = [];
    if (!employeeId) m.push('עובדת');
    if (form.template === 'general') {
      if (!form.duties.trim()) m.push('תפקידים');
      if (!form.manager.trim()) m.push('ממונה ישיר');
      if (!(Number(form.salary) > 0)) m.push('סכום השכר');
      return m;
    }
    if (!form.role.trim()) m.push('תפקיד');
    if (!form.manager.trim()) m.push('ממונה ישיר');
    if (!(Number(form.hourlyRate) > 0)) m.push(form.payType === 'global' ? 'שכר חודשי' : 'תעריף לשעה');
    return m;
  }, [employeeId, form]);

  async function preview() {
    setError(null);
    setBusy('preview');
    // פותחים חלון מיד (בתוך הלחיצה) כדי שהדפדפן לא יחסום אותו כחלון קופץ
    const win = window.open('', '_blank');
    try {
      const res = await fetch('/api/contracts/templatePreview', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      if (!res.ok) {
        if (res.status === 418) throw new Error(FILTER_BLOCKED_MESSAGE);
        const d = await res.json().catch(() => null);
        throw new Error(d?.error || `שגיאה (${res.status})`);
      }
      const url = URL.createObjectURL(await res.blob());
      if (win) win.location.href = url;
      else window.open(url, '_blank');
    } catch (err: any) {
      win?.close();
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    setError(null);
    setBusy('save');
    try {
      await api.post('/contracts/createFromTemplate', { ...form, employeeId });
      onSaved();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-2xl p-6 w-full max-w-lg space-y-3 max-h-[92vh] overflow-y-auto">
        <h3 className="font-bold text-navy text-lg">חוזה מתבנית — הודעה בדבר תנאי עבודה</h3>
        <div className="flex rounded-lg border overflow-hidden text-sm font-semibold">
          {(['teacher', 'general'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => set('template', t)}
              className={`flex-1 py-2 ${form.template === t ? 'bg-gold text-navy' : 'bg-white text-slate-600'}`}
            >
              {t === 'teacher' ? 'חוזה מורה' : 'חוזה עובד כללי'}
            </button>
          ))}
        </div>
        {!general && (
        <div className="flex rounded-lg border overflow-hidden text-sm">
          {(['hourly', 'global'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => set('payType', t)}
              className={`flex-1 py-1.5 ${form.payType === t ? 'bg-navy text-white' : 'bg-white text-slate-600'}`}
            >
              {t === 'hourly' ? 'שעתי — תעריף לשעה' : 'גלובלי — שכר חודשי'}
            </button>
          ))}
        </div>
        )}

        <div>
          <label className="label">עובדת *</label>
          <select className="input" value={employeeId} onChange={(e) => pickEmployee(e.target.value)}>
            <option value="">בחר/י עובדת</option>
            {employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">מס' זהות</label>
            <input className="input" value={form.idNumber} onChange={(e) => set('idNumber', e.target.value)} />
          </div>
          <div>
            <label className="label">תאריך תחילת עבודה</label>
            <input type="date" className="input" value={form.startDate} onChange={(e) => set('startDate', e.target.value)} />
          </div>
        </div>
        <div>
          <label className="label">כתובת</label>
          <input className="input" value={form.address} onChange={(e) => set('address', e.target.value)} />
        </div>

        {general ? (
          <GeneralFields form={form} set={set} />
        ) : (
        <>
        <div>
          <label className="label">תפקיד (מה היא עושה) *</label>
          <input className="input" value={form.role} onChange={(e) => set('role', e.target.value)} placeholder="למשל: מורה לאדריכלות" />
        </div>
        <div>
          <label className="label">ממונה ישיר (מי אחראית) *</label>
          <input
            className="input"
            list="contract-managers"
            value={form.manager}
            onChange={(e) => set('manager', e.target.value)}
            placeholder="בחירה מהרשימה או הקלדה חופשית"
          />
          <datalist id="contract-managers">
            {MANAGERS.map((m) => (
              <option key={m.text} value={m.text} />
            ))}
          </datalist>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">{form.payType === 'global' ? 'שכר חודשי (₪ ברוטו) *' : 'תעריף לשעה אקדמית (₪ ברוטו) *'}</label>
            <input className="input" inputMode="decimal" value={form.hourlyRate} onChange={(e) => set('hourlyRate', e.target.value)} />
          </div>
          <div>
            <label className="label">נסיעות</label>
            <input className="input" value={form.travel} onChange={(e) => set('travel', e.target.value)} />
          </div>
        </div>
        {form.payType === 'global' && (
          <div>
            <label className="label">היקף המשרה (לא חובה)</label>
            <input className="input" value={form.scope} onChange={(e) => set('scope', e.target.value)} placeholder="למשל: חצי משרה / 3 ימים בשבוע" />
          </div>
        )}
        <div>
          <label className="label">אישור לשימוש בטכנולוגיה / פעילות חריגה — מגב'</label>
          <input className="input" value={form.approver} onChange={(e) => set('approver', e.target.value)} />
        </div>
        <div>
          <label className="label">הערות נוספות לחוזה (לא חובה — כל שורה סעיף)</label>
          <textarea className="input min-h-[60px]" value={form.extraNotes} onChange={(e) => set('extraNotes', e.target.value)} />
        </div>
        </>
        )}

        <EmployerSignatureBox />

        {error && <p className="text-sm text-red-600">{error}</p>}
        {missing.length > 0 && <p className="text-xs text-slate-500">חסר: {missing.join(', ')}</p>}

        <div className="flex gap-2 justify-end pt-2 flex-wrap">
          <button className="btn-outline" onClick={onClose}>
            ביטול
          </button>
          <button className="btn-outline" onClick={preview} disabled={!!busy || missing.length > 0}>
            <Eye size={16} /> {busy === 'preview' ? 'מכין...' : 'תצוגה מקדימה'}
          </button>
          <button className="btn-primary" onClick={save} disabled={!!busy || missing.length > 0}>
            <FilePlus2 size={16} /> {busy === 'save' ? 'יוצר...' : 'יצירה ושליחה לחתימה'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** שדות חוזה עובד כללי (ניקיון, אחזקה, משרד...) — לפי "הודעה לעובד" של ישיבת הנגב */
function GeneralFields({ form, set }: { form: typeof EMPTY; set: (k: keyof typeof EMPTY, v: string) => void }) {
  return (
    <>
      <div>
        <label className="label">תאריך סיום החוזה (ריק = תקופה לא קצובה)</label>
        <input type="date" className="input" value={form.endDate} onChange={(e) => set('endDate', e.target.value)} />
      </div>
      <div>
        <label className="label">תקופת ניסיון / מלל נוסף לתקופת העבודה (לא חובה)</label>
        <textarea
          className="input min-h-[44px]"
          value={form.trialPeriod}
          onChange={(e) => set('trialPeriod', e.target.value)}
          placeholder="למשל: תקופת ניסיון של חודשיים, עם אפשרות להארכה"
        />
      </div>
      <div>
        <label className="label">תפקידיו העיקריים של העובד * (כל שורה סעיף)</label>
        <textarea
          className="input min-h-[60px]"
          value={form.duties}
          onChange={(e) => set('duties', e.target.value)}
          placeholder="למשל: ניקיון של קומה ראשונה בתיכון"
        />
      </div>
      <div>
        <label className="label">ממונה ישיר *</label>
        <input className="input" value={form.manager} onChange={(e) => set('manager', e.target.value)} placeholder="למשל: שלמה ממן" />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="label">הבסיס לתשלום השכר</label>
          <select className="input" value={form.payBasis} onChange={(e) => set('payBasis', e.target.value)}>
            {PAY_BASIS.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">שכר (₪ נטו כולל נסיעות) *</label>
          <input className="input" inputMode="decimal" value={form.salary} onChange={(e) => set('salary', e.target.value)} />
        </div>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <div>
          <label className="label">ימי עבודה</label>
          <input className="input" value={form.workDays} onChange={(e) => set('workDays', e.target.value)} placeholder="א'-ה'" />
        </div>
        <div>
          <label className="label">שעות ביום</label>
          <input className="input" value={form.dailyHours} onChange={(e) => set('dailyHours', e.target.value)} />
        </div>
        <div>
          <label className="label">יום מנוחה</label>
          <input className="input" value={form.restDay} onChange={(e) => set('restDay', e.target.value)} />
        </div>
      </div>
      <div className="rounded-lg border p-2 space-y-2">
        <div className="text-sm font-semibold text-navy">פנסיה (לא חובה)</div>
        <div className="grid grid-cols-2 gap-2">
          <input className="input" placeholder="הגוף המקבל ושם התוכנית" value={form.pensionBody} onChange={(e) => set('pensionBody', e.target.value)} />
          <input type="date" className="input" title="תאריך תחילת התשלום" value={form.pensionStart} onChange={(e) => set('pensionStart', e.target.value)} />
          <input className="input" placeholder="% הפרשת העובד" value={form.pensionEmployee} onChange={(e) => set('pensionEmployee', e.target.value)} />
          <div />
          <input className="input" placeholder="% מעביד — תגמולים" value={form.pensionEmployerTagmulim} onChange={(e) => set('pensionEmployerTagmulim', e.target.value)} />
          <input className="input" placeholder="% מעביד — פיצויים" value={form.pensionEmployerPitzuyim} onChange={(e) => set('pensionEmployerPitzuyim', e.target.value)} />
        </div>
      </div>
      <div>
        <label className="label">הערות נוספות לחוזה (לא חובה — כל שורה סעיף)</label>
        <textarea className="input min-h-[50px]" value={form.extraNotes} onChange={(e) => set('extraNotes', e.target.value)} />
      </div>
    </>
  );
}

/** חתימת המעביד שמוטבעת מראש בכל חוזה מתבנית */
function EmployerSignatureBox() {
  const [sig, setSig] = useState<string | null>(null);
  const [certAvailable, setCertAvailable] = useState(false);
  const [err, setErr] = useState('');
  const load = () =>
    api
      .get<{ signature: string | null; certificateSignatureAvailable: boolean }>('/contracts/employerSignature')
      .then((r) => {
        setSig(r.signature);
        setCertAvailable(r.certificateSignatureAvailable);
      })
      .catch(() => {});
  useEffect(() => {
    load();
  }, []);
  async function send(fd: FormData) {
    setErr('');
    try {
      await api.postForm('/contracts/employerSignature', fd);
      await load();
    } catch (e: any) {
      setErr(e.message);
    }
  }
  return (
    <div className="rounded-lg border p-2 space-y-1 text-sm">
      <div className="font-semibold text-navy">חתימת המעביד (נכנסת לחוזה מראש)</div>
      {sig ? (
        <img src={sig} className="h-14 border rounded bg-white" alt="" />
      ) : (
        <p className="text-xs text-amber-700">עדיין לא הועלתה — החוזה ייצא עם שורת חתימה ריקה</p>
      )}
      <div className="flex flex-wrap gap-3 text-xs">
        <label className="text-sky-700 hover:underline cursor-pointer">
          {sig ? 'החלפה...' : 'העלאת תמונת חתימה...'}
          <input
            type="file"
            accept="image/png,image/jpeg"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const fd = new FormData();
              fd.append('file', file);
              send(fd);
            }}
          />
        </label>
        {certAvailable && (
          <button
            type="button"
            className="text-sky-700 hover:underline"
            onClick={() => {
              const fd = new FormData();
              fd.append('fromCertificate', '1');
              send(fd);
            }}
          >
            שימוש בחתימה מ״אישורים לעובדים״
          </button>
        )}
        {sig && (
          <button
            type="button"
            className="text-red-600 hover:underline"
            onClick={async () => {
              if (!confirm('להסיר את חתימת המעביד מהחוזים הבאים?')) return;
              await api.delete('/contracts/employerSignature');
              load();
            }}
          >
            הסרה
          </button>
        )}
      </div>
      {sig && <ApplyToExisting />}
      {err && <p className="text-xs text-red-600">{err}</p>}
    </div>
  );
}

/** הוספת חתימת המעביד גם לחוזים שכבר נוצרו (שנחתמו ושממתינים) */
function ApplyToExisting() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  async function run() {
    if (!confirm('להוסיף את חתימת המעביד לכל החוזים שנוצרו מתבנית — גם שנחתמו וגם שממתינים לחתימה?')) return;
    setBusy(true);
    setMsg('');
    try {
      const r = await api.post<{ signed: number; pending: number; failed: number; uploadedFiles: number }>('/contracts/applyEmployerSignature');
      setMsg(
        `✓ נוספה ל-${r.signed} חוזים חתומים ול-${r.pending} שממתינים` +
          (r.failed ? ` · ${r.failed} נכשלו — לנסות שוב` : '') +
          (r.uploadedFiles ? ` · ${r.uploadedFiles} חוזים שהועלו כקובץ לא השתנו` : '')
      );
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="text-xs space-y-1">
      <button type="button" className="btn-outline py-1 px-2 text-xs" disabled={busy} onClick={run}>
        {busy ? 'מעדכן את החוזים...' : 'הוספת החתימה גם לחוזים שכבר נוצרו'}
      </button>
      {msg && <p className="text-slate-600">{msg}</p>}
    </div>
  );
}
