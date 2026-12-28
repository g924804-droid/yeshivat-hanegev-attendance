import { MonthlyReport, User } from '@prisma/client';
import { DayDetail } from './monthlyReport';
import { ReportFile, SickNote } from './sickNotes';
import { LateCompletion } from '@prisma/client';
import { lateDays, monthLabelHe, LATE_STATUS } from './lateCompletion';

const BASE_STYLE = `
  <style>
    * { box-sizing: border-box; }
    /* מכווץ בכוונה — דוח חודש שלם (עד 31 שורות) + חתימה חייבים להיכנס בעמוד A4 אחד;
       החתימה לא אמורה "לגלוש" לעמוד שני. */
    body { font-family: 'Arial', 'Rubik', sans-serif; direction: rtl; padding: 0; margin: 0; color: #1e293b; }
    /* עמוד הדוח עצמו — ברוחב שטח ההדפסה, ומכווץ אוטומטית לעמוד אחד (FIT_ONE_PAGE_SCRIPT) */
    .report-page { width: 190mm; }
    h1 { color: #0f172a; font-size: 17px; margin: 0 0 2px; }
    h2 { color: #1e3a5f; font-size: 15px; margin-top: 24px; }
    .meta { color: #475569; font-size: 11px; margin-bottom: 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 9.5px; }
    th, td { border: 1px solid #cbd5e1; padding: 1px 4px; text-align: center; }
    th { background: #0f172a; color: #f1c40f; }
    .summary { display: flex; gap: 10px; flex-wrap: wrap; margin: 8px 0; }
    .stat { border: 1px solid #cbd5e1; border-radius: 6px; padding: 4px 10px; min-width: 76px; }
    .stat .label { font-size: 9px; color: #64748b; }
    .stat .value { font-size: 14px; font-weight: bold; color: #0f172a; }
    .signature { margin-top: 10px; page-break-inside: avoid; font-size: 11px; }
    .signature img { max-height: 50px; border-bottom: 1px solid #94a3b8; }
    .holiday-row { background: #fef9e7; }
    .absence-row { background: #fdecea; }
    /* מודגש גם בהדפסה שחור-לבן: לא מסתמכים על צבע בלבד — מסגרת שחורה עבה + סימן + טקסט מודגש. */
    .special-row td { border-top: 2px solid #000 !important; border-bottom: 2px solid #000 !important; font-weight: bold; }
    .special-badge {
      display: inline-block; border: 2px solid #000; border-radius: 50%; width: 15px; height: 15px;
      line-height: 11px; font-size: 9px; font-weight: 900; text-align: center; margin-left: 3px;
    }
    .stat.special-stat { border: 3px solid #000; background: #fef3c7; }
    .stat.special-stat .label { color: #000; font-weight: bold; }
    .sick-note { page-break-before: always; text-align: center; }
    .sick-note h2 { margin-top: 0; }
    .sick-note img { max-width: 100%; max-height: 245mm; object-fit: contain; }
    .sick-notes-list { margin-top: 8px; font-size: 11px; page-break-inside: avoid; }
    .employee-note { margin-top: 8px; border: 2px solid #c9a227; border-radius: 6px; padding: 5px 10px; font-size: 11px; page-break-inside: avoid; white-space: pre-wrap; }
    .employee-note strong { display: block; margin-bottom: 2px; }
  </style>
`;

const DOW_HE = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

/**
 * אישורי המחלה בסוף הדוח: רשימה קצרה של כל האישורים מתחת לחתימה, ואחריה תמונה בעמוד נפרד לכל
 * אישור שהועלה כתמונה. אישור שהועלה כ-PDF מצורף כעמודים נוספים בשלב חיבור הקבצים (ראה mergePdfs).
 */
function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

function sickNotesHtml(notes: SickNote[]): string {
  if (!notes.length) return '';
  const list = notes
    .map((n) => {
      const where =
        n.kind === 'image' ? 'מצורף בעמוד נפרד' : n.kind === 'pdf' ? `מצורף בסוף הדוח (${escapeHtml(n.fileName)})` : escapeHtml(n.url);
      return `<li>${n.date} — ${where}</li>`;
    })
    .join('');
  const images = notes
    .filter((n): n is Extract<SickNote, { kind: 'image' }> => n.kind === 'image')
    .map((n) => `<div class="sick-note"><h2>אישור מחלה — ${n.date}</h2><img src="${n.dataUrl}" /></div>`)
    .join('');
  return `<div class="sick-notes-list"><strong>אישורי מחלה:</strong><ul>${list}</ul></div>${images}`;
}

