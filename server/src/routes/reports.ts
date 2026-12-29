import { Router } from 'express';
import { randomUUID } from 'crypto';
import { prisma } from '../lib/prisma';
import { getAttendanceSnapshot } from '../lib/attendanceSnapshot';
import { getDigestRecipients, setDigestRecipients, sendDigest } from '../lib/attendanceDigest';
import { monthLockError, isMonthClosed } from '../lib/monthLock';
import { requireAuth, requireAdmin, requireAdminOrAttendanceManager, requireSnapshotAccess } from '../middleware/auth';
import { buildMonthDetail } from '../lib/monthlyReport';
import { hasPendingContracts } from '../lib/contracts';
import { getMissingStudentAttendanceDates } from '../lib/teacherAttendanceCheck';
import { missingStudentDatesForSubmit } from '../lib/studentAttendanceExemptions';
import { missingEvaluationsCount } from '../lib/evaluations';
import { renderHtmlToPdf, htmlToPdfBuffer, mergePdfs, savePdf } from '../lib/pdf';
import { reportPdfHtml, reportsPdfHtml, summaryPdfHtml, lateCompletionsOnlyPdfHtml, SpecialRateDetail } from '../lib/pdfTemplates';
import { loadSickNotes, loadReportAttachments } from '../lib/sickNotes';
import multer from 'multer';
import { DayDetail } from '../lib/monthlyReport';
import { MonthlyReport, User, LateCompletion } from '@prisma/client';
import { sendMonthlyReminders, getReminderStatus, sendTestReminder } from '../lib/monthlyReminder';
import { completionsForReport, completionsByEmployee, LATE_STATUS } from '../lib/lateCompletion';

const router = Router();
router.use(requireAuth);

/** מצב התזכורת האוטומטית: האם המייל מוגדר, מתי נשלח לאחרונה, מתי השליחה הבאה ולכמה עובדות. */
router.get('/reminderStatus', requireAdmin, async (req, res) => {
  try {
    res.json(await getReminderStatus());
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה' });
  }
});

/** מייל בדיקה עם נוסח התזכורת — לכתובת שנבחרה (ברירת מחדל: המייל של המנהלת המחוברת). */
router.post('/sendTestReminder', requireAdmin, async (req, res) => {
  try {
    const me = await prisma.user.findUnique({ where: { id: req.user!.id } });
    const to = (req.body?.to as string)?.trim() || me?.email;
    if (!to) return res.status(400).json({ error: 'יש לרשום כתובת מייל לבדיקה' });
    await sendTestReminder(to, me?.name || req.user!.name);
    res.json({ success: true, to });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שליחת מייל הבדיקה נכשלה' });
  }
});

/** שליחה ידנית (בדיקה, או תזכורת חד-פעמית מחוץ ללוח הזמנים האוטומטי). */
router.post('/sendMonthlyReminders', requireAdmin, async (req, res) => {
  try {
    const result = await sendMonthlyReminders();
    res.json({ success: true, ...result });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בשליחת תזכורות' });
  }
});

/**
 * מי מהעובדים הפעילים היא "עובדת חדשה" (נוצרה החודש הזה) או שיש לה "חוזה חדש" (הועלה או
 * נחתם החודש הזה) — בשביל לסמן לחשבת השכר שיש כאן משהו שכדאי לבדוק, בדוח על-המסך וב-PDF.
 */
async function getNewEmployeeContractFlags(
  month: string
): Promise<Map<string, { isNewEmployee: boolean; hasNewContract: boolean }>> {
  const inMonth = (d: Date | null) => !!d && d.toISOString().slice(0, 7) === month;

  const [employees, contracts] = await Promise.all([
    prisma.user.findMany({ select: { id: true, createdAt: true } }),
    prisma.contract.findMany({ select: { employeeId: true, uploadedAt: true, signedAt: true } }),
  ]);

  const newContractByEmployee = new Set<string>();
  for (const c of contracts) {
    if (inMonth(c.uploadedAt) || inMonth(c.signedAt)) newContractByEmployee.add(c.employeeId);
  }

  const flags = new Map<string, { isNewEmployee: boolean; hasNewContract: boolean }>();
  for (const e of employees) {
    flags.set(e.id, {
      isNewEmployee: inMonth(e.createdAt),
      hasNewContract: newContractByEmployee.has(e.id),
    });
  }
  return flags;
}

/**
 * דוח PDF של עובד/ת אחת, כולל אישורי המחלה שהעלתה: תמונות מוטמעות בדוח עצמו, ואישורים
 * שהועלו כ-PDF מצורפים כעמודים נוספים מיד אחרי הדוח.
 */
