import { Router } from 'express';
import multer from 'multer';
import { prisma } from '../lib/prisma';
import { Prisma } from '@prisma/client';
import { requireAuth, requireAdmin } from '../middleware/auth';
import { htmlToPdfBuffer } from '../lib/pdf';
import { hourlyContractHtml, parseHourlyContractData, HourlyContractData } from '../lib/contractTemplate';
import { generalContractHtml, parseGeneralContractData, GeneralContractData } from '../lib/generalContractTemplate';

/** שתי תבניות: מורה (שעתי/גלובלי) ועובד כללי — לפי השדה template */
type AnyContractData = HourlyContractData | GeneralContractData;
const parseContractData = (body: any): AnyContractData =>
  body?.template === 'general' ? parseGeneralContractData(body) : parseHourlyContractData(body);
const contractHtml = (d: AnyContractData, opts: { createdAt: Date; signature?: string | null; signedAt?: Date | null; employerSignature?: string | null }) =>
  (d as any).template === 'general' ? generalContractHtml(d as GeneralContractData, opts) : hourlyContractHtml(d as HourlyContractData, opts);

/** חתימת המעביד שהועלתה מראש (נכנסת לכל חוזה מתבנית) — נשמרת במסד הנתונים, לא בקוד */
const EMPLOYER_SIG_KEY = 'employer-signature';
async function employerSignature(): Promise<string | null> {
  const a = await prisma.certificateAsset.findUnique({ where: { key: EMPLOYER_SIG_KEY } }).catch(() => null);
  return a ? `data:${a.mime};base64,${Buffer.from(a.data).toString('base64')}` : null;
}

const router = Router();
router.use(requireAuth);

// קבצים נשמרים ב-DB (לא בדיסק) — בפרודקשן (Render וכו') מערכת הקבצים לא קבועה בין פריסות.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

const LIST_SELECT = {
  id: true,
  title: true,
  employeeId: true,
  status: true,
  fileName: true,
  employeeSignature: true,
  signedAt: true,
  uploadedAt: true,
  notes: true,
  amount: true,
  amountUnit: true,
} as const;

const AMOUNT_UNITS = ['לשעה', 'לשיעור', 'לחודש', 'סה"כ'];

/** סכום מהטופס ("8,000" / "60.5" / ריק) → מספר או null. */
function parseAmount(value: unknown): number | null {
  const n = Number(String(value ?? '').replace(/[,\s₪]/g, ''));
  return String(value ?? '').trim() && Number.isFinite(n) && n >= 0 ? n : null;
}

router.get('/getContracts', async (req, res) => {
  try {
    const isAdmin = req.user!.role === 'מנהל';
    const contracts = await prisma.contract.findMany({
      where: isAdmin ? {} : { employeeId: req.user!.id },
      select: { ...LIST_SELECT, employee: { select: { id: true, name: true, lastName: true } } },
      orderBy: { uploadedAt: 'desc' },
    });
    res.json({ contracts });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת חוזים' });
  }
});

router.post('/uploadContract', requireAdmin, upload.single('contractFile'), async (req, res) => {
  try {
    const { title, employeeId, notes, amount, amountUnit } = req.body;
    if (!title || !employeeId) return res.status(400).json({ error: 'חסר כותרת או עובד' });

    const contract = await prisma.contract.create({
      data: {
        title,
        employeeId,
        notes,
        amount: parseAmount(amount),
        amountUnit: AMOUNT_UNITS.includes(amountUnit) ? amountUnit : null,
        status: 'ממתין לחתימה',
        fileData: req.file?.buffer,
        fileMime: req.file?.mimetype,
        fileName: req.file?.originalname,
      },
      select: LIST_SELECT,
    });
    res.json({ success: true, contract });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בהעלאת חוזה' });
  }
});