/** ההערה של העובד/ת לחשבת השכר והקבצים שצירפ/ה — מעל החתימה, כמו שנכתבו לפני החתימה. */
function employeeNoteHtml(note: string | null, files: ReportFile[]): string {
  if (!note?.trim() && !files.length) return '';
  const list = files
    .map((f) => {
      const where = f.kind === 'image' ? 'מצורף בעמוד נפרד' : f.kind === 'pdf' ? 'מצורף בסוף הדוח' : 'ניתן לפתוח במערכת';
      return `<li>${escapeHtml(f.fileName)} — ${where}</li>`;
    })
    .join('');
  return `<div class="employee-note"><strong>הערה לחשבת השכר:</strong>${note?.trim() ? escapeHtml(note.trim()) : ''}${
    list ? `<div style="margin-top:4px;white-space:normal"><strong>קבצים מצורפים:</strong><ul style="margin:0">${list}</ul></div>` : ''
  }</div>`;
}

function attachmentImagesHtml(files: ReportFile[]): string {
  return files
    .filter((f): f is Extract<ReportFile, { kind: 'image' }> => f.kind === 'image')
    .map((f) => `<div class="sick-note"><h2>קובץ מצורף — ${escapeHtml(f.fileName)}</h2><img src="${f.dataUrl}" /></div>`)
    .join('');
}

/**
 * השלמה לחודש קודם שננעל — בעמוד נפרד אחרי הדוח, עם הימים, החתימה ומי אישרה.
 * לא נכללת בסה"כ של החודש — משולמת כהפרשים.
 */