export async function buildReportPdf(
  employee: User,
  report: MonthlyReport,
  days: DayDetail[],
  signatureDataUrl?: string
): Promise<Buffer> {
  const sickNotes = await loadSickNotes(days);
  const attachments = await loadReportAttachments(report.id);
  const late = await completionsForReport(employee.id, report.month);
  const reportPdf = await htmlToPdfBuffer(reportPdfHtml(employee, report, days, signatureDataUrl, sickNotes, attachments, late));
  const attachedPdfs = [...sickNotes, ...attachments].flatMap((n) => (n.kind === 'pdf' ? [n.data] : []));
  return attachedPdfs.length ? mergePdfs([reportPdf, ...attachedPdfs]) : reportPdf;
}

/**
 * כמה דוחות לקובץ אחד, כל דוח עם אישורי המחלה שלו מיד אחריו. רינדור לכל דוח בנפרד איטי מדי
 * כשיש עשרות מורות (הבקשה נחתכת לפני שהקובץ מוכן), אז מרנדרים רצף דוחות כמסמך אחד, ומפצלים
 * רק אחרי דוח שיש לו אישור מחלה בקובץ PDF — כדי לצרף את עמודי האישור מיד אחריו.
 */
async function buildCombinedReportsPdf(
  sections: { employee: User; report: MonthlyReport; days: DayDetail[] }[]
): Promise<Buffer> {
  const buffers: Buffer[] = [];
  let pending: Parameters<typeof reportsPdfHtml>[0] = [];
  const flush = async () => {
    if (!pending.length) return;
    buffers.push(await htmlToPdfBuffer(reportsPdfHtml(pending)));
    pending = [];
  };

  // מסמך אחד עם עשרות דוחות (ותמונות אישורים) מכביד על הזיכרון של השרת עד שהוא קורס (502) —
  // מרנדרים בקבוצות קטנות, ודוח עם תמונות כבדות מרונדר לבד.
  let pendingImageBytes = 0;
  for (const { employee, report, days } of sections) {
    const sickNotes = await loadSickNotes(days);
    const attachments = await loadReportAttachments(report.id);
    const lateCompletions = await completionsForReport(employee.id, report.month);
    const imageBytes = [...sickNotes, ...attachments].reduce((s, n) => s + (n.kind === 'image' ? n.dataUrl.length : 0), 0);
    if (pending.length && pendingImageBytes + imageBytes > 1_500_000) {
      await flush();
      pendingImageBytes = 0;
    }
    pending.push({ employee, report, days, signatureDataUrl: report.employeeSignature || undefined, sickNotes, attachments, lateCompletions });
    pendingImageBytes += imageBytes;
    const attachedPdfs = [...sickNotes, ...attachments].flatMap((n) => (n.kind === 'pdf' ? [n.data] : []));
    if (attachedPdfs.length) {
      await flush();
      pendingImageBytes = 0;
      buffers.push(...attachedPdfs);
    } else if (pending.length >= 4 || pendingImageBytes > 1_500_000) {
      await flush();
      pendingImageBytes = 0;
    }
  }
  await flush();
  return mergePdfs(buffers);
}

/**
 * לכל עובד/ת — הימים בחודש שסומנו "שכר שונה", עם השעות והפירוט שנרשם (למשל "5 שעות ב-120 ש״ח"),
 * כדי שחשבת השכר תראה בסיכום מה בדיוק התעריף ולא רק כמה שעות. אותם סוגי ימים שנספרים בסיכום.
 */
async function getSpecialRateDetails(month: string): Promise<Map<string, SpecialRateDetail[]>> {
  const records = await prisma.attendanceRecord.findMany({
    where: { date: { startsWith: month }, hasSpecialRate: true, type: { in: ['רגיל', 'חצי יום'] } },
    select: { employeeId: true, date: true, totalHours: true, notes: true },
    orderBy: { date: 'asc' },
  });
  const byEmployee = new Map<string, SpecialRateDetail[]>();
  for (const r of records) {
    if (!byEmployee.has(r.employeeId)) byEmployee.set(r.employeeId, []);
    byEmployee.get(r.employeeId)!.push({ date: r.date, hours: r.totalHours, notes: r.notes });
  }
  return byEmployee;
}

function targetUserId(req: any): string {
  const canManage = req.user.role === 'מנהל' || !!req.user.isAttendanceManager;
  return canManage && (req.body?.userId || req.query?.userId) ? req.body?.userId || req.query?.userId : req.user.id;
}

/**
 * דוח שהוגש/אושר "קפוא" — הסכומים לא מתעדכנים מעצמם, כדי שיתאימו למה שהעובדת חתמה עליו.
 * force = ההנהלה ערכה ימים בתוך הדוח, ואז מחשבים מחדש את הסכומים (הסטטוס והחתימה נשארים).
 */
