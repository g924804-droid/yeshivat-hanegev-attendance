import { Router } from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import {
  airtableFetch,
  airtableGetRecord,
  airtableUpdate,
  airtableBatchCreate,
  airtableBatchUpdate,
  TABLES,
  AirtableRecord,
  STUDENT_STATUS_EN_TO_HE,
} from '../lib/airtable';
import { FIELDS } from '../lib/airtableFields';
import { prisma } from '../lib/prisma';
import { getStudentLastDays } from '../lib/studentDepartures';
import { getFullSchedule } from '../lib/scheduleData';
import { lessonsForDate } from '../lib/scheduleRules';
import { lessonPeriodCount } from '../lib/lessonPeriods';
import { getHebrewDateGematria } from '../lib/holidays';
import { requireAuth, requireStudentFilesAccess } from '../middleware/auth';
import { sheetRows, parseCsv } from './expenses';
import { isGivenName } from '../lib/givenNames';

/**
 * תיק תלמידה — חיפוש לפי ת.ז. או שם, וכל הנתונים במקום אחד: פרטים אישיים, שנים שלמדה, כספים,
 * חובות לימודיים, ציונים ונוכחות. כולל בוגרות משנים קודמות (באותה טבלת תלמידות ב-Airtable,
 * מסומנות "בוגרת" ב-StudentProfile) וייבוא מאקסל. פרטים כספיים — לכן רק בהרשאת תשלומים.
 */
