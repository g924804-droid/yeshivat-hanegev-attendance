import { needsContactDetails } from '../components/ContactDetailsPrompt';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Play, Square, Plus, Trash2, Pencil, FileBarChart, Save, X, Receipt, Paperclip, Upload } from 'lucide-react';
import { Layout } from '../components/Layout';
import { api } from '../lib/api';
import { useAuth } from '../lib/permissions';
import { cn, currentMonth, safeFixed, todayStr, DOW_HE, academicHours } from '../lib/utils';
import { notifyTimerChanged } from '../components/TimerStrip';
import { useUrlState } from '../lib/useUrlState';
import { LateCompletionModal } from '../components/LateCompletionModal';

type AttendanceRecord = {
  id: string;
  date: string;
  clockIn: string | null;
  clockOut: string | null;
  clockIn2: string | null;
  clockOut2: string | null;
  totalHours: number;
  overtimeHours: number;
  lessonsCount: number;
  type: string;
  notes: string | null;
  sickNoteUrl: string | null;
  hasSpecialRate: boolean;
};

type Holiday = { date: string; name: string; type: 'full' | 'half' };

export const TYPE_OPTIONS = ['רגיל', 'מחלה', 'חופשה שנתית', 'חופשה אישית', 'חג', 'חצי יום'];

/** רשומת "טיוטה" ליום שעדיין אין לו רשומה בכלל — id ריק מסמן ל-EditRow וליצירה בשרת שמדובר ביצירה, לא עדכון. */
function draftAttendanceRecord(date: string): AttendanceRecord {
  return {
    id: '',
    date,
    clockIn: null,
    clockOut: null,
    clockIn2: null,
    clockOut2: null,
    totalHours: 0,
    overtimeHours: 0,
    lessonsCount: 0,
    type: 'רגיל',
    notes: null,
    sickNoteUrl: null,
    hasSpecialRate: false,
  };
}

