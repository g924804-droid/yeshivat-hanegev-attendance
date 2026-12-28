import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { requireAuth } from '../middleware/auth';
import { buildMonthDetail } from '../lib/monthlyReport';
import { buildReportPdf } from './reports';

/**
 * דוחות הנוכחות של עובדות ממחלקה אחת (למשל יעל אנגל ומיכל רונן — רק "סמינר מעלות"): צפייה, הדוח המלא כ-PDF,
 * ואישור דוח שהוגש. ההרשאה נקבעת לכל עובדת בשדה User.viewDepartment. אין עריכה של ימים.
 */
const router = Router();
router.use(requireAuth);

function deptOf(req: any): string | null {
  return (req.user?.viewDepartment || '').trim() || null;
}

router.get('/me', (req, res) => {
  res.json({ department: deptOf(req) });
});

router.get('/list', async (req, res) => {
  try {
    const department = deptOf(req);
    if (!department) return res.status(403).json({ error: 'אין הרשאה' });
    const month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? String(req.query.month) : new Date().toISOString().slice(0, 7);
    // דוחות שנשמרו במחלקה הזו (גם של מי שעברה מאז למחלקה אחרת), ולא דוחות מתקופה שעבדה במחלקה אחרת
    const reports = await prisma.monthlyReport.findMany({
      where: { month, employee: { noHoursReport: false }, OR: [{ department }, { department: null, employee: { department } }] },
      select: {
        employeeId: true,
        status: true,
        totalWorkDays: true,
        totalHours: true,
        totalLessons: true,
        sickDays: true,
        vacationDays: true,
        absenceDays: true,
        submittedAt: true,
      },
    });
    const employees = await prisma.user.findMany({
      where: { noHoursReport: false, OR: [{ isActive: true, department }, { id: { in: reports.map((r) => r.employeeId) } }] },
      select: { id: true, name: true, role: true, employmentType: true },
      orderBy: { name: 'asc' },
    });
    const byEmp = new Map(reports.map((r) => [r.employeeId, r]));
    res.json({ department, month, employees: employees.map((e) => ({ ...e, report: byEmp.get(e.id) || null })) });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת הדוחות' });
  }
});

/** פירוט יומי של עובדת אחת (בלי לשמור או לחשב מחדש את הדוח) */
router.get('/detail', async (req, res) => {
  try {
    const department = deptOf(req);
    if (!department) return res.status(403).json({ error: 'אין הרשאה' });
    const month = String(req.query.month || '');
    if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ error: 'חסר חודש' });
    const employee = await prisma.user.findUnique({ where: { id: String(req.query.employeeId || '') } });
    if (!employee) return res.status(403).json({ error: 'אין הרשאה לעובדת הזו' });
    const report = await prisma.monthlyReport.findUnique({ where: { employeeId_month: { employeeId: employee.id, month } } });
    if ((report?.department || employee.department) !== department) return res.status(403).json({ error: 'אין הרשאה לעובדת הזו בחודש הזה' });
    const { days, totals } = await buildMonthDetail(employee, month);
    res.json({ name: employee.name, days: days.filter((d) => d.record || d.isAbsence), totals });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת הפירוט' });
  }
});

/** העובדת שייכת למחלקה של המשתמשת? מחזיר את העובדת והדוח של החודש */
async function deptReport(req: any, res: any) {
  const department = deptOf(req);
  if (!department) return void res.status(403).json({ error: 'אין הרשאה' });
  const month = String(req.query.month || req.body?.month || '');
  if (!/^\d{4}-\d{2}$/.test(month)) return void res.status(400).json({ error: 'חסר חודש' });
  const employee = await prisma.user.findUnique({ where: { id: String(req.query.employeeId || req.body?.employeeId || '') } });
  if (!employee) return void res.status(403).json({ error: 'אין הרשאה לעובדת הזו' });
  const report = await prisma.monthlyReport.findUnique({ where: { employeeId_month: { employeeId: employee.id, month } } });
  if (!report) return void res.status(404).json({ error: 'אין דוח לחודש הזה' });
  // לפי המחלקה שנשמרה בדוח — לא רואים דוחות מתקופה שהעובדת הייתה במחלקה אחרת
  if ((report.department || employee.department) !== department) return void res.status(403).json({ error: 'אין הרשאה לדוח הזה' });
  return { employee, report, month };
}

/** הדוח עצמו כ-PDF — כמו שהמנהלת רואה (פירוט יומי, חתימה, אישורי מחלה וקבצים מצורפים) */
router.get('/pdf', async (req, res) => {
  try {
    const found = await deptReport(req, res);
    if (!found) return;
    const { days } = await buildMonthDetail(found.employee, found.month);
    const pdf = await buildReportPdf(found.employee, found.report, days, found.report.employeeSignature || undefined);
    res.set('Content-Type', 'application/pdf');
    res.send(pdf);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בהפקת הדוח' });
  }
});

/** אישור דוח שהוגש — רק לעובדות של המחלקה */
router.post('/approve', async (req, res) => {
  try {
    const found = await deptReport(req, res);
    if (!found) return;
    if (found.report.status !== 'הוגש') return res.status(400).json({ error: found.report.status === 'אושר' ? 'הדוח כבר אושר' : 'אפשר לאשר רק דוח שהוגש' });
    await prisma.monthlyReport.update({ where: { id: found.report.id }, data: { status: 'אושר' } });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה באישור' });
  }
});

export default router;
