import { getStudentLastDays, enrolledOn } from '../lib/studentDepartures';
import { Router, Request } from 'express';
import {
  airtableFetch,
  airtableCreate,
  airtableUpdate,
  airtableBatchCreate,
  TABLES,
  STUDENT_STATUS_HE_TO_EN,
  STUDENT_STATUS_EN_TO_HE,
  EXCUSED_MARK,
  isExcusedNote,
  stripExcusedMark,
} from '../lib/airtable';
import { FIELDS } from '../lib/airtableFields';
import { getFullSchedule } from '../lib/scheduleData';
import { lessonsForDate } from '../lib/scheduleRules';
import { getCancelledKeys } from '../lib/lessonCancellations';
import { getHebrewDateLabel } from '../lib/holidays';
import { familyFirstName } from '../lib/studentName';
import { getTeacherTrackIds, findTeacherIds, canSeeAllStudentTracks } from '../lib/teacherScope';
import { getMissingAttendanceSlots, getTrackCalendar } from '../lib/teacherAttendanceCheck';
import { requireAuth, requirePermission } from '../middleware/auth';
import { buildAttendanceSummary, buildAttendanceExcel } from '../lib/studentAttendanceReport';
import { getAttendanceIssues, assignRecordsToLesson, deleteAttendanceRecords } from '../lib/studentAttendanceIssues';
import { lessonPeriodCount, lessonPeriodTimes, recordPeriod } from '../lib/lessonPeriods';
import { prisma } from '../lib/prisma';

/**
 * רישומים קבועים ליום — למסלול בלי מערכת שעות (שנה ג'): הרשימה, אם המסלול מוגדר כך ואם התאריך הוא
 * אחד הימים שנבחרו. כל רישום נשמר כרשומת נוכחות בלי שיעור, עם "שעה בשיעור" = מספר הרישום.
 */
async function trackCheckpointsFor(trackId: string, date: string): Promise<string[] | null> {
  const cfg = await prisma.trackCheckpoints.findUnique({ where: { trackId } }).catch(() => null);
  if (!cfg) return null;
  let labels: string[] = [];
  let weekdays: number[] = [];
  try {
    labels = JSON.parse(cfg.labels);
    weekdays = cfg.weekdays ? JSON.parse(cfg.weekdays) : [];
  } catch {
    return null;
  }
  if (!labels.length) return null;
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  return !weekdays.length || weekdays.includes(dow) ? labels : null;
}

/** היום לפי שעון ישראל (YYYY-MM-DD) — השרת רץ ב-UTC, ובערב זה כבר יום אחר */
function israelToday(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
}

/** הגנה: אין סימון נוכחות לשיעור שעוד לא התקיים (תאריך עתידי) — מונע טעויות של בחירת יום לא נכון */
const FUTURE_DATE_ERROR = 'אי אפשר לסמן נוכחות לתאריך שעוד לא הגיע';
const isFutureDate = (date?: string) => !!date && date > israelToday();

/** חלק מבוקש בשיעור (1, 2...) — מוגבל למספר החלקים של השיעור */
function clampPeriod(raw: unknown, periods: number): number {
  const n = Math.floor(Number(raw));
  return n >= 1 && n <= periods ? n : 1;
}

const router = Router();
router.use(requireAuth);

/**
 * שדה "תאריך" ב-Airtable הוא מסוג date אמיתי (לא טקסט) — Airtable שומר אותו עם רכיב זמן/אזור
 * פנימי, אז השוואת formula רגילה `{תאריך} = "2026-09-02"` נכשלת בשקט ומחזירה תמיד אפס תוצאות,
 * גם כשיש בדיוק רשומה כזו (נבדק ישירות מול Airtable). IS_SAME עם יחידת "day" היא הדרך התקינה
 * להשוות שדה date לתאריך ISO. באג הזה הוא שגרם לכל "סימון נוכחות" להיראות כאילו לא נשמר —
 * הכתיבה עצמה כן הצליחה, אבל הקריאה החוזרת כדי להציג את הסטטוס תמיד חזרה ריקה.
 */
