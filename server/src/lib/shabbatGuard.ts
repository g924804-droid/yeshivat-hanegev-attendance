import { getHoliday } from './holidays';

/**
 * שמירת שבת וחג במיילים האוטומטיים (תזכורת חודשית, תמונת מצב שבועית):
 * - בשבת ובחג (יום טוב) — לא שולחים בכלל.
 * - ביום שישי ובערב חג — רק בבוקר (07:00–11:59), הרבה לפני כניסת השבת.
 * - בשאר הימים — 07:00–21:59 (לא באמצע הלילה).
 * יום שליחה שנופל על שבת/חג מוקדם ליום החול שלפניו (למשל ה-30 בשבת ← שישי בבוקר).
 */

const pad = (n: number) => String(n).padStart(2, '0');

export function israelClock(): { date: string; dow: number; hour: number } {
  const now = new Date();
  const date = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
  const hour = Number(now.toLocaleString('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', hour12: false })) % 24;
  return { date, dow: new Date(`${date}T12:00:00Z`).getUTCDay(), hour };
}

const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** שבת או חג שאסור בו במלאכה */
export async function isRestDay(date: string): Promise<boolean> {
  if (new Date(`${date}T12:00:00Z`).getUTCDay() === 6) return true;
  return (await getHoliday(date))?.type === 'full';
}

/** האם מותר לשלוח מייל אוטומטי ברגע זה */
export async function canSendNow(): Promise<{ ok: boolean; reason?: string }> {
  const { date, hour } = israelClock();
  if (await isRestDay(date)) return { ok: false, reason: 'שבת / חג — לא שולחים' };
  if (hour < 7) return { ok: false, reason: 'מוקדם מדי בבוקר' };
  if (await isRestDay(addDays(date, 1))) {
    if (hour >= 12) return { ok: false, reason: 'ערב שבת / חג אחרי 12:00 — לא שולחים' };
  } else if (hour >= 22) return { ok: false, reason: 'מאוחר מדי בלילה' };
  return { ok: true };
}

/** יום בחודש שאינו שבת/חג — אם היום המתוכנן נופל על שבת/חג, מקדימים ליום החול שלפניו */
export async function dayBeforeRest(year: number, month: number, day: number): Promise<number> {
  let d = day;
  while (d > 1 && (await isRestDay(`${year}-${pad(month)}-${pad(d)}`))) d--;
  return d;
}