async function calculateAndUpsert(employeeId: string, month: string, force = false) {
  const employee = await prisma.user.findUniqueOrThrow({ where: { id: employeeId } });
  const existing = await prisma.monthlyReport.findUnique({ where: { employeeId_month: { employeeId, month } } });
  if (existing && existing.status !== 'טיוטה' && !force) {
    return { report: existing, days: (await buildMonthDetail(employee, month)).days };
  }

  const { days, totals } = await buildMonthDetail(employee, month);
  const report = await prisma.monthlyReport.upsert({
    where: { employeeId_month: { employeeId, month } },
    create: { employeeId, month, ...totals, status: 'טיוטה', department: employee.department },
    // טיוטה בלי מחלקה (דוחות ישנים) — מקבלת את המחלקה הנוכחית; דוח שכבר יש לו מחלקה לא משתנה
    update: { ...totals, ...(existing && !existing.department ? { department: employee.department } : {}) },
  });
  return { report, days };
}

router.post('/calculateMonthlyReport', async (req, res) => {
  try {
    const employeeId = targetUserId(req);
    const { month } = req.body as { month: string };
    if (!month) return res.status(400).json({ error: 'חסר חודש' });
    const { report } = await calculateAndUpsert(employeeId, month);
    res.json({ success: true, reportId: report.id });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בחישוב הדוח' });
  }
});

