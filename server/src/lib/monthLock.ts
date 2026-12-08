import { prisma } from './prisma';

/**
 * נעילת חודש: בסוף ה-1 לחודש (12 בלילה שבין ה-1 ל-2) החודש הקודם ננעל — עובדת לא יכולה עוד להוסיף/לשנות/למחוק ימי נוכחות,
 * להגיש דוח או להעלות קבלה עבורו. רק מנהלת (פנינה רוזנברג / עדינה דראי) יכולה לפתוח את החודש
 * לעובדת מסוימת (MonthUnlock), ומנהלת עצמה לא ננעלת.
 *
 * הנעילה חלה מספטמבר 2026 (תחילת שנת תשפ"ז) — ספטמבר ואוקטובר ננעלו מיד, לבקשת ההנהלה.
 */
export const LOCK_FROM_MONTH = '2026-09';

export const LOCK_MESSAGE_CONTACT = 'לפתיחה יש לפנות לפנינה רוזנברג או לעדינה דראי';

/** השעה ב-1 לחודש שבה החודש הקודם ננעל (שעון ישראל). 24 = כל ה-1 לחודש עוד פתוח, ננעל בחצות שבין ה-1 ל-2 (בקשת ההנהלה, 12/2026; קודם היה 11:00) */
export const LOCK_HOUR = 24;

/** החודש הנוכחי לפי שעון ישראל — YYYY-MM */
export function currentMonthIL(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }).slice(0, 7);
}

/** החודש האחרון שעדיין פתוח: החודש הנוכחי (וב-1 לחודש עד LOCK_HOUR — גם החודש הקודם) */
function lastOpenMonth(): string {
  const now = new Date();
  const [y, m, d] = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }).split('-').map(Number);
  const hour = Number(now.toLocaleString('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', hour12: false }));
  if (d === 1 && hour < LOCK_HOUR) {
    const prev = new Date(Date.UTC(y, m - 2, 1));
    return `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  return `${y}-${String(m).padStart(2, '0')}`;
}

/** האם החודש עבר וננעל (בלי להתחשב בפתיחה לעובדת מסוימת) */
export function isMonthClosed(month: string): boolean {
  return /^\d{4}-\d{2}$/.test(month) && month >= LOCK_FROM_MONTH && month < lastOpenMonth();
}

/** רק מנהלות יכולות לפתוח נעילה — ולכן גם לא ננעלות בעצמן */
export function canUnlockMonths(user: { role?: string | null } | undefined): boolean {
  return user?.role === 'מנהל';
}

/** האם החודש נעול לעובדת הזו (נעול ולא נפתח לה) */
export async function isMonthLockedFor(employeeId: string, month: string): Promise<boolean> {
  if (!isMonthClosed(month)) return false;
  const unlock = await prisma.monthUnlock.findUnique({ where: { employeeId_month: { employeeId, month } } });
  return !unlock;
}

function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('he-IL', { month: 'long', year: 'numeric' });
}

/** הודעת שגיאה אם הפעולה חסומה בגלל נעילה, אחרת null */
export async function monthLockError(user: { role?: string | null } | undefined, employeeId: string, monthOrDate: string): Promise<string | null> {
  if (canUnlockMonths(user)) return null;
  const month = String(monthOrDate || '').slice(0, 7);
  if (!(await isMonthLockedFor(employeeId, month))) return null;
  return `חודש ${monthLabel(month)} ננעל בסוף ה-1 לחודש, בשעה 12 בלילה — לא ניתן עוד לשלוח נוכחות וקבלות עבורו. ${LOCK_MESSAGE_CONTACT}.`;
}
