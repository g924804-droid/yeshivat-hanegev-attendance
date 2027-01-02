import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { airtableFetch, TABLES } from '../lib/airtable';
import { requireAuth, requireAdmin, requireAdminOrAttendanceManager } from '../middleware/auth';
import { cleanEmail } from '../lib/email';
import { nameKey } from '../lib/evaluations';
import { findFuzzyNameMatch } from './auth';

/** ניקוי תווים נסתרים מכתובת המייל בשמירה (ראו cleanEmail) */
const withCleanEmail = <T extends Record<string, any>>(data: T): T =>
  typeof data.email === 'string' ? { ...data, email: cleanEmail(data.email) || null } : data;

const router = Router();
router.use(requireAuth);

router.get('/getEmployees', requireAdmin, async (req, res) => {
  try {
    const employees = await prisma.user.findMany({ orderBy: { name: 'asc' } });
    res.json({ employees });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת עובדים' });
  }
});

/** רשימה מצומצמת (שם בלבד) לבחירת עובדת בעת מילוי נוכחות עבורה — נגישה גם ל"מזכירת נוכחות", לא רק מנהל מלא. */
router.get('/getEmployeeNames', requireAdminOrAttendanceManager, async (req, res) => {
  try {
    const employees = await prisma.user.findMany({
      where: { isActive: true },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    res.json({ employees });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת רשימת עובדים' });
  }
});

router.post('/addEmployee', requireAdmin, async (req, res) => {
  try {
    const employee = await prisma.user.create({ data: withCleanEmail(req.body) });
    res.json({ success: true, employee });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בהוספת עובד' });
  }
});

router.put('/updateEmployee', requireAdmin, async (req, res) => {
  try {
    const { id, ...data } = req.body;
    const employee = await prisma.user.update({ where: { id }, data: withCleanEmail(data) });
    res.json({ success: true, employee });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בעדכון עובד' });
  }
});

router.delete('/deleteEmployee', requireAdmin, async (req, res) => {
  try {
    const id = (req.query.id as string) || req.body.id;
    await prisma.user.delete({ where: { id } }); // onDelete: Cascade מוחק גם נוכחות/דוחות/קבלות/חוזים
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה במחיקת עובד' });
  }
});

/** מייבא עובדים/מורות מ-Airtable (טבלת סיסמאות + היסטוריית נוכחות) לרשימת העובדים המקומית, כדי שיוכלו להתחבר ולהופיע בנוכחות צוות. */
router.post('/importFromAirtable', requireAdmin, async (req, res) => {
  try {
    const [passwordRecords, attendanceRecords] = await Promise.all([
      airtableFetch(TABLES.passwords),
      airtableFetch(TABLES.employeeAttendance),
    ]);

    const found = new Map<string, { name: string; email?: string }>();

    for (const p of passwordRecords) {
      const name = String(p.fields['שם המשתמש'] || '').trim();
      if (name) found.set(name, { name, ...found.get(name) });
    }
    for (const a of attendanceRecords) {
      const name = String(a.fields['שם עובד'] || '').trim();
      if (!name) continue;
      const email = a.fields['אימייל עובד'] ? String(a.fields['אימייל עובד']).trim() : undefined;
      const existing = found.get(name) || { name };
      found.set(name, { ...existing, email: existing.email || email });
    }

    // השוואה לפי מפתח שם (סדר מילים, רווחים, יי/וו) — אחרת "תמר אמרוסי" נוצרת שוב ליד "אמרוסי תמר"
    // והעובדת מתחילה להיכנס עם הרשומה החדשה והריקה (כך נוצרו כפילויות ב-26/11)
    // וגם לפי מייל ולפי כתיב קרוב ("מלכי כהן" / "מלכה כהן", "ישכרוב" / "יששכרוב") — כך נוצרו כפילויות ב-17/12
    const existingUsers = await prisma.user.findMany({ select: { name: true, email: true } });
    const existingKeys = new Set(existingUsers.map((u) => nameKey(u.name)));
    const existingEmails = new Set(existingUsers.map((u) => (u.email || '').trim().toLowerCase()).filter(Boolean));
    const activeNames = existingUsers.map((u) => ({ name: u.name.replace(/\(כפול[^)]*\)/, '').trim() }));

    const createdNames: string[] = [];
    const similarSkipped: string[] = [];
    for (const { name, email } of found.values()) {
      if (existingKeys.has(nameKey(name))) continue;
      if (email && existingEmails.has(email.trim().toLowerCase())) continue;
      const similar = findFuzzyNameMatch(name, activeNames);
      if (similar) {
        similarSkipped.push(`${name} (דומה ל${similar.name})`);
        continue;
      }
      existingKeys.add(nameKey(name));
      if (email) existingEmails.add(email.trim().toLowerCase());
      await prisma.user.create({
        data: { name, email, role: 'מורה', isActive: true, dailyRequiredHours: 8 },
      });
      createdNames.push(name);
    }

    res.json({ success: true, created: createdNames.length, createdNames, similarSkipped, totalFoundInAirtable: found.size });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בייבוא עובדים' });
  }
});

/** ספר טלפונים — מורות סמינר מאיר הפעילות (מנהלת בלבד: יש כאן ת.ז. וכתובות) */
router.get('/phoneBook', requireAdmin, async (req, res) => {
  try {
    const employees = await prisma.user.findMany({
      where: { isActive: true, role: 'מורה', department: 'סמינר מאיר' },
      select: { id: true, name: true, firstName: true, lastName: true, idNumber: true, address: true, city: true, phone: true, employeeStatus: true, workArea: true },
    });
    res.json({ employees });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת ספר הטלפונים' });
  }
});

/** בדיקת ת.ז. ישראלית (ספרת ביקורת) */
function validIsraeliId(raw: string): boolean {
  if (!/^\d{5,9}$/.test(raw)) return false;
  const id = raw.padStart(9, '0');
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let d = Number(id[i]) * ((i % 2) + 1);
    if (d > 9) d -= 9;
    sum += d;
  }
  return sum % 10 === 0;
}