/** חתימת המעביד לחוזים: צפייה / העלאה / העתקה מהחתימה של "אישורים לעובדים" / הסרה */
router.get('/employerSignature', requireAdmin, async (_req, res) => {
  const hasCert = !!(await prisma.certificateAsset.findUnique({ where: { key: 'signature' }, select: { key: true } }).catch(() => null));
  res.json({ signature: await employerSignature(), certificateSignatureAvailable: hasCert });
});
router.post('/employerSignature', requireAdmin, upload.single('file'), async (req, res) => {
  try {
    let data: Buffer, mime: string;
    if (req.body?.fromCertificate === '1') {
      const c = await prisma.certificateAsset.findUnique({ where: { key: 'signature' } });
      if (!c) return res.status(400).json({ error: 'אין חתימה באישורים לעובדים' });
      data = Buffer.from(c.data);
      mime = c.mime;
    } else {
      if (!req.file || !/^image\/(png|jpe?g)$/.test(req.file.mimetype)) return res.status(400).json({ error: 'יש לבחור תמונה (PNG או JPG)' });
      data = req.file.buffer;
      mime = req.file.mimetype;
    }
    await prisma.certificateAsset.upsert({ where: { key: EMPLOYER_SIG_KEY }, create: { key: EMPLOYER_SIG_KEY, data, mime }, update: { data, mime } });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בשמירת החתימה' });
  }
});
/**
 * הוספת חתימת המעביד לחוזים שכבר נוצרו מתבנית — גם שנחתמו (חתימת העובדת ותאריך החתימה נשמרים) וגם שממתינים.
 * חוזה שהועלה כקובץ (לא מתבנית) לא משתנה — אין לנו את התבנית שלו.
 */
router.post('/applyEmployerSignature', requireAdmin, async (_req, res) => {
  try {
    const employerSig = await employerSignature();
    if (!employerSig) return res.status(400).json({ error: 'קודם צריך להעלות את חתימת המעביד' });
    const contracts = await prisma.contract.findMany({
      where: { status: { not: 'בוטל' }, NOT: { templateData: { equals: Prisma.DbNull } } },
      select: { id: true, status: true, templateData: true, uploadedAt: true, employeeSignature: true, signedAt: true },
    });
    let signed = 0, pending = 0;
    const failed: string[] = [];
    for (const c of contracts) {
      try {
        const fileData = await htmlToPdfBuffer(
          contractHtml(c.templateData as unknown as AnyContractData, {
            createdAt: c.uploadedAt,
            employerSignature: employerSig,
            ...(c.status === 'נחתם' ? { signature: c.employeeSignature, signedAt: c.signedAt } : {}),
          })
        );
        await prisma.contract.update({ where: { id: c.id }, data: { fileData } });
        if (c.status === 'נחתם') signed++;
        else pending++;
      } catch (err: any) {
        failed.push(c.id);
      }
    }
    const uploaded = await prisma.contract.count({ where: { status: { not: 'בוטל' }, templateData: { equals: Prisma.DbNull } } });
    res.json({ success: true, signed, pending, failed: failed.length, uploadedFiles: uploaded });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בעדכון החוזים' });
  }
});

router.delete('/employerSignature', requireAdmin, async (_req, res) => {
  await prisma.certificateAsset.deleteMany({ where: { key: EMPLOYER_SIG_KEY } });
  res.json({ success: true });
});

/** תצוגה מקדימה של חוזה מתבנית (PDF), בלי לשמור. */
router.post('/templatePreview', requireAdmin, async (req, res) => {
  try {
    const data = parseContractData(req.body);
    const pdf = await htmlToPdfBuffer(contractHtml(data, { createdAt: new Date(), employerSignature: await employerSignature() }));
    res.set('Content-Type', 'application/pdf');
    res.send(pdf);
  } catch (err: any) {
    res.status(400).json({ error: err.message || 'שגיאה ביצירת התצוגה המקדימה' });
  }
});

