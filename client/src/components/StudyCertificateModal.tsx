import { useEffect, useState } from 'react';
import { Plus, Printer, Trash2, X } from 'lucide-react';
import { api } from '../lib/api';

type CertData = {
  name: string;
  idNumber: string;
  address: string;
  city: string;
  year: string;
  className: string;
  specialty: string;
  teachingStudies: string;
  schoolYear: string;
  tracks: { name: string; weeklyHours: number }[];
  payment: { monthly: number; annual: number; annualOnly: boolean };
  hebrewDate: string;
  logo: string;
  stamp: string;
  footer: string;
};

type Line = { id: number; on: boolean; text: string; hint?: string };

const DOW = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const money = (n: number) => n.toLocaleString('he-IL', { maximumFractionDigits: 2 });
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** שורות האישור, ממולאות מראש מהנתונים — לפי הנוסח של אישורי הלימודים של הסמינר */
function buildLines(d: CertData): Line[] {
  let id = 0;
  const line = (text: string, on = true, hint?: string): Line => ({ id: ++id, on, text, hint });
  const lines: Line[] = [
    line(`הננו מאשרים בזאת כי התלמידה: ${d.name} תחי'`, true, 'שם'),
    line(`ת"ז: ${d.idNumber}`, !!d.idNumber, 'תעודת זהות'),
    line(`המתגוררת ברחוב: ${d.address}${d.city ? ` ב${d.city}` : ''}`, !!d.address, 'כתובת'),
    line(`לומדת במוסדנו בשנת הלימודים ${d.schoolYear}`, true, 'שנת לימודים'),
    line(`בכיתה ${d.className || '___'}.`, !!d.className, 'כיתה'),
  ];
  // סדר כמו באישור: קודש, ההתמחות, הוראה
  const kind = (n: string) => (n.includes('קודש') ? 0 : n.includes('הוראה') ? 2 : 1);
  for (const t of [...d.tracks].sort((a, b) => kind(a.name) - kind(b.name))) {
    const h = `${t.weeklyHours || '___'} ש"ש`;
    const k = kind(t.name);
    if (k === 0) lines.push(line(`לימודי חובה (קודש וחינוך) בהיקף של ${h}`, true, `מסלול: ${t.name}`));
    else if (k === 2) lines.push(line(`לימודי הוראה בהיקף של ${h}`, true, `מסלול: ${t.name}`));
    else lines.push(line(`ובנוסף לימודי התמחות ${d.specialty || t.name} בהיקף של ${h}`, true, `מסלול: ${t.name}`));
  }
  if (d.teachingStudies && !d.tracks.some((t) => t.name.includes('הוראה'))) {
    lines.push(line(`לימודי הוראה בהיקף של ___ ש"ש`, false, `לימודי הוראה: ${d.teachingStudies}`));
  }
  if (d.payment.annual > 0) lines.push(line(`גובה שכ"ל שנתי: ${money(d.payment.annual)} ₪`, true, 'תשלום שנתי'));
  if (d.payment.monthly > 0) lines.push(line(`גובה שכ"ל חודשי: ${money(d.payment.monthly)} ₪`, false, 'תשלום חודשי'));
  return lines;
}

/**
 * אישור לימודים לתלמידה — מתוך תיק התלמידה. ממולא מראש מהנתונים שכבר קיימים; כל שורה אפשר לסמן אם
 * להכניס לאישור ולערוך, ואפשר להוסיף שורות ידניות. מודפס על נייר הסמינר (לוגו, חותמת ופרטי קשר).
 */
