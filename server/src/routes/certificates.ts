import { Router } from 'express';
import multer from 'multer';
import { prisma } from '../lib/prisma';
import { requireAuth, requireAdmin } from '../middleware/auth';

/**
 * אישורים לעובדים (אישור העסקה / אישור ותק / אישור כללי) — מנהלת בלבד.
 * הנייר הרשמי והחתימה נשמרים במסד הנתונים (לא בקוד) ונשלחים רק למנהלת המחוברת.
 */
const router = Router();
router.use(requireAuth, requireAdmin);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

router.get('/assets', async (_req, res) => {
  try {
    const rows = await prisma.certificateAsset.findMany({ orderBy: { key: 'asc' } });
    const toUrl = (r: (typeof rows)[number]) => `data:${r.mime};base64,${Buffer.from(r.data).toString('base64')}`;
    const sig = rows.find((r) => r.key === 'signature');
    res.json({ header: rows.filter((r) => r.key.startsWith('header-')).map(toUrl), signature: sig ? toUrl(sig) : '' });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת הנייר הרשמי' });
  }
});

/** החלפת הנייר הרשמי (כותרת) או החתימה — תמונה אחת */
router.post('/assets/:kind', upload.single('file'), async (req, res) => {
  try {
    const kind = req.params.kind;
    if (kind !== 'header' && kind !== 'signature') return res.status(400).json({ error: 'סוג לא מוכר' });
    if (!req.file || !/^image\/(png|jpe?g)$/.test(req.file.mimetype)) return res.status(400).json({ error: 'יש לבחור תמונה (PNG או JPG)' });
    const key = kind === 'header' ? 'header-01' : 'signature';
    if (kind === 'header') await prisma.certificateAsset.deleteMany({ where: { key: { startsWith: 'header-' } } });
    await prisma.certificateAsset.upsert({
      where: { key },
      create: { key, data: req.file.buffer, mime: req.file.mimetype },
      update: { data: req.file.buffer, mime: req.file.mimetype },
    });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בהעלאה' });
  }
});

/** כל העובדים הפעילים, עם הפרטים שצריך לאישור */
router.get('/employees', async (_req, res) => {
  try {
    const employees = await prisma.user.findMany({
      where: { isActive: true },
      select: { id: true, name: true, idNumber: true, role: true, department: true, workArea: true, employmentStart: true },
      orderBy: { name: 'asc' },
    });
    res.json({ employees });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת העובדים' });
  }
});

/** שמירת ת.ז. ותאריך תחילת עבודה של העובד — כדי שבפעם הבאה זה כבר יהיה מולא */
router.put('/employees/:id', async (req, res) => {
  try {
    const data: Record<string, string | null> = {};
    if (req.body.idNumber !== undefined) data.idNumber = String(req.body.idNumber || '').trim() || null;
    if (req.body.employmentStart !== undefined) {
      const d = String(req.body.employmentStart || '');
      if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return res.status(400).json({ error: 'תאריך לא תקין' });
      data.employmentStart = d || null;
    }
    await prisma.user.update({ where: { id: req.params.id }, data });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בשמירה' });
  }
});

/** יומן האישורים שהופקו */
router.get('/log', async (_req, res) => {
  try {
    const log = await prisma.employeeCertificate.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
    res.json({ log });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת היומן' });
  }
});

router.post('/log', async (req, res) => {
  try {
    const employeeId = String(req.body.employeeId || '');
    const kind = String(req.body.kind || '').slice(0, 60);
    const title = String(req.body.title || '').slice(0, 120);
    const text = String(req.body.text || '').slice(0, 5000);
    if (!employeeId || !text) return res.status(400).json({ error: 'חסרים פרטים' });
    const emp = await prisma.user.findUnique({ where: { id: employeeId }, select: { name: true } });
    const row = await prisma.employeeCertificate.create({
      data: { employeeId, employeeName: emp?.name || String(req.body.employeeName || ''), kind, title, text, issuedBy: req.user!.name },
    });
    res.json({ success: true, id: row.id });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בשמירה' });
  }
});

export default router;