function dateEqualsFormula(fieldName: string, dateStr: string): string {
  return `IS_SAME({${fieldName}}, "${dateStr}", "day")`;
}

/** "9:00-9:45" → 540 (דקות מתחילת היום), למיון שיעורי היום לפי סדר כרונולוגי אמיתי. */
function parseStartMinutes(time?: string | null): number {
  const m = /^(\d{1,2}):(\d{2})/.exec(time || '');
  if (!m) return 0;
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * מוצא את שיעורי המסלול ליום הנתון, ממקור האמת המשותף עם מסך הניהול ומסך התצוגה
 * (getFullSchedule) — לא formula ישירה מול Airtable שמשווה טקסט לשדה מקושר ונכשלת בשקט.
 * קודם מחשבים את המערכת בפועל לתאריך (שינוי זמני כמו כנס מחליף את השיעורים הקבועים), ורק אז
 * מסננים למסלול.
 */
async function getTrackLessonsForDate(trackId: string, date: string) {
  const { lessons, teachers } = await getFullSchedule();
  const teacherNameById = new Map(teachers.map((t) => [t.id, t.name]));
  const cancelled = await getCancelledKeys(date, date); // שיעור שבוטל — לא מציגים למילוי נוכחות
  return lessonsForDate(lessons, date)
    .filter((l) => (l.track || []).includes(trackId) && !cancelled.has(`${date}|${l.id}`))
    .map((l) => ({ ...l, teacherName: teacherNameById.get(l.teacher?.[0] || '') || '' }))
    .sort((a, b) => parseStartMinutes(a.time) - parseStartMinutes(b.time));
}

/**
 * שדה "תלמידות" בטבלת המסלולים הוא טקסט מחושב (שמות מופרדים בפסיקים), לא שדה מקושר אמיתי —
 * וחלק מהמסלולים אפילו חסרים אותו לגמרי. מקור האמת האמין הוא ההפך: כל תלמידה מחזיקה בעצמה
 * את רשימת המסלולים שלה (שדה "מסלולים", מערך מזהים) — משם שואבים תמיד.
 */
function getStudentIdsByTrack(trackId: string, allStudents: Awaited<ReturnType<typeof airtableFetch>>): string[] {
  return allStudents.filter((s) => (s.fields[FIELDS.students.track] || []).includes(trackId)).map((s) => s.id);
}

/**
 * תאריכים/שעות שהמורה עדיין לא סימנה נוכחות תלמידות במסלול הזה — כדי שברגע שהיא נכנסת
 * למסלול היא תראה מיד לאן לקפוץ, בלי לחפש בלוח שנה. אם המשתמשת היא מנהלת/מזכירת נוכחות
 * (לא מורה בפועל) הרשימה פשוט תצא ריקה — זה בסדר, זה מיועד למורה שממלאת לעצמה.
 */
router.get('/getMissingAttendanceForTrack', requirePermission('studentAttendance'), async (req, res) => {
  try {
    const trackId = req.query.trackId as string;
    const month = (req.query.month as string) || new Date().toISOString().slice(0, 7);
    if (!trackId) return res.status(400).json({ error: 'חסר מזהה מסלול' });

    const slots = await getMissingAttendanceSlots(req.user!.name, month);
    const missing = slots
      .filter((s) => s.trackId === trackId)
      .map((s) => ({ date: s.date, time: s.time, lessonId: s.lessonId, period: s.period, periods: s.periods }));

    res.json({ missing });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בבדיקת נוכחות חסרה' });
  }
});

/** לוח חודשי של המסלול — לכל יום: היו שיעורים? מולאה נוכחות? (מורה — רק השיעורים שלה) */
router.get('/trackCalendar', requirePermission('studentAttendance'), async (req, res) => {
  try {
    const trackId = req.query.trackId as string;
    const month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? String(req.query.month) : new Date().toISOString().slice(0, 7);
    if (!trackId) return res.status(400).json({ error: 'חסר מזהה מסלול' });
    const teacherIds = canSeeAllStudentTracks(req.user!) ? null : await findTeacherIds(req.user!.name);
    res.json({ month, days: await getTrackCalendar(trackId, month, teacherIds) });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת הלוח' });
  }
});

router.get('/getTracks', requirePermission('studentAttendance'), async (req, res) => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    // במקביל — כל טבלה ב-Airtable לוקחת 1–3 שניות, ובטור זה הצטבר למסך ריק ארוך
    const [tracks, myTrackIds, allStudentsRaw, todaysAttendance, lastDays] = await Promise.all([
      airtableFetch(TABLES.tracks),
      canSeeAllStudentTracks(req.user!) ? Promise.resolve(null) : getTeacherTrackIds(req.user!.name),
      airtableFetch(TABLES.students),
      airtableFetch(TABLES.attendance, { filterByFormula: dateEqualsFormula(FIELDS.attendance.date, today) }),
      getStudentLastDays(),
    ]);
    const allStudents = allStudentsRaw.filter((s) => enrolledOn(lastDays, s.id, today));
    const visible = myTrackIds ? tracks.filter((t) => myTrackIds.has(t.id)) : tracks;

    const result = visible.map((t) => {
      const studentIds = getStudentIdsByTrack(t.id, allStudents);
      const presentToday = todaysAttendance.filter((a) => {
        const linked: string[] = a.fields[FIELDS.attendance.student] || [];
        return linked.some((id) => studentIds.includes(id));
      }).length;
      return {
        id: t.id,
        name: t.fields[FIELDS.tracks.name],
        description: t.fields[FIELDS.tracks.description] || '',
        studentCount: studentIds.length,
        presentToday,
      };
    });

    res.json({ tracks: result });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת מסלולים' });
  }
});

