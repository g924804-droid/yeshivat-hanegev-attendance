import { prisma } from './prisma';
import { LessonGroup, teacherLessonGroupsResolver } from './teacherScope';

/**
 * הערכה כללית — המורה כותבת במילים הערכה אחת לכל תלמידה שלה. התלמידות מוצגות לפי השיעורים שהמורה
 * מלמדת (מקצוע × מסלול במערכת השעות, בלי שיעורים שנסגרו); תלמידה שנמצאת בכמה שיעורים של אותה מורה —
 * הערכה אחת (בקשת המשתמשת). בחודש שנקבע (SiteSettings.evaluationMonth) אי אפשר להגיש את דוח
 * הנוכחות של אותו חודש בלי הערכה לכל התלמידות.
 */
export async function getEvaluationMonth(): Promise<string | null> {
  const s = await prisma.siteSettings.findUnique({ where: { id: 'singleton' }, select: { evaluationMonth: true } });
  return s?.evaluationMonth || null;
}

/** מורות שהוצאו מרשימת המייל — פטורות מההערכה */
export async function getEvaluationExempt(): Promise<Set<string>> {
  const s = await prisma.siteSettings.findUnique({ where: { id: 'singleton' }, select: { evaluationExempt: true } });
  try {
    const ids = JSON.parse(s?.evaluationExempt || '[]');
    return new Set(Array.isArray(ids) ? ids.map(String) : []);
  } catch {
    return new Set();
  }
}

/** מי שנבחרו ברשימת המייל (כולל עובדות שמלמדות) — רק הן חייבות. null = עוד לא נשלח מייל */
export async function getEvaluationRequired(): Promise<Set<string> | null> {
  const s = await prisma.siteSettings.findUnique({ where: { id: 'singleton' }, select: { evaluationRequired: true } });
  if (!s?.evaluationRequired) return null;
  try {
    const ids = JSON.parse(s.evaluationRequired);
    return Array.isArray(ids) ? new Set(ids.map(String)) : null;
  } catch {
    return null;
  }
}

/**
 * מפתח שם להשוואה: בלי רווחים/סימנים מיותרים, יי→י, וו→ו, והמילים ממוינות — כך "חני עקיבא" ו"עקיבא חני"
 * (או "אמרוסי תמר" / "תמר אמרוסי") נחשבות אותה עובדת. יש עובדות עם שתי רשומות במערכת (מהייבוא מ-Airtable),
 * והמייל/הרשימה נקבעו על רשומה אחת בזמן שהיא נכנסת עם השנייה.
 */
export function nameKey(name: string): string {
  return (name || '')
    .replace(/[^\u05d0-\u05ea ]/g, '')
    .replace(/יי/g, 'י')
    .replace(/וו/g, 'ו')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(' ');
}

/** כל מזהי הרשומות של אותה עובדת (אותו מפתח שם), כולל המזהה עצמו */
export async function aliasIdsOf(employee: { id: string; name?: string }): Promise<string[]> {
  const key = nameKey(employee.name || '');
  if (!key) return [employee.id];
  const users = await prisma.user.findMany({ select: { id: true, name: true } });
  return [...new Set([employee.id, ...users.filter((u) => nameKey(u.name) === key).map((u) => u.id)])];
}

/** האם העובדת חייבת בהערכה: לפי רשימת המייל, ובלעדיה — כל מי שתפקידה "מורה" ולא הוצאה. גם לפי רשומה כפולה שלה */
export async function isEvaluationRequired(employee: { id: string; role: string; name?: string }): Promise<boolean> {
  const [required, exempt, aliases] = await Promise.all([getEvaluationRequired(), getEvaluationExempt(), aliasIdsOf(employee)]);
  if (aliases.some((id) => exempt.has(id))) return false;
  if (required) return aliases.some((id) => required.has(id));
  return employee.role === 'מורה';
}

/**
 * מי מנהלת את ההערכה (הפעלה, מייל, מעקב, קריאת ההערכות, אקסל) — רק פנינה רוזנברג ומיכל פיינהנדלר (בקשת המשתמשת:
 * "לא פתוח לכל אחד"; גם לא למנהלות אחרות ולא לרכזות עם הרשאת "כל המסלולים").
 */
const EVALUATION_ADMIN_IDS = [
  'cmtfg2j7k00003afrjbso3bgi', // פנינה רוזנברג
  'cmtg9k8ep00038fuyud5kc70v', // מיכל פיינהנדלר — רכזת לימודי התמחות (נוספה לבקשת פנינה)
];
export const isEvaluationAdmin = (user: { id: string }) => EVALUATION_ADMIN_IDS.includes(user.id);

/** צפייה בלבד בכל ההערכות (מעקב, קריאה, אקסל, דוחות לתלמידה) — בלי הפעלת החובה ובלי שליחת מיילים */
const EVALUATION_VIEWER_IDS = [
  'cmtg9k9qr00098fuyctrhloco', // הינדא גולדברג (נוספה לבקשת פנינה)
];
export const canViewAllEvaluations = (user: { id: string }) => isEvaluationAdmin(user) || EVALUATION_VIEWER_IDS.includes(user.id);

/** כל התלמידות (בלי כפילויות) מתוך השיעורים של המורה */
export function uniqueStudents(groups: LessonGroup[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const g of groups) for (const s of g.students) m.set(s.id, s.name);
  return m;
}

/** השיעורים של מורה אחת והתלמידות בהם */
export async function teacherLessonGroups(teacherName: string): Promise<LessonGroup[]> {
  return (await evaluationGroupsResolver())(teacherName);
}

/** השיעורים לפי חודש ההערכה — כולל שיעורים שנסגרו במהלך החודש */
export async function evaluationGroupsResolver(month?: string | null) {
  const m = month || (await getEvaluationMonth());
  return teacherLessonGroupsResolver(m ? `${m}-01` : undefined);
}

/**
 * כמה תלמידות חסרה להן הערכה — לחסימת הגשת הדוח. 0 כשההערכה לא נדרשת בחודש הזה או שאין למורה תלמידות.
 */
export async function missingEvaluationsCount(employee: { id: string; name: string; role: string }, month: string): Promise<number> {
  if ((await getEvaluationMonth()) !== month) return 0;
  if (!(await isEvaluationRequired(employee))) return 0;
  const ids = uniqueStudents(await teacherLessonGroups(employee.name));
  if (!ids.size) return 0;
  const done = await prisma.studentEvaluation.findMany({
    where: { month, teacherId: employee.id, studentId: { in: [...ids.keys()] } },
    select: { studentId: true },
  });
  return ids.size - new Set(done.map((d) => d.studentId)).size;
}