/** יצירת חוזה מהתבנית לעובדת — נשלח לחתימה כמו חוזה שהועלה. */
router.post('/createFromTemplate', requireAdmin, async (req, res) => {
  try {
    const { employeeId, title } = req.body as { employeeId?: string; title?: string };
    const employee = employeeId ? await prisma.user.findUnique({ where: { id: employeeId }, select: { id: true, idNumber: true } }) : null;
    if (!employee) return res.status(400).json({ error: 'יש לבחור עובדת' });
    let data: AnyContractData;
    try {
      data = parseContractData(req.body);
    } catch (err: any) {
      return res.status(400).json({ error: err.message });
    }
    const createdAt = new Date();
    const pdf = await htmlToPdfBuffer(contractHtml(data, { createdAt, employerSignature: await employerSignature() }));
    const isGeneral = (data as any).template === 'general';
    const amount = isGeneral ? (data as GeneralContractData).salary : (data as HourlyContractData).hourlyRate;
    const amountUnit = isGeneral
      ? ({ 'שכר שעה': 'לשעה', 'שכר יום': 'ליום', 'שכר שבוע': 'לשבוע' } as Record<string, string>)[(data as GeneralContractData).payBasis] || 'לחודש'
      : (data as HourlyContractData).payType === 'global'
      ? 'לחודש'
      : 'לשעה';
    // ת"ז שהוקלדה בטופס נשמרת גם בכרטיס העובדת אם היה ריק
    if (data.idNumber && !employee.idNumber) {
      await prisma.user.update({ where: { id: employee.id }, data: { idNumber: data.idNumber } });
    }
    const contract = await prisma.contract.create({
      data: {
        title: title?.trim() || `הודעה בדבר תנאי עבודה — ${data.employeeName}`,
        employeeId: employee.id,
        amount,
        amountUnit,
        status: 'ממתין לחתימה',
        uploadedAt: createdAt,
        fileData: pdf,
        fileMime: 'application/pdf',
        fileName: `תנאי עבודה - ${data.employeeName}.pdf`,
        templateData: data as any,
      },
      select: LIST_SELECT,
    });
    res.json({ success: true, contract });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה ביצירת החוזה' });
  }
});

router.get('/:id/file', async (req, res) => {
  try {
    const contract = await prisma.contract.findUnique({ where: { id: req.params.id } });
    if (!contract || !contract.fileData) return res.status(404).json({ error: 'קובץ לא נמצא' });
    if (contract.employeeId !== req.user!.id && req.user!.role !== 'מנהל') {
      return res.status(403).json({ error: 'אין הרשאה' });
    }
    res.set('Content-Type', contract.fileMime || 'application/octet-stream');
    res.send(contract.fileData);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת קובץ' });
  }
});

router.post('/signContract', async (req, res) => {
  try {
    const { contractId, signatureDataUrl } = req.body;
    const contract = await prisma.contract.findUnique({ where: { id: contractId } });
    if (!contract) return res.status(404).json({ error: 'חוזה לא נמצא' });
    if (contract.employeeId !== req.user!.id) return res.status(403).json({ error: 'אין הרשאה' });

    const signedAt = new Date();
    // חוזה מתבנית — יוצרים מחדש את ה-PDF כשהחתימה בתוכו
    let fileData: Buffer | undefined;
    if (contract.templateData && signatureDataUrl) {
      try {
        fileData = await htmlToPdfBuffer(
          contractHtml(contract.templateData as unknown as AnyContractData, {
            employerSignature: await employerSignature(),
            createdAt: contract.uploadedAt,
            signature: signatureDataUrl,
            signedAt,
          })
        );
      } catch (err: any) {
        console.error('שגיאה ביצירת PDF חתום (החתימה נשמרת בכל זאת):', err.message);
      }
    }
    const updated = await prisma.contract.update({
      where: { id: contractId },
      data: { status: 'נחתם', employeeSignature: signatureDataUrl, signedAt, ...(fileData ? { fileData } : {}) },
      select: LIST_SELECT,
    });
    res.json({ success: true, contract: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בחתימת חוזה' });
  }
});

/** עדכון כותרת/סכום של חוזה (מנהל) — הקובץ והחתימה לא משתנים. */
router.put('/:id', requireAdmin, async (req, res) => {
  try {
    const { title, amount, amountUnit } = req.body as { title?: string; amount?: unknown; amountUnit?: string };
    const updated = await prisma.contract.update({
      where: { id: req.params.id },
      data: {
        ...(title?.trim() ? { title: title.trim() } : {}),
        amount: parseAmount(amount),
        amountUnit: amountUnit && AMOUNT_UNITS.includes(amountUnit) ? amountUnit : null,
      },
      select: LIST_SELECT,
    });
    res.json({ success: true, contract: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בעדכון החוזה' });
  }
});

/** מחיקת חוזה (מנהל) — למשל חוזה שהועלה עם טעות והוחלף בחוזה מתוקן. */
router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    const contract = await prisma.contract.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!contract) return res.status(404).json({ error: 'חוזה לא נמצא' });
    await prisma.contract.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה במחיקת חוזה' });
  }
});

export default router;