router.get('/getStudentsByTrack', requirePermission('studentAttendance'), async (req, res) => {
  try {
    const trackId = req.query.trackId as string;
    const date = (req.query.date as string) || new Date().toISOString().slice(0, 10);
    const requestedLessonId = (req.query.lessonId as string) || undefined;
    if (!trackId) return res.status(400).json({ error: 'חסר מזהה מסלול' });

    // במקביל — כל טבלה ב-Airtable לוקחת 1–3 שניות, ובטור זה הצטבר להמתנה של 10+ שניות
    const [tracks, allStudentsRaw, trackLessons, myTeacherIds, dayAttendance, allGrades, hebrewDate, lastDays] = await Promise.all([
      airtableFetch(TABLES.tracks),
      airtableFetch(TABLES.students),
      getTrackLessonsForDate(trackId, date),
      canSeeAllStudentTracks(req.user!) ? Promise.resolve(null) : findTeacherIds(req.user!.name),
      airtableFetch(TABLES.attendance, { filterByFormula: dateEqualsFormula(FIELDS.attendance.date, date) }),
      airtableFetch(TABLES.grades),
      getHebrewDateLabel(date).catch(() => ''),
      getStudentLastDays(),
    ]);
    const track = tracks.find((t) => t.id === trackId);
    if (!track) return res.status(404).json({ error: 'מסלול לא נמצא' });

    // תלמידה שהפסיקה ללמוד לא מופיעה בתאריכים שאחרי יום הלימודים האחרון שלה
    const studentIds = getStudentIdsByTrack(trackId, allStudentsRaw).filter((id) => enrolledOn(lastDays, id, date));
    const allStudents = allStudentsRaw.filter((s) => studentIds.includes(s.id));

    const todaysLessons = myTeacherIds
      ? trackLessons.filter((l) => (l.teacher || []).some((id) => myTeacherIds.includes(id)))
      : trackLessons;

    // אם יש כמה שיעורים באותו יום (למשל קודש שני שיעורים, או חשבות שכר שלושה) — ברירת
    // המחדל היא הראשון כרונולוגית; המורה יכולה לעבור לשיעורים הבאים דרך התגיות למעלה.
    const activeLessonId =
      requestedLessonId && todaysLessons.some((l) => l.id === requestedLessonId)
        ? requestedLessonId
        : todaysLessons[0]?.id || null;
    // שיעור כפול: כל 45 דק' מסומנות בנפרד ("שעה 1", "שעה 2")
    const activeLesson = todaysLessons.find((l) => l.id === activeLessonId);
    const activePeriod = clampPeriod(req.query.period, lessonPeriodCount(activeLesson?.time));
    // בלי שיעור במערכת — אולי למסלול יש רישומים קבועים ליום
    const checkpoints = activeLessonId ? null : await trackCheckpointsFor(trackId, date);
    const activeCheckpoint = checkpoints ? clampPeriod(req.query.checkpoint, checkpoints.length) : null;


    const students = allStudents.map((s) => {
      const attendanceRecord = dayAttendance.find((a) => {
        if (!(a.fields[FIELDS.attendance.student] || []).includes(s.id)) return false;
        if (!activeLessonId) {
          // רישומים קבועים — רשומה בלי שיעור, של הרישום הנבחר
          if (activeCheckpoint) return !(a.fields[FIELDS.attendance.lesson] || []).length && recordPeriod(a.fields[FIELDS.attendance.period]) === activeCheckpoint;
          return true; // אין שיעור מוגדר ליום הזה — נוכחות כללית לפי תאריך בלבד
        }
        return (
          (a.fields[FIELDS.attendance.lesson] || []).includes(activeLessonId) &&
          recordPeriod(a.fields[FIELDS.attendance.period]) === activePeriod
        );
      });
      const statusEn = attendanceRecord?.fields[FIELDS.attendance.status];
      const studentGrades = allGrades.filter((g) =>
        (g.fields[FIELDS.grades.studentLinked] || []).includes(s.id)
      );
      const avgGrade = studentGrades.length
        ? Math.round(
            (studentGrades.reduce((sum, g) => sum + (Number(g.fields[FIELDS.grades.score]) || 0), 0) /
              studentGrades.length) *
              10
          ) / 10
        : null;

      return {
        id: s.id,
        name: s.fields[FIELDS.students.name],
        className: s.fields[FIELDS.students.className],
        phone: s.fields[FIELDS.students.phone],
        attendanceId: attendanceRecord?.id || null,
        status: statusEn
          ? (STUDENT_STATUS_EN_TO_HE[statusEn] || statusEn) +
            (statusEn !== 'Present' && isExcusedNote(attendanceRecord?.fields[FIELDS.attendance.notes]) ? ' באישור' : '')
          : null,
        avgGrade,
      };
    });


    res.json({
      track: { id: track.id, name: track.fields[FIELDS.tracks.name] },
      students,
      schedule: todaysLessons.map((l) => ({
        id: l.id,
        className: l.className,
        time: l.time,
        room: l.room,
        teacherName: l.teacherName,
        periods: lessonPeriodCount(l.time),
        periodTimes: lessonPeriodTimes(l.time),
      })),
      activeLessonId,
      activePeriod,
      checkpoints,
      activeCheckpoint,
      dayNote: await prisma.trackDayNote
        .findUnique({ where: { trackId_date: { trackId, date } }, select: { text: true, createdBy: true } })
        .catch(() => null),
      canEditDayNote: canSeeAllStudentTracks(req.user!),
      isFuture: isFutureDate(date),
      hebrewDate,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת תלמידות' });
  }
});

router.post('/markStudentAttendance', requirePermission('studentAttendance'), async (req, res) => {
  try {
    const { studentId, status, notes, date, existingAttendanceId, lessonId, period, checkpoint } = req.body as {
      studentId: string;
      status: string;
      notes?: string;
      date?: string;
      existingAttendanceId?: string;
      lessonId?: string;
      period?: number;
      checkpoint?: number;
    };
    if (!studentId || !status) return res.status(400).json({ error: 'חסר מזהה תלמידה או סטטוס' });
    // "באישור" — רק ההנהלה (מנהלת / מזכירה שרואה את כל המסלולים): גם לסמן, וגם לשנות סימון כזה
    if (!canSeeAllStudentTracks(req.user!)) {
      if (status.endsWith('באישור')) return res.status(403).json({ error: 'רק ההנהלה יכולה לסמן חיסור או איחור באישור' });
      if (existingAttendanceId) {
        const existing = await airtableFetch(TABLES.attendance, { filterByFormula: `RECORD_ID()="${existingAttendanceId}"`, maxRecords: 1 });
        const e = existing[0];
        if (e && e.fields[FIELDS.attendance.status] !== 'Present' && isExcusedNote(e.fields[FIELDS.attendance.notes])) {
          return res.status(403).json({ error: 'ההיעדרות אושרה ע"י ההנהלה — לא ניתן לשנות אותה' });
        }
      }
    }
    if (isFutureDate(date)) return res.status(400).json({ error: FUTURE_DATE_ERROR });

    const fields: Record<string, any> = {
      [FIELDS.attendance.date]: date || new Date().toISOString().slice(0, 10),
      [FIELDS.attendance.student]: [studentId],
      [FIELDS.attendance.status]: STUDENT_STATUS_HE_TO_EN[status] || status,
      // "באישור" — סימן בתחילת ההערות (ראו EXCUSED_MARK)
      [FIELDS.attendance.notes]: status.endsWith('באישור') ? `${EXCUSED_MARK} ${stripExcusedMark(notes)}`.trim() : stripExcusedMark(notes),
    };
    if (lessonId) fields[FIELDS.attendance.lesson] = [lessonId];
    // חלק 1 נשאר ריק (כמו כל הרשומות הישנות) — כותבים את העמודה רק לחלק 2 ומעלה
    if (lessonId && Number(period) > 1) fields[FIELDS.attendance.period] = Math.floor(Number(period));
    // רישום קבוע (בלי שיעור) — מספר הרישום; הראשון נשאר ריק כמו "חלק 1"
    if (!lessonId && Number(checkpoint) > 1) fields[FIELDS.attendance.period] = Math.floor(Number(checkpoint));
    if (req.user!.role === 'מורה') {
      const teacherIds = await findTeacherIds(req.user!.name);
      if (teacherIds[0]) fields[FIELDS.attendance.teacher] = [teacherIds[0]];
    }

    const record = existingAttendanceId
      ? await airtableUpdate(TABLES.attendance, existingAttendanceId, fields)
      : await airtableCreate(TABLES.attendance, fields);

    res.json({ success: true, recordId: record.id });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בסימון נוכחות' });
  }
});

/**
 * "סמן הכל נוכחות" — ממלאת נוכחת לכל תלמידה שעדיין אין לה רשומה ליום/שיעור הזה, בלי
 * לגעת במי שכבר סומנה (כדי לא לדרוס בטעות סימון ידני של חסרה/איחור שכבר נעשה).
 */
router.post('/bulkMarkAttendance', requirePermission('studentAttendance'), async (req, res) => {
  try {
    const { trackId, date, lessonId, status, period, checkpoint } = req.body as {
      trackId: string;
      date: string;
      lessonId?: string;
      status?: string;
      period?: number;
      checkpoint?: number;
    };
    const byCheckpoint = !lessonId && Number(checkpoint) >= 1;
    const part = lessonId && Number(period) > 1 ? Math.floor(Number(period)) : byCheckpoint ? Math.floor(Number(checkpoint)) : 1;
    if (!trackId || !date) return res.status(400).json({ error: 'חסר מסלול או תאריך' });
    if (isFutureDate(date)) return res.status(400).json({ error: FUTURE_DATE_ERROR });
    const markStatus = status || 'נוכחת';

    const [allStudentsRaw, lastDays] = await Promise.all([airtableFetch(TABLES.students), getStudentLastDays()]);
    const studentIds = getStudentIdsByTrack(trackId, allStudentsRaw).filter((id) => enrolledOn(lastDays, id, date));
    if (!studentIds.length) return res.json({ success: true, marked: 0 });

    const dayAttendance = await airtableFetch(TABLES.attendance, {
      filterByFormula: dateEqualsFormula(FIELDS.attendance.date, date),
    });

    let teacherLink: string[] | undefined;
    if (req.user!.role === 'מורה') {
      const teacherIds = await findTeacherIds(req.user!.name);
      if (teacherIds[0]) teacherLink = [teacherIds[0]];
    }

    const toCreate: Record<string, any>[] = [];
    for (const studentId of studentIds) {
      const alreadyMarked = dayAttendance.some((a) => {
        if (!(a.fields[FIELDS.attendance.student] || []).includes(studentId)) return false;
        if (byCheckpoint) return !(a.fields[FIELDS.attendance.lesson] || []).length && recordPeriod(a.fields[FIELDS.attendance.period]) === part;
        if (!lessonId) return true;
        return (
          (a.fields[FIELDS.attendance.lesson] || []).includes(lessonId) &&
          recordPeriod(a.fields[FIELDS.attendance.period]) === part
        );
      });
      if (alreadyMarked) continue;

      const fields: Record<string, any> = {
        [FIELDS.attendance.date]: date,
        [FIELDS.attendance.student]: [studentId],
        [FIELDS.attendance.status]: STUDENT_STATUS_HE_TO_EN[markStatus] || markStatus,
      };
      if (lessonId) fields[FIELDS.attendance.lesson] = [lessonId];
      if (part > 1) fields[FIELDS.attendance.period] = part;
      if (teacherLink) fields[FIELDS.attendance.teacher] = teacherLink;
      toCreate.push(fields);
    }

    if (toCreate.length) await airtableBatchCreate(TABLES.attendance, toCreate);
    res.json({ success: true, marked: toCreate.length, skipped: studentIds.length - toCreate.length });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בסימון נוכחות מרוכז' });
  }
});

/** פרמטרים משותפים לדוח הנוכחות ולייצוא — רק למי שרואה את כל המסלולים (מנהלת/מזכירה). */
function reportParams(req: Request) {
  if (!canSeeAllStudentTracks(req.user!)) throw Object.assign(new Error('אין הרשאה לדוחות נוכחות'), { status: 403 });
  const { from, to, trackId, lateCounts } = req.query as Record<string, string | undefined>;
  const isDate = (d?: string) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d);
  if (!isDate(from) || !isDate(to)) throw Object.assign(new Error('יש לבחור מתאריך ועד תאריך'), { status: 400 });
  if (from! > to!) throw Object.assign(new Error('תאריך ההתחלה אחרי תאריך הסיום'), { status: 400 });
  return { from: from!, to: to!, trackId: trackId || undefined, lateCounts: lateCounts !== '0' };
}

router.get('/attendanceSummary', requirePermission('studentAttendance'), async (req, res) => {
  try {
    const summary = await buildAttendanceSummary(reportParams(req));
    res.json({ ...summary, records: undefined });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || 'שגיאה בהפקת דוח נוכחות' });
  }
});

