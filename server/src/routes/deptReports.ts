import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { requireAuth } from '../middleware/auth';
import { buildMonthDetail } from '../lib/monthlyReport';

/**
 * צפייה בלבד בדוחות הנוכחות של עובדות ממחלקה אחת (למשל יעל אנגל ומיכל רונן — רק "סמינר מעלות").
 * ההרשאה נקבעת לכל עובדת בשדה User.viewDepartment. אין כאן שום פעולת שינוי, אישור או יצירת דוח.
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
    const employees = await prisma.user.findMany({
      where: { isActive: true, department },
      select: { id: true, name: true, role: true, employmentType: true },
      orderBy: { name: 'asc' },
    });
    const reports = await prisma.monthlyReport.findMany({
      where: { month, employeeId: { in: employees.map((e) => e.id) } },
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
    if (!employee || employee.department !== department) return res.status(403).json({ error: 'אין הרשאה לעובדת הזו' });
    const { days, totals } = await buildMonthDetail(employee, month);
    res.json({ name: employee.name, days: days.filter((d) => d.record || d.isAbsence), totals });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת הפירוט' });
  }
});

export default router;
