import { prisma } from './prisma';

/**
 * תלמידות שהפסיקו ללמוד: מזהה תלמידה → יום הלימודים האחרון (YYYY-MM-DD).
 * אחרי היום הזה התלמידה לא מופיעה למורות (סימון נוכחות, "כולן נוכחות", הערכה כללית),
 * אבל כל מה שנרשם עד אז נשאר ומופיע בדוחות.
 */
export async function getStudentLastDays(): Promise<Map<string, string>> {
  try {
    const rows = await prisma.studentDeparture.findMany({ select: { studentId: true, lastDay: true } });
    return new Map(rows.map((r) => [r.studentId, r.lastDay]));
  } catch {
    return new Map(); // לא מפילים את הנוכחות בגלל זה
  }
}

/** האם התלמידה עדיין לומדת בתאריך הזה */
export function enrolledOn(lastDays: Map<string, string>, studentId: string, date: string): boolean {
  const last = lastDays.get(studentId);
  return !last || date <= last;
}