const router = Router();
router.use(requireAuth);
router.use(requireStudentFilesAccess);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const norm = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();
const str = (v: unknown, max = 300) => norm(v).slice(0, max);
const num = (v: unknown) => {
  const n = Number(String(v ?? '').replace(/[₪,\s]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};
/** ת.ז. להשוואה: רק ספרות, בלי אפסים מובילים */
const idKey = (v: unknown) => String(v ?? '').replace(/\D/g, '').replace(/^0+/, '');

// השדות האישיים בטבלת התלמידות שאפשר לראות ולערוך מהתיק
const PERSONAL_FIELDS = [
  'שם פרטי',
  'שם מלא', // בפועל: שם משפחה ("שם התלמידה" = שם פרטי + שם מלא)
  'תעודת זהות',
  'פרטי קשר',
  'כתובת',
  'עיר',
  'תיכון',
  'קופת חולים',
  'התמחות',
  'שם אמא',
  'ת.ז אמא',
  'טלפון אמא',
  'שם אבא',
  'ת.ז אבא',
  'טלפון אבא',
] as const;

// ---------- שנה עברית ----------

const LETTERS: [number, string][] = [
  [400, 'ת'], [300, 'ש'], [200, 'ר'], [100, 'ק'], [90, 'צ'], [80, 'פ'], [70, 'ע'], [60, 'ס'], [50, 'נ'],
  [40, 'מ'], [30, 'ל'], [20, 'כ'], [10, 'י'], [9, 'ט'], [8, 'ח'], [7, 'ז'], [6, 'ו'], [5, 'ה'], [4, 'ד'],
  [3, 'ג'], [2, 'ב'], [1, 'א'],
];

/** שנת הלימודים שמתחילה בספטמבר של השנה הלועזית הזו — 2026 ← תשפ"ז */
export function schoolYearLabel(startYear: number): string {
  let n = (startYear + 3761) % 1000;
  let s = '';
  while (n > 0) {
    if (n === 15 || n === 16) {
      s += n === 15 ? 'טו' : 'טז';
      break;
    }
    const [v, l] = LETTERS.find(([v]) => v <= n)!;
    s += l;
    n -= v;
  }
  return s.length > 1 ? `${s.slice(0, -1)}"${s.slice(-1)}` : `${s}'`;
}

/** השנה הלועזית שבה מתחילה שנת הלימודים: תשפ"ז ← 2026 (null אם לא זוהתה) */
function schoolYearStart(label: string): number | null {
  for (let y = 1990; y <= 2090; y++) if (schoolYearLabel(y) === label) return y;
  return null;
}

/** האם מחזור כבר סיים — שנת הסיום שלו הסתיימה (שנת הלימודים הנוכחית מאוחרת ממנה) */
function cohortFinished(gradYear: string): boolean | null {
  const start = schoolYearStart(gradYear);
  if (start === null) return null;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
  const [y, m] = today.split('-').map(Number);
  const currentStart = m >= 9 ? y : y - 1;
  return start < currentStart;
}

/** שנת הלימודים של תאריך (ספטמבר–אוגוסט) */
function schoolYearOfDate(date: string): string {
  const [y, m] = date.split('-').map(Number);
  return schoolYearLabel(m >= 9 ? y : y - 1);
}

const MONTH_INDEX: Record<string, number> = {
  ינואר: 1, פברואר: 2, מרץ: 3, אפריל: 4, מאי: 5, יוני: 6, יולי: 7, אוגוסט: 8, ספטמבר: 9, אוקטובר: 10, נובמבר: 11, דצמבר: 12,
  January: 1, February: 2, March: 3, April: 4, May: 5, June: 6, July: 7, August: 8, September: 9, October: 10, November: 11, December: 12,
};

/** שנה עברית שהוקלדה בכל צורה ("תשפה", "תשפ''ה", "2024") ← תשפ"ה */
function normalizeSchoolYear(v: unknown): string {
  const s = norm(v).replace(/["'״׳]/g, '');
  if (!s) return '';
  const g = Number(s.match(/\d{4}/)?.[0]);
  if (g > 1990 && g < 2100) return schoolYearLabel(g);
  const he = s.replace(/[^א-ת]/g, '');
  return he.length > 1 ? `${he.slice(0, -1)}"${he.slice(-1)}` : he;
}

// ---------- טעינה ----------

/**
 * [שם משפחה, שם פרטי] — למיון לפי א"ב של המשפחה. "שם מלא" הוא לרוב שם המשפחה, אבל ברשומות ישנות
 * כל השם כתוב בו ("אלוש אגם" — משפחה ואז פרטי) והשם הפרטי ריק, או שהשם הפרטי כלול בו.
 */
function familySortKey(s: AirtableRecord, nameFreq: Map<string, number>): [string, string] {
  const first = norm(s.fields['שם פרטי']);
  const full = norm(s.fields['שם מלא']);
  if (first) {
    const last = norm(full.split(' ').filter((w) => !first.split(' ').includes(w)).join(' ')) || full;
    // בהרבה רשומות השדות הפוכים (משפחה ב"שם פרטי"). שם פרטי חוזר אצל הרבה בנות (שירה, אביגיל),
    // שם משפחה — פחות; לכן השם שחוזר יותר הוא השם הפרטי
    const g1 = isGivenName(first);
    const g2 = isGivenName(last);
    if (g2 && !g1) return [first, last];
    if (g1 && !g2) return [last, first];
    if ((nameFreq.get(last) || 0) > (nameFreq.get(first) || 0)) return [first, last];
    return [last, first];
  }
  // כל השם ב"שם מלא": בדרך כלל משפחה ואז פרטי ("אלוש אגם"), אבל לפעמים הפוך ("רחל כהן")
  const words = full.split(' ').filter(Boolean);
  if (words.length > 1 && isGivenName(words[0]) && !isGivenName(words[words.length - 1])) {
    return [words[words.length - 1], words.slice(0, -1).join(' ')];
  }
  const [last = '', ...rest] = words;
  return [last, rest.join(' ')];
}


/** כמה בנות יש עם כל שם (בשדה "שם פרטי" או "שם מלא") — לזיהוי מה שם פרטי ומה שם משפחה */
function nameFrequency(students: AirtableRecord[]): Map<string, number> {
  const freq = new Map<string, number>();
  for (const st of students) {
    const first = norm(st.fields['שם פרטי']);
    if (!first) continue;
    for (const v of [first, norm(st.fields['שם מלא'])]) if (v) freq.set(v, (freq.get(v) || 0) + 1);
  }
  return freq;
}

function studentName(s: AirtableRecord): string {
  return norm(s.fields[FIELDS.students.name]) || norm(`${norm(s.fields['שם פרטי'])} ${norm(s.fields['שם מלא'])}`);
}

/** רשומות לפי מזהים — בקבוצות, כדי שהנוסחה לא תהיה ארוכה מדי */
async function fetchByIds(tableId: string, ids: string[], fields?: string[]): Promise<AirtableRecord[]> {
  const out: AirtableRecord[] = [];
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += 40) chunks.push(ids.slice(i, i + 40));
  const results = await Promise.all(
    chunks.map((c) =>
      airtableFetch(tableId, { filterByFormula: `OR(${c.map((id) => `RECORD_ID()="${id}"`).join(',')})`, ...(fields ? { fields } : {}) })
    )
  );
  for (const r of results) out.push(...r);
  return out;
}

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

// ---------- חיפוש ----------

router.get('/search', async (req, res) => {
  try {
    const q = norm(req.query.q);
    const status = norm(req.query.status); // '' | פעילה | בוגרת | הפסיקה ללמוד
    const gradFilter = normalizeSchoolYear(req.query.gradYear); // מחזור (שנת סיום)
    const yearFilter = normalizeSchoolYear(req.query.schoolYear); // למדה בשנה הזו
    const [students, tracks, profiles, yearRows, lastDays] = await Promise.all([
      airtableFetch(TABLES.students),
      airtableFetch(TABLES.tracks),
      prisma.studentProfile.findMany(),
      prisma.studentYear.findMany({ select: { studentId: true, schoolYear: true } }),
      getStudentLastDays(),
    ]);
    const yearsOf = new Map<string, Set<string>>();
    for (const y of yearRows) yearsOf.set(y.studentId, (yearsOf.get(y.studentId) || new Set()).add(y.schoolYear));
    const trackName = new Map(tracks.map((t) => [t.id, norm(t.fields[FIELDS.tracks.name])]));
    const profileById = new Map(profiles.map((p) => [p.studentId, p]));
    const nameFreq = nameFrequency(students);
    const qId = idKey(q);
    const qWords = q.toLowerCase().split(' ').filter(Boolean);

    const results = students
      .map((s) => {
        const p = profileById.get(s.id);
        return {
          id: s.id,
          name: studentName(s),
          firstName: norm(s.fields['שם פרטי']),
          sortKey: familySortKey(s, nameFreq),
          idNumber: norm(s.fields['תעודת זהות']),
          year: norm(s.fields['שנה']),
          tracks: ((s.fields[FIELDS.students.track] as string[] | undefined) || []).map((id) => trackName.get(id) || '').filter(Boolean),
          // מי שסומנה "הפסיקה ללמוד" (בדוח נוכחות תלמידות) — לא פעילה. בוגרת נשארת בוגרת
          status: p?.status === 'בוגרת' ? 'בוגרת' : lastDays.has(s.id) ? 'הפסיקה ללמוד' : p?.status || 'פעילה',
          lastDay: lastDays.get(s.id) || '',
          gradYear: p?.gradYear || '',
          years: [...(yearsOf.get(s.id) || [])].sort(),
        };
      })
      .filter((s) => s.name)
      .filter((s) => !status || s.status === status)
      .filter((s) => !gradFilter || s.gradYear === gradFilter)
      .filter((s) => !yearFilter || s.years.includes(yearFilter))
      .filter((s) => {
        if (!q) return true;
        // מספר — לפי ת.ז. (גם חלק ממנה)
        if (/^\d[\d\s-]*$/.test(q)) return !!qId && idKey(s.idNumber).includes(qId);
        const hay = `${s.name} ${s.firstName}`.toLowerCase();
        return qWords.every((w) => hay.includes(w));
      })
      .sort((a, b) => a.sortKey[0].localeCompare(b.sortKey[0], 'he') || a.sortKey[1].localeCompare(b.sortKey[1], 'he'))
      .map(({ sortKey, ...r }) => r);
    // הערכים לבחירה — מחזורים ושנות לימוד שקיימים במערכת
    const gradYears = [...new Set(profiles.map((p) => p.gradYear).filter(Boolean) as string[])].sort();
    const schoolYears = [...new Set(yearRows.map((y) => y.schoolYear))].sort();
    res.json({ results: results.slice(0, 300), total: results.length, gradYears, schoolYears });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בחיפוש' });
  }
});

/** מפתח שנה+תכנית: "תשפ"ד" לכיתה, "תשפ"ד · הוראה" ללימודי הוראה */
const yearKey = (schoolYear: string, program: string) => (program ? `${schoolYear} · ${program}` : schoolYear);

// ---------- התיק המלא ----------

router.get('/student/:id', async (req, res) => {
  try {
    const s = await airtableGetRecord(TABLES.students, req.params.id);
    if (!s) return res.status(404).json({ error: 'התלמידה לא נמצאה' });
    const name = studentName(s);
    const nameKeys = [...new Set([name, norm(s.fields['שם מלא'])].filter((n) => n.split(' ').length > 1))];

    const [tracks, profile, years, yearMonths, sheetGrades, debts, payments, grades, attendance] = await Promise.all([
      airtableFetch(TABLES.tracks),
      prisma.studentProfile.findUnique({ where: { studentId: s.id } }),
      prisma.studentYear.findMany({ where: { studentId: s.id }, orderBy: { schoolYear: 'asc' } }),
      prisma.studentYearMonth.findMany({ where: { studentId: s.id } }),
      prisma.studentSheetGrade.findMany({ where: { studentId: s.id }, orderBy: [{ schoolYear: 'asc' }, { sort: 'asc' }] }),
      prisma.studentAcademicDebt.findMany({ where: { studentId: s.id }, orderBy: [{ done: 'asc' }, { createdAt: 'asc' }] }),
      nameKeys.length
        ? airtableFetch(TABLES.payments, {
            filterByFormula: `OR(${nameKeys.map((n) => `TRIM({${FIELDS.payments.fullName}})="${esc(n)}"`).join(',')})`,
          })
        : Promise.resolve([]),
      fetchByIds(TABLES.grades, (s.fields['ציונים'] as string[] | undefined) || []),
      fetchByIds(TABLES.attendance, (s.fields['רישומי נוכחות'] as string[] | undefined) || [], [
        FIELDS.attendance.date,
        FIELDS.attendance.status,
      ]),
    ]);
    const trackName = new Map(tracks.map((t) => [t.id, norm(t.fields[FIELDS.tracks.name])]));

    // תשלומים שוטפים (מטבלת התשלומים) — מקובצים לפי שנת לימודים
    const P = FIELDS.payments;
    const livePayments = payments
      .map((p) => {
        const month = norm(p.fields[P.month]);
        const year = Number(norm(p.fields[P.year]));
        const m = MONTH_INDEX[month];
        if (!m || !year) return null;
        const due = num(p.fields[P.amountDue]) + num(p.fields[P.extra]);
        const scholarship = num(p.fields[P.scholarship]);
        const owed = Math.max(0, due - scholarship);
        const paid = num(p.fields[P.amountPaid]);
        return {
          schoolYear: schoolYearLabel(m >= 9 ? year : year - 1),
          sortKey: year * 100 + m,
          month,
          year,
          owed,
          scholarship,
          paid,
          balance: Math.max(0, owed - paid),
        };
      })
      .filter(Boolean)
      .sort((a, b) => a!.sortKey - b!.sortKey) as { schoolYear: string; sortKey: number; month: string; year: number; owed: number; scholarship: number; paid: number; balance: number }[];

    const liveByYear = new Map<string, { owed: number; paid: number; balance: number; months: number }>();
    for (const p of livePayments) {
      const y = liveByYear.get(p.schoolYear) || { owed: 0, paid: 0, balance: 0, months: 0 };
      y.owed += p.owed;
      y.paid += p.paid;
      y.balance += p.balance;
      y.months++;
      liveByYear.set(p.schoolYear, y);
    }

    // נוכחות לפי שנת לימודים
    const attByYear = new Map<string, { present: number; absent: number; late: number }>();
    for (const a of attendance) {
      const date = norm(a.fields[FIELDS.attendance.date]);
      if (!date) continue;
      const y = schoolYearOfDate(date);
      const row = attByYear.get(y) || { present: 0, absent: 0, late: 0 };
      const st = STUDENT_STATUS_EN_TO_HE[norm(a.fields[FIELDS.attendance.status])] || norm(a.fields[FIELDS.attendance.status]);
      if (st === 'נוכחת') row.present++;
      else if (st === 'איחור') row.late++;
      else if (st === 'חסרה') row.absent++;
      attByYear.set(y, row);
    }

    const G = FIELDS.grades;
    const gradeRows = grades
      .map((g) => ({
        id: g.id,
        test: norm(g.fields[G.testName]),
        score: g.fields[G.score] ?? null,
        date: norm(g.fields[G.date]),
        notes: norm(g.fields[G.notes]),
      }))
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''));

    // כל השנים שמופיעות במקום כלשהו — לטבלת "שנים שלמדה"
    const allYears = [...new Set([...years.map((y) => y.schoolYear), ...liveByYear.keys(), ...attByYear.keys()])].sort();

    const manualBalance = years.reduce((sum, y) => sum + Math.max(0, y.amountDue - y.amountPaid), 0);
    const liveBalance = [...liveByYear.values()].reduce((sum, y) => sum + y.balance, 0);

    const lastDay = (await getStudentLastDays()).get(s.id);
    res.json({
      student: {
        id: s.id,
        name,
        fields: Object.fromEntries(PERSONAL_FIELDS.map((f) => [f, norm(s.fields[f])])),
        year: norm(s.fields['שנה']),
        tracks: ((s.fields[FIELDS.students.track] as string[] | undefined) || []).map((id) => trackName.get(id) || '').filter(Boolean),
        needsCompletion: norm(s.fields['צריך השלמה']) === 'Yes',
      },
      profile: {
        status: profile?.status === 'בוגרת' ? 'בוגרת' : lastDay ? 'הפסיקה ללמוד' : profile?.status || 'פעילה',
        lastDay: lastDay || '',
        gradYear: profile?.gradYear || '',
        notes: profile?.notes || '',
        birthDateHe: profile?.birthDateHe || '',
        birthDate: profile?.birthDate || '',
        teachingStudies: profile?.teachingStudies || '',
        openingDebt: profile?.openingDebt || 0,
      },
      years,
      // פירוט חודשי לפי שנה — לפי סדר שנת הלימודים (ספטמבר עד אוגוסט)
      yearMonths: Object.fromEntries(
        [...new Set(yearMonths.map((m) => yearKey(m.schoolYear, m.program)))].map((y) => [
          y,
          yearMonths
            .filter((m) => yearKey(m.schoolYear, m.program) === y)
            .sort((a, b) => ((a.month + 3) % 12) - ((b.month + 3) % 12))
            .map(({ month, amount, amountText, method, debt, debtText }) => ({ month, amount, amountText, method, debt, debtText })),
        ])
      ),
      yearsSummary: allYears.flatMap((y) => [
        {
          key: y,
          schoolYear: y,
          program: '',
          manual: years.find((r) => r.schoolYear === y && !r.program) || null,
          live: liveByYear.get(y) || null,
          attendance: attByYear.get(y) || null,
        },
        // לימודי הוראה (ותכניות נוספות) באותה שנה — שורה משלהן
        ...years
          .filter((r) => r.schoolYear === y && r.program)
          .map((r) => ({ key: yearKey(y, r.program), schoolYear: y, program: r.program, manual: r, live: null, attendance: null })),
      ]),
      livePayments,
      debts,
      grades: gradeRows,
      // ציונים מגיליון הציונים (אקסל) — לפי שנה
      sheetGrades: [...new Set(sheetGrades.map((g) => g.schoolYear))].map((y) => {
        const rows = sheetGrades.filter((g) => g.schoolYear === y);
        return {
          schoolYear: y,
          yearLabel: rows.find((g) => g.yearLabel)?.yearLabel || '',
          cohort: rows.find((g) => g.cohort)?.cohort || '',
          grades: rows.map(({ id, subject, detail, term, score, scoreText }) => ({ id, subject, detail, term, score, scoreText })),
        };
      }),
      totals: {
        balance: Math.round((manualBalance + liveBalance + (profile?.openingDebt || 0)) * 100) / 100,
        openDebts: debts.filter((d) => !d.done).length,
      },
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת תיק התלמידה' });
  }
});

/**
 * אישור לימודים — כל מה שצריך כדי למלא אותו מראש מהנתונים שכבר קיימים: פרטים אישיים, שנה וכיתה,
 * המסלולים עם השעות השבועיות (לפי מערכת השעות), ושכר הלימוד (סכום אישי, או לפי המגמה — חודשי או שנתי).
 * הכול ניתן לעריכה במסך לפני ההדפסה. הלוגו והחותמת של הסמינר שמורים במסד הנתונים (לא בקוד — המאגר ציבורי).
 */
router.get('/studyCertificate/:id', async (req, res) => {
  try {
    const s = await airtableGetRecord(TABLES.students, req.params.id);
    if (!s) return res.status(404).json({ error: 'התלמידה לא נמצאה' });
    const name = studentName(s);
    const trackIds = ((s.fields[FIELDS.students.track] as string[] | undefined) || []).filter(Boolean);
    const today = new Date().toISOString().slice(0, 10);
    const [tracks, { lessons }, profile, billing, prices, assets, hebrewDate] = await Promise.all([
      airtableFetch(TABLES.tracks),
      getFullSchedule(),
      prisma.studentProfile.findUnique({ where: { studentId: s.id } }),
      prisma.studentBilling.findMany({ where: { studentName: { in: [name, norm(s.fields['שם מלא'])].filter(Boolean) } } }),
      prisma.trackPrice.findMany({ where: { trackId: { in: trackIds } } }),
      prisma.certificateAsset.findMany({ where: { key: { in: ['seminar-logo', 'seminar-stamp', 'seminar-footer'] } } }),
      getHebrewDateGematria(today).catch(() => ''),
    ]);
    const trackName = new Map(tracks.map((t) => [t.id, norm(t.fields[FIELDS.tracks.name])]));

    // שעות שבועיות לכל מסלול — שעות לימוד (45 דק') בשבוע הנוכחי לפי מערכת השעות
    const sunday = new Date(`${today}T00:00:00`);
    sunday.setDate(sunday.getDate() - sunday.getDay());
    const weekDates = Array.from({ length: 6 }, (_, i) => {
      const d = new Date(sunday);
      d.setDate(d.getDate() + i);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    });
    const weeklyHours = (trackId: string) =>
      weekDates.reduce(
        (sum, date) => sum + lessonsForDate(lessons, date).filter((l) => (l.track || []).includes(trackId)).reduce((n, l) => n + lessonPeriodCount(l.time), 0),
        0
      );

    const b = billing.find((x) => x.monthlyAmount > 0 || (x.annualAmount || 0) > 0) || billing[0];
    const annualPrice = Math.max(0, ...prices.filter((p) => p.annual).map((p) => p.monthlyAmount));
    const monthlyPrice = Math.max(0, ...prices.filter((p) => !p.annual).map((p) => p.monthlyAmount));
    // מגמה עם מחיר שנתי — הסכום השנתי; אחרת החודשי, והשנתי = 12 תשלומים (כמו באישורים שהוצאו עד היום)
    const monthly = annualPrice > 0 ? 0 : b?.monthlyAmount || monthlyPrice;
    const payment = { monthly, annual: annualPrice > 0 ? b?.annualAmount || annualPrice : monthly * 12, annualOnly: annualPrice > 0 };

    const toUrl = (key: string) => {
      const a = assets.find((x) => x.key === key);
      return a ? `data:${a.mime};base64,${Buffer.from(a.data).toString('base64')}` : '';
    };
    const cls = s.fields[FIELDS.students.className];
    const trackNames = trackIds.map((id) => trackName.get(id) || '').filter(Boolean);
    // אין שדה כיתה נפרד — הכיתה כתובה בשם המסלול ("קודש י״ג")
    const classFromTrack = trackNames.map((n) => n.match(/(?:^|\s)(י["״׳'][א-ת])(?:\s|$)/)?.[1]).find(Boolean) || '';
    res.json({
      name,
      idNumber: norm(s.fields['תעודת זהות']),
      address: norm(s.fields['כתובת']),
      city: norm(s.fields['עיר']),
      year: norm(s.fields['שנה']),
      className: (Array.isArray(cls) ? '' : norm(cls)) || classFromTrack,
      specialty: norm(s.fields['התמחות']),
      teachingStudies: profile?.teachingStudies || '',
      schoolYear: schoolYearOfDate(today),
      tracks: trackIds.map((id) => ({ name: trackName.get(id) || '', weeklyHours: weeklyHours(id) })).filter((t) => t.name),
      payment,
      hebrewDate,
      logo: toUrl('seminar-logo'),
      stamp: toUrl('seminar-stamp'),
      footer: (() => {
        const f = assets.find((x) => x.key === 'seminar-footer');
        return f ? Buffer.from(f.data).toString('utf8') : '';
      })(),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בהכנת אישור הלימודים' });
  }
});

// ---------- מכתבי חובות ----------

const DEBT_LETTER_TEMPLATE_KEY = 'debt-letter-template';

/** נוסח ברירת המחדל — אפשר לערוך ולשמור מהמסך. {שם}, {ת"ז} ו-{פירוט החובות} מתמלאים לכל תלמידה */
const DEFAULT_DEBT_LETTER = `לכבוד
התלמידה {שם} תחי'
ת"ז: {ת"ז}

הנדון: השלמת חובות לקראת קבלת התעודה

שלום רב,

על פי הרישומים במוסדנו, נותרו לך החובות הבאים:
{פירוט החובות}

נבקשך להסדיר את החובות בהקדם האפשרי. קבלת התעודה מותנית בהסדרת כל החובות.

כמו כן, לתשומת ליבך: על פי החלטת משרד החינוך, לאחר 6 שנים יהיה צורך להשלים קורסים נוספים לצורך קבלת התעודה.

לבירורים ניתן לפנות למזכירות הסמינר.`;

/**
 * כל התלמידות (פעילות ובוגרות) שנשאר להן חוב — כספי (יתרה מהשנים שהוזנו, מטבלת התשלומים וחוב מהעבר)
 * או לימודי (חובות לימודיים פתוחים בתיק / סימון "צריך השלמה"). למכתבים מרוכזים בלי לחפש תיק-תיק.
 */
router.get('/debtLetters', async (_req, res) => {
  try {
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
    const [students, profiles, years, debts, payments, assets, hebrewDate] = await Promise.all([
      airtableFetch(TABLES.students),
      prisma.studentProfile.findMany(),
      prisma.studentYear.findMany(),
      prisma.studentAcademicDebt.findMany({ where: { done: false }, orderBy: { createdAt: 'asc' } }),
      airtableFetch(TABLES.payments),
      prisma.certificateAsset.findMany({
        where: { key: { in: ['seminar-logo', 'seminar-stamp', 'seminar-footer', DEBT_LETTER_TEMPLATE_KEY] } },
      }),
      getHebrewDateGematria(today).catch(() => ''),
    ]);
    const lastDays = await getStudentLastDays();
    const profileById = new Map(profiles.map((p) => [p.studentId, p]));

    // יתרה מטבלת התשלומים — לפי השם המלא (כמו בתיק עצמו)
    const P = FIELDS.payments;
    const liveByName = new Map<string, number>();
    for (const p of payments) {
      const n = norm(p.fields[P.fullName]);
      if (!n) continue;
      const owed = Math.max(0, num(p.fields[P.amountDue]) + num(p.fields[P.extra]) - num(p.fields[P.scholarship]));
      const balance = Math.max(0, owed - num(p.fields[P.amountPaid]));
      if (balance) liveByName.set(n, (liveByName.get(n) || 0) + balance);
    }
    const manualById = new Map<string, number>();
    for (const y of years) manualById.set(y.studentId, (manualById.get(y.studentId) || 0) + Math.max(0, y.amountDue - y.amountPaid));
    const debtsById = new Map<string, typeof debts>();
    for (const d of debts) debtsById.set(d.studentId, [...(debtsById.get(d.studentId) || []), d]);

    const nameFreq = nameFrequency(students);
    const list = students
      .map((s) => {
        const name = studentName(s);
        const p = profileById.get(s.id);
        const nameKeys = [...new Set([name, norm(s.fields['שם מלא'])].filter((n) => n.split(' ').length > 1))];
        const live = nameKeys.reduce((sum, n) => sum + (liveByName.get(n) || 0), 0);
        const balance = Math.round(((manualById.get(s.id) || 0) + live + (p?.openingDebt || 0)) * 100) / 100;
        const academic = (debtsById.get(s.id) || []).map((d) => ({ subject: d.subject, schoolYear: d.schoolYear || '', description: d.description || '' }));
        return {
          id: s.id,
          name,
          sortKey: familySortKey(s, nameFreq),
          idNumber: norm(s.fields['תעודת זהות']),
          address: norm(s.fields['כתובת']),
          city: norm(s.fields['עיר']),
          status: p?.status === 'בוגרת' ? 'בוגרת' : lastDays.has(s.id) ? 'הפסיקה ללמוד' : p?.status || 'פעילה',
          gradYear: p?.gradYear || '',
          balance,
          academic,
          // סימון "צריך השלמה" ב-Airtable בלי פירוט בתיק
          needsCompletion: norm(s.fields['צריך השלמה']) === 'Yes' && !academic.length,
        };
      })
      .filter((s) => s.name && (s.balance > 0 || s.academic.length || s.needsCompletion))
      .sort((a, b) => a.sortKey[0].localeCompare(b.sortKey[0], 'he') || a.sortKey[1].localeCompare(b.sortKey[1], 'he'))
      .map(({ sortKey, ...r }) => r);

    const asset = (key: string) => assets.find((x) => x.key === key);
    const toUrl = (key: string) => {
      const a = asset(key);
      return a ? `data:${a.mime};base64,${Buffer.from(a.data).toString('base64')}` : '';
    };
    const text = (key: string) => {
      const a = asset(key);
      return a ? Buffer.from(a.data).toString('utf8') : '';
    };
    res.json({
      students: list,
      template: text(DEBT_LETTER_TEMPLATE_KEY) || DEFAULT_DEBT_LETTER,
      defaultTemplate: DEFAULT_DEBT_LETTER,
      hebrewDate,
      logo: toUrl('seminar-logo'),
      stamp: toUrl('seminar-stamp'),
      footer: text('seminar-footer'),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת רשימת החובות' });
  }
});

/** שמירת נוסח מכתב החובות (נשמר לפעם הבאה) */
router.put('/debtLetterTemplate', async (req, res) => {
  try {
    const text = String(req.body?.text ?? '').slice(0, 5000);
    if (!text.trim()) return res.status(400).json({ error: 'הנוסח ריק' });
    const data = Buffer.from(text, 'utf8');
    await prisma.certificateAsset.upsert({
      where: { key: DEBT_LETTER_TEMPLATE_KEY },
      create: { key: DEBT_LETTER_TEMPLATE_KEY, data, mime: 'text/plain; charset=utf-8' },
      update: { data },
    });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בשמירת הנוסח' });
  }
});

/** שמירת פרטים אישיים (ב-Airtable) + סטטוס/מחזור/הערות (אצלנו) */
router.put('/student/:id', async (req, res) => {
  try {
    const { fields, profile } = req.body as { fields?: Record<string, string>; profile?: ProfileInput };
    if (fields) {
      const update: Record<string, string> = {};
      for (const f of PERSONAL_FIELDS) if (f in fields) update[f] = str(fields[f], 200);
      if (Object.keys(update).length) await airtableUpdate(TABLES.students, req.params.id, update);
    }
    if (profile) await saveProfile(req.params.id, profile);
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בשמירה' });
  }
});

type ProfileInput = {
  status?: string;
  gradYear?: string;
  notes?: string;
  birthDateHe?: string;
  birthDate?: string;
  teachingStudies?: string;
  openingDebt?: number | string;
};

async function saveProfile(studentId: string, profile: ProfileInput) {
  const data: Record<string, any> = {
    status: profile.status === 'בוגרת' ? 'בוגרת' : 'פעילה',
    gradYear: normalizeSchoolYear(profile.gradYear) || null,
    notes: str(profile.notes, 2000) || null,
  };
  // שדות שלא נשלחו — לא נוגעים בהם
  if (profile.birthDateHe !== undefined) data.birthDateHe = str(profile.birthDateHe, 60) || null;
  if (profile.birthDate !== undefined) data.birthDate = str(profile.birthDate, 30) || null;
  if (profile.teachingStudies !== undefined) data.teachingStudies = str(profile.teachingStudies, 100) || null;
  if (profile.openingDebt !== undefined) data.openingDebt = num(profile.openingDebt);
  await prisma.studentProfile.upsert({ where: { studentId }, create: { studentId, ...data }, update: data });
}

/** תלמידה / בוגרת חדשה — נוצרת בטבלת התלמידות ב-Airtable */
router.post('/student', async (req, res) => {
  try {
    const { fields, profile } = req.body as { fields?: Record<string, string>; profile?: ProfileInput };
    const create: Record<string, string> = {};
    for (const f of PERSONAL_FIELDS) if (fields?.[f]) create[f] = str(fields[f], 200);
    if (!create['שם פרטי'] || !create['שם מלא']) return res.status(400).json({ error: 'יש למלא שם פרטי ושם משפחה' });
    if (create['תעודת זהות']) {
      const dup = await findByIdNumber(create['תעודת זהות']);
      if (dup) return res.status(400).json({ error: `כבר קיימת תלמידה עם ת.ז. זו: ${studentName(dup)}` });
    }
    const [created] = await airtableBatchCreate(TABLES.students, [create]);
    await saveProfile(created.id, profile || {});
    res.json({ success: true, id: created.id });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה ביצירה' });
  }
});

async function findByIdNumber(idNumber: string) {
  const key = idKey(idNumber);
  if (!key) return null;
  const students = await airtableFetch(TABLES.students);
  return students.find((s) => idKey(s.fields['תעודת זהות']) === key) || null;
}

// ---------- שנים (סיכום כספי לשנה) ----------

router.post('/year', async (req, res) => {
  try {
    const b = req.body as { id?: string; studentId?: string; schoolYear?: string; track?: string; amountDue?: number; amountPaid?: number; notes?: string };
    const schoolYear = normalizeSchoolYear(b.schoolYear);
    if (!b.studentId || !schoolYear) return res.status(400).json({ error: 'יש לבחור שנת לימודים' });
    const data = { schoolYear, track: str(b.track, 100) || null, amountDue: num(b.amountDue), amountPaid: num(b.amountPaid), notes: str(b.notes, 500) || null };
    if (b.id) await prisma.studentYear.update({ where: { id: b.id }, data });
    else
      await prisma.studentYear.upsert({
        where: { studentId_schoolYear_program: { studentId: b.studentId, schoolYear, program: '' } },
        create: { studentId: b.studentId, ...data },
        update: data,
      });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.code === 'P2002' ? 'השנה הזו כבר רשומה לתלמידה' : err.message || 'שגיאה בשמירה' });
  }
});

router.delete('/year/:id', async (req, res) => {
  try {
    const y = await prisma.studentYear.delete({ where: { id: req.params.id } });
    await prisma.studentYearMonth.deleteMany({ where: { studentId: y.studentId, schoolYear: y.schoolYear, program: y.program } });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה במחיקה' });
  }
});

// ---------- מסמכים סרוקים (אישורי תשלום, הודעות סיום, תעודות, גליונות ציונים) ----------

export const DOCUMENT_KINDS = ['אישור תשלום', 'הודעה על סיום', 'תעודה', 'גליון ציונים', 'אחר'];
const DOC_META = { id: true, kind: true, notes: true, fileName: true, fileMime: true, createdBy: true, createdAt: true } as const;

router.get('/documents/:studentId', async (req, res) => {
  try {
    const documents = await prisma.studentDocument.findMany({
      where: { studentId: req.params.studentId },
      select: DOC_META,
      orderBy: { createdAt: 'desc' },
    });
    res.json({ kinds: DOCUMENT_KINDS, documents });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת המסמכים' });
  }
});

router.post('/documents', upload.array('files', 10), async (req, res) => {
  try {
    const studentId = str(req.body.studentId, 50);
    const kind = str(req.body.kind, 50);
    const files = (req.files || []) as Express.Multer.File[];
    if (!studentId) return res.status(400).json({ error: 'חסרה תלמידה' });
    if (!DOCUMENT_KINDS.includes(kind)) return res.status(400).json({ error: 'יש לבחור סוג מסמך' });
    if (!files.length) return res.status(400).json({ error: 'לא נבחר קובץ' });
    const bad = files.find((f) => !(f.mimetype === 'application/pdf' || f.mimetype.startsWith('image/')));
    if (bad) return res.status(400).json({ error: 'אפשר להעלות רק PDF או תמונה' });
    for (const f of files) {
      await prisma.studentDocument.create({
        data: {
          studentId,
          kind,
          notes: str(req.body.notes, 500) || null,
          fileData: f.buffer,
          fileMime: f.mimetype,
          // multer מפענח את שם הקובץ כ-latin1 — מחזירים לעברית תקינה
          fileName: Buffer.from(f.originalname, 'latin1').toString('utf8'),
          createdBy: req.user!.name,
        },
      });
    }
    res.json({ success: true, count: files.length });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בהעלאת המסמך' });
  }
});

router.get('/documents/file/:id', async (req, res) => {
  try {
    const doc = await prisma.studentDocument.findUnique({ where: { id: req.params.id } });
    if (!doc) return res.status(404).json({ error: 'המסמך לא נמצא' });
    res.set('Content-Type', doc.fileMime || 'application/octet-stream');
    res.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(doc.fileName)}`);
    res.send(doc.fileData);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת המסמך' });
  }
});

router.delete('/documents/:id', async (req, res) => {
  try {
    await prisma.studentDocument.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה במחיקת המסמך' });
  }
});

// ---------- חובות לימודיים ----------

router.post('/debt', async (req, res) => {
  try {
    const b = req.body as { id?: string; studentId?: string; schoolYear?: string; subject?: string; description?: string; done?: boolean };
    const subject = str(b.subject, 200);
    if (!b.studentId || !subject) return res.status(400).json({ error: 'יש לכתוב מה חסר' });
    const prev = b.id ? await prisma.studentAcademicDebt.findUnique({ where: { id: b.id } }) : null;
    const data = {
      schoolYear: normalizeSchoolYear(b.schoolYear) || null,
      subject,
      description: str(b.description, 1000) || null,
      done: !!b.done,
      doneAt: b.done ? prev?.doneAt || new Date() : null,
    };
    if (b.id) await prisma.studentAcademicDebt.update({ where: { id: b.id }, data });
    else await prisma.studentAcademicDebt.create({ data: { studentId: b.studentId, createdBy: req.user!.name, ...data } });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בשמירה' });
  }
});

router.delete('/debt/:id', async (req, res) => {
  try {
    await prisma.studentAcademicDebt.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה במחיקה' });
  }
});

// ---------- ציון מגיליון הציונים — עריכה / הוספה / מחיקה ----------

router.post('/sheetGrade', async (req, res) => {
  try {
    const b = req.body as { id?: string; studentId?: string; schoolYear?: string; yearLabel?: string; subject?: string; detail?: string; term?: string; value?: string };
    const subject = str(b.subject, 200);
    if (!subject) return res.status(400).json({ error: 'יש לכתוב מקצוע' });
    const value = str(b.value, 200);
    const num = /^\d+(\.\d+)?$/.test(value) ? Number(value) : null;
    const data = {
      subject,
      detail: str(b.detail, 200) || null,
      term: str(b.term, 100) || null,
      score: num,
      scoreText: num === null ? value || null : null,
    };
    if (b.id) await prisma.studentSheetGrade.update({ where: { id: b.id }, data });
    else {
      const schoolYear = normalizeSchoolYear(b.schoolYear);
      if (!b.studentId || !schoolYear) return res.status(400).json({ error: 'חסרה שנת לימודים' });
      const last = await prisma.studentSheetGrade.findFirst({ where: { studentId: b.studentId, schoolYear }, orderBy: { sort: 'desc' } });
      await prisma.studentSheetGrade.create({
        data: { studentId: b.studentId, schoolYear, yearLabel: str(b.yearLabel, 50) || last?.yearLabel || null, cohort: last?.cohort || null, sort: (last?.sort ?? -1) + 1, ...data },
      });
    }
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בשמירה' });
  }
});

router.delete('/sheetGrade/:id', async (req, res) => {
  try {
    await prisma.studentSheetGrade.delete({ where: { id: req.params.id } });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה במחיקה' });
  }
});

// ---------- ייבוא מאקסל ----------

// עמודות הקובץ — מזוהות לפי הכותרת (כמה כינויים לכל עמודה)
const IMPORT_COLUMNS: { key: string; title: string; aliases: string[]; example: string }[] = [
  { key: 'firstName', title: 'שם פרטי', aliases: ['שם פרטי', 'פרטי'], example: 'שרה' },
  { key: 'lastName', title: 'שם משפחה', aliases: ['שם משפחה', 'משפחה'], example: 'כהן' },
  { key: 'idNumber', title: 'תעודת זהות', aliases: ['תעודת זהות', 'ת.ז', 'תז', 'ת"ז', 'מספר זהות'], example: '123456789' },
  { key: 'gradYear', title: 'מחזור (שנת סיום)', aliases: ['מחזור', 'שנת סיום', 'מחזור (שנת סיום)'], example: 'תשפ"ג' },
  { key: 'schoolYear', title: 'שנת לימודים', aliases: ['שנת לימודים', 'שנה'], example: 'תשפ"ב' },
  { key: 'track', title: 'מסלול / כיתה', aliases: ['מסלול / כיתה', 'מסלול', 'כיתה', 'מגמה'], example: 'אדריכלות שנה א' },
  { key: 'amountDue', title: 'סכום לתשלום בשנה', aliases: ['סכום לתשלום בשנה', 'סכום לתשלום', 'לתשלום'], example: '18500' },
  { key: 'amountPaid', title: 'שולם', aliases: ['שולם', 'סכום ששולם'], example: '17000' },
  { key: 'academicDebt', title: 'חוב לימודי', aliases: ['חוב לימודי', 'חובות לימודיים', 'חובות לימודי', 'השלמות'], example: 'מבחן בתורת הבנייה' },
  { key: 'financialDebt', title: 'חוב כספי', aliases: ['חוב כספי', 'יתרת חוב'], example: '' },
  { key: 'financialNote', title: 'חובות כספיים (הערה)', aliases: ['חובות כספיים', 'חובות כספיים (הערה)'], example: '' },
  { key: 'contact', title: 'פלאפון אישי', aliases: ['פלאפון אישי', 'טלפון אישי', 'פלאפון', 'טלפון', 'פרטי קשר', 'נייד', 'טלפון נייד'], example: '050-0000000' },
  { key: 'birthDateHe', title: 'תאריך לידה עברי', aliases: ['תאריך לידה עברי', 'ת.ל עברי'], example: '' },
  { key: 'birthDate', title: 'תאריך לידה לועזי', aliases: ['תאריך לידה לועזי', 'ת.ל לועזי', 'תאריך לידה'], example: '' },
  { key: 'address', title: 'כתובת', aliases: ['כתובת', 'רחוב'], example: 'הרצל 1' },
  { key: 'city', title: 'עיר', aliases: ['עיר', 'עיר מגורים', 'ישוב', 'יישוב'], example: 'באר שבע' },
  { key: 'highSchool', title: 'תיכון', aliases: ['תיכון'], example: '' },
  { key: 'specialization', title: 'התמחות', aliases: ['התמחות'], example: '' },
  { key: 'teachingStudies', title: 'לימודי הוראה', aliases: ['לימודי הוראה'], example: '' },
  { key: 'motherName', title: 'שם אמא', aliases: ['שם אמא', 'שם האם'], example: '' },
  { key: 'motherId', title: 'ת.ז. אמא', aliases: ['ת.ז אמא', 'תז אמא', 'ת"ז אמא'], example: '' },
  { key: 'motherPhone', title: 'פלאפון אמא', aliases: ['פלאפון אמא', 'טלפון אמא', 'טלפון האם'], example: '' },
  { key: 'fatherName', title: 'שם אבא', aliases: ['שם אבא', 'שם האב'], example: '' },
  { key: 'fatherId', title: 'ת.ז. אבא', aliases: ['ת.ז אבא', 'תז אבא', 'ת"ז אבא'], example: '' },
  { key: 'fatherPhone', title: 'פלאפון אבא', aliases: ['פלאפון אבא', 'טלפון אבא', 'טלפון האב'], example: '' },
  { key: 'hmo', title: 'קופת חולים', aliases: ['קופת חולים', 'קופ"ח'], example: '' },
  { key: 'notes', title: 'הערות', aliases: ['הערות', 'הערה'], example: '' },
];
// מפתח בקובץ ← שדה בטבלת התלמידות ב-Airtable
const IMPORT_TO_AIRTABLE: Record<string, string> = {
  firstName: 'שם פרטי',
  lastName: 'שם מלא',
  idNumber: 'תעודת זהות',
  contact: 'פרטי קשר',
  address: 'כתובת',
  city: 'עיר',
  motherName: 'שם אמא',
  motherId: 'ת.ז אמא',
  motherPhone: 'טלפון אמא',
  fatherName: 'שם אבא',
  fatherId: 'ת.ז אבא',
  fatherPhone: 'טלפון אבא',
  highSchool: 'תיכון',
  specialization: 'התמחות',
  hmo: 'קופת חולים',
};

router.get('/importTemplate', async (_req, res) => {
  try {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('בוגרות');
    ws.views = [{ rightToLeft: true, state: 'frozen', ySplit: 1 }];
    ws.columns = IMPORT_COLUMNS.map((c) => ({ header: c.title, key: c.key, width: Math.max(12, c.title.length + 4) }));
    ws.getRow(1).font = { bold: true };
    ws.addRow(Object.fromEntries(IMPORT_COLUMNS.map((c) => [c.key, c.example])));
    ws.addRow({ firstName: 'שרה', lastName: 'כהן', idNumber: '123456789', schoolYear: 'תשפ"ג', track: 'אדריכלות שנה ב', amountDue: '18500', amountPaid: '18500' });
    const help = wb.addWorksheet('הסבר');
    help.views = [{ rightToLeft: true }];
    [
      'שורה לכל שנה שהתלמידה למדה. תלמידה שלמדה שנתיים — שתי שורות עם אותה ת.ז.',
      'פרטים אישיים מספיק לכתוב בשורה אחת. שורות לדוגמה אפשר למחוק.',
      'תלמידה שכבר קיימת במערכת (לפי ת.ז., ואם אין — לפי שם) לא תיווצר שוב: רק יתווספו לה הנתונים, ושדות שכבר מלאים לא ישתנו.',
      'מי שיש לה "מחזור" תסומן כבוגרת.',
      'אפשר גם קובץ עם גיליון לכל מחזור: אם בשם הגיליון יש שנים (למשל "מחזור ב תשפ"א - תשפ"ב"), השנים והמחזור נלקחים ממנו.',
      'שנה אפשר לכתוב בעברית (תשפ"ב) או בלועזית לפי שנת ההתחלה (2021).',
    ].forEach((t) => help.addRow([t]));
    help.getColumn(1).width = 110;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent('תבנית ייבוא בוגרות.xlsx')}`);
    await wb.xlsx.write(res);
    res.end();
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה ביצירת התבנית' });
  }
});

const cellText = (c: any): string => {
  if (c === null || c === undefined) return '';
  if (c instanceof Date) return c.toISOString().slice(0, 10);
  if (typeof c === 'object' && 'text' in c) return norm(c.text);
  return norm(c);
};
const headerKey = (h: string) => h.replace(/["'״׳.\s]/g, '');

type ImportRow = Record<string, string> & { _row: string };

/**
 * ברשומות רבות ב-Airtable כל השם כתוב ב"שם מלא" ("אלוש אגם") והשם הפרטי ריק. אסור למלא אז את
 * "שם פרטי" — "שם התלמידה" (פרטי + מלא) ייצא "אגם אלוש אגם". כך גם לשם משפחה שכבר כלול.
 */
function alreadyInName(record: AirtableRecord, field: string, value: string): boolean {
  if (field !== 'שם פרטי' && field !== 'שם מלא') return false;
  const words = new Set(norm(record.fields['שם מלא']).split(' ').concat(norm(record.fields['שם פרטי']).split(' ')).filter(Boolean));
  return norm(value).split(' ').every((w) => words.has(w));
}

/** השנים העבריות שבשם גיליון: 'מחזור ב תשפ"א - תשפ"ב' ← ['תשפ"א', 'תשפ"ב'] */
function yearsInSheetName(name: string): string[] {
  return (name.match(/תש[א-ת]?["״'׳]{0,2}[א-ת]/g) || []).map(normalizeSchoolYear).filter(Boolean);
}

function parseImport(rows: any[][]): { rows: ImportRow[]; missing: string[] } {
  const wanted = new Map<string, string>();
  for (const c of IMPORT_COLUMNS) for (const a of c.aliases) wanted.set(headerKey(a), c.key);
  const headerIdx = rows.findIndex((r) => r.filter((c) => wanted.has(headerKey(cellText(c)))).length >= 2);
  if (headerIdx < 0) return { rows: [], missing: ['שורת כותרות (שם פרטי, שם משפחה, תעודת זהות...)'] };
  const cols = rows[headerIdx].map((c) => wanted.get(headerKey(cellText(c))) || '');
  const out: ImportRow[] = [];
  rows.slice(headerIdx + 1).forEach((r, i) => {
    const row: ImportRow = { _row: String(headerIdx + i + 2) };
    cols.forEach((k, j) => {
      if (k && !row[k]) row[k] = cellText(r[j]);
    });
    if (Object.keys(row).some((k) => k !== '_row' && row[k])) out.push(row);
  });
  return { rows: out, missing: [] };
}

/**
 * ייבוא: קודם תצוגה מקדימה (commit=false) — מה ייווצר, מה יעודכן ומה לא תקין. רק אחרי אישור
 * (commit=true) נכתב משהו ל-Airtable ולמסד.
 */
router.post('/import', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'חסר קובץ' });
    const commit = req.body.commit === 'true';
    // ייבוא של בוגרות (ברירת המחדל) — כולן מסומנות "בוגרת" גם בלי עמודת מחזור
    const markAlumni = req.body.markAlumni !== 'false';
    // יש מחזור — לפיו: מחזור שעוד לומד (למשל תשפ"ז / תשפ"ח) לא מסומן כבוגרות. אין מחזור — לפי הסימון בטופס.
    const isAlumni = (gradYear: string) => cohortFinished(gradYear) ?? markAlumni;
    const fileName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
    // כל הגיליונות בקובץ — למשל גיליון לכל מחזור. גיליון בלי שורת כותרות מוכרת מדולג.
    const sheets: { name: string; rows: any[][] }[] = [];
    if (/\.xlsx$/i.test(fileName)) {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(req.file.buffer as any);
      wb.worksheets.forEach((ws) => sheets.push({ name: ws.name.trim(), rows: sheetRows(ws) }));
    } else if (/\.csv$/i.test(fileName)) {
      sheets.push({ name: '', rows: parseCsv(req.file.buffer.toString('utf8')) });
    } else {
      return res.status(400).json({ error: 'אפשר לייבא רק קובץ Excel (xlsx) או CSV' });
    }
    const parsed = { rows: [] as ImportRow[] };
    const sheetSummary: { name: string; rows: number; years: string[] }[] = [];
    for (const sh of sheets) {
      const p = parseImport(sh.rows);
      if (p.missing.length) continue;
      const years = yearsInSheetName(sh.name);
      for (const r of p.rows) {
        if (sh.name) r._row = `${sh.name}, שורה ${r._row}`;
        (r as any)._sheetYears = years;
      }
      parsed.rows.push(...p.rows);
      sheetSummary.push({ name: sh.name, rows: p.rows.length, years });
    }
    if (!sheetSummary.length) return res.status(400).json({ error: 'לא נמצאה בקובץ שורת כותרות (שם פרטי, שם משפחה, תעודת זהות...)' });

    const students = await airtableFetch(TABLES.students);
    const byId = new Map<string, AirtableRecord>();
    const byName = new Map<string, AirtableRecord[]>();
    for (const s of students) {
      const k = idKey(s.fields['תעודת זהות']);
      if (k && !byId.has(k)) byId.set(k, s);
      const n = studentName(s);
      if (n) byName.set(n, [...(byName.get(n) || []), s]);
    }
    // רשומה שכבר שויכה לשורה בקובץ — לא משייכים אותה שוב לתלמידה אחרת
    const claimed = new Set<string>();

    /**
     * ת.ז. קובעת, לא השם: שורה עם ת.ז. מתאימה רק לתלמידה עם אותה ת.ז. — או לתלמידה יחידה באותו
     * שם שאין לה ת.ז. בכלל (ואז הת.ז. נכתבת לה). שתי בנות עם אותו שם ות.ז. שונה = שתי תלמידות.
     */
    function findExisting(id: string, name: string): { record: AirtableRecord | null; problem?: string } {
      if (id) {
        const byIdRec = byId.get(id);
        if (byIdRec) return { record: byIdRec };
        const noId = (byName.get(name) || []).filter((s) => !idKey(s.fields['תעודת זהות']) && !claimed.has(s.id));
        return { record: noId.length === 1 ? noId[0] : null };
      }
      const same = (byName.get(name) || []).filter((s) => !claimed.has(s.id));
      if (same.length > 1) return { record: null, problem: `יש במערכת ${same.length} תלמידות בשם "${name}" — חובה לכתוב ת.ז.` };
      if (same.length === 1 && idKey(same[0].fields['תעודת זהות']))
        return { record: null, problem: `במערכת כבר יש "${name}" עם ת.ז. — יש לכתוב ת.ז. בשורה כדי לדעת אם זו אותה תלמידה` };
      return { record: same[0] || null };
    }

    // מקבצים שורות לפי תלמידה (ת.ז., ואם אין — שם)
    type Person = {
      key: string;
      name: string;
      rows: ImportRow[];
      existing: AirtableRecord | null;
      fields: Record<string, string>;
      gradYear: string;
      notes: string;
      extra: { birthDateHe?: string; birthDate?: string; teachingStudies?: string; openingDebt?: number };
      years: { schoolYear: string; track: string; amountDue: number; amountPaid: number; hasAmounts: boolean }[];
      debts: { schoolYear: string; subject: string }[];
    };
    const people = new Map<string, Person>();
    const problems: { row: string; message: string }[] = [];
    for (const r of parsed.rows) {
      const name = norm(`${r.firstName || ''} ${r.lastName || ''}`);
      const id = idKey(r.idNumber);
      if (!id && (!r.firstName || !r.lastName)) {
        problems.push({ row: r._row, message: 'חסרים שם פרטי ושם משפחה (או ת.ז.)' });
        continue;
      }
      if (r.idNumber && id.length > 9) {
        problems.push({ row: r._row, message: `ת.ז. לא תקינה: ${r.idNumber}` });
        continue;
      }
      const key = id ? `id:${id}` : `name:${name}`;
      let p = people.get(key);
      if (!p) {
        const found = findExisting(id, name);
        if (found.problem) {
          problems.push({ row: r._row, message: found.problem });
          continue;
        }
        const existing = found.record;
        if (existing) claimed.add(existing.id);
        p = { key, name: name || (existing ? studentName(existing) : ''), rows: [], existing, fields: {}, gradYear: '', notes: '', extra: {}, years: [], debts: [] };
        people.set(key, p);
      }
      p.rows.push(r);
      for (const [k, f] of Object.entries(IMPORT_TO_AIRTABLE)) if (r[k] && !p.fields[f]) p.fields[f] = str(r[k], 200);
      // ת.ז. שנשמרה באקסל כמספר מאבדת את האפס שבהתחלה — משלימים ל-9 ספרות
      if (id) p.fields['תעודת זהות'] = id.padStart(9, '0');
      if (!p.name && name) p.name = name;
      const sheetYears: string[] = (r as any)._sheetYears || [];
      // מחזור: מהעמודה, ואם אין — השנה האחרונה בשם הגיליון
      const grad = normalizeSchoolYear(r.gradYear) || sheetYears[sheetYears.length - 1] || '';
      if (grad) p.gradYear = grad;
      const addNote = (t: string) => {
        if (t && !p!.notes.includes(t)) p!.notes = p!.notes ? `${p!.notes}; ${t}` : t;
      };
      if (r.notes) addNote(r.notes);
      if (r.financialNote) addNote(`חובות כספיים: ${r.financialNote}`);
      if (r.birthDateHe) p.extra.birthDateHe = r.birthDateHe;
      if (r.birthDate) p.extra.birthDate = r.birthDate;
      if (r.teachingStudies) p.extra.teachingStudies = r.teachingStudies;
      if (r.financialDebt && num(r.financialDebt) > 0) p.extra.openingDebt = num(r.financialDebt);
      const hasAmounts = !!(r.amountDue || r.amountPaid);
      const schoolYear = normalizeSchoolYear(r.schoolYear);
      const addYear = (y: string, withAmounts: boolean) => {
        const prevYear = p!.years.find((x) => x.schoolYear === y);
        if (prevYear && !withAmounts) return; // לא דורסים שנה עם סכומים בשנה בלי
        p!.years = p!.years.filter((x) => x.schoolYear !== y);
        p!.years.push({
          schoolYear: y,
          track: str(r.track, 100) || prevYear?.track || '',
          amountDue: withAmounts ? num(r.amountDue) : 0,
          amountPaid: withAmounts ? num(r.amountPaid) : 0,
          hasAmounts: withAmounts,
        });
      };
      if (schoolYear) addYear(schoolYear, hasAmounts);
      else {
        // בלי עמודת שנה — השנים משם הגיליון (שנים שלמדה, בלי סכומים)
        for (const y of sheetYears) addYear(y, false);
        if (hasAmounts) problems.push({ row: r._row, message: 'יש סכומים בלי "שנת לימודים" — הסכומים לא ייובאו' });
      }
      if (r.academicDebt) {
        // בקובץ מסומן לפעמים רק V — אז כותבים חוב כללי, ומפרטים בתיק
        const subject = /^[vV✓✔xX]$/.test(r.academicDebt.trim()) ? 'חוב לימודי (מסומן בקובץ — לפרט)' : str(r.academicDebt, 200);
        p.debts.push({ schoolYear: schoolYear || sheetYears[sheetYears.length - 1] || '', subject });
      }
    }

    const list = [...people.values()];
    if (!commit) {
      return res.json({
        preview: true,
        newCount: list.filter((p) => !p.existing).length,
        existingCount: list.filter((p) => p.existing).length,
        yearsCount: list.reduce((s, p) => s + p.years.length, 0),
        debtsCount: list.reduce((s, p) => s + p.debts.length, 0),
        financialDebtCount: list.filter((p) => p.extra.openingDebt).length,
        sheets: sheetSummary,
        people: list.map((p) => ({
          name: p.name || (p.existing ? studentName(p.existing) : ''),
          idNumber: p.fields['תעודת זהות'] || '',
          existing: !!p.existing,
          gradYear: p.gradYear,
          alumni: isAlumni(p.gradYear),
          years: p.years.map((y) => y.schoolYear),
          debts: p.debts.length,
        })),
        problems,
      });
    }

    // כתיבה: יצירת החדשות בקבוצות, ולקיימות — רק שדות שעוד ריקים ב-Airtable
    const toCreate = list.filter((p) => !p.existing);
    const created = await airtableBatchCreate(
      TABLES.students,
      toCreate.map((p) => p.fields)
    );
    toCreate.forEach((p, i) => (p.existing = created[i]));
    const updates = list
      .filter((p) => !toCreate.includes(p))
      .map((p) => ({
        id: p.existing!.id,
        fields: Object.fromEntries(
          Object.entries(p.fields).filter(([f, v]) => !norm(p.existing!.fields[f]) && !alreadyInName(p.existing!, f, v))
        ),
      }))
      .filter((u) => Object.keys(u.fields).length);
    if (updates.length) await airtableBatchUpdate(TABLES.students, updates);

    let years = 0;
    let debts = 0;
    for (const p of list) {
      const studentId = p.existing!.id;
      const prev = await prisma.studentProfile.findUnique({ where: { studentId } });
      const notes = prev?.notes && p.notes && prev.notes.includes(p.notes) ? prev.notes : [prev?.notes, p.notes].filter(Boolean).join('; ');
      await saveProfile(studentId, {
        status: isAlumni(p.gradYear) ? 'בוגרת' : p.gradYear ? 'פעילה' : prev?.status,
        gradYear: p.gradYear || prev?.gradYear || '',
        notes,
        // רק מה שיש בקובץ — שדה שחסר בקובץ לא מוחק את מה שכבר נשמר
        ...(p.extra.birthDateHe ? { birthDateHe: p.extra.birthDateHe } : {}),
        ...(p.extra.birthDate ? { birthDate: p.extra.birthDate } : {}),
        ...(p.extra.teachingStudies ? { teachingStudies: p.extra.teachingStudies } : {}),
        ...(p.extra.openingDebt ? { openingDebt: p.extra.openingDebt } : {}),
      });
      for (const y of p.years) {
        const data = { track: y.track || null, amountDue: y.amountDue, amountPaid: y.amountPaid };
        // שנה בלי סכומים בקובץ — לא מאפסת סכומים שכבר נרשמו לשנה הזו
        const update = y.hasAmounts ? data : y.track ? { track: y.track } : {};
        await prisma.studentYear.upsert({
          where: { studentId_schoolYear_program: { studentId, schoolYear: y.schoolYear, program: '' } },
          create: { studentId, schoolYear: y.schoolYear, ...data },
          update,
        });
        years++;
      }
      for (const d of p.debts) {
        const dup = await prisma.studentAcademicDebt.findFirst({ where: { studentId, subject: d.subject } });
        if (dup) continue;
        await prisma.studentAcademicDebt.create({ data: { studentId, schoolYear: d.schoolYear || null, subject: d.subject, createdBy: req.user!.name } });
        debts++;
      }
    }
    res.json({ success: true, created: created.length, updated: list.length - created.length, years, debts, problems });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בייבוא' });
  }
});

// ---------- ייבוא דוח תשלומים שנתי (גיליון לכל כיתה, עמודה לכל חודש) ----------

/** סכום מתא: "1650", "1,650", "1100+650" — אחרת null (הערה) */
function parseAmount(t: string): number | null {
  const s = t.replace(/[,₪\s]/g, '');
  if (!s) return null;
  if (/^\d+(\.\d+)?(\+\d+(\.\d+)?)*$/.test(s)) return s.split('+').reduce((a, b) => a + Number(b), 0);
  return null;
}

/** אופן תשלום שאומר שהגבייה לא עברה — הסכום נשאר חוב ("אין הרשאה", "אכ"מ" = אין כיסוי מספיק) */
const FAILED_COLLECTION = /אין\s*הרשאה|אכ["״']?מ|אין\s*כיסוי\s*מספיק/;

type PayMonth = { month: number; amount: number | null; amountText: string | null; method: string | null; debt: number; debtText: string | null };
type PayRow = {
  row: string;
  sheet: string;
  program: string;
  id: string;
  first: string;
  last: string;
  track: string;
  spec: string;
  notes: string[];
  months: PayMonth[];
  /** גיליון בלי חודשים (סכום שנתי) — כמה היה לשלם וכמה שולם */
  fixedDue?: number;
  fixedPaid?: number;
};

/** גיליון כיתה: שם משפחה, שם פרטי, ת"ז, התמחות, תשלום חודשי, ואז לכל חודש: "חודש 9", אופן תשלום, סה"כ חוב */
function parsePaymentSheet(sheet: string, rows: any[][]): PayRow[] | null {
  const headerIdx = rows.findIndex(
    (r) =>
      r.some((c) => /^חודש\s*\d+$/.test(cellText(c))) &&
      (r.some((c) => headerKey(cellText(c)) === 'שםפרטי' || headerKey(cellText(c)) === 'שםמשפחה') ||
        (r.some((c) => headerKey(cellText(c)) === 'שם') && r.some((c) => headerKey(cellText(c)) === 'משפחה')))
  );
  if (headerIdx < 0) return null;
  const h = Array.from(rows[headerIdx], (c) => cellText(c));
  const hk = h.map(headerKey);
  let firstCol = hk.indexOf('שםפרטי');
  // בגיליון אחד כותרת שם המשפחה נמחקה — אז זו העמודה שלפני השם הפרטי
  let lastCol = hk.indexOf('שםמשפחה') >= 0 ? hk.indexOf('שםמשפחה') : firstCol - 1;
  // כותרת השם הפרטי נמחקה / שובשה (";") — זו העמודה שאחרי שם המשפחה
  if (firstCol < 0 && lastCol >= 0) firstCol = lastCol + 1;
  // גיליון "שנה ג": כותרות "שם" / "משפחה" — אבל בפועל כמו בשאר הגיליונות: משפחה בעמודה הראשונה, שם פרטי בשנייה
  if (firstCol < 0) {
    const a = hk.indexOf('שם');
    const b = hk.indexOf('משפחה');
    lastCol = Math.min(a, b);
    firstCol = Math.max(a, b);
  }
  const payNoteCol = hk.indexOf('תשלום'); // הערת תשלום חופשית ("שולם 2800 בצ'קים")
  const idCol = hk.findIndex((x) => x.endsWith('תז') || x === 'תעודתזהות'); // גם "מס' ת"ז"
  const annualMethodCol = hk.findIndex((x) => x.includes('אופן') && x.includes('שנתי'));
  // "אופן תשלום חודש 9" — עמודת אופן תשלום של חודש מסוים (לפעמים לפני עמודת החודש)
  const monthMethodCol = new Map<number, number>();
  hk.forEach((x, i) => {
    const m = x.match(/^(?:אופן|צורת)תשלוםחודש(\d+)$/);
    if (m) monthMethodCol.set(Number(m[1]), i);
  });
  const specCol = hk.indexOf('התמחות');
  const feeCol = hk.indexOf('תשלוםחודשי');
  const notesCol = hk.indexOf('הערות');
  const discountCol = hk.findIndex((x) => x.startsWith('הנחה'));
  const monthCols = h
    .map((x, i) => {
      const m = x.match(/^חודש\s*(\d+)$/);
      return m ? { i, month: Number(m[1]) } : null;
    })
    .filter(Boolean) as { i: number; month: number }[];

  // חודש "פעיל" בגיליון = חודש שמולא ליותר ממחצית הבנות. חודש ריק אצל רוב הבנות (סוף שנה שעוד לא
  // הוזן, קיץ) — לא נחשב חוב; חודש ריק רק אצל בת אחת בחודש פעיל — חוב.
  const dataRows = rows.slice(headerIdx + 1).filter((r) => cellText(r[firstCol]) && cellText(r[lastCol]));
  const activeMonth = new Set(
    monthCols
      .filter(({ i }) => dataRows.filter((r) => cellText(r[i]) || cellText(r[i + 1])).length > dataRows.length / 2)
      .map(({ month }) => month)
  );
  const out: PayRow[] = [];
  rows.slice(headerIdx + 1).forEach((r, k) => {
    const t = (i: number) => (i >= 0 ? cellText(r[i]) : '');
    const first = t(firstCol);
    const last = t(lastCol);
    if (!first || !last) return;
    const months: PayMonth[] = [];
    // התשלום החודשי של הבת — לחודשים שלא שולמו (ריקים / "אין הרשאה")
    const fee = parseAmount(t(feeCol));
    monthCols.forEach(({ i, month }, n) => {
      const next = monthCols[n + 1]?.i ?? h.length;
      let methodCol = -1;
      let debtCol = -1;
      for (let j = i + 1; j < next; j++) {
        if (hk[j].includes('שנתי') || /חודש\d/.test(hk[j])) continue; // אופן תשלום שנתי / של חודש אחר
        if (hk[j].includes('אופן') || hk[j].includes('צורתתשלום')) methodCol = j;
        else if (hk[j].includes('חוב')) debtCol = j;
      }
      if (monthMethodCol.has(month)) methodCol = monthMethodCol.get(month)!;
      const amountRaw = t(i);
      const amount = parseAmount(amountRaw);
      const debtRaw = t(debtCol);
      const debtNum = !debtRaw || debtRaw === 'ללא' ? 0 : parseAmount(debtRaw);
      const m: PayMonth = {
        month,
        amount,
        amountText: amountRaw && amount === null ? str(amountRaw, 200) : null,
        method: str(t(methodCol), 100) || null,
        debt: debtNum ?? 0,
        debtText: debtRaw && debtRaw !== 'ללא' && debtNum === null ? str(debtRaw, 200) : null,
      };
      // "אין הרשאה" / "אכ"מ" — הגבייה לא עברה: הסכום שבתא (ואם אין — התשלום החודשי) נשאר חוב
      if (m.method && FAILED_COLLECTION.test(m.method)) {
        const due = amount || fee || 0;
        m.amount = null;
        m.amountText = amountRaw ? `לא נגבה: ${amountRaw}` : 'לא נגבה';
        if (!m.debt && due) m.debt = due;
      }
      // חודש ריק לגמרי (בלי סכום, בלי אופן תשלום ובלי חוב רשום) — לא שולם: החוב הוא התשלום החודשי
      else if (!amountRaw && !m.method && !debtRaw && fee && activeMonth.has(month)) {
        m.amountText = 'לא שולם';
        m.debt = fee;
      }
      if (m.amount !== null || m.amountText || m.method || m.debt || m.debtText) months.push(m);
    });
    const notes: string[] = [];
    if (t(feeCol)) notes.push(`תשלום חודשי: ${t(feeCol)}`);
    if (t(discountCol) && t(discountCol) !== '0') notes.push(`הנחה: ${t(discountCol)}%`);
    if (t(notesCol)) notes.push(t(notesCol));
    if (t(payNoteCol)) notes.push(t(payNoteCol));
    if (t(annualMethodCol)) notes.push(`אופן תשלום שנתי: ${t(annualMethodCol)}`);
    out.push({
      row: `${sheet}, שורה ${headerIdx + k + 2}`,
      sheet,
      // גיליון "הוראה" — לימודי הוראה באותה שנה: נשמר כשורה נפרדת ליד הכיתה
      program: /הוראה/.test(sheet) ? 'הוראה' : /שנה\s*ג/.test(sheet) ? 'שנה ג' : '',
      id: idKey(t(idCol)),
      first,
      last,
      track: [sheet, t(specCol)].filter(Boolean).join(' · '),
      spec: t(specCol),
      notes,
      months,
    });
  });
  return out;
}

/**
 * גיליון "הוראה" / "שנה ג" בלי עמודות חודשים (תשפ"ה): משפחה, שם, ת"ז, ואחריהן הערות חופשיות
 * ("הוק · 240 מחודש 12 · 1920 עד חודש 7"). אם יש עמודת "סכום" — זה הסכום השנתי, ו"לא שולם" באופן התשלום = חוב.
 */
function parseFreeformProgramSheet(sheet: string, rows: any[][]): PayRow[] | null {
  const program = /הוראה/.test(sheet) ? 'הוראה' : /שנה\s*ג/.test(sheet) ? 'שנה ג' : '';
  if (!program) return null;
  const isId = (x: string) => x.endsWith('תז') || x === 'תעודתזהות';
  const headerIdx = rows.findIndex((r) => {
    const k = Array.from(r, (c) => headerKey(cellText(c)));
    return k.some(isId) && k.some((x) => x === 'משפחה' || x === 'שםמשפחה');
  });
  if (headerIdx < 0) return null;
  const h = Array.from(rows[headerIdx], (c) => cellText(c));
  const hk = h.map(headerKey);
  const a = hk.findIndex((x) => x === 'משפחה' || x === 'שםמשפחה');
  const b = hk.findIndex((x) => x === 'שם' || x === 'שםפרטי');
  if (b < 0) return null;
  const lastCol = Math.min(a, b);
  const firstCol = Math.max(a, b);
  const idCol = hk.findIndex(isId);
  const amountCol = hk.findIndex((x) => x === 'סכום');
  const methodCol = hk.findIndex((x) => x.includes('אופן'));
  const skipCol = new Set([lastCol, firstCol, idCol, amountCol, methodCol]);
  hk.forEach((x, i) => {
    if (/פלאפון|טלפון|נייד/.test(x)) skipCol.add(i);
  });
  const width = Math.max(h.length, ...rows.slice(headerIdx + 1).map((r) => r.length));
  const out: PayRow[] = [];
  rows.slice(headerIdx + 1).forEach((r, k) => {
    const t = (i: number) => (i >= 0 ? cellText(r[i]) : '');
    const first = t(firstCol);
    const last = t(lastCol);
    // שורות כותרת של חלק נוסף ("כיתה י"ד", "משפחה | שם")
    if (!first || !last || /כיתה/.test(first + last) || headerKey(last) === 'משפחה' || headerKey(first) === 'שם') return;
    const notes: string[] = [];
    for (let i = 0; i < width; i++) {
      if (skipCol.has(i)) continue;
      const v = t(i);
      if (!v || (i === 0 && /^\d{1,3}$/.test(v))) continue; // מספור שורות
      const label = h[i] && !/\d{3}/.test(h[i]) ? h[i] : '';
      notes.push(label ? `${label}: ${v}` : v);
    }
    const method = t(methodCol);
    let fixedDue: number | undefined;
    let fixedPaid: number | undefined;
    const amount = parseAmount(t(amountCol));
    if (amount !== null) {
      fixedDue = amount;
      fixedPaid = /לא\s*שולם/.test(method) ? 0 : amount;
    }
    if (t(amountCol) && amount === null) notes.unshift(`סכום: ${t(amountCol)}`);
    if (method) notes.unshift(`אופן תשלום: ${method}`);
    out.push({
      row: `${sheet}, שורה ${headerIdx + k + 2}`,
      sheet,
      program,
      id: idKey(t(idCol)),
      first,
      last,
      track: sheet,
      spec: '',
      notes,
      months: [],
      fixedDue,
      fixedPaid,
    });
  });
  return out;
}

/** גיליון "תשלומים נוספים": שורת תאריכים, שורת שמות האירועים (משפחה, שם, ...), ואז בת בכל שורה */
function parseExtraSheet(rows: any[][]): Map<string, string[]> {
  const byName = new Map<string, string[]>();
  const hr = rows.findIndex((r) => r.some((c) => cellText(c) === 'משפחה') && r.some((c) => cellText(c) === 'שם'));
  if (hr < 0) return byName;
  const titles = Array.from(rows[hr], (c) => cellText(c));
  const dates = hr > 0 ? Array.from(rows[hr - 1], (c) => cellText(c)) : [];
  const lastCol = titles.indexOf('משפחה');
  const firstCol = titles.indexOf('שם');
  for (const r of rows.slice(hr + 1)) {
    const name = norm(`${cellText(r[firstCol])} ${cellText(r[lastCol])}`);
    if (!cellText(r[firstCol])) continue;
    const items = new Map<string, string[]>();
    titles.forEach((title, j) => {
      if (j === lastCol || j === firstCol || !title) return;
      const v = cellText(r[j]);
      if (!v) return;
      const label = /חודש/.test(dates[j] || '') ? `${title} (${dates[j].replace(/^חודש\s*/, '')})` : title;
      items.set(label, [...(items.get(label) || []), v]);
    });
    if (items.size) byName.set(name, [...items.entries()].map(([l, v]) => `${l}: ${v.join(' ')}`));
  }
  return byName;
}

/**
 * ייבוא דוח תשלומים של שנה: לכל בת (לפי ת.ז.) — סיכום השנה (שולם + חוב) ופירוט חודשי, ותשלומים
 * נוספים כהערה. בת שלא נמצאה במערכת לפי ת.ז. לא נוצרת — מופיעה ברשימת הבעיות.
 */
router.post('/importPayments', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'חסר קובץ' });
    const commit = req.body.commit === 'true';
    const fileName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
    // השנה משם הקובץ — מילה שלמה ("דוח תשלומים תשפה" ← תשפ"ה, ולא "תשלו" מתוך "תשלומים")
    const fromName = fileName.match(/(?:^|[^א-ת])(תש[א-ת]?["״'׳_]{0,2}[א-ת])(?=[^א-ת]|$)/)?.[1]?.replace(/_/g, '');
    const schoolYear = normalizeSchoolYear(req.body.schoolYear) || normalizeSchoolYear(fromName);
    if (!schoolYear) return res.status(400).json({ error: 'יש לבחור את שנת הלימודים של הקובץ' });
    if (!/\.xlsx$/i.test(fileName)) return res.status(400).json({ error: 'אפשר לייבא רק קובץ Excel (xlsx)' });

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer as any);
    const rows: PayRow[] = [];
    const sheets: { name: string; rows: number }[] = [];
    let extras = new Map<string, string[]>();
    for (const ws of wb.worksheets) {
      const name = ws.name.trim();
      const data = sheetRows(ws);
      if (/נוספ/.test(name)) {
        extras = parseExtraSheet(data);
        sheets.push({ name, rows: extras.size });
        continue;
      }
      const parsed = parsePaymentSheet(name, data) ?? parseFreeformProgramSheet(name, data);
      if (!parsed) continue;
      rows.push(...parsed);
      sheets.push({ name, rows: parsed.length });
    }
    if (!rows.length) return res.status(400).json({ error: 'לא נמצא בקובץ גיליון עם עמודות "שם פרטי" ו"חודש 9"...' });

    // ת.ז. שהועתקה בטעות בגיליון הוראה / שנה ג (למשל ת.ז. של הבת מהשורה הסמוכה):
    // אם לבת יש בגיליון הכיתה ת.ז. אחרת (אחת בלבד) — לוקחים את זו שבגיליון הכיתה
    const fixes: { row: string; message: string }[] = [];
    const nameKey = (r: PayRow) => norm(`${r.first} ${r.last}`).replace(/\s+/g, ' ');
    const classIds = new Map<string, Set<string>>();
    const classNamesOfId = new Map<string, Set<string>>();
    for (const r of rows) {
      if (r.program || !r.id) continue;
      classIds.set(nameKey(r), (classIds.get(nameKey(r)) || new Set()).add(r.id));
      classNamesOfId.set(r.id, (classNamesOfId.get(r.id) || new Set()).add(nameKey(r)));
    }
    for (const r of rows) {
      if (!r.program) continue;
      const ids = classIds.get(nameKey(r));
      const idTakenByOther = !!r.id && !!classNamesOfId.get(r.id) && !classNamesOfId.get(r.id)!.has(nameKey(r));
      if (ids && ids.size === 1 && !ids.has(r.id) && idTakenByOther) {
        const right = [...ids][0];
        fixes.push({
          row: r.row,
          message: `${r.first} ${r.last}: הת.ז. בשורה הזו (מסתיימת ב-${r.id.slice(-4) || '—'}) שונה מזו שבגיליון הכיתה — נלקחה הת.ז. מגיליון הכיתה (מסתיימת ב-${right.slice(-4)})`,
        });
        r.id = right;
      }
    }

    const students = await airtableFetch(TABLES.students);
    const byId = new Map<string, AirtableRecord>();
    for (const s of students) {
      const k = idKey(s.fields['תעודת זהות']);
      if (k && !byId.has(k)) byId.set(k, s);
    }

    const problems: { row: string; message: string }[] = [];
    const matched: (PayRow & { student: AirtableRecord; isNew?: boolean; paid: number; debt: number; extra: string[] })[] = [];
    const seen = new Set<string>();
    for (const r of rows) {
      const name = `${r.first} ${r.last}`;
      if (!r.id) {
        problems.push({ row: r.row, message: `${name}: אין ת.ז. — יש להוסיף בקובץ` });
        continue;
      }
      // בת שלא קיימת במערכת — תיווצר (שם, ת.ז. והתמחות מהקובץ) ואז ייכנסו לה התשלומים
      const existing = byId.get(r.id);
      const student: AirtableRecord = existing || {
        id: `new:${r.id}`,
        fields: { 'שם פרטי': r.first, 'שם מלא': r.last, 'תעודת זהות': r.id.padStart(9, '0'), ...(r.spec ? { התמחות: r.spec } : {}) },
      };
      // שורת הוראה בלי שום תשלום בקובץ — אין מה לרשום
      // (בשנה ג נרשמת גם שורה ריקה — שתראה בתיק שלמדה שנה ג באותה שנה)
      if (r.program === 'הוראה' && !r.months.length && !r.notes.length) continue;
      // אותה בת בגיליון הכיתה ובגיליון ההוראה — שתי השורות נכנסות; כפילות רק בתוך אותה תכנית
      const dupKey = `${r.id}|${r.program}`;
      if (seen.has(dupKey)) {
        problems.push({ row: r.row, message: `${name}: מופיעה פעמיים בקובץ — נלקחה השורה הראשונה` });
        continue;
      }
      seen.add(dupKey);
      const paid = r.fixedPaid ?? r.months.reduce((s, m) => s + (m.amount || 0), 0);
      const debt = r.fixedDue !== undefined ? Math.max(0, r.fixedDue - (r.fixedPaid || 0)) : r.months.reduce((s, m) => s + m.debt, 0);
      // תשלומים נוספים (לפי שם) — רק בשורת הכיתה; בשורת הוראה / שנה ג רק אם לבת אין שורת כיתה בקובץ
      const extraHere = !r.program || !rows.some((x) => !x.program && x.id === r.id);
      matched.push({ ...r, student, isNew: !existing, paid, debt, extra: (extraHere && extras.get(norm(name))) || [] });
    }
    const textCells = matched.reduce((s, r) => s + r.months.filter((m) => m.amountText || m.debtText).length, 0);
    // בנות עם הרבה חודשים ריקים (נחשבו חוב) — לבדיקה ידנית: אולי שילמו בבת אחת (רשום בהערות)
    const review = matched
      .map((r) => ({
        name: studentName(r.student),
        sheet: r.sheet,
        emptyMonths: r.months.filter((m) => m.amountText === 'לא שולם').length,
        debt: r.debt,
        notes: r.notes.filter((n) => !n.startsWith('תשלום חודשי') && !n.startsWith('הנחה')).join(' · '),
      }))
      .filter((x) => x.emptyMonths >= 4)
      .sort((a, b) => b.emptyMonths - a.emptyMonths);

    if (!commit) {
      return res.json({
        preview: true,
        schoolYear,
        sheets,
        matchedCount: matched.length,
        newStudents: [...new Map(matched.filter((r) => r.isNew).map((r) => [r.id, { name: `${r.first} ${r.last}`, sheet: r.sheet }])).values()],
        programRows: matched.filter((r) => r.program).length,
        totalPaid: Math.round(matched.reduce((s, r) => s + r.paid, 0)),
        totalDebt: Math.round(matched.reduce((s, r) => s + r.debt, 0)),
        withDebt: matched.filter((r) => r.debt > 0).length,
        textCells,
        review,
        extrasCount: matched.filter((r) => r.extra.length).length,
        people: matched.map((r) => ({
          name: studentName(r.student),
          sheet: r.sheet,
          paid: r.paid,
          debt: r.debt,
          months: r.months.length,
          notes: r.months.filter((m) => m.amountText || m.debtText).length,
        })),
        problems,
        fixes,
      });
    }

    // יצירת הבנות החדשות ב-Airtable, ותיק עם מחזור לפי הכיתה (יג = שנה א' — מסיימת שנה אחרי; יד = שנה ב')
    // בת חדשה שמופיעה גם בכיתה וגם בהוראה — נוצרת פעם אחת (עדיפות לשורת הכיתה)
    const newRows = matched.filter((r) => r.isNew).sort((a, b) => Number(!!a.program) - Number(!!b.program));
    const toCreate = [...new Map(newRows.reverse().map((r) => [r.id, r])).values()];
    if (toCreate.length) {
      const created = await airtableBatchCreate(TABLES.students, toCreate.map((r) => r.student.fields));
      const start = schoolYearStart(schoolYear);
      const createdById = new Map<string, AirtableRecord>();
      for (let i = 0; i < toCreate.length; i++) {
        const r = toCreate[i];
        createdById.set(r.id, created[i]);
        // שנה ג — כבר סיימה יד בשנה הקודמת
        const grad =
          start === null ? '' : /יג/.test(r.sheet) ? schoolYearLabel(start + 1) : /יד/.test(r.sheet) ? schoolYearLabel(start) : /שנה\s*ג/.test(r.sheet) ? schoolYearLabel(start - 1) : '';
        await saveProfile(created[i].id, { status: grad && cohortFinished(grad) ? 'בוגרת' : 'פעילה', gradYear: grad });
      }
      for (const r of matched) if (r.isNew) r.student = createdById.get(r.id)!;
    }

    for (const r of matched) {
      const studentId = r.student.id;
      const notes = [...r.notes, ...(r.extra.length ? [`תשלומים נוספים — ${r.extra.join('; ')}`] : [])].join(' | ').slice(0, 2000) || null;
      const data = { track: str(r.track, 100) || null, amountDue: r.paid + r.debt, amountPaid: r.paid, notes };
      const program = r.program;
      await prisma.studentYear.upsert({
        where: { studentId_schoolYear_program: { studentId, schoolYear, program } },
        create: { studentId, schoolYear, program, ...data },
        update: data,
      });
      await prisma.studentYearMonth.deleteMany({ where: { studentId, schoolYear, program } });
      if (r.months.length) await prisma.studentYearMonth.createMany({ data: r.months.map((m) => ({ studentId, schoolYear, program, ...m })) });
    }
    res.json({ success: true, imported: matched.length, created: toCreate.length, problems, fixes, review });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בייבוא' });
  }
});

// ---------- ייבוא גיליון ציונים ----------

type SheetGradeRow = { schoolYear: string; yearLabel: string; subject: string; detail: string; term: string; score: number | null; scoreText: string | null; sort: number };
type GradePerson = { row: string; sheet: string; id: string; name: string; grades: SheetGradeRow[] };

/**
 * גיליון מחזור: שורה 1 — שם, ת"ז, ואז לכל עמודה "שנה א - תשפ"ב"; שורה 2 — מקצוע; שורה 3 — מורה / נושא;
 * שורה 4 (לא תמיד) — מחצית. אחר כך בת בכל שורה. התאים: ציון, או "חסר" / "לא עובר" / "סיימה בהצלחה".
 */
function parseGradeSheet(sheet: string, rows: any[][]): GradePerson[] | null {
  const isId = (x: string) => x.endsWith('תז') || x === 'תעודתזהות';
  const hr = rows.slice(0, 5).findIndex((r) => Array.from(r, (c) => headerKey(cellText(c))).some(isId));
  if (hr < 0) return null;
  const idCol = Array.from(rows[hr], (c) => headerKey(cellText(c))).findIndex(isId);
  const dataStart = rows.findIndex((r, i) => i > hr && idKey(cellText(r[idCol])).length >= 5);
  if (dataStart < 0) return null;
  const width = Math.max(...rows.map((r) => r.length));
  const headerAt = (ri: number, c: number) => {
    if (ri >= dataStart) return '';
    const v = cellText(rows[ri]?.[c]);
    return headerKey(v) === 'מקצוע' ? '' : v;
  };
  type Col = { c: number; schoolYear: string; yearLabel: string; subject: string; detail: string; term: string };
  const cols: Col[] = [];
  let year = '';
  let yearLabel = '';
  let subject = '';
  for (let c = idCol + 1; c < width; c++) {
    const yl = headerAt(hr, c);
    const ym = yl.match(/תש[א-ת]{0,2}["״'׳]{0,2}[א-ת]/);
    if (ym) {
      year = normalizeSchoolYear(ym[0]);
      yearLabel = norm(yl.split(/\s+-\s+|\s+–\s+/)[0]);
    }
    const sub = headerAt(hr + 1, c);
    if (sub) subject = sub;
    const detail = headerAt(hr + 2, c);
    const termRaw = headerAt(hr + 3, c);
    // בלי מקצוע ובלי מורה, ובשורת המחצית מילה שאינה מחצית ("תפילה", "נוכחות שעות") — זה שם המקצוע
    if (!sub && !detail && termRaw && !/מחצית|שנתי|אלול|מועד|ציון/.test(termRaw)) {
      if (year) cols.push({ c, schoolYear: year, yearLabel, subject: termRaw, detail: '', term: '' });
      continue;
    }
    if (!year || !(sub || detail || subject)) continue;
    cols.push({ c, schoolYear: year, yearLabel, subject: sub || subject || detail, detail, term: termRaw });
  }
  const out: GradePerson[] = [];
  rows.slice(dataStart).forEach((r, k) => {
    const id = idKey(cellText(r[idCol]));
    const name = Array.from({ length: idCol }, (_, i) => cellText(r[i]))
      .filter((v) => v && !/^\d+$/.test(v))
      .join(' ');
    if (!id && !name) return;
    const grades: SheetGradeRow[] = [];
    cols.forEach((col, n) => {
      const v = cellText(r[col.c]);
      if (!v || /^[-–—]+$/.test(v)) return;
      const num = /^\d+(\.\d+)?$/.test(v) ? Number(v) : null;
      grades.push({
        schoolYear: col.schoolYear,
        yearLabel: col.yearLabel,
        subject: str(col.subject, 200),
        detail: str(col.detail, 200),
        term: str(col.term, 100),
        score: num,
        scoreText: num === null ? str(v, 200) : null,
        sort: n,
      });
    });
    out.push({ row: `${sheet}, שורה ${dataStart + k + 1}`, sheet, id, name, grades });
  });
  return out;
}

/** "השלמה - מועד ב": שם, מחזור, השלמה, תשלום, תאריך, תאריך הגשה — בלי ת"ז, לפי שם */
function parseMakeupSheet(sheet: string, rows: any[][]) {
  const hr = rows.slice(0, 5).findIndex((r) => Array.from(r, (c) => headerKey(cellText(c))).some((x) => x.startsWith('השלמה')));
  if (hr < 0) return [];
  const hk = Array.from(rows[hr], (c) => headerKey(cellText(c)));
  const col = (t: (x: string) => boolean) => hk.findIndex(t);
  const nameCol = col((x) => x === 'שם' || x === 'שםהתלמידה');
  const cohortCol = col((x) => x === 'מחזור');
  const itemCol = col((x) => x.startsWith('השלמה'));
  const payCol = col((x) => x === 'תשלום');
  const dateCol = col((x) => x === 'תאריך');
  const doneCol = col((x) => x.includes('הגשה'));
  const out: { row: string; name: string; cohort: string; subject: string; description: string; done: boolean }[] = [];
  rows.slice(hr + 1).forEach((r, k) => {
    const t = (i: number) => (i >= 0 ? cellText(r[i]) : '');
    const name = t(nameCol);
    const subject = t(itemCol);
    if (!name || !subject) return;
    const desc = ['מועד ב / השלמה', t(payCol) && `תשלום: ${t(payCol)}`, t(dateCol) && `תאריך: ${t(dateCol)}`, t(doneCol) && `הוגש: ${t(doneCol)}`]
      .filter(Boolean)
      .join(' · ');
    out.push({ row: `${sheet}, שורה ${hr + k + 2}`, name, cohort: t(cohortCol), subject: str(subject, 200), description: str(desc, 500), done: !!t(doneCol) });
  });
  return out;
}

router.post('/importGrades', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'חסר קובץ' });
    const commit = req.body.commit === 'true';
    const fileName = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
    if (!/\.xlsx$/i.test(fileName)) return res.status(400).json({ error: 'אפשר לייבא רק קובץ Excel (xlsx)' });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(req.file.buffer as any);

    const people: GradePerson[] = [];
    const makeups: ReturnType<typeof parseMakeupSheet> = [];
    const sheets: { name: string; rows: number; years: string[] }[] = [];
    for (const ws of wb.worksheets) {
      const name = ws.name.trim();
      const data = sheetRows(ws);
      if (/השלמה|מועד/.test(name)) {
        const m = parseMakeupSheet(name, data);
        makeups.push(...m);
        sheets.push({ name, rows: m.length, years: [] });
        continue;
      }
      const parsed = parseGradeSheet(name, data);
      if (!parsed) continue;
      people.push(...parsed);
      sheets.push({ name, rows: parsed.length, years: [...new Set(parsed.flatMap((p) => p.grades.map((g) => g.schoolYear)))].sort() });
    }
    if (!people.length && !makeups.length) return res.status(400).json({ error: 'לא נמצא בקובץ גיליון עם עמודת ת"ז ושורת "שנה א - תשפ"ב"' });

    const students = await airtableFetch(TABLES.students);
    const byId = new Map<string, AirtableRecord>();
    for (const st of students) {
      const k = idKey(st.fields['תעודת זהות']);
      if (k && !byId.has(k)) byId.set(k, st);
    }
    const problems: { row: string; message: string }[] = [];
    const matched: (GradePerson & { student: AirtableRecord })[] = [];
    const seen = new Set<string>();
    for (const p of people) {
      if (!p.id) {
        problems.push({ row: p.row, message: `${p.name}: אין ת.ז. — יש להוסיף בקובץ` });
        continue;
      }
      const student = byId.get(p.id);
      if (!student) {
        problems.push({ row: p.row, message: `${p.name}: לא נמצאה במערכת תלמידה עם ת.ז. זו` });
        continue;
      }
      if (!p.grades.length) continue;
      if (seen.has(p.id)) {
        problems.push({ row: p.row, message: `${p.name}: מופיעה פעמיים בקובץ — נלקחה השורה הראשונה` });
        continue;
      }
      seen.add(p.id);
      matched.push({ ...p, student });
    }

    // השלמות — לפי שם (בשני הסדרים: פרטי+משפחה / משפחה+פרטי)
    const wordsKey = (n: string) => norm(n).split(' ').filter(Boolean).sort().join(' ');
    const byName = new Map<string, AirtableRecord[]>();
    for (const st of students) {
      const k = wordsKey(studentName(st));
      if (k) byName.set(k, [...(byName.get(k) || []), st]);
    }
    // קודם לפי השם כפי שכתוב בגיליונות המחזורים באותו קובץ (שם יש גם ת"ז) — אותו כתיב בדיוק
    const fileIds = new Map<string, Set<string>>();
    for (const p of people) if (p.id && p.name) fileIds.set(wordsKey(p.name), (fileIds.get(wordsKey(p.name)) || new Set()).add(p.id));
    // ואם לא — לפי שם משפחה + תחילת השם הפרטי ("מירי" / "מירים", "ברכי" / "ברכה") באותו קובץ
    const fuzzyFileId = (name: string): string | null => {
      const w = norm(name).split(' ').filter(Boolean);
      const hits = new Set<string>();
      for (const p of people) {
        if (!p.id) continue;
        const pw = norm(p.name).split(' ').filter(Boolean);
        const shared = w.filter((x) => pw.includes(x));
        const rest = w.filter((x) => !pw.includes(x));
        const prest = pw.filter((x) => !w.includes(x));
        const close = (a: string, b: string) => a.length >= 3 && b.length >= 3 && (a.startsWith(b.slice(0, 3)) || b.startsWith(a.slice(0, 3)));
        if (shared.length >= 1 && rest.length === 1 && prest.length === 1 && close(rest[0], prest[0])) hits.add(p.id);
      }
      return hits.size === 1 ? [...hits][0] : null;
    };
    const makeupMatched: (ReturnType<typeof parseMakeupSheet>[number] & { student: AirtableRecord })[] = [];
    for (const m of makeups) {
      const ids = fileIds.get(wordsKey(m.name));
      const fileId = ids && ids.size === 1 ? [...ids][0] : fuzzyFileId(m.name);
      const viaFile = fileId ? byId.get(fileId) : undefined;
      const found = viaFile ? [viaFile] : byName.get(wordsKey(m.name)) || [];
      if (found.length !== 1) {
        problems.push({ row: m.row, message: `${m.name}: ${found.length ? 'יש כמה תלמידות בשם הזה' : 'לא נמצאה תלמידה בשם הזה'} — ההשלמה לא נרשמה` });
        continue;
      }
      makeupMatched.push({ ...m, student: found[0] });
    }

    if (!commit) {
      return res.json({
        preview: true,
        sheets,
        matchedCount: matched.length,
        gradesCount: matched.reduce((n, p) => n + p.grades.length, 0),
        makeupCount: makeupMatched.length,
        people: matched.map((p) => ({
          name: studentName(p.student),
          sheet: p.sheet,
          grades: p.grades.length,
          years: [...new Set(p.grades.map((g) => g.schoolYear))].sort(),
          missing: p.grades.filter((g) => (g.score !== null && g.score < 55) || (g.scoreText && /חסר|לא\s*עבר|לא\s*עובר|לא\s*נכח|נכשל/.test(g.scoreText))).length,
        })),
        problems,
      });
    }

    for (const p of matched) {
      const studentId = p.student.id;
      const years = [...new Set(p.grades.map((g) => g.schoolYear))];
      // ייבוא חוזר מחליף את הציונים של אותן שנים
      await prisma.studentSheetGrade.deleteMany({ where: { studentId, schoolYear: { in: years } } });
      await prisma.studentSheetGrade.createMany({ data: p.grades.map((g) => ({ studentId, cohort: p.sheet, ...g })) });
    }
    for (const m of makeupMatched) {
      const studentId = m.student.id;
      const existing = await prisma.studentAcademicDebt.findFirst({ where: { studentId, subject: m.subject } });
      const data = { description: m.description, done: m.done, doneAt: m.done ? existing?.doneAt || new Date() : null };
      if (existing) await prisma.studentAcademicDebt.update({ where: { id: existing.id }, data });
      else await prisma.studentAcademicDebt.create({ data: { studentId, subject: m.subject, ...data } });
    }
    res.json({ success: true, imported: matched.length, makeups: makeupMatched.length, problems });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בייבוא' });
  }
});

export default router;