router.get('/getMonthlyReport', async (req, res) => {
  try {
    const employeeId = targetUserId(req);
    const month = (req.query.month as string) || new Date().toISOString().slice(0, 7);
    const canManage = req.user!.role === 'מנהל' || !!req.user!.isAttendanceManager;
    const { report, days } = await calculateAndUpsert(employeeId, month, canManage && req.query.recalc === '1');
    const employee = await prisma.user.findUniqueOrThrow({ where: { id: employeeId } });

    let missingReceipt = false;
    if (employee.employmentType === 'נגד קבלה') {
      const hasReceipt = await prisma.receipt.findFirst({ where: { employeeId, month } });
      missingReceipt = !hasReceipt;
    }

    const attachments = await prisma.reportAttachment.findMany({
      where: { reportId: report.id },
      select: ATTACHMENT_SELECT,
      orderBy: { createdAt: 'asc' },
    });

    const late = await completionsForReport(employeeId, month);
    res.json({
      lateCompletions: late.map(({ signature, ...c }) => c),
      report,
      days,
      missingHours: Math.round(days.reduce((s, d) => s + (d.missingHours || 0), 0) * 100) / 100,
      employeeName: employee.name,
      employeeRole: employee.role,
      employmentType: employee.employmentType,
      isLastMonth: !!employee.lastWorkMonth && employee.lastWorkMonth === month,
      missingReceipt,
      attachments,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת הדוח' });
  }
});

router.post('/submitMonthlyReport', async (req, res) => {
  try {
    const { reportId, signatureDataUrl, employeeNote } = req.body as {
      reportId: string;
      signatureDataUrl: string;
      employeeNote?: string;
    };
    if (!signatureDataUrl) return res.status(400).json({ error: 'חובה לצרף חתימה' });

    const report = await prisma.monthlyReport.findUnique({ where: { id: reportId } });
    if (!report) return res.status(404).json({ error: 'דוח לא נמצא' });
    if (report.employeeId !== req.user!.id && req.user!.role !== 'מנהל') {
      return res.status(403).json({ error: 'אין הרשאה' });
    }

    if (await hasPendingContracts(report.employeeId)) {
      return res.status(403).json({ error: 'יש חוזים ממתינים לחתימה — יש לחתום לפני הגשה' });
    }

    const lockErr = await monthLockError(req.user, report.employeeId, report.month);
    if (lockErr) return res.status(403).json({ error: lockErr });

    const sickRecordsMissingNote = await prisma.attendanceRecord.findFirst({
      where: { employeeId: report.employeeId, date: { startsWith: report.month }, type: 'מחלה', sickNoteUrl: null },
    });
    if (sickRecordsMissingNote) {
      return res.status(400).json({ error: `חסר אישור מחלה לתאריך ${sickRecordsMissingNote.date}` });
    }

    const employee = await prisma.user.findUniqueOrThrow({ where: { id: report.employeeId } });

    // עובדת "נגד קבלה" (לא שכירה רגילה) — לא ניתן להגיש דוח חודשי בלי שהעלתה קבלה לחודש הזה,
    // אחרת חשבת השכר לא יכולה לשלם לה כלל.
    if (employee.employmentType === 'נגד קבלה') {
      const hasReceipt = await prisma.receipt.findFirst({
        where: { employeeId: employee.id, month: report.month },
      });
      if (!hasReceipt) {
        return res.status(400).json({ error: 'עובדת נגד קבלה — יש להעלות קבלה לחודש הזה לפני הגשת הדוח' });
      }
    }

    if (employee.role === 'מורה' && employee.trackLessons) {
      try {
        const missingDates = await missingStudentDatesForSubmit(employee.id, employee.name, report.month);
        if (missingDates.length > 0) {
          return res.status(400).json({
            error: `יש להשלים נוכחות תלמידות לפני הגשת הדוח, לתאריכים: ${missingDates.join(', ')}`,
          });
        }
      } catch {
        /* אם Airtable לא מוגדר/נכשל — לא חוסמים, כדי לא לנעול משתמשים כשהאינטגרציה לא זמינה */
      }
    }

    // הערכה כללית לכל התלמידות — רק בחודש שההנהלה קבעה (lib/evaluations.ts)
    {
      let missing = 0;
      try {
        missing = await missingEvaluationsCount(employee, report.month);
      } catch {
        /* תקלה ב-Airtable — לא חוסמים, כמו בבדיקת נוכחות התלמידות */
      }
      if (missing > 0) {
        return res.status(400).json({
          error: `יש למלא הערכה כללית לכל התלמידות לפני הגשת הדוח (חסרות ${missing}). נכנסים מדף הבית ← "הערכה כללית".`,
        });
      }
    }

    const updated = await prisma.monthlyReport.update({
      where: { id: reportId },
      data: {
        status: 'הוגש',
        submittedAt: new Date(),
        employeeSignature: signatureDataUrl,
        employeeNote: typeof employeeNote === 'string' && employeeNote.trim() ? employeeNote.trim().slice(0, 2000) : null,
      },
    });

    res.json({ success: true, report: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בהגשת הדוח' });
  }
});

// ---------- קבצים שהעובד/ת מצרפ/ת לדוח לחשבת השכר ----------

const ATTACHMENT_SELECT = { id: true, fileName: true, fileMime: true, createdAt: true } as const;
const attachmentUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const ALLOWED_ATTACHMENT = /^(image\/|application\/pdf$|application\/msword$|application\/vnd\.openxmlformats-officedocument\.|application\/vnd\.ms-excel$)/;

const canManageReports = (req: any) => req.user.role === 'מנהל' || !!req.user.isAttendanceManager;

/** העובד/ת עצמה כל עוד הדוח בטיוטה, או הנהלה/מזכירת נוכחות בכל שלב. */
async function reportForFileChange(req: any, reportId: string) {
  const report = await prisma.monthlyReport.findUnique({ where: { id: reportId } });
  if (!report) throw Object.assign(new Error('דוח לא נמצא'), { status: 404 });
  const lockErr = await monthLockError(req.user, report.employeeId, report.month);
  if (lockErr) throw Object.assign(new Error(lockErr), { status: 403 });
  if (canManageReports(req)) return report;
  if (report.employeeId !== req.user.id) throw Object.assign(new Error('אין הרשאה'), { status: 403 });
  if (report.status !== 'טיוטה') throw Object.assign(new Error('הדוח כבר הוגש — אי אפשר לשנות את הקבצים'), { status: 400 });
  return report;
}

router.post('/:reportId/attachments', attachmentUpload.single('file'), async (req, res) => {
  try {
    const report = await reportForFileChange(req, req.params.reportId);
    if (!req.file) return res.status(400).json({ error: 'לא נבחר קובץ' });
    if (!ALLOWED_ATTACHMENT.test(req.file.mimetype)) {
      return res.status(400).json({ error: 'אפשר לצרף תמונה, PDF, Word או Excel' });
    }
    // שמות קבצים בעברית מגיעים מ-multer בקידוד latin1
    const fileName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
    const attachment = await prisma.reportAttachment.create({
      data: { reportId: report.id, fileData: req.file.buffer, fileMime: req.file.mimetype, fileName },
      select: ATTACHMENT_SELECT,
    });
    res.json({ success: true, attachment });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || 'שגיאה בהעלאת הקובץ' });
  }
});

router.get('/attachments/:id', async (req, res) => {
  try {
    const file = await prisma.reportAttachment.findUnique({
      where: { id: req.params.id },
      include: { report: { select: { employeeId: true } } },
    });
    if (!file) return res.status(404).json({ error: 'קובץ לא נמצא' });
    if (file.report.employeeId !== req.user!.id && !canManageReports(req)) return res.status(403).json({ error: 'אין הרשאה' });
    res.set('Content-Type', file.fileMime);
    res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.fileName)}`);
    res.send(Buffer.from(file.fileData));
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת הקובץ' });
  }
});

router.delete('/attachments/:id', async (req, res) => {
  try {
    const file = await prisma.reportAttachment.findUnique({ where: { id: req.params.id }, select: { reportId: true } });
    if (!file) return res.status(404).json({ error: 'קובץ לא נמצא' });
    await reportForFileChange(req, file.reportId);
    await prisma.reportAttachment.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || 'שגיאה במחיקת הקובץ' });
  }
});

router.post('/approveReport', requireAdminOrAttendanceManager, async (req, res) => {
  try {
    const { reportId } = req.body as { reportId: string };
    const updated = await prisma.monthlyReport.update({ where: { id: reportId }, data: { status: 'אושר' } });
    res.json({ success: true, report: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה באישור הדוח' });
  }
});

/** פתיחת חודש נעול לעובדת מסוימת (או סגירה מחדש) — רק מנהלת (פנינה רוזנברג / עדינה דראי) */
router.post('/unlockMonth', requireAdmin, async (req, res) => {
  try {
    const { employeeId, month, unlock } = req.body as { employeeId: string; month: string; unlock: boolean };
    if (!employeeId || !/^\d{4}-\d{2}$/.test(month || '')) return res.status(400).json({ error: 'חסרים פרטים' });
    if (unlock) {
      await prisma.monthUnlock.upsert({
        where: { employeeId_month: { employeeId, month } },
        create: { employeeId, month, unlockedBy: req.user!.name },
        update: { unlockedBy: req.user!.name },
      });
    } else {
      await prisma.monthUnlock.deleteMany({ where: { employeeId, month } });
    }
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה' });
  }
});

// ---------- תמונת מצב: נוכחות תלמידות לפי מורה ----------

// החישוב לוקח כמה שניות (שליפת הנוכחות מ-Airtable) — שומרים את התוצאה כמה דקות לאותו טווח
const snapshotCache = new Map<string, { at: number; data: Awaited<ReturnType<typeof getAttendanceSnapshot>> }>();

router.get('/attendanceSnapshot', requireSnapshotAccess, async (req, res) => {
  try {
    const from = String(req.query.from || '');
    const to = String(req.query.to || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) {
      return res.status(400).json({ error: 'יש לבחור טווח תאריכים' });
    }
    const key = `${from}|${to}`;
    const hit = snapshotCache.get(key);
    if (hit && Date.now() - hit.at < 5 * 60 * 1000 && req.query.fresh !== '1') return res.json(hit.data);
    const data = await getAttendanceSnapshot(from, to);
    snapshotCache.set(key, { at: Date.now(), data });
    res.json(data);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בחישוב תמונת המצב' });
  }
});

/** מי מקבלת את המייל השבועי — ורשימת העובדות עם מייל לבחירה */
router.get('/attendanceDigest', requireSnapshotAccess, async (_req, res) => {
  try {
    const [recipients, users] = await Promise.all([
      getDigestRecipients(),
      prisma.user.findMany({ where: { isActive: true, email: { not: null } }, select: { id: true, name: true, email: true }, orderBy: { name: 'asc' } }),
    ]);
    res.json({ recipients, users });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה' });
  }
});

router.post('/attendanceDigest', requireSnapshotAccess, async (req, res) => {
  try {
    const { recipients } = req.body as { recipients?: string[] };
    await setDigestRecipients(Array.isArray(recipients) ? recipients.map(String) : []);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בשמירה' });
  }
});

/** שליחת המייל עכשיו — לבדיקה (רק אליי) או לכל הנמענות */
router.post('/attendanceDigest/send', requireSnapshotAccess, async (req, res) => {
  try {
    const { test } = req.body as { test?: boolean };
    if (test) {
      if (!req.user!.email) return res.status(400).json({ error: 'אין לך כתובת מייל במערכת' });
      await sendDigest(req.user!.email);
      return res.json({ success: true, sent: 1, to: req.user!.email });
    }
    res.json({ success: true, sent: await sendDigest() });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בשליחה' });
  }
});

/** סימון "שכר הוכן" (או ביטול הסימון) — כדי לדעת למי כבר הוכנה משכורת, ולהתריע על שינוי אחרי זה */
router.post('/markPayrollDone', requireAdminOrAttendanceManager, async (req, res) => {
  try {
    const { reportId, done } = req.body as { reportId: string; done: boolean };
    const updated = await prisma.monthlyReport.update({
      where: { id: reportId },
      data: done ? { payrollDoneAt: new Date(), payrollDoneBy: req.user!.name } : { payrollDoneAt: null, payrollDoneBy: null },
    });
    res.json({ success: true, report: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בסימון' });
  }
});

/**
 * חישוב מחדש של דוח שכבר הוגש/אושר — למשל אחרי שהמורה תיקנה ימים בבקשת ההנהלה. הסכומים
 * מתעדכנים לפי הימים כמו שהם עכשיו; הסטטוס והחתימה נשארים.
 */
router.post('/recalculateReport', requireAdminOrAttendanceManager, async (req, res) => {
  try {
    const { reportId } = req.body as { reportId: string };
    const before = await prisma.monthlyReport.findUnique({ where: { id: reportId } });
    if (!before) return res.status(404).json({ error: 'דוח לא נמצא' });
    const { report } = await calculateAndUpsert(before.employeeId, before.month, true);
    res.json({ success: true, before: before.totalHours, after: report.totalHours });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בחישוב מחדש' });
  }
});

/** ביטול הגשה/אישור — מחזיר דוח לטיוטה, כדי שאפשר יהיה לתקן ולהגיש מחדש (או פשוט לבטל הגשת בדיקה). */
router.post('/revertReportToDraft', requireAdminOrAttendanceManager, async (req, res) => {
  try {
    const { reportId } = req.body as { reportId: string };
    const updated = await prisma.monthlyReport.update({
      where: { id: reportId },
      data: { status: 'טיוטה', employeeSignature: null },
    });
    res.json({ success: true, report: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בביטול ההגשה' });
  }
});

/** דוח של מחלקה — לפי המחלקה שנשמרה בדוח; דוח ישן בלי מחלקה — לפי המחלקה של העובד/ת */
function reportInDept(department: string) {
  return { OR: [{ department }, { department: null, employee: { department } }] };
}

/** הערת המזכירה / ההנהלה לדוח — מופיעה בהדפסת הדוח, ב-PDF ובסיכום. ריק = מחיקה */
router.post('/adminNote', requireAdminOrAttendanceManager, async (req, res) => {
  try {
    const { reportId, note } = req.body as { reportId: string; note?: string };
    const text = String(note || '').trim().slice(0, 2000) || null;
    const report = await prisma.monthlyReport.update({ where: { id: String(reportId) }, data: { adminNote: text } });
    res.json({ success: true, adminNote: report.adminNote });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בשמירת ההערה' });
  }
});

router.get('/getAllReports', requireAdminOrAttendanceManager, async (req, res) => {
  try {
    const month = (req.query.month as string) || new Date().toISOString().slice(0, 7);
    // עובדת "חודשי" (משכורת גלובלית) לא צריכה להגיש דוח שעות בכלל — השכר שלה לא תלוי בשעות.
    // לא נספרת כ"חסרה" ולא בסך העובדים הנדרשים, כדי שהתצוגה תשקף רק מי שבאמת צריכה להגיש.
    // שימי לב: ב-SQL "not 'חודשי'" מדלג גם על עובדות בלי סוג העסקה (NULL) — לכן ה-OR.
    // מי שסומנה "לא חייבת דוח שעות" — ברשימת העובדים בלבד, לא בדוחות
    const employees = await prisma.user.findMany({
      // עובדת "חודשי" שבכל זאת מדווחת נוכחות בחודש הזה — כן מופיעה (אחרת היא נעלמת מהדוחות עד שתפתח דוח)
      where: {
        isActive: true,
        noHoursReport: false,
        OR: [
          { employmentType: null },
          { employmentType: { not: 'חודשי' } },
          { attendanceRecords: { some: { date: { startsWith: month } } } },
        ],
      },
    });
    const reports = await prisma.monthlyReport.findMany({
      where: { month, employee: { noHoursReport: false } },
      include: { employee: true, attachments: { select: ATTACHMENT_SELECT, orderBy: { createdAt: 'asc' } } },
    });

    const reportedIds = new Set(reports.map((r) => r.employeeId));
    const missingEmployees = employees
      .filter((e) => !reportedIds.has(e.id))
      .map((e) => ({ id: e.id, name: e.name, lastName: e.lastName, department: e.department, employmentType: e.employmentType, employeeStatus: e.employeeStatus, statusSince: e.statusSince, lastWorkMonth: e.lastWorkMonth }));

    const summary = {
      totalEmployees: employees.length,
      submitted: reports.filter((r) => r.status === 'הוגש').length,
      approved: reports.filter((r) => r.status === 'אושר').length,
      draft: reports.filter((r) => r.status === 'טיוטה').length,
      missing: missingEmployees.length,
    };

    const flags = await getNewEmployeeContractFlags(month);

    // קבלות שהוגשו וממתינות לאישור — כדי שהנהלת החשבונות תראה בסיכום הדוחות אצל איזו מורה מחכות קבלות.
    // כל הקבלות הממתינות של העובד/ת (לא רק של החודש המוצג), כי קבלה ישנה שנשכחה חשובה לא פחות.
    const pendingGroups = await prisma.receipt.groupBy({
      by: ['employeeId'],
      where: { status: 'ממתין' },
      _count: { _all: true },
    });
    const pendingByEmployee = new Map(pendingGroups.map((g) => [g.employeeId, g._count._all]));
    const pendingEmployees = await prisma.user.findMany({
      where: { id: { in: [...pendingByEmployee.keys()] } },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    const pendingReceipts = pendingEmployees.map((e) => ({ id: e.id, name: e.name, count: pendingByEmployee.get(e.id)! }));

    const specialRateDetails = await getSpecialRateDetails(month);
    const lateMap = await completionsByEmployee(month);

    // השינוי האחרון בימי הנוכחות של החודש (הוספה / עריכה / מחיקה) — להתראה על שינוי אחרי הגשה / הכנת שכר
    const changes = await prisma.attendanceRecord.groupBy({
      by: ['employeeId'],
      where: { employeeId: { in: reports.map((r) => r.employeeId) }, date: { startsWith: month } },
      _max: { updatedAt: true },
    });
    const lastEdit = new Map(changes.map((c) => [c.employeeId, c._max.updatedAt]));
    const lastChange = (r: (typeof reports)[number]) => {
      const t = [lastEdit.get(r.employeeId), r.attendanceDeletedAt].filter(Boolean).map((d) => d!.getTime());
      return t.length ? new Date(Math.max(...t)) : null;
    };
    // דקה של סבילות — שמירה אחרונה רגע לפני ההגשה עצמה
    const isAfter = (a: Date | null, b: Date | null) => !!a && !!b && a.getTime() > b.getTime() + 60_000;

    const reportsWithFlags = reports.map((r) => ({
      ...r,
      // דוחות שהוגשו לפני שנשמר תאריך הגשה — התאריך המשוער הוא העדכון האחרון של הדוח
      submittedAt: r.submittedAt || (r.status !== 'טיוטה' ? r.updatedAt : null),
      submittedAtEstimated: !r.submittedAt && r.status !== 'טיוטה',
      lastAttendanceChange: lastChange(r),
      changedAfterSubmit: r.status !== 'טיוטה' && isAfter(lastChange(r), r.submittedAt || r.updatedAt),
      changedAfterPayroll: isAfter(lastChange(r), r.payrollDoneAt),
      ...(flags.get(r.employeeId) || { isNewEmployee: false, hasNewContract: false }),
      pendingReceipts: pendingByEmployee.get(r.employeeId) || 0,
      specialRateDetails: specialRateDetails.get(r.employeeId) || [],
      lateCompletions: (lateMap.get(r.employeeId) || []).map((c) => ({ id: c.id, forMonth: c.forMonth, status: c.status })),
    }));

    const unlocks = await prisma.monthUnlock.findMany({ where: { month } });
    res.json({
      monthClosed: isMonthClosed(month),
      unlocked: unlocks.map((u) => ({ employeeId: u.employeeId, by: u.unlockedBy, at: u.createdAt })),
      reports: reportsWithFlags,
      missingEmployees,
      pendingReceipts,
      summary: { ...summary, pendingReceipts: pendingReceipts.reduce((s, p) => s + p.count, 0) },
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת הדוחות' });
  }
});

router.post('/exportReportPdf', async (req, res) => {
  try {
    const { reportId, signatureDataUrl } = req.body as { reportId: string; signatureDataUrl?: string };
    const report = await prisma.monthlyReport.findUnique({ where: { id: reportId } });
    if (!report) return res.status(404).json({ error: 'דוח לא נמצא' });
    if (report.employeeId !== req.user!.id && req.user!.role !== 'מנהל') {
      return res.status(403).json({ error: 'אין הרשאה' });
    }
    const employee = await prisma.user.findUniqueOrThrow({ where: { id: report.employeeId } });
    const { days } = await buildMonthDetail(employee, report.month);

    const pdf = await buildReportPdf(employee, report, days, signatureDataUrl || report.employeeSignature || undefined);
    const { url, filename } = savePdf(pdf, {
      subdir: 'reports',
      filename: `דוח-${employee.name}-${report.month}.pdf`,
    });
    await prisma.monthlyReport.update({ where: { id: reportId }, data: { pdfUrl: url } });
    res.json({ url, filename });
  } catch (err: any) {
    res.status(500).json({ error: pdfErrorMessage(err) });
  }
});

router.get('/exportSummaryPdf', requireAdminOrAttendanceManager, async (req, res) => {
  try {
    const month = (req.query.month as string) || new Date().toISOString().slice(0, 7);
    const department = String(req.query.department || '') || undefined;
    const reports = await prisma.monthlyReport.findMany({
      where: { month, employee: { noHoursReport: false }, ...(department ? reportInDept(department) : {}) },
      include: { employee: true },
    });
    const flags = await getNewEmployeeContractFlags(month);
    const html = summaryPdfHtml(month, reports, flags, await getSpecialRateDetails(month), await completionsByEmployee(month));
    const { url, filename } = await renderHtmlToPdf(html, {
      subdir: 'summaries',
      filename: department ? `סיכום-${department}-${month}.pdf` : `סיכום-${month}.pdf`,
      landscape: true,
    });
    res.json({ url, filename });
  } catch (err: any) {
    res.status(500).json({ error: pdfErrorMessage(err) });
  }
});

/**
 * דוח מלא (פירוט יומי) של כל המורות הפעילות ביחד, בקובץ אחד — כדי שלא יהיה צורך להוציא את
 * הדוח המלא של כל מורה בנפרד אחת-אחת. מורה בלי דוח מחושב לחודש הזה — מחושב ונוצר כטיוטה כאן.
 */
router.get('/exportAllTeacherReportsPdf', requireAdminOrAttendanceManager, async (req, res) => {
  const month = (req.query.month as string) || new Date().toISOString().slice(0, 7);
  const department = String(req.query.department || '') || undefined;
  const jobId = startExportJob(async () => {
    const teachers = await prisma.user.findMany({
      where: { role: 'מורה', isActive: true, noHoursReport: false, ...(department ? { department } : {}) },
      orderBy: { name: 'asc' },
    });
    const sections = [];
    for (const employee of teachers) {
      const { report, days } = await calculateAndUpsert(employee.id, month);
      sections.push({ employee, report, days });
    }
    return savePdf(await buildCombinedReportsPdf(sections), {
      subdir: 'summaries',
      filename: `דוחות-מורות-${month}.pdf`,
    });
  });
  res.json({ jobId });
});

/**
 * קובץ של עשרות דוחות לוקח יותר זמן ממה שהשרת (Render) מחזיק בקשה אחת פתוחה — ואז מתקבלת שגיאה 502.
 * לכן הקובץ נבנה ברקע: הבקשה מחזירה מיד מספר עבודה, והמסך בודק כל כמה שניות אם הקובץ מוכן.
 */
type ExportJob = { status: 'running' | 'done' | 'error'; url?: string; filename?: string; error?: string; startedAt: number };
const exportJobs = new Map<string, ExportJob>();

function startExportJob(build: () => Promise<{ url: string; filename: string }>): string {
  const hourAgo = Date.now() - 60 * 60 * 1000;
  for (const [id, job] of exportJobs) if (job.startedAt < hourAgo) exportJobs.delete(id);
  const id = randomUUID();
  const job: ExportJob = { status: 'running', startedAt: Date.now() };
  exportJobs.set(id, job);
  build()
    .then(({ url, filename }) => Object.assign(job, { status: 'done', url, filename }))
    .catch((err) => {
      console.error('שגיאה בהכנת קובץ הדוחות:', err);
      Object.assign(job, { status: 'error', error: pdfErrorMessage(err) });
    });
  return id;
}

router.get('/exportJob/:id', requireAdminOrAttendanceManager, (req, res) => {
  const job = exportJobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'הכנת הקובץ נקטעה (השרת התאפס באמצע). נא לנסות שוב.' });
  res.json({ status: job.status, url: job.url, filename: job.filename, error: job.error });
});

/**
 * כל הדוחות המלאים של מי שהגישה (הוגש/אושר) לחודש מסוים, בקובץ PDF אחד — כל דוח בעמוד חדש,
 * עם החתימה שלה. טיוטות וחסרות לא נכללות.
 */
router.get('/exportSubmittedReportsPdf', requireAdminOrAttendanceManager, async (req, res) => {
  try {
    const month = (req.query.month as string) || new Date().toISOString().slice(0, 7);
    const department = String(req.query.department || '') || undefined;
    const employeeWhere = { noHoursReport: false, ...(department ? { department } : {}) };
    const reportWhere = { month, status: { in: ['הוגש', 'אושר'] }, employee: { noHoursReport: false }, ...(department ? reportInDept(department) : {}) };
    const count = await prisma.monthlyReport.count({ where: reportWhere });
    if (count === 0) {
      return res.status(400).json({ error: 'אין דוחות שהוגשו לחודש הזה' });
    }
    const jobId = startExportJob(async () => {
      const reports = await prisma.monthlyReport.findMany({
        where: reportWhere,
        include: { employee: true },
        orderBy: { employee: { name: 'asc' } },
      });
      const sections = [];
      for (const { employee, ...report } of reports) {
        const { days } = await buildMonthDetail(employee, month);
        sections.push({ employee, report, days });
      }
      // השלמות מאושרות של עובדות שהדוח החודשי שלהן עוד לא הוגש — בעמודים נפרדים בסוף הקובץ
      const submittedIds = new Set(reports.map((r) => r.employeeId));
      const orphanLate = await prisma.lateCompletion.findMany({
        where: { inMonth: month, status: LATE_STATUS.approved, employeeId: { notIn: [...submittedIds] }, employee: employeeWhere },
        include: { employee: true },
        orderBy: [{ employee: { name: 'asc' } }, { forMonth: 'asc' }],
      });
      const lateByEmployee = new Map<string, { employee: User; list: LateCompletion[] }>();
      for (const { employee, ...c } of orphanLate) {
        if (!lateByEmployee.has(employee.id)) lateByEmployee.set(employee.id, { employee, list: [] });
        lateByEmployee.get(employee.id)!.list.push(c);
      }
      let pdf = await buildCombinedReportsPdf(sections);
      if (lateByEmployee.size) {
        pdf = await mergePdfs([pdf, await htmlToPdfBuffer(lateCompletionsOnlyPdfHtml([...lateByEmployee.values()]))]);
      }
      return savePdf(pdf, {
        subdir: 'summaries',
        filename: `דוחות-שהוגשו-${month}.pdf`,
      });
    });
    res.json({ jobId });
  } catch (err: any) {
    res.status(500).json({ error: pdfErrorMessage(err) });
  }
});

/** רגע ראשון אחרי עליית שרת, לפני שהדפדפן להדפסה סיים להתחמם, יכול עדיין להיכשל ב-timeout — הודעה ברורה עם הנחיה לנסות שוב, במקום טקסט שגיאה טכני. */
function pdfErrorMessage(err: any): string {
  if (String(err?.message || '').includes('Navigation timeout')) {
    return 'ההדפסה עדיין מתחממת אחרי עליית השרת — נסי שוב בעוד כמה שניות';
  }
  return err?.message || 'שגיאה בייצוא PDF';
}

export default router;