export function StudyCertificateModal({ studentId, onClose }: { studentId: string; onClose: () => void }) {
  const [data, setData] = useState<CertData | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .get<CertData>(`/studentFiles/studyCertificate/${studentId}`)
      .then((d) => {
        setData(d);
        setLines(buildLines(d));
      })
      .catch((e) => setError(e.message));
  }, [studentId]);

  const update = (id: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  const addLine = () => setLines((ls) => [...ls, { id: Math.max(0, ...ls.map((l) => l.id)) + 1, on: true, text: '', hint: 'שורה ידנית' }]);
  const removeLine = (id: number) => setLines((ls) => ls.filter((l) => l.id !== id));

  function print() {
    if (!data) return;
    const now = new Date();
    const dayLine = `יום ${DOW[now.getDay()]} ${data.hebrewDate}`;
    const body = lines
      .filter((l) => l.on && l.text.trim())
      .map((l) => `<div>${esc(l.text.trim())}</div>`)
      .join('');
    const html = `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><title>אישור לימודים — ${esc(data.name)}</title>
      <style>
        @page { size: A4; margin: 14mm 20mm 18mm; }
        body { font-family: Calibri, Carlito, Arial, sans-serif; color: #000; margin: 0; }
        .bsd { text-align: right; font-size: 14px; }
        .top { display: flex; flex-direction: column; align-items: flex-end; margin-top: 2mm; } /* בעמוד מימין לשמאל: flex-end = צד שמאל */
        .logo img { display: block; width: 46mm; }
        .dates { text-align: left; font-size: 16px; line-height: 1.5; margin-top: 3mm; }
        h1 { text-align: center; font-size: 26px; font-weight: bold; text-decoration: underline; margin: 14mm 0 8mm; }
        .body { text-align: center; font-size: 19px; line-height: 1.9; }
        .sign { width: 90mm; margin: 22mm auto 0 0; text-align: center; font-size: 18px; line-height: 1.6; }
        .sign img { display: block; width: 42mm; margin: 4mm auto 0; }
        .footer { position: fixed; bottom: 0; left: 0; right: 0; text-align: center; font-size: 12px; border-top: 1px solid #000; padding-top: 2mm; }
      </style></head><body>
      <div class="bsd">בס"ד</div>
      <div class="top">
        ${data.logo ? `<div class="logo"><img src="${data.logo}" /></div>` : ''}
        <div class="dates">${esc(dayLine)}<br>${now.toLocaleDateString('en-GB')}</div>
      </div>
      <h1>אישור לימודים</h1>
      <div class="body">${body}</div>
      <div class="sign">בברכה,<br>סמינר הרב מאיר נתיבות<br>שע"י עמותת ישיבת הנגב${data.stamp ? `<img src="${data.stamp}" />` : ''}</div>
      ${data.footer ? `<div class="footer">${esc(data.footer)}</div>` : ''}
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
    // מחכים שהלוגו והחותמת ייטענו לפני ההדפסה
    const imgs = Array.from(doc.images);
    Promise.all(imgs.map((img) => (img.complete ? Promise.resolve() : new Promise((ok) => (img.onload = img.onerror = ok))))).then(go);
  }

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-start justify-center overflow-y-auto p-4 print:hidden" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl p-5 my-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-lg font-bold text-navy">אישור לימודים{data ? ` — ${data.name}` : ''}</h2>
          <button onClick={onClose} className="p-1 rounded hover:bg-slate-100" title="סגירה">
            <X size={20} />
          </button>
        </div>

        {error && <p className="text-red-700 text-sm">{error}</p>}
        {!data && !error && <p className="text-slate-500 animate-pulse">טוען את הפרטים...</p>}

        {data && (
          <>
            <p className="text-sm text-slate-500 mb-3">
              סמני מה להכניס לאישור. כל שורה אפשר לערוך, ואפשר להוסיף שורות משלך. השעות השבועיות (ש"ש) מחושבות לפי מערכת השעות — שעות של 45 דקות.
            </p>
            <div className="space-y-2">
              {lines.map((l) => (
                <div key={l.id} className="flex items-start gap-2">
                  <input type="checkbox" className="mt-3 w-4 h-4 shrink-0" checked={l.on} onChange={(e) => update(l.id, { on: e.target.checked })} />
                  <div className="flex-1">
                    {l.hint && <div className="text-[11px] text-slate-400">{l.hint}</div>}
                    <input
                      className={`input ${l.on ? '' : 'opacity-50'}`}
                      value={l.text}
                      onChange={(e) => update(l.id, { text: e.target.value })}
                      placeholder="טקסט חופשי"
                    />
                  </div>
                  <button onClick={() => removeLine(l.id)} className="mt-5 p-1 text-slate-400 hover:text-red-600" title="מחיקת השורה">
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}
            </div>
            <button onClick={addLine} className="btn-outline text-sm py-1.5 mt-3">
              <Plus size={16} /> הוספת שורה
            </button>

            <div className="flex justify-end gap-2 mt-5 pt-4 border-t">
              <button className="btn-outline" onClick={onClose}>
                סגירה
              </button>
              <button className="btn-primary" onClick={print}>
                <Printer size={18} /> הדפסת האישור
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