function lateCompletionsHtml(employee: User, list: LateCompletion[]): string {
  return list
    .map((c) => {
      const days = lateDays(c);
      const hours = days.reduce((s, d) => s + d.hours, 0);
      const lessons = Math.round(days.reduce((s, d) => s + d.lessons, 0) * 100) / 100;
      const rows = days
        .map((d) => `<tr><td>${d.date}</td><td>${DOW_HE[new Date(`${d.date}T00:00:00`).getDay()]}</td><td>${d.clockIn}</td><td>${d.clockOut}</td><td>${d.clockIn2}</td><td>${d.clockOut2}</td><td>${d.hours.toFixed(2)}</td><td>${d.lessons || ''}</td><td>${escapeHtml(d.notes || '')}</td></tr>`)
        .join('');
      const status =
        c.status === LATE_STATUS.approved
          ? `אושרה ע"י ${escapeHtml(c.reviewedBy || '')}${c.reviewedAt ? ` ב-${c.reviewedAt.toLocaleDateString('he-IL')}` : ''}`
          : 'ממתינה לאישור';
      return `<div class="report-page" style="page-break-before: always;">
        <h1>השלמה לחודש ${monthLabelHe(c.forMonth)} — ${escapeHtml(employee.name)}</h1>
        <div style="margin:6px 0;padding:6px 10px;border:3px solid #000;background:#fef3c7;font-size:13px;font-weight:bold;">
          ⚠ לתשלום כהפרשים — לא כלול בסה"כ של חודש ${monthLabelHe(c.inMonth)}
        </div>
        <div class="meta">נשלחה ב-${c.createdAt.toLocaleDateString('he-IL')} &nbsp;|&nbsp; סטטוס: ${status}</div>
        <div class="summary">
          <div class="stat"><div class="label">ימים</div><div class="value">${days.length}</div></div>
          <div class="stat"><div class="label">סה"כ שעות</div><div class="value">${hours.toFixed(2)}</div></div>
          ${isTeacher(employee) ? `<div class="stat"><div class="label">שעות אקדמיות (45 דק')</div><div class="value">${academicHours(hours).toFixed(2)}</div></div>` : ''}
          <div class="stat"><div class="label">שיעורים</div><div class="value">${lessons}</div></div>
        </div>
        <table>
          <thead><tr><th>תאריך</th><th>יום</th><th>כניסה 1</th><th>יציאה 1</th><th>כניסה 2</th><th>יציאה 2</th><th>שעות</th><th>שיעורים</th><th>הערות</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        ${c.employeeNote ? `<div class="employee-note"><strong>הערת העובד/ת:</strong>${escapeHtml(c.employeeNote)}</div>` : ''}
        <div class="signature"><div>חתימת עובד/ת:</div><img src="${c.signature}" /></div>
      </div>`;
    })
    .join('');
}

/** שעה אקדמית = 45 דקות. מוצג רק למורות — כך רואים כמה שעות לימוד היו בחודש. */
const isTeacher = (u: { role: string }) => u.role === 'מורה';
const academicHours = (hours: number) => Math.round(((hours * 60) / 45) * 100) / 100;

function reportSectionHtml(
  employee: User,
  report: MonthlyReport,
  days: DayDetail[],
  signatureDataUrl?: string,
  sickNotes: SickNote[] = [],
  attachments: ReportFile[] = [],
  lateCompletions: LateCompletion[] = []
): string {
  const rows = days
    .map((d) => {
      const r = d.record;
      const cls = [d.holiday ? 'holiday-row' : '', d.isAbsence ? 'absence-row' : '', r?.hasSpecialRate ? 'special-row' : '']
        .filter(Boolean)
        .join(' ');
      return `<tr class="${cls}">
        <td>${d.date}</td>
        <td>${DOW_HE[d.dayOfWeek]}</td>
        <td>${d.holiday ? d.holiday.name : r ? r.type : d.isAbsence ? 'העדרות' : d.isSaturday ? 'שבת' : '—'}</td>
        <td>${r?.clockIn || ''}</td>
        <td>${r?.clockOut || ''}</td>
        <td>${r?.clockIn2 || ''}</td>
        <td>${r?.clockOut2 || ''}</td>
        <td>${r ? r.totalHours.toFixed(2) : ''}${r?.hasSpecialRate ? '<span class="special-badge">₪</span>' : ''}</td>
        <td>${r ? r.overtimeHours.toFixed(2) : ''}</td>
        <td>${r?.lessonsCount || ''}</td>
        <td>${r?.notes || ''}</td>
      </tr>`;
    })
    .join('');

  return `
    <div class="report-page">
    <h1>דוח נוכחות חודשי — ישיבת הנגב</h1>
    <div class="meta">עובד/ת: ${employee.name} &nbsp;|&nbsp; חודש: ${report.month}${report.department || employee.department ? ` &nbsp;|&nbsp; מחלקה: ${escapeHtml(report.department || employee.department || '')}` : ''} &nbsp;|&nbsp; סטטוס: ${report.status}</div>
    ${employee.employmentType === 'נגד קבלה' ? '<div style="margin:8px 0;padding:8px 12px;border:3px solid #7c3aed;background:#f5f3ff;color:#4c1d95;border-radius:8px;font-size:15px;font-weight:bold;">💳 עובדת נגד קבלה — השכר לפי הקבלות. אין להתייחס לדוח הנוכחות בחישוב השכר.</div>' : ''}
    ${employee.lastWorkMonth && employee.lastWorkMonth === report.month ? '<div style="margin:8px 0;padding:8px 12px;border:3px solid #b91c1c;background:#fef2f2;color:#7f1d1d;border-radius:8px;font-size:15px;font-weight:bold;">🔚 החודש האחרון של העובד/ת</div>' : ''}
    <div class="summary">
      <div class="stat"><div class="label">ימי עבודה</div><div class="value">${report.totalWorkDays}</div></div>
      <div class="stat"><div class="label">סה"כ שעות</div><div class="value">${report.totalHours.toFixed(2)}</div></div>
      ${isTeacher(employee) ? `<div class="stat"><div class="label">שעות אקדמיות (45 דק')</div><div class="value">${academicHours(report.totalHours).toFixed(2)}</div></div>` : ''}
      <div class="stat"><div class="label">שעות עודפות</div><div class="value">${report.totalOvertime.toFixed(2)}</div></div>
      <div class="stat"><div class="label">שעות חסרות</div><div class="value">${days.reduce((s, d) => s + (d.missingHours || 0), 0).toFixed(2)}</div></div>
      <div class="stat"><div class="label">ימי מחלה</div><div class="value">${report.sickDays}</div></div>
      <div class="stat"><div class="label">ימי חופשה</div><div class="value">${report.vacationDays}</div></div>
      <div class="stat"><div class="label">ימי חג</div><div class="value">${report.holidayDays}</div></div>
      <div class="stat"><div class="label">ימי העדרות</div><div class="value">${report.absenceDays}</div></div>
      <div class="stat"><div class="label">שיעורים</div><div class="value">${report.totalLessons}</div></div>
      ${
        report.specialRateHours > 0
          ? `<div class="stat special-stat"><div class="label">⚠ שעות בשכר שונה — לתשומת לב חשבת שכר (הפירוט בעמודת ההערות)</div><div class="value">${formatHours(report.specialRateHours)}</div></div>`
          : ''
      }
    </div>
    <table>
      <thead><tr>
        <th>תאריך</th><th>יום</th><th>סוג</th><th>כניסה 1</th><th>יציאה 1</th><th>כניסה 2</th><th>יציאה 2</th>
        <th>שעות</th><th>עודפות</th><th>שיעורים</th><th>הערות</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${lateCompletions.length ? `<div class="employee-note" style="border-color:#000"><strong>⚠ מצורפת השלמה לחודש קודם (לתשלום כהפרשים, לא כלולה בסה"כ):</strong>${lateCompletions.map((c) => `${monthLabelHe(c.forMonth)} — ${lateDays(c).length} ימים, ${lateDays(c).reduce((s, d) => s + d.hours, 0).toFixed(2)} שעות (${c.status === LATE_STATUS.approved ? 'אושרה' : 'ממתינה לאישור'})`).join('<br>')} — הפירוט בעמוד נפרד</div>` : ''}
    ${employeeNoteHtml(report.employeeNote, attachments)}
    ${report.adminNote?.trim() ? `<div class="employee-note" style="border-color:#0f172a"><strong>הערת המזכירות:</strong>${escapeHtml(report.adminNote.trim())}</div>` : ''}
    ${signatureDataUrl ? `<div class="signature"><div>חתימת עובד/ת:</div><img src="${signatureDataUrl}" /></div>` : ''}
    </div>
    ${sickNotesHtml(sickNotes)}
    ${attachmentImagesHtml(attachments)}
    ${lateCompletionsHtml(employee, lateCompletions)}
  `;
}

export function reportPdfHtml(
  employee: User,
  report: MonthlyReport,
  days: DayDetail[],
  signatureDataUrl?: string,
  sickNotes: SickNote[] = [],
  attachments: ReportFile[] = [],
  lateCompletions: LateCompletion[] = []
): string {
  return reportsPdfHtml([{ employee, report, days, signatureDataUrl, sickNotes, attachments, lateCompletions }]);
}

/** השלמות של עובדות שהדוח החודשי שלהן עוד לא הוגש — כל השלמה בעמוד משלה, בלי הדוח החודשי. */
export function lateCompletionsOnlyPdfHtml(items: { employee: User; list: LateCompletion[] }[]): string {
  const body = items.map((i) => lateCompletionsHtml(i.employee, i.list)).join('');
  return `<!doctype html><html><head><meta charset="utf-8">${BASE_STYLE}</head><body>${body}${FIT_ONE_PAGE_SCRIPT}</body></html>`;
}

/** כמה דוחות מלאים במסמך HTML אחד — כל דוח מתחיל בעמוד חדש. */
export function reportsPdfHtml(
  sections: {
    employee: User;
    report: MonthlyReport;
    days: DayDetail[];
    signatureDataUrl?: string;
    sickNotes: SickNote[];
    attachments?: ReportFile[];
    lateCompletions?: LateCompletion[];
  }[]
): string {
  const body = sections
    .map(
      (s, idx) =>
        `<div${idx > 0 ? ' style="page-break-before: always;"' : ''}>${reportSectionHtml(s.employee, s.report, s.days, s.signatureDataUrl, s.sickNotes, s.attachments, s.lateCompletions)}</div>`
    )
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8">${BASE_STYLE}</head><body>${body}${FIT_ONE_PAGE_SCRIPT}</body></html>`;
}

/**
 * מכווץ כל דוח (zoom) שגבוה מעמוד A4 אחד — רץ ב-Chrome לפני יצירת ה-PDF. 1015px = 297 מ"מ פחות
 * שוליים של 12 מ"מ למעלה ולמטה, עם מרווח ביטחון.
 */
const FIT_ONE_PAGE_SCRIPT = `<script>
  window.addEventListener('load', function () {
    document.querySelectorAll('.report-page').forEach(function (el) {
      var h = el.getBoundingClientRect().height;
      if (h > 1015) el.style.zoom = (1015 / h).toFixed(3);
    });
  });
</script>`;

/** 5 → "5 שעות", 2.5 → "2.5 שעות" — במפורש "שעות", כדי שלא ייקרא כסכום בשקלים. */
export function formatHours(hours: number): string {
  return `${Number(hours.toFixed(2))} שעות`;
}

export type SpecialRateDetail = { date: string; hours: number; notes: string | null };

/** "4/10: 5 שעות ב-120 ש״ח" — הפירוט שהמורה רשמה לכל יום בשכר שונה, לחשבת השכר. */
function specialRateDetailsHtml(details: SpecialRateDetail[] = []): string {
  return details
    .map(
      (d) =>
        `<div style="font-size:8.5px;font-weight:normal">${Number(d.date.slice(8, 10))}/${Number(d.date.slice(5, 7))}: ${
          d.notes ? escapeHtml(d.notes) : formatHours(d.hours)
        }</div>`
    )
    .join('');
}

export function summaryPdfHtml(
  month: string,
  reports: (MonthlyReport & { employee: User })[],
  newFlags?: Map<string, { isNewEmployee: boolean; hasNewContract: boolean }>,
  specialRateDetails?: Map<string, SpecialRateDetail[]>,
  lateMap?: Map<string, LateCompletion[]>
): string {
  const byDept = new Map<string, (MonthlyReport & { employee: User })[]>();
  for (const r of reports) {
    const dep = r.department || r.employee.department || 'ללא מחלקה';
    if (!byDept.has(dep)) byDept.set(dep, []);
    byDept.get(dep)!.push(r);
  }

  const sections = Array.from(byDept.entries())
    .map(([dep, list]) => {
      const rows = list
        .map((r) => {
          const flag = newFlags?.get(r.employeeId);
          const late = lateMap?.get(r.employeeId) || [];
          const isFlagged =
            r.specialRateHours > 0 || flag?.isNewEmployee || flag?.hasNewContract || late.length > 0 || !!r.adminNote?.trim() || r.employee.lastWorkMonth === r.month;
          const noteBadges = [
            flag?.isNewEmployee ? '<span class="special-badge">★</span> עובד/ת חדשה' : '',
            flag?.hasNewContract ? '<span class="special-badge">★</span> חוזה חדש' : '',
            r.employee.lastWorkMonth && r.employee.lastWorkMonth === r.month ? '<b>🔚 החודש האחרון</b>' : '',
            r.adminNote?.trim() ? `<b>הערת מזכירות:</b> ${escapeHtml(r.adminNote.trim())}` : '',
            ...late.map(
              (c) =>
                `<span class="special-badge">+</span> השלמה ל${monthLabelHe(c.forMonth)}: ${lateDays(c).length} ימים, ${formatHours(lateDays(c).reduce((s, d) => s + d.hours, 0))} — הפרשים, לא בסה"כ (${c.status === LATE_STATUS.approved ? 'אושרה' : 'ממתינה לאישור'})`
            ),
          ]
            .filter(Boolean)
            .join(' · ');
          return `<tr class="${isFlagged ? 'special-row' : ''}">
        <td>${r.employee.name}${r.employee.employmentType === 'נגד קבלה' ? '<br><b style="color:#6d28d9">💳 בקבלות — לא לשכר</b>' : ''}</td><td>${r.status}</td><td>${r.totalWorkDays}</td>
        <td>${r.totalHours.toFixed(2)}${isTeacher(r.employee) ? `<br><small>${academicHours(r.totalHours).toFixed(2)} אקד'</small>` : ''}</td><td>${r.totalOvertime.toFixed(2)}</td>
        <td>${r.sickDays}</td><td>${r.vacationDays}</td><td>${r.absenceDays}</td>
        <td>${
          r.specialRateHours > 0
            ? `<span class="special-badge">₪</span> ${formatHours(r.specialRateHours)}${specialRateDetailsHtml(specialRateDetails?.get(r.employeeId))}`
            : '—'
        }</td>
        <td>${noteBadges || '—'}</td>
      </tr>`;
        })
        .join('');
      return `<h2>${dep}</h2>
      <table>
        <thead><tr><th>שם</th><th>סטטוס</th><th>ימי עבודה</th><th>שעות</th><th>עודפות</th><th>מחלה</th><th>חופשה</th><th>העדרות</th><th>⚠ שכר שונה</th><th>⚠ הערה</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
    })
    .join('');

  return `<!doctype html><html><head><meta charset="utf-8">${BASE_STYLE}</head><body>
    <h1>סיכום נוכחות עובדים — ${month}</h1>
    ${sections}
  </body></html>`;
}