router.get('/exportAttendanceExcel', requirePermission('studentAttendance'), async (req, res) => {
  try {
    const summary = await buildAttendanceSummary(reportParams(req));
    const noteRows = await prisma.studentReportNote.findMany({ where: { studentId: { in: summary.students.map((s) => s.id) } } });
    const buffer = await buildAttendanceExcel(summary, Object.fromEntries(noteRows.map((n) => [n.studentId, n.text])));
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`נוכחות תלמידות ${summary.fromHeb} עד ${summary.toHeb}.xlsx`)}`);
    res.send(buffer);
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || 'שגיאה בייצוא לאקסל' });
  }
});

/** תלמידות שהפסיקו ללמוד (יום לימודים אחרון), ומי רשאית לעדכן */
router.get('/departures', requirePermission('studentAttendance'), async (req, res) => {
  try {
    const rows = await prisma.studentDeparture.findMany();
    res.json({
      departures: Object.fromEntries(rows.map((r) => [r.studentId, r.lastDay])),
      canEdit: canSeeAllStudentTracks(req.user!),
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת הנתונים' });
  }
});

/** סימון תלמידה שהפסיקה ללמוד (lastDay ריק = חזרה ללמוד) */
router.put('/departure', requirePermission('studentAttendance'), async (req, res) => {
  try {
    if (!canSeeAllStudentTracks(req.user!)) return res.status(403).json({ error: 'אין הרשאה' });
    const studentId = String(req.body.studentId || '');
    const studentName = String(req.body.studentName || '').trim();
    const lastDay = String(req.body.lastDay || '');
    if (!studentId) return res.status(400).json({ error: 'חסרה תלמידה' });
    if (!lastDay) {
      await prisma.studentDeparture.deleteMany({ where: { studentId } });
      return res.json({ success: true });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(lastDay)) return res.status(400).json({ error: 'תאריך לא תקין' });
    await prisma.studentDeparture.upsert({
      where: { studentId },
      create: { studentId, studentName, lastDay, updatedBy: req.user!.name },
      update: { lastDay, ...(studentName ? { studentName } : {}), updatedBy: req.user!.name },
    });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בשמירה' });
  }
});

/** הערות אישיות לתלמידות בדוח הנוכחות (מופיעות בדוח המודפס ובאקסל) */
router.get('/reportNotes', requirePermission('studentAttendance'), async (_req, res) => {
  try {
    const rows = await prisma.studentReportNote.findMany();
    res.json({ notes: Object.fromEntries(rows.map((n) => [n.studentId, n.text])) });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת ההערות' });
  }
});

/** שמירת הערה אישית לתלמידה (טקסט ריק = מחיקה) */
router.put('/reportNote', requirePermission('studentAttendance'), async (req, res) => {
  try {
    const studentId = String(req.body.studentId || '');
    const text = String(req.body.text ?? '').trim().slice(0, 2000);
    if (!studentId) return res.status(400).json({ error: 'חסרה תלמידה' });
    if (!text) {
      await prisma.studentReportNote.deleteMany({ where: { studentId } });
      return res.json({ success: true });
    }
    await prisma.studentReportNote.upsert({
      where: { studentId },
      create: { studentId, text, updatedBy: req.user!.name },
      update: { text, updatedBy: req.user!.name },
    });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בשמירת ההערה' });
  }
});

/** מה צריך תיקון: סימונים בלי שיעור, ושיעורים בלי נוכחות. */
router.get('/attendanceIssues', requirePermission('studentAttendance'), async (req, res) => {
  try {
    const { from, to } = reportParams(req);
    res.json(await getAttendanceIssues(from, to));
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || 'שגיאה בבדיקת נתוני הנוכחות' });
  }
});

function recordIdsFrom(body: any): string[] {
  const ids = body?.recordIds;
  if (!Array.isArray(ids) || !ids.length || ids.length > 200 || !ids.every((id) => typeof id === 'string' && /^rec\w+$/.test(id))) {
    throw Object.assign(new Error('רשימת רישומים לא תקינה'), { status: 400 });
  }
  return ids;
}

router.post('/assignAttendanceLesson', requirePermission('studentAttendance'), async (req, res) => {
  try {
    if (!canSeeAllStudentTracks(req.user!)) return res.status(403).json({ error: 'אין הרשאה' });
    const { lessonId } = req.body as { lessonId?: string };
    if (!lessonId || !/^rec\w+$/.test(lessonId)) return res.status(400).json({ error: 'יש לבחור שיעור' });
    const ids = recordIdsFrom(req.body);
    await assignRecordsToLesson(ids, lessonId);
    res.json({ success: true, updated: ids.length });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || 'שגיאה בשיוך לשיעור' });
  }
});

router.post('/deleteAttendanceRecords', requirePermission('studentAttendance'), async (req, res) => {
  try {
    if (!canSeeAllStudentTracks(req.user!)) return res.status(403).json({ error: 'אין הרשאה' });
    const ids = recordIdsFrom(req.body);
    await deleteAttendanceRecords(ids);
    res.json({ success: true, deleted: ids.length });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || 'שגיאה במחיקה' });
  }
});

/** מערכת שעות אישית לכל תלמידה — כל התלמידות עם המסלולים שלהן + מערכת השעות המלאה (הסינון לשבוע נעשה בדפדפן). */
router.get('/studentSchedules', requirePermission('studentAttendance'), async (req, res) => {
  try {
    if (!canSeeAllStudentTracks(req.user!)) return res.status(403).json({ error: 'אין הרשאה' });
    const [studentsRaw, schedule] = await Promise.all([airtableFetch(TABLES.students), getFullSchedule()]);
    const students = studentsRaw
      .map((s) => ({
        id: s.id,
        name: familyFirstName(String(s.fields[FIELDS.students.name] || '')),
        trackIds: (s.fields[FIELDS.students.track] || []) as string[],
      }))
      .filter((s) => s.name);
    res.json({ students, ...schedule });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בטעינת מערכות השעות' });
  }
});

/** הערה לכל המסלול ביום מסוים (למשל "מבחנים — אושר לא לבוא"). טקסט ריק = מחיקה. מנהלת/מזכירה. */
router.post('/trackDayNote', requirePermission('studentAttendance'), async (req, res) => {
  try {
    if (!canSeeAllStudentTracks(req.user!)) return res.status(403).json({ error: 'אין הרשאה' });
    const { trackId, date, text } = req.body as { trackId?: string; date?: string; text?: string };
    if (!trackId || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return res.status(400).json({ error: 'חסרים פרטים' });
    const t = String(text || '').trim().slice(0, 500);
    if (!t) await prisma.trackDayNote.deleteMany({ where: { trackId, date } });
    else
      await prisma.trackDayNote.upsert({
        where: { trackId_date: { trackId, date: date! } },
        create: { trackId, date: date!, text: t, createdBy: req.user!.name },
        update: { text: t, createdBy: req.user!.name },
      });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בשמירת ההערה' });
  }
});

/** הגדרת רישומים קבועים ליום למסלול (מי שרואה את כל המסלולים) */
router.get('/trackCheckpoints', requirePermission('studentAttendance'), async (req, res) => {
  try {
    const cfg = await prisma.trackCheckpoints.findUnique({ where: { trackId: String(req.query.trackId || '') } });
    res.json({ labels: cfg ? JSON.parse(cfg.labels) : [], weekdays: cfg?.weekdays ? JSON.parse(cfg.weekdays) : [] });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה' });
  }
});

router.post('/trackCheckpoints', requirePermission('studentAttendance'), async (req, res) => {
  try {
    if (!canSeeAllStudentTracks(req.user!)) return res.status(403).json({ error: 'אין הרשאה' });
    const { trackId, labels, weekdays } = req.body as { trackId?: string; labels?: string[]; weekdays?: number[] };
    if (!trackId) return res.status(400).json({ error: 'חסר מסלול' });
    const clean = (labels || []).map((l) => String(l).trim().slice(0, 60)).filter(Boolean).slice(0, 8);
    if (!clean.length) {
      await prisma.trackCheckpoints.deleteMany({ where: { trackId } });
      return res.json({ success: true });
    }
    const days = (weekdays || []).map(Number).filter((d) => d >= 0 && d <= 6);
    const data = { labels: JSON.stringify(clean), weekdays: days.length ? JSON.stringify(days) : null };
    await prisma.trackCheckpoints.upsert({ where: { trackId }, create: { trackId, ...data }, update: data });
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בשמירה' });
  }
});

router.post('/addTeacher', requirePermission('studentAttendance'), async (req, res) => {
  try {
    const { name } = req.body as { name: string };
    if (!name) return res.status(400).json({ error: 'חסר שם מורה' });
    const record = await airtableCreate(TABLES.teachers, { [FIELDS.teachers.name]: name });
    res.json({ success: true, recordId: record.id });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'שגיאה בהוספת מורה' });
  }
});

export default router;