router.put('/updateMyProfile', async (req, res) => {
  try {
    const { dailyTravelCost, monthlyBusPass } = req.body;
    let idNumber = req.body.idNumber;
    if (idNumber !== undefined) {
      idNumber = String(idNumber || '').replace(/\D/g, '');
      if (!validIsraeliId(idNumber)) return res.status(400).json({ error: 'מספר תעודת זהות לא תקין — יש לבדוק שוב (9 ספרות כולל ספרת ביקורת)' });
    }
    // פרטים לספר הטלפונים — כל שדה שנשלח חייב להיות מלא
    const contact: Record<string, string> = {};
    const labels: Record<string, string> = { firstName: 'שם פרטי', lastName: 'שם משפחה', address: 'כתובת מגורים', city: 'עיר' };
    for (const k of Object.keys(labels)) {
      if (req.body[k] === undefined) continue;
      const v = String(req.body[k] || '').trim().slice(0, 120);
      if (!v) return res.status(400).json({ error: `חסר ${labels[k]}` });
      contact[k] = v;
    }
    if (req.body.phone !== undefined) {
      const digits = String(req.body.phone || '').replace(/\D/g, '').replace(/^972/, '0');
      if (!/^05\d{8}$/.test(digits)) return res.status(400).json({ error: 'מספר פלאפון לא תקין — 10 ספרות שמתחילות ב-05' });
      contact.phone = `${digits.slice(0, 3)}-${digits.slice(3)}`;
    }
    const employee = await prisma.user.update({
      where: { id: req.user!.id },
      data: { idNumber, dailyTravelCost, monthlyBusPass, ...contact },
    });
    res.json({ success: true, employee });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בעדכון פרופיל' });
  }
});

export default router;
