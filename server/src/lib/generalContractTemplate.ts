/**
 * תבנית "הודעה בדבר תנאי עבודה" לעובד כללי (לא מורה) — לפי קובץ האקסל של ישיבת הנגב
 * ("הודעה לעובד להעלאה לתוכנה"): ניקיון, אחזקה, משרד וכו'. המנהלת ממלאת את הפרטים המשתנים, השאר קבוע.
 */
export type GeneralContractData = {
  template: 'general';
  employeeName: string;
  idNumber: string;
  address: string;
  startDate: string; // YYYY-MM-DD או ריק
  endDate: string; // YYYY-MM-DD או ריק = תקופה לא קצובה
  trialPeriod?: string; // מלל חופשי — למשל "תקופת ניסיון של חודשיים, עם אפשרות להארכה"
  duties: string; // כל שורה תפקיד
  manager: string;
  payBasis: string; // משכורת חודשית / שכר שעה / שכר יום / אחר
  salary: number; // ₪ נטו כולל נסיעות
  workDays: string;
  dailyHours: string;
  restDay: string;
  pensionBody: string;
  pensionEmployee: string;
  pensionEmployer: string; // חוזים ישנים — אחוז אחד למעביד
  pensionEmployerTagmulim?: string;
  pensionEmployerPitzuyim?: string;
  pensionStart: string;
  extraNotes: string;
};

export const PAY_BASIS_OPTIONS = ['משכורת חודשית', 'שכר שעה', 'שכר יום', 'שכר שבוע', 'אחר'];

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function heDate(iso: string | Date | null | undefined): string {
  if (!iso) return '';
  const d = typeof iso === 'string' ? new Date(`${iso.slice(0, 10)}T00:00:00`) : iso;
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' });
}

const fmt = (n: number) => (Number.isInteger(n) ? n.toLocaleString('he-IL') : n.toFixed(2));

export function parseGeneralContractData(body: any): GeneralContractData {
  const str = (v: unknown, max = 200) => String(v ?? '').trim().slice(0, max);
  const date = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
  const salary = Number(String(body?.salary ?? '').replace(/[,\s₪]/g, ''));
  const data: GeneralContractData = {
    template: 'general',
    employeeName: str(body?.employeeName, 100),
    idNumber: str(body?.idNumber, 20),
    address: str(body?.address),
    startDate: date(body?.startDate),
    endDate: date(body?.endDate),
    trialPeriod: str(body?.trialPeriod, 500),
    duties: str(body?.duties, 1500),
    manager: str(body?.manager),
    payBasis: PAY_BASIS_OPTIONS.includes(str(body?.payBasis)) ? str(body?.payBasis) : 'משכורת חודשית',
    salary,
    workDays: str(body?.workDays),
    dailyHours: str(body?.dailyHours),
    restDay: str(body?.restDay) || 'שבת',
    pensionBody: str(body?.pensionBody),
    pensionEmployee: str(body?.pensionEmployee, 20),
    pensionEmployer: str(body?.pensionEmployer, 20),
    pensionEmployerTagmulim: str(body?.pensionEmployerTagmulim, 20),
    pensionEmployerPitzuyim: str(body?.pensionEmployerPitzuyim, 20),
    pensionStart: date(body?.pensionStart),
    extraNotes: str(body?.extraNotes, 1000),
  };
  if (!data.employeeName) throw new Error('חסר שם העובד');
  if (!data.duties) throw new Error('חסרים התפקידים העיקריים');
  if (!data.manager) throw new Error('חסר ממונה ישיר');
  if (!Number.isFinite(salary) || salary <= 0) throw new Error('חסר סכום השכר');
  return data;
}

