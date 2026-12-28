import { getMissingStudentAttendanceDates } from './teacherAttendanceCheck';

/**
 * פטור חד־פעמי מבדיקת נוכחות תלמידות בהגשת דוח חודשי (לפי בקשת ההנהלה).
 * בחודש הפטור — מותר להגיש בלי נוכחות תלמידות מלאה.
 * בכל חודש אחרי חודש הפטור — הבדיקה כוללת גם את חודש הפטור, כך שאי אפשר להגיש
 * את הדוח הבא בלי להשלים קודם את נוכחות התלמידות של חודש הפטור.
 */
const EXEMPTIONS: Record<string, string[]> = {
  cmu2j9rtm001p31yxrq7lopxq: ['2026-12'], // ברכה הרשפינוס
  cmvf0rdf80000w0v1re36m89d: ['2026-12'], // מלכה כהן
};

export function isStudentAttendanceExempt(employeeId: string, month: string): boolean {
  return (EXEMPTIONS[employeeId] || []).includes(month);
}

/** תאריכים חסרים בנוכחות תלמידות לחודש הדוח, כולל חודשי פטור קודמים שעדיין לא הושלמו */
export async function missingStudentDatesForSubmit(employeeId: string, teacherName: string, month: string): Promise<string[]> {
  if (isStudentAttendanceExempt(employeeId, month)) return [];
  const months = [...(EXEMPTIONS[employeeId] || []).filter((m) => m < month), month];
  const all = await Promise.all(months.map((m) => getMissingStudentAttendanceDates(teacherName, m)));
  return all.flat();
}