export function Dashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [month, setMonth] = useUrlState('month', currentMonth());
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [holidays, setHolidays] = useState<Holiday[]>([]);
  // שעות אקדמיות (45 דק') — רק למורות, לפי התפקיד של מי שהנוכחות שלה מוצגת
  const [employeeRole, setEmployeeRole] = useState<string | null>(null);
  const isTeacher = employeeRole === 'מורה';
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showAbsence, setShowAbsence] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  // "מזכירת נוכחות" (או מנהל) יכולה למלא נוכחות עבור עובדת אחרת — למשל מורה מחליפה/מבוגרת
  // שלא ממלאת בעצמה. בררת מחדל: הנוכחות של המשתמשת המחוברת עצמה.
  const canManageOthers = user?.role === 'מנהל' || !!user?.isAttendanceManager;
  const [employeeList, setEmployeeList] = useState<{ id: string; name: string }[]>([]);
  const [selectedEmployeeId, setSelectedEmployeeId] = useUrlState('employee', '');
  const targetUserId = canManageOthers && selectedEmployeeId ? selectedEmployeeId : undefined;

  useEffect(() => {
    if (!canManageOthers) return;
    api
      .get<{ employees: { id: string; name: string }[] }>('/employees/getEmployeeNames')
      .then((d) => setEmployeeList(d.employees))
      .catch(() => {});
  }, [canManageOthers]);

  const [monthLocked, setMonthLocked] = useState(false);
  const [lateFor, setLateFor] = useState<string | null>(null); // השלמת חודש קודם — '' = לבחור חודש

  async function load() {
    setLoading(true);
    try {
      const data = await api.get<{ records: AttendanceRecord[]; holidays: Holiday[]; employeeRole?: string; monthLocked?: boolean }>('/attendance/getMyAttendance', {
        month,
        ...(targetUserId ? { userId: targetUserId } : {}),
      });
      setRecords(data.records);
      setHolidays(data.holidays);
      setEmployeeRole(data.employeeRole || null);
      setMonthLocked(!!data.monthLocked);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month, targetUserId]);

  const today = todayStr();
  const todayRecord = records.find((r) => r.date === today);

  // כל ימי החודש (כולל עתידיים, למשל חופשה מתוכננת מראש) — לא רק ימים שכבר יש להם רשומה,
  // כדי שאפשר יהיה ללחוץ על העט ולמלא נוכחות רטרואקטיבית/מראש גם ליום שעדיין ריק.
  const monthDays = useMemo(() => {
    const [year, monthNum] = month.split('-').map(Number);
    const daysInMonth = new Date(year, monthNum, 0).getDate();
    const days: string[] = [];
    for (let d = 1; d <= daysInMonth; d++) {
      days.push(`${month}-${String(d).padStart(2, '0')}`);
    }
    return days;
  }, [month]);

  const clockState: 'in1' | 'out1' | 'in2' | 'out2' | 'done' = useMemo(() => {
    if (!todayRecord) return 'in1';
    if (todayRecord.clockIn && !todayRecord.clockOut) return 'out1';
    if (todayRecord.clockIn && todayRecord.clockOut && !todayRecord.clockIn2) return 'in2';
    if (todayRecord.clockIn2 && !todayRecord.clockOut2) return 'out2';
    return 'done';
  }, [todayRecord]);

  const [showLessonsPrompt, setShowLessonsPrompt] = useState(false);

  async function handleClock() {
    setError(null);
    setNotice(null);
    if ((clockState === 'out1' || clockState === 'out2') && user?.trackLessons && !targetUserId) {
      // מורה עם "מעקב שיעורים" — חובה למלא כמות שיעורים לפני שהיציאה נרשמת, לא ניתן לדלג.
      setShowLessonsPrompt(true);
      return;
    }
    try {
      const now = new Date().toTimeString().slice(0, 5);
      if (clockState === 'in1' || clockState === 'in2') {
        await api.post('/attendance/clockIn', { date: today, clockIn: now, ...(targetUserId ? { userId: targetUserId } : {}) });
      } else if (clockState === 'out1' || clockState === 'out2') {
        await api.post('/attendance/clockOut', { recordId: todayRecord!.id, clockOut: now });
      }
      await load();
      notifyTimerChanged();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function confirmClockOutWithLessons(lessonsCount: number) {
    setError(null);
    try {
      const now = new Date().toTimeString().slice(0, 5);
      await api.post('/attendance/clockOut', { recordId: todayRecord!.id, clockOut: now, lessonsCount });
      setShowLessonsPrompt(false);
      await load();
      notifyTimerChanged();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function deleteRecord(id: string) {
    if (!confirm('למחוק את הרשומה?')) return;
    try {
      await api.delete('/attendance/deleteAttendance', { recordId: id });
      await load();
    } catch (err: any) {
      setError(err.message);
    }
  }

  // בדיוק כמו בדוח החודשי: רק ימים שכבר עברו (לא ימים שמולאו מראש), בלי שבת וחג מלא,
  // ימי עבודה רגילים וחצי יום — כדי שהסכום כאן ובדוח שמגישים יהיה זהה
  const countedRecords = records.filter((r) => {
    if (r.date > today) return false;
    if (new Date(`${r.date}T00:00:00`).getDay() === 6) return false;
    if (holidays.some((h) => h.date === r.date && h.type === 'full')) return false;
    return r.type === 'רגיל' || r.type === 'חצי יום';
  });
  const totalHours = countedRecords.reduce((s, r) => s + r.totalHours, 0);
  const totalOvertime = countedRecords.reduce((s, r) => s + r.overtimeHours, 0);
  const futureHours = records.filter((r) => r.date > today).reduce((s, r) => s + r.totalHours, 0);

  // "הפעלת טיימר" / "עצירת טיימר" — ברור יותר מ"כניסה"/"יציאה" מה הכפתור עושה
  const clockLabel: Record<typeof clockState, string> = {
    in1: 'הפעלת טיימר',
    out1: 'עצירת טיימר',
    in2: 'הפעלת טיימר (משמרת 2)',
    out2: 'עצירת טיימר (משמרת 2)',
    done: 'היום הושלם',
  };
  const clockHint: Record<typeof clockState, string> = {
    in1: 'מתחיל לספור את זמן העבודה מעכשיו (רושם שעת כניסה)',
    out1: 'עוצר את ספירת הזמן ורושם שעת יציאה',
    in2: 'מתחיל ספירה נוספת להיום — משמרת שנייה',
    out2: 'עוצר את ספירת הזמן של המשמרת השנייה',
    done: 'שתי המשמרות של היום כבר נרשמו',
  };
  const runningSince = clockState === 'out1' ? todayRecord?.clockIn : clockState === 'out2' ? todayRecord?.clockIn2 : null;

  return (
    <Layout title="נוכחות מורות">
      <div className="grid md:grid-cols-3 gap-4 mb-6">
        <div className="card md:col-span-2 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div>
            <p className="text-slate-500 text-sm">שעון נוכחות — היום</p>
            <p className="text-2xl font-bold text-navy">{today}</p>
            {runningSince && !targetUserId && (
              <p className="text-sm text-green-700 font-medium mt-1 flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-green-600 animate-pulse" /> הטיימר פועל מ-{runningSince}
              </p>
            )}
          </div>
          <div className="flex gap-2">
            <button
              onClick={handleClock}
              disabled={clockState === 'done'}
              title={clockHint[clockState]}
              className={cn(clockState.startsWith('in') ? 'btn-primary' : 'btn-gold')}
            >
              {clockState.startsWith('in') ? <Play size={18} fill="currentColor" /> : <Square size={16} fill="currentColor" />}
              {clockLabel[clockState]}
            </button>
            <button className="btn-outline" onClick={() => setShowAbsence(true)}>
              <Plus size={18} /> מחלה/חופשה
            </button>
          </div>
          {!targetUserId && (
            <button className="text-sm text-navy underline hover:text-gold-dark sm:self-end" onClick={() => setLateFor('')}>
              שכחתי למלא חודש קודם — השלמה
            </button>
          )}
        </div>
        <button
          onClick={() => navigate(`/report/${month}${targetUserId ? `?userId=${targetUserId}` : ''}`)}
          className="card flex flex-col items-center justify-center gap-2 hover:shadow-md transition-shadow"
        >
          <FileBarChart className="text-gold-dark" size={28} />
          <span className="font-semibold text-navy text-center">סיכום וחתימה — דוח חודשי</span>
          <span className="text-xs text-gray-500 text-center">לחתימה והגשת הדוח בסוף החודש</span>
        </button>
      </div>

      {monthLocked && (
        <div className="mb-4 text-sm bg-red-50 border-2 border-red-300 text-red-800 rounded-xl px-4 py-2 font-semibold">
          🔒 החודש הזה ננעל — לא ניתן עוד להוסיף או לשנות נוכחות, להגיש את הדוח או להעלות קבלות. לפתיחה יש לפנות לפנינה רוזנברג או לעדינה דראי.
          {!targetUserId && (
            <div className="mt-2">
              <button className="btn-primary py-1.5" onClick={() => setLateFor(month)}>
                השלמת החודש הזה — תצורף לדוח של החודש הנוכחי
              </button>
            </div>
          )}
        </div>
      )}
      {lateFor !== null && <LateCompletionModal initialMonth={lateFor || undefined} trackLessons={user?.trackLessons !== false} onClose={() => setLateFor(null)} />}
      {notice && <div className="mb-4 text-sm bg-amber-50 text-amber-800 rounded-xl px-4 py-2">{notice}</div>}
      {error && <div className="mb-4 text-sm bg-red-50 text-red-700 rounded-xl px-4 py-2">{error}</div>}

      <div className="card">
        <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
          <h3 className="font-bold text-navy">
            טבלת נוכחות חודשית {canManageOthers && selectedEmployeeId ? `— ${employeeList.find((e) => e.id === selectedEmployeeId)?.name || ''}` : ''}
          </h3>
          <div className="flex items-center gap-2">
            {canManageOthers && (
              <select
                className="input w-auto"
                value={selectedEmployeeId}
                onChange={(e) => setSelectedEmployeeId(e.target.value)}
              >
                <option value="">הנוכחות שלי</option>
                {employeeList.map((e) => (
                  <option key={e.id} value={e.id}>{e.name}</option>
                ))}
              </select>
            )}
            <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="input w-auto" />
          </div>
        </div>

        <div className="flex gap-4 mb-4 text-sm">
          <div className="text-slate-500">
            סה"כ שעות עד היום: <span className="font-bold text-navy">{safeFixed(totalHours)}</span>
            {futureHours > 0 && (
              <span className="text-xs text-amber-700 mr-1" title="שעות שמולאו לימים שעוד לא הגיעו — ייספרו בדוח רק כשהיום יגיע">
                (+{safeFixed(futureHours)} לימים שעוד לא הגיעו)
              </span>
            )}
          </div>
          {isTeacher && (
            <div className="text-slate-500" title="שעה אקדמית = 45 דקות">
              שעות אקדמיות: <span className="font-bold text-navy">{academicHours(totalHours)}</span>
            </div>
          )}
          <div className="text-slate-500">
            שעות עודפות: <span className="font-bold text-navy">{safeFixed(totalOvertime)}</span>
          </div>
        </div>

        {loading ? (
          <p className="text-slate-400 text-sm py-8 text-center">טוען...</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-center">
              <thead>
                <tr className="text-slate-500 border-b">
                  <th className="py-2">תאריך</th>
                  <th>יום</th>
                  <th>סוג</th>
                  <th>כניסה 1</th>
                  <th>יציאה 1</th>
                  <th>כניסה 2</th>
                  <th>יציאה 2</th>
                  <th>שעות</th>
                  {isTeacher && <th title="שעה אקדמית = 45 דקות">אקדמיות</th>}
                  <th>עודפות</th>
                  <th>שיעורים</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {monthDays.map((date) => {
                  const dow = DOW_HE[new Date(`${date}T00:00:00`).getDay()];
                  const record = records.find((r) => r.date === date);
                  const holiday = holidays.find((h) => h.date === date);
                  const editKey = record?.id || date;

                  if (editingId === editKey) {
                    return (
                      <EditRow
                        key={editKey}
                        record={record || draftAttendanceRecord(date)}
                        employeeId={targetUserId}
                        academicCol={isTeacher}
                        requireLessons={!!user?.trackLessons && !targetUserId}
                        onCancel={() => setEditingId(null)}
                        onSaved={() => { setEditingId(null); load(); }}
                      />
                    );
                  }

                  if (record) {
                    return (
                      <tr key={date} className="border-b last:border-0 hover:bg-slate-50">
                        <td className="py-2">{record.date}</td>
                        <td>{dow}</td>
                        <td>
                          {record.type}
                          {record.type === 'מחלה' &&
                            (record.sickNoteUrl ? (
                              <a
                                href={record.sickNoteUrl}
                                target="_blank"
                                rel="noreferrer"
                                title="צפייה באישור המחלה"
                                className="inline-flex align-middle mr-1 text-green-700"
                              >
                                <Paperclip size={13} />
                              </a>
                            ) : (
                              <button
                                onClick={() => setEditingId(record.id)}
                                className="badge bg-red-100 text-red-700 text-[10px] mr-1"
                                title="לחצו כדי להעלות אישור מחלה"
                              >
                                חסר אישור
                              </button>
                            ))}
                        </td>
                        <td>{record.clockIn || '—'}</td>
                        <td>{record.clockOut || '—'}</td>
                        <td>{record.clockIn2 || '—'}</td>
                        <td>{record.clockOut2 || '—'}</td>
                        <td>
                          <div className="flex items-center gap-1 justify-center">
                            {safeFixed(record.totalHours)}
                            {record.hasSpecialRate && (
                              <span
                                title={record.notes || 'שכר שונה מהרגיל'}
                                className="inline-flex items-center justify-center w-4 h-4 rounded-full border-2 border-black bg-amber-300 text-black text-[9px] font-black"
                              >
                                ₪
                              </span>
                            )}
                          </div>
                        </td>
                        {isTeacher && <td className="text-slate-500">{academicHours(record.totalHours)}</td>}
                        <td>{safeFixed(record.overtimeHours)}</td>
                        <td>{record.lessonsCount}</td>
                        <td>
                          <div className="flex gap-1 justify-center">
                            <button onClick={() => setEditingId(record.id)} className="p-1.5 rounded-lg hover:bg-slate-200">
                              <Pencil size={14} />
                            </button>
                            <button onClick={() => deleteRecord(record.id)} className="p-1.5 rounded-lg hover:bg-red-100 text-red-600">
                              <Trash2 size={14} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  }

                  if (holiday) {
                    return (
                      <tr key={date} className="bg-amber-50 text-amber-800">
                        <td className="py-2">{date}</td>
                        <td>{dow}</td>
                        <td colSpan={isTeacher ? 9 : 8}>{holiday.name} {holiday.type === 'half' ? '(חצי יום)' : ''}</td>
                        <td>
                          <button onClick={() => setEditingId(date)} className="p-1.5 rounded-lg hover:bg-amber-100">
                            <Pencil size={14} />
                          </button>
                        </td>
                      </tr>
                    );
                  }

                  // אין רשומה ואין חג — יום ריק; העט פותח מילוי רטרואקטיבי במקום רק לאפשר עריכה של מה שכבר קיים.
                  return (
                    <tr key={date} className="border-b last:border-0 text-slate-300">
                      <td className="py-2">{date}</td>
                      <td>{dow}</td>
                      <td colSpan={isTeacher ? 9 : 8}>—</td>
                      <td>
                        <button onClick={() => setEditingId(date)} className="p-1.5 rounded-lg hover:bg-slate-200 text-slate-500">
                          <Pencil size={14} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {records.length === 0 && <p className="text-center text-slate-400 py-6">אין רשומות החודש</p>}
          </div>
        )}
      </div>

      <ProfileCard />
      <IdNumberPrompt />
      <ReceiptsCard />

      {showAbsence && (
        <AbsenceModal
          employeeId={targetUserId}
          onClose={() => setShowAbsence(false)}
          onSaved={() => {
            setShowAbsence(false);
            load();
          }}
        />
      )}

      {showLessonsPrompt && (
        <LessonsCountPrompt onCancel={() => setShowLessonsPrompt(false)} onConfirm={confirmClockOutWithLessons} />
      )}
    </Layout>
  );
}

function LessonsCountPrompt({
  onCancel,
  onConfirm,
}: {
  onCancel: () => void;
  onConfirm: (lessonsCount: number) => void;
}) {
  const [value, setValue] = useState('');
  const parsed = Number(value);
  const valid = value.trim() !== '' && !Number.isNaN(parsed) && parsed >= 0;

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-2xl p-6 w-full max-w-sm space-y-3">
        <h3 className="font-bold text-navy text-lg">כמות שיעורים היום</h3>
        <p className="text-sm text-slate-500">חובה למלא לפני היציאה, כדי שהסיכום החודשי יהיה מדויק.</p>
        <input
          type="number"
          min={0}
          step={0.5}
          inputMode="decimal"
          className="input"
          placeholder="מספר שיעורים (אפשר גם 2.5)"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          autoFocus
        />
        <div className="flex gap-2 justify-end pt-2">
          <button className="btn-outline" onClick={onCancel}>ביטול</button>
          <button className="btn-primary" onClick={() => onConfirm(parsed)} disabled={!valid}>
            אישור ויציאה
          </button>
        </div>
      </div>
    </div>
  );
}

function EditRow({
  record,
  employeeId,
  onCancel,
  onSaved,
  academicCol,
  requireLessons,
}: {
  record: AttendanceRecord;
  employeeId?: string;
  onCancel: () => void;
  onSaved: () => void;
  /** בטבלה של מורה יש עמודת "אקדמיות" נוספת */
  academicCol?: boolean;
  /** מורה עם "מעקב שיעורים" — חובה למלא מספר שיעורים ביום עבודה לפני השמירה */
  requireLessons?: boolean;
}) {
  const [form, setForm] = useState(record);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isWorkDay = form.type === 'רגיל' || form.type === 'חצי יום';
  const hasTimes = !!(form.clockIn || form.clockOut || form.clockIn2 || form.clockOut2);
  const lessonsMissing = !!requireLessons && isWorkDay && hasTimes && !(Number(form.lessonsCount) > 0);

  async function save() {
    setError(null);
    if (lessonsMissing) {
      setError('יש למלא כמה שיעורים לימדת ביום הזה לפני השמירה');
      return;
    }
    setSaving(true);
    try {
      await api.put('/attendance/updateAttendance', {
        recordId: record.id,
        ...form,
        ...(employeeId ? { userId: employeeId } : {}),
      });
      onSaved();
    } catch (err: any) {
      setError(err.message || 'שגיאה בשמירה');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <tr className="bg-slate-50">
        <td className="py-2">{record.date}</td>
        <td>{DOW_HE[new Date(`${record.date}T00:00:00`).getDay()]}</td>
        <td>
          <select className="input py-1 text-xs" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
            {TYPE_OPTIONS.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </td>
        {(['clockIn', 'clockOut', 'clockIn2', 'clockOut2'] as const).map((f) => (
          <td key={f}>
            <input
              type="time"
              className="input py-1 text-xs"
              value={form[f] || ''}
              onChange={(e) => setForm({ ...form, [f]: e.target.value })}
            />
          </td>
        ))}
        <td colSpan={academicCol ? 3 : 2} className="text-slate-400 text-xs">מחושב אוטומטית</td>
        <td>
          <input
            type="number"
            min={0}
            step={0.5}
            inputMode="decimal"
            className={`input py-1 text-xs w-16 ${lessonsMissing ? 'border-2 border-red-500 bg-red-50' : ''}`}
            value={form.lessonsCount || ''}
            placeholder={requireLessons ? 'חובה' : ''}
            title={requireLessons ? 'חובה למלא כמה שיעורים לימדת ביום הזה' : undefined}
            onChange={(e) => setForm({ ...form, lessonsCount: Number(e.target.value) })}
          />
        </td>
        <td>
          <div className="flex gap-1 justify-center">
            <button onClick={save} disabled={saving} className="p-1.5 rounded-lg hover:bg-green-100 text-green-700">
              <Save size={14} />
            </button>
            <button onClick={onCancel} className="p-1.5 rounded-lg hover:bg-slate-200">
              <X size={14} />
            </button>
          </div>
        </td>
      </tr>
      <tr className="bg-slate-50">
        <td colSpan={academicCol ? 12 : 11} className="pb-2 px-2">
          {error && <div className="mb-2 text-xs font-semibold bg-red-50 text-red-700 border border-red-200 rounded-lg px-2 py-1.5 w-fit">{error}</div>}
          {form.type === 'מחלה' && (
            <div className="mb-2 bg-white border rounded-lg px-2 py-1.5 w-fit">
              <p className="text-xs font-semibold mb-1">אישור מחלה (חובה להגשת הדוח החודשי)</p>
              <SickNoteUpload
                value={form.sickNoteUrl || ''}
                onChange={(url) => setForm({ ...form, sickNoteUrl: url })}
                employeeId={employeeId}
              />
            </div>
          )}
          <label className="flex items-center gap-2 text-xs cursor-pointer bg-amber-50 border border-amber-300 rounded-lg px-2 py-1.5 w-fit">
            <input
              type="checkbox"
              checked={form.hasSpecialRate}
              onChange={(e) => setForm({ ...form, hasSpecialRate: e.target.checked })}
            />
            <strong>יש לי שכר שונה מהרגיל ביום הזה</strong> (למשל: תפקיד אחר עם תעריף אחר) — יופיע מודגש לחשבת השכר
          </label>
          {form.hasSpecialRate && (
            <textarea
              className="input mt-1.5 text-xs"
              rows={2}
              placeholder="פרטי מה השכר השונה ועל מה (למשל: 2 שעות משרד ב-120 ש״ח, לא בתעריף הרגיל)"
              value={form.notes || ''}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
            />
          )}
        </td>
      </tr>
    </>
  );
}

function AbsenceModal({
  employeeId,
  onClose,
  onSaved,
}: {
  employeeId?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [date, setDate] = useState(todayStr());
  const [type, setType] = useState<'מחלה' | 'חופשה שנתית' | 'חופשה אישית'>('חופשה שנתית');
  const [notes, setNotes] = useState('');
  const [sickNoteUrl, setSickNoteUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setError(null);
    setBusy(true);
    try {
      await api.post('/attendance/addSickDay', {
        date,
        type,
        notes,
        sickNoteUrl: sickNoteUrl || undefined,
        ...(employeeId ? { userId: employeeId } : {}),
      });
      onSaved();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-2xl p-6 w-full max-w-sm space-y-4">
        <h3 className="font-bold text-navy text-lg">הוספת מחלה / חופשה</h3>
        <div>
          <label className="label">תאריך</label>
          <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div>
          <label className="label">סוג</label>
          <select className="input" value={type} onChange={(e) => setType(e.target.value as any)}>
            <option value="חופשה שנתית">חופשה שנתית</option>
            <option value="חופשה אישית">חופשה אישית</option>
            <option value="מחלה">מחלה</option>
          </select>
        </div>
        {type === 'מחלה' && (
          <div>
            <label className="label">אישור מחלה (חובה)</label>
            <SickNoteUpload value={sickNoteUrl} onChange={setSickNoteUrl} employeeId={employeeId} />
          </div>
        )}
        <div>
          <label className="label">הערות</label>
          <textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex gap-2 justify-end">
          <button className="btn-outline" onClick={onClose}>
            ביטול
          </button>
          <button className="btn-primary" onClick={submit} disabled={busy || (type === 'מחלה' && !sickNoteUrl)}>
            שמירה
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * מקטין צילום מהטלפון (בדרך כלל 3-5MB) לפני ההעלאה — האישור מוטמע בדוח ה-PDF, ותמונה בגודל
 * מלא הופכת את הורדת הדוחות לאיטית וכבדה. 1600 פיקסלים מספיקים לקריאת אישור בבירור.
 * אם הדפדפן לא מצליח לפענח את התמונה (למשל HEIC באנדרואיד) — מעלים את המקור כמו שהוא.
 */
async function shrinkImage(file: File): Promise<File> {
  if (!file.type.startsWith('image/') || file.type === 'image/gif' || file.size < 500 * 1024) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' });
  } catch {
    return file;
  }
}

/** העלאת קובץ אישור מחלה (צילום/סריקה/PDF) — מחזיר את הקישור לקובץ שנשמר בשרת דרך onChange. */
export function SickNoteUpload({
  value,
  onChange,
  employeeId,
}: {
  value: string;
  onChange: (url: string) => void;
  employeeId?: string;
}) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function upload(file: File | undefined) {
    if (!file) return;
    setError(null);
    setUploading(true);
    try {
      const fd = new FormData();
      // userId לפני הקובץ — כדי שיהיה זמין בשרת כשהקובץ מעובד.
      if (employeeId) fd.append('userId', employeeId);
      fd.append('file', await shrinkImage(file));
      const r = await api.postForm<{ url: string }>('/attendance/uploadSickNote', fd);
      onChange(r.url);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2 flex-wrap">
        <label className={cn('btn-outline text-xs py-1 px-2 cursor-pointer', uploading && 'opacity-50 pointer-events-none')}>
          <Upload size={14} /> {uploading ? 'מעלה...' : value ? 'החלפת קובץ' : 'העלאת אישור מחלה'}
          <input
            type="file"
            accept="image/*,application/pdf"
            className="hidden"
            onChange={(e) => {
              upload(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </label>
        {value && (
          <a href={value} target="_blank" rel="noreferrer" className="text-xs text-green-700 underline inline-flex items-center gap-1">
            <Paperclip size={12} /> אישור מצורף — צפייה
          </a>
        )}
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

/** חובה: מי שאין לה ת.ז. במערכת — חלון שלא נסגר עד שממלאים (בקשת ההנהלה, לאישורי העסקה ועוד) */
function IdNumberPrompt() {
  const { user, refresh } = useAuth();
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // מורה בסמינר מאיר ממלאת ת.ז. בחלון הפרטים לספר הטלפונים (ContactDetailsPrompt) — לא פעמיים
  if (!user || (user.idNumber || '').trim() || needsContactDetails(user)) return null;
  async function save() {
    setError('');
    setSaving(true);
    try {
      await api.put('/employees/updateMyProfile', { idNumber: value });
      await refresh();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl max-w-sm w-full p-6 space-y-4 text-right">
        <h2 className="text-lg font-bold text-navy">נא למלא מספר תעודת זהות</h2>
        <p className="text-sm text-slate-600">
          ההנהלה מבקשת מכל העובדים למלא את מספר תעודת הזהות במערכת (לאישורי העסקה ולתלושים). ממלאים פעם אחת בלבד.
        </p>
        <input
          className="input text-lg tracking-widest text-center"
          inputMode="numeric"
          placeholder="9 ספרות"
          value={value}
          onChange={(e) => setValue(e.target.value.replace(/\D/g, '').slice(0, 9))}
          onKeyDown={(e) => e.key === 'Enter' && value.length >= 5 && save()}
          autoFocus
        />
        {error && <p className="text-sm text-red-600">{error}</p>}
        <button className="btn-primary w-full" disabled={value.length < 5 || saving} onClick={save}>
          {saving ? 'שומר...' : 'שמירה'}
        </button>
      </div>
    </div>
  );
}

function ProfileCard() {
  const { user, refresh } = useAuth();
  const [form, setForm] = useState({ idNumber: '', dailyTravelCost: '', monthlyBusPass: '' });
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!user) return;
    setForm({
      idNumber: user.idNumber || '',
      dailyTravelCost: user.dailyTravelCost != null ? String(user.dailyTravelCost) : '',
      monthlyBusPass: user.monthlyBusPass != null ? String(user.monthlyBusPass) : '',
    });
  }, [user]);

  async function save() {
    await api.put('/employees/updateMyProfile', {
      idNumber: form.idNumber || undefined,
      dailyTravelCost: form.dailyTravelCost ? Number(form.dailyTravelCost) : undefined,
      monthlyBusPass: form.monthlyBusPass ? Number(form.monthlyBusPass) : undefined,
    });
    await refresh();
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  return (
    <div className="card mt-6">
      <h3 className="font-bold text-navy mb-4">פרטי פרופיל</h3>
      <div className="grid sm:grid-cols-3 gap-4">
        <div>
          <label className="label">תעודת זהות</label>
          <input className="input" value={form.idNumber} onChange={(e) => setForm({ ...form, idNumber: e.target.value })} />
        </div>
        <div>
          <label className="label">עלות נסיעה יומית (₪)</label>
          <input
            type="number"
            className="input"
            value={form.dailyTravelCost}
            onChange={(e) => setForm({ ...form, dailyTravelCost: e.target.value })}
          />
        </div>
        <div>
          <label className="label">חופשי חודשי (₪)</label>
          <input
            type="number"
            className="input"
            value={form.monthlyBusPass}
            onChange={(e) => setForm({ ...form, monthlyBusPass: e.target.value })}
          />
        </div>
      </div>
      <div className="mt-4 flex items-center gap-3">
        <button className="btn-primary" onClick={save}>
          שמירת פרופיל
        </button>
        {saved && <span className="text-green-600 text-sm">נשמר בהצלחה</span>}
      </div>
    </div>
  );
}

type ReceiptRow = {
  id: string;
  description: string;
  amount: number;
  month: string;
  receiptDate: string;
  status: 'ממתין' | 'אושר' | 'נדחה';
  fileName: string | null;
  docType?: 'קבלה' | 'חשבונית';
  paidAt?: string | null;
  receiptForId?: string | null;
};

const HE_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
/** "2026-10" ← "אוקטובר 2026" */
const monthName = (m: string) => (/^\d{4}-\d{2}$/.test(m) ? `${HE_MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}` : m);
const shiftMonth = (m: string, delta: number) => {
  const d = new Date(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
/** הסטטוס בשפה ברורה: "אושר" = הועבר תשלום */
const receiptStatusLabel = (r: { status: string; paidAt?: string | null }) =>
  r.status === 'אושר'
    ? `שולם ✓${r.paidAt ? ` ${new Date(r.paidAt).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' })}` : ''}`
    : r.status === 'ממתין'
    ? 'ממתין לבדיקה'
    : r.status;

/** פרטי חשבון להעברה — חובה למי שמגישה קבלה, נשמרים לחודשים הבאים */
type BankDetails = { bankAccountHolder: string; bankName: string; bankBranch: string; bankAccountNumber: string };
const EMPTY_BANK: BankDetails = { bankAccountHolder: '', bankName: '', bankBranch: '', bankAccountNumber: '' };
const BANK_FIELDS: { key: keyof BankDetails; label: string; inputMode?: 'numeric' }[] = [
  { key: 'bankAccountHolder', label: 'שם בעל/ת החשבון' },
  { key: 'bankName', label: 'בנק' },
  { key: 'bankBranch', label: 'סניף', inputMode: 'numeric' },
  { key: 'bankAccountNumber', label: 'מספר חשבון', inputMode: 'numeric' },
];
const bankComplete = (b: BankDetails) => BANK_FIELDS.every((f) => b[f.key]?.trim());
const toBank = (b: Partial<Record<keyof BankDetails, string | null>> | null | undefined): BankDetails => ({
  bankAccountHolder: b?.bankAccountHolder || '',
  bankName: b?.bankName || '',
  bankBranch: b?.bankBranch || '',
  bankAccountNumber: b?.bankAccountNumber || '',
});

function BankFields({ value, onChange }: { value: BankDetails; onChange: (b: BankDetails) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {BANK_FIELDS.map((f) => (
        <div key={f.key}>
          <label className="label">{f.label} *</label>
          <input
            className="input"
            inputMode={f.inputMode}
            value={value[f.key]}
            onChange={(e) => onChange({ ...value, [f.key]: e.target.value })}
          />
        </div>
      ))}
    </div>
  );
}

const RECEIPT_STATUS_STYLE: Record<ReceiptRow['status'], string> = {
  ממתין: 'bg-slate-100 text-slate-600',
  אושר: 'bg-green-100 text-green-800',
  נדחה: 'bg-red-100 text-red-700',
};

function ReceiptsCard() {
  const [receipts, setReceipts] = useState<ReceiptRow[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [bank, setBank] = useState<BankDetails>(EMPTY_BANK);
  const [bankDraft, setBankDraft] = useState<BankDetails | null>(null); // לא ריק = במצב עריכה
  const [bankError, setBankError] = useState<string | null>(null);
  const [bankSaved, setBankSaved] = useState(false);

  async function load() {
    const data = await api.get<{ receipts: ReceiptRow[] }>('/receipts/getMyReceipts');
    setReceipts(data.receipts);
  }
  async function loadBank() {
    const data = await api.get<{ bank: Partial<BankDetails> }>('/receipts/bankDetails');
    setBank(toBank(data.bank));
  }
  useEffect(() => {
    load();
    loadBank().catch(() => {});
  }, []);

  async function saveBank() {
    if (!bankDraft) return;
    setBankError(null);
    try {
      const r = await api.put<{ bank: Partial<BankDetails> }>('/receipts/bankDetails', bankDraft);
      setBank(toBank(r.bank));
      setBankDraft(null);
      setBankSaved(true);
      setTimeout(() => setBankSaved(false), 2000);
    } catch (err: any) {
      setBankError(err.message);
    }
  }
  const pendingCount = receipts.filter((r) => r.status === 'ממתין').length;
  // חשבוניות ששולמו ועוד לא הועלתה עליהן קבלה — חובה להעלות קבלה לפני הגשה חדשה
  const closedInvoices = new Set(receipts.map((r) => r.receiptForId).filter(Boolean));
  const invoicesNeedingReceipt = receipts.filter((r) => r.docType === 'חשבונית' && r.status === 'אושר' && !closedInvoices.has(r.id));
  const [receiptFor, setReceiptFor] = useState<ReceiptRow | null>(null);

  return (
    <div className="card mt-6">
      <div className="flex items-center justify-between mb-4">
        <h3 className="font-bold text-navy flex items-center gap-2">
          <Receipt size={18} className="text-gold-dark" /> קבלות
        </h3>
        <button className="btn-outline text-sm py-2" onClick={() => setShowAdd(true)}>
          <Plus size={16} /> הגשת קבלה / חשבונית
        </button>
      </div>
      {invoicesNeedingReceipt.map((inv) => (
        <div key={inv.id} className="mb-3 rounded-xl border-2 border-amber-400 bg-amber-50 px-4 py-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-amber-900">
            <b>הועבר לך תשלום</b> על החשבונית של <b>{monthName(inv.month)}</b> ({inv.amount} ₪) — יש להעלות <b>קבלה</b> על התשלום.
            עד אז אי אפשר להגיש קבלה או חשבונית חדשה.
          </p>
          <button className="btn-primary text-sm py-1.5" onClick={() => setReceiptFor(inv)}>
            העלאת קבלה
          </button>
        </div>
      ))}
      {/* פרטי חשבון להעברה — נשמרים לחודש הבא, ואפשר לעדכן כאן בכל רגע */}
      <div className={`mb-4 rounded-xl border px-4 py-3 ${bankComplete(bank) || !receipts.length ? 'bg-slate-50 border-slate-200' : 'bg-red-50 border-red-200'}`}>
        <div className="flex items-center justify-between gap-2 mb-1">
          <p className="font-semibold text-navy text-sm">פרטי חשבון להעברה</p>
          {!bankDraft && (
            <button className="text-sm text-navy underline" onClick={() => setBankDraft(bank)}>
              {bankComplete(bank) ? 'עדכון' : 'מילוי פרטים'}
            </button>
          )}
        </div>
        {bankDraft ? (
          <div className="space-y-2">
            <BankFields value={bankDraft} onChange={setBankDraft} />
            {bankError && <p className="text-sm text-red-700">{bankError}</p>}
            <div className="flex gap-2">
              <button className="btn-primary text-sm py-1.5" onClick={saveBank} disabled={!bankComplete(bankDraft)}>
                שמירה
              </button>
              <button className="btn-outline text-sm py-1.5" onClick={() => { setBankDraft(null); setBankError(null); }}>
                ביטול
              </button>
            </div>
          </div>
        ) : bankComplete(bank) ? (
          <p className="text-sm text-slate-700">
            {bank.bankAccountHolder} · בנק {bank.bankName} · סניף {bank.bankBranch} · חשבון {bank.bankAccountNumber}
            {bankSaved && <span className="text-green-600 mr-2">נשמר</span>}
          </p>
        ) : (
          <p className={`text-sm ${receipts.length ? "text-red-700" : "text-slate-500"}`}>מי שמגישה קבלה חייבת למלא פרטי חשבון — הם נשמרים לחודשים הבאים.</p>
        )}
      </div>
      {pendingCount > 0 && (
        <p className="mb-3 text-sm font-semibold text-sky-900 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2">
          {pendingCount === 1 ? 'יש לך קבלה אחת שממתינה לבדיקה' : `יש לך ${pendingCount} קבלות שממתינות לבדיקה`}
        </p>
      )}
      <div className="space-y-2">
        {receipts.map((r) => (
          <div key={r.id} className="flex items-center justify-between text-sm border-b last:border-0 pb-2">
            <div>
              <p className="font-medium">
                {r.description}
                <span className="badge bg-slate-100 text-slate-600 text-[10px] mr-1.5">{r.receiptForId ? 'קבלה על חשבונית' : r.docType || 'קבלה'}</span>
              </p>
              <p className="text-slate-400 text-xs">
                {monthName(r.month)} · {r.amount} ₪
                {r.fileName && (
                  <>
                    {' · '}
                    <a href={`/api/receipts/${r.id}/file`} target="_blank" rel="noreferrer" className="underline text-navy">
                      קובץ מצורף
                    </a>
                  </>
                )}
              </p>
            </div>
            <span className={`badge ${RECEIPT_STATUS_STYLE[r.status]}`}>{receiptStatusLabel(r)}</span>
          </div>
        ))}
        {receipts.length === 0 && <p className="text-slate-400 text-sm text-center py-4">אין קבלות שהוגשו</p>}
      </div>

      {(showAdd || receiptFor) && (
        <AddReceiptModal
          bank={bank}
          forInvoice={receiptFor}
          onClose={() => {
            setShowAdd(false);
            setReceiptFor(null);
          }}
          onSaved={() => {
            setShowAdd(false);
            setReceiptFor(null);
            load();
            loadBank().catch(() => {});
          }}
        />
      )}
    </div>
  );
}

function AddReceiptModal({
  bank: savedBank,
  forInvoice,
  onClose,
  onSaved,
}: {
  bank: BankDetails;
  /** קבלה על חשבונית ששולמה — החודש והסוג קבועים */
  forInvoice?: ReceiptRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  // קבלה או חשבונית — חובה לבחור (על חשבונית ששולמה מעלים אחר כך קבלה)
  const [docType, setDocType] = useState<'קבלה' | 'חשבונית' | ''>(forInvoice ? 'קבלה' : '');
  const [bank, setBank] = useState<BankDetails>(savedBank);
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [file, setFile] = useState<File | null>(null);
  // לאיזה חודש הקבלה — לא תמיד החודש הנוכחי (קבלה על ספטמבר מוגשת לרוב בתחילת אוקטובר),
  // וזה גם החודש שלפיו נבדק שהנוכחות מלאה לפני ההגשה.
  // בלי ברירת מחדל — חובה לבחור במפורש (מורות סימנו בטעות את החודש הנוכחי במקום הקודם)
  const [month, setMonth] = useState(forInvoice ? forInvoice.month : '');
  const thisMonth = currentMonth();
  const prevMonth = shiftMonth(thisMonth, -1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('description', description);
      fd.append('amount', amount);
      fd.append('month', month);
      fd.append('docType', docType);
      if (forInvoice) fd.append('receiptForId', forInvoice.id);
      fd.append('receiptDate', todayStr());
      if (file) fd.append('receiptFile', file);
      for (const f of BANK_FIELDS) fd.append(f.key, bank[f.key]);
      await api.postForm('/receipts/submitReceipt', fd);
      onSaved();
    } catch (err: any) {
      setError(err.message || 'שגיאה בהגשת הקבלה');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-2xl p-6 w-full max-w-sm space-y-3">
        <h3 className="font-bold text-navy text-lg">
          {forInvoice ? `קבלה על התשלום — חשבונית ${monthName(forInvoice.month)}` : 'הגשת קבלה / חשבונית'}
        </h3>
        {!forInvoice && (
          <div>
            <label className="label">מה את מגישה? *</label>
            <div className="flex rounded-lg border overflow-hidden text-sm">
              {(['קבלה', 'חשבונית'] as const).map((t) => (
                <button key={t} type="button" onClick={() => setDocType(t)}
                  className={`flex-1 py-2 ${docType === t ? 'bg-navy text-white' : 'bg-white text-slate-600'}`}>
                  {t}
                </button>
              ))}
            </div>
            {docType === 'חשבונית' && (
              <p className="text-xs text-amber-800 mt-1">אחרי שיועבר התשלום — חובה להעלות קבלה עליו, לפני הגשה של החודש הבא.</p>
            )}
          </div>
        )}
        <input className="input" placeholder="תיאור" value={description} onChange={(e) => setDescription(e.target.value)} />
        <input type="number" step="any" className="input" placeholder="סכום (₪)" value={amount} onChange={(e) => setAmount(e.target.value)} />
        {!forInvoice && (
          <div>
            <label className="label">על עבודה באיזה חודש? *</label>
            <div className="grid grid-cols-2 gap-2">
              {[prevMonth, thisMonth].map((m) => (
                <button key={m} type="button" onClick={() => setMonth(m)}
                  className={`py-2 rounded-lg border text-sm ${month === m ? 'bg-navy text-white border-navy' : 'bg-white text-slate-700'}`}>
                  {monthName(m)}
                  <span className="block text-[11px] opacity-80">{m === prevMonth ? 'החודש הקודם' : 'החודש הנוכחי'}</span>
                </button>
              ))}
            </div>
            <input type="month" className="input mt-2 py-1.5 text-sm" value={month} onChange={(e) => setMonth(e.target.value)} title="חודש אחר" />
            {month && (
              <p className={`text-sm mt-1 font-semibold ${month === thisMonth ? 'text-amber-800' : 'text-navy'}`}>
                {docType || 'הקבלה'} עבור עבודה בחודש: {monthName(month)}
                {month === thisMonth && ' — החודש עוד לא הסתיים. בטוחה שזה לא על החודש הקודם?'}
              </p>
            )}
          </div>
        )}
        <input type="file" className="input" onChange={(e) => setFile(e.target.files?.[0] || null)} />
        <div className="border-t pt-3">
          <p className="font-semibold text-navy text-sm mb-1">פרטי חשבון להעברה</p>
          <p className="text-xs text-slate-500 mb-2">נשמרים אוטומטית לחודש הבא — אפשר לשנות כאן אם השתנו</p>
          <BankFields value={bank} onChange={setBank} />
        </div>
        {error && <p className="text-sm text-red-700 bg-red-50 rounded-lg px-3 py-2">{error}</p>}
        <div className="flex gap-2 justify-end pt-2">
          <button className="btn-outline" onClick={onClose}>ביטול</button>
          <button className="btn-primary" onClick={submit} disabled={busy || !description || !amount || !month || !docType || !bankComplete(bank)}>שליחה</button>
        </div>
      </div>
    </div>
  );
}