export function generalContractHtml(
  d: GeneralContractData,
  opts: { createdAt: Date; signature?: string | null; signedAt?: Date | null; employerSignature?: string | null }
): string {
  const blank = (v: string, width = 35) => (v ? esc(v) : `<span class="blank" style="min-width:${width}mm"></span>`);
  const lines = (t: string) =>
    t
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  const letters = 'אבגדהוזחטיכלמנסעפצקרשת';
  const duties = lines(d.duties)
    .map((l, i) => `<div>${letters[i] || '•'}. ${esc(l)}</div>`)
    .join('');
  const extra = lines(d.extraNotes)
    .map((l) => `<li>${esc(l)}</li>`)
    .join('');
  const period = d.endDate
    ? `תקופת החוזה מיום ${heDate(d.startDate) || '__________'} עד יום ${heDate(d.endDate)}.`
    : 'תקופת החוזה אינה קצובה.';
  const unit = d.payBasis === 'שכר שעה' ? 'לשעה' : d.payBasis === 'שכר יום' ? 'ליום' : d.payBasis === 'שכר שבוע' ? 'לשבוע' : 'לחודש';

  return `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; }
  body { font-family: Arial, 'Segoe UI', sans-serif; color: #111; font-size: 12.5px; line-height: 1.55; margin: 0; }
  h1 { text-align: center; font-size: 20px; margin: 0; text-decoration: underline; }
  .sub { text-align: center; font-size: 11.5px; margin: 2px 0 12px; }
  .sec { display: grid; grid-template-columns: 8mm 1fr; gap: 0 4px; margin: 8px 0; break-inside: avoid; }
  .num { font-weight: bold; }
  .head div { padding: 1px 0; }
  table { width: 100%; border-collapse: collapse; margin-top: 4px; }
  th, td { border: 1px solid #94a3b8; padding: 4px 6px; text-align: right; vertical-align: top; }
  th { background: #f8fafc; font-weight: bold; }
  .blank { display: inline-block; border-bottom: 1px solid #111; height: 1em; }
  .small { font-size: 10.5px; color: #333; margin: 2px 0; }
  .hl { font-weight: bold; background: #fff3c4; padding: 1px 4px; }
  ul { margin: 4px 0; padding-right: 18px; }
  .sign { display: grid; grid-template-columns: 1fr 1fr; gap: 20mm; margin-top: 18px; }
  .sign .line { border-bottom: 1px solid #111; height: 22mm; display: flex; align-items: flex-end; justify-content: center; }
  .sign img { max-height: 20mm; max-width: 70mm; }
  .sign .cap { text-align: center; margin-top: 3px; font-weight: bold; }
</style></head><body>
  <h1>הודעה בדבר תנאי עבודה</h1>
  <div class="sub">לפי תקנה 1 (א) לחוק הודעה לעובד (תנאי עבודה), התשס"ב 2002</div>

  <div class="sec"><div class="num">1</div><div class="head">
    <div><b>שם המעביד:</b> קרית חינוך ישיבת הנגב- חנוך לנער נתיבות (ע.ר)</div>
    <div><b>הישות המשפטית:</b> עמותה &nbsp;·&nbsp; <b>מס' רישום (תאגיד):</b> 580061851</div>
    <div><b>מען:</b> חזו"א 5, נתיבות</div>
    <div><b>שם העובד:</b> ${esc(d.employeeName)} &nbsp;·&nbsp; <b>מס' ת.ז.:</b> ${blank(d.idNumber)}</div>
    <div><b>מען:</b> ${blank(d.address, 60)}</div>
  </div></div>

  <div class="sec"><div class="num">2</div><div>
    <b>תאריך תחילת העבודה:</b> ${blank(heDate(d.startDate), 30)}<br>${period}
    ${d.trialPeriod ? `<br>${lines(d.trialPeriod).map(esc).join('<br>')}` : ''}
  </div></div>

  <div class="sec"><div class="num">3</div><div>
    <b>תפקידיו העיקריים של העובד הם כלהלן:</b>${duties}
  </div></div>

  <div class="sec"><div class="num">4</div><div>
    <b>שם הממונה הישיר על העובד או תואר התפקיד של הממונה הישיר:</b> ${esc(d.manager)}
  </div></div>

  <div class="sec"><div class="num">5</div><div>
    <b>הבסיס שלפיו משולם השכר:</b> ${esc(d.payBasis)}
  </div></div>

  <div class="sec"><div class="num">6</div><div>
    סך כל התשלומים הקבועים שישולמו לעובד כשכר עבודה בהתאם לבסיס השכר, הוא <b>${fmt(d.salary)} ₪ נטו כולל נסיעות</b> ${unit}.
    פירוט כלל התשלומים שישולמו לעובד כשכר עבודה הוא כלהלן:
    <table>
      <tr><th colspan="2">תשלומים קבועים</th><th colspan="2">תשלומים שאינם קבועים</th></tr>
      <tr><th>סוג התשלום</th><th>מועד התשלום</th><th>סוג התשלום</th><th>מועד התשלום</th></tr>
      <tr><td>שכר יסוד</td><td>עד ה-9 בחודש העוקב</td><td>הבראה</td><td>בין החודשים 06-08</td></tr>
      <tr><td>נסיעות</td><td>עד ה-9 בחודש העוקב</td><td></td><td></td></tr>
    </table>
  </div></div>

  <div class="sec"><div class="num">7</div><div>
    <b>ימי עבודה:</b> ${blank(d.workDays)} &nbsp;&nbsp; <b>שעות העבודה ביום:</b> ${blank(d.dailyHours, 25)}
  </div></div>

  <div class="sec"><div class="num">8</div><div>
    <b>יום המנוחה השבועי של העובד:</b> ${esc(d.restDay)}
  </div></div>

  <div class="sec"><div class="num">9</div><div>
    <b>תשלומים בעבור תנאים סוציאליים שהעובד זכאי להם:</b>
    <table>
      <tr><th rowspan="2">סוג התשלום</th><th rowspan="2">הגוף המקבל ושם התוכנית</th><th rowspan="2">אחוז הפרשה של העובד</th><th colspan="2">אחוז הפרשה של המעביד</th><th rowspan="2">תאריך תחילת התשלום</th></tr>
      <tr><th>תגמולים</th><th>פיצויים</th></tr>
      <tr><td>פנסיה</td><td>${esc(d.pensionBody)}</td><td>${esc(d.pensionEmployee)}</td>${
        d.pensionEmployerTagmulim || d.pensionEmployerPitzuyim || !d.pensionEmployer
          ? `<td>${esc(d.pensionEmployerTagmulim || '')}</td><td>${esc(d.pensionEmployerPitzuyim || '')}</td>`
          : `<td colspan="2">${esc(d.pensionEmployer)}</td>`
      }<td>${heDate(d.pensionStart)}</td></tr>
      <tr><td>ביטוחים</td><td></td><td></td><td></td><td></td><td></td></tr>
      <tr><td>חיסכון (קרן השתלמות)</td><td></td><td></td><td></td><td></td><td></td></tr>
      <tr><td>אחר</td><td></td><td></td><td></td><td></td><td></td></tr>
    </table>
  </div></div>

  ${extra ? `<div class="sec"><div class="num">10</div><div><b>הערות נוספות:</b><ul>${extra}</ul></div></div>` : ''}

  <div class="sec"><div class="num">${extra ? 11 : 10}</div><div class="hl">
    סעיף 14 – העובד מצהיר בזאת שידוע לו כי הפרשות המעביד בגין פיצויי פיטורין, הינם במקום פיצויי פיטורין, כאמור בסעיף 14 לחוק פיצויי פיטורין.
  </div></div>

  <p class="small">הודעה זו אינה הסכם עבודה, אלא הודעת המעביד בדבר עיקר תנאי העבודה; אין באמור בהודעה זו כדי לגרוע מכל זכות המוקנית לעובד מכוח כל דין, צו הרחבה, הסכם קיבוצי או חוזה עבודה.</p>

  <p style="margin-top:14px"><b>תאריך:</b> ${heDate(opts.signedAt || opts.createdAt)}</p>
  <div class="sign">
    <div><div class="line">${opts.employerSignature ? `<img src="${esc(opts.employerSignature)}" alt="">` : ''}</div><div class="cap">חתימת המעביד</div></div>
    <div>
      <div class="line">${opts.signature ? `<img src="${esc(opts.signature)}" alt="">` : ''}</div>
      <div class="cap">חתימת העובד/ת${opts.signedAt ? ` · נחתם ב-${heDate(opts.signedAt)}` : ''}</div>
    </div>
  </div>
</body></html>`;
}
