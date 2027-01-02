import { Fragment, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2, Download, RefreshCw, Users, FileText, FileSignature, Receipt, Trash2, Plus, Pencil, Mail, Undo2, Printer, Search, MessageSquareText, Paperclip, MailX } from 'lucide-react';
import { Layout } from '../components/Layout';
import { api, FILTER_BLOCKED_MESSAGE } from '../lib/api';
import { useAuth } from '../lib/permissions';
import { currentMonth, safeFixed, formatHours, academicHours, compareByFamilyName, familyName, givenName } from '../lib/utils';
import { useUrlState } from '../lib/useUrlState';
import { AccessTab } from '../components/AccessTab';
import { LateCompletionsPanel } from '../components/LateCompletionsPanel';
import { printMonthlyReport } from '../lib/printReport';
import { confirmAndDeleteContract } from '../lib/deleteContract';
import { SortableTh, useTableSort, sortRows, groupLabel } from '../components/SortableTh';
import { PhoneBookTab } from '../components/PhoneBookTab';

const WORK_AREAS = ['קודש', 'הוראה', 'אדריכלות', 'עיצוב מדיה', 'מזכירות', 'הנהלת חשבונות', 'סולם', 'אחזקה'];

type ReportRow = {
  id: string;
  month: string;
  status: 'טיוטה' | 'הוגש' | 'אושר';
  totalHours: number;
  totalOvertime: number;
  sickDays: number;
  vacationDays: number;
  absenceDays: number;
  specialRateHours: number;
  isNewEmployee: boolean;
  hasNewContract: boolean;
  pendingReceipts: number;
  specialRateDetails: { date: string; hours: number; notes: string | null }[];
  employeeNote: string | null;
  adminNote?: string | null;
  department?: string | null; // המחלקה שנשמרה בדוח (אחרי מעבר מחלקה — הישנה)
  attachments: { id: string; fileName: string; fileMime: string }[];
  submittedAt: string | null;
  submittedAtEstimated: boolean;
  payrollDoneAt: string | null;
  payrollDoneBy: string | null;
  lastAttendanceChange: string | null;
  changedAfterSubmit: boolean;
  changedAfterPayroll: boolean;
  lateCompletions?: { id: string; forMonth: string; status: string }[];
  employee: {
    id: string;
    name: string;
    lastName: string | null;
    department: string | null;
    role?: string;
    employmentType?: string | null;
    employeeStatus?: string | null;
    lastWorkMonth?: string | null;
    statusSince?: string | null;
    bankAccountHolder?: string | null;
    bankName?: string | null;
    bankBranch?: string | null;
    bankAccountNumber?: string | null;
  };
};

/** פעיל/ה בפועל — לא סומן "לא פעיל" ולא בחופשת לידה / מחלה / סיום העסקה */
/** עדיין מועסק/ת — כולל חופשת לידה / חל"ת / מחלה (נשארים ברשימת העובדים); לא: לא פעיל או סיום העסקה */
const isEmployed = (e: { isActive?: boolean; employeeStatus?: string | null }) => e.isActive !== false && e.employeeStatus !== 'סיום העסקה';

const isWorking = (e: { isActive?: boolean; employeeStatus?: string | null }) =>
  e.isActive !== false && (!e.employeeStatus || e.employeeStatus === 'פעיל');

type MissingEmployee = {
  id: string;
  name: string;
  lastName: string | null;
  department: string | null;
  employmentType?: string | null;
  employeeStatus?: string | null;
  lastWorkMonth?: string | null;
  statusSince?: string | null;
};

/** שורה בטבלת הדוחות: עובד/ת עם דוח, או בלי דוח בכלל החודש ("חסר"). */
type EmployeeRow = {
  id: string;
  name: string;
  lastName: string | null;
  department: string | null;
  employmentType?: string | null;
  employeeStatus?: string | null;
  lastWorkMonth?: string | null;
  statusSince?: string | null;
  status: 'חסר' | ReportRow['status'];
  report: ReportRow | null;
};

const STATUS_FILTERS = ['הכל', 'חסר', 'טיוטה', 'הוגש', 'אושר'] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];
const STATUS_STYLE: Record<EmployeeRow['status'], string> = {
  חסר: 'bg-red-100 text-red-700',
  טיוטה: 'bg-slate-100 text-slate-600',
  הוגש: 'bg-blue-100 text-blue-800',
  אושר: 'bg-green-100 text-green-800',
};

type PendingReceipts = { id: string; name: string; count: number };

type Employee = {
  id: string;
  name: string;
  lastName: string | null;
  role: string;
  department: string | null;
  workArea: string | null;
  isActive: boolean;
  email: string | null;
  idNumber: string | null;
  employmentType: string | null;
  dailyRequiredHours: number;
  trackLessons: boolean;
  dailyTravelCost: number | null;
  monthlyBusPass: number | null;
  employeeStatus: string;
  statusSince?: string | null;
  lastWorkMonth?: string | null;
  noHoursReport?: boolean;
  sundayHours: number | null;
  mondayHours: number | null;
  tuesdayHours: number | null;
  wednesdayHours: number | null;
  thursdayHours: number | null;
  fridayHours: number | null;
  isAttendanceManager: boolean;
  canManageAllStudentTracks: boolean;
  noMonthlyReminder: boolean;
  attendanceSnapshotAccess?: boolean;
  studentFilesAccess?: boolean;
  viewDepartment?: string | null;
};

type ReceiptRow = {
  id: string;
  description: string;
  amount: number;
  status: string;
  month: string;
  fileName: string | null;
  docType?: string;
  paidAt?: string | null;
  receiptForId?: string | null;
  employee: { name: string; bankAccountHolder?: string | null; bankName?: string | null; bankBranch?: string | null; bankAccountNumber?: string | null };
};

/** פרטי חשבון להעברה בשורה אחת — לחשבת השכר; null אם לא מולאו */
function bankLine(e: { bankAccountHolder?: string | null; bankName?: string | null; bankBranch?: string | null; bankAccountNumber?: string | null }): string | null {
  if (!e.bankAccountNumber) return null;
  return [e.bankAccountHolder, e.bankName && `בנק ${e.bankName}`, e.bankBranch && `סניף ${e.bankBranch}`, `חשבון ${e.bankAccountNumber}`]
    .filter(Boolean)
    .join(' · ');
}

type ReminderStatus = {
  emailConfigured: boolean;
  lastReminderMonth: string | null;
  nextSendDate: string;
  nextSendKind?: 'early' | 'final';
  recipients: number;
  missingEmail: string[];
};

type ContractRow = {
  id: string;
  title: string;
  status: 'ממתין לחתימה' | 'נחתם' | 'בוטל';
  fileName: string | null;
  uploadedAt: string;
  signedAt: string | null;
  employeeSignature: string | null;
  employee: { id: string; name: string };
};

const CONTRACT_STATUS_STYLE: Record<ContractRow['status'], string> = {
  'ממתין לחתימה': 'bg-amber-100 text-amber-800',
  נחתם: 'bg-green-100 text-green-800',
  בוטל: 'bg-slate-100 text-slate-500',
};

const TABS = ['reports', 'employees', 'phones', 'receipts', 'access', 'sync'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = {
  reports: 'דוחות',
  employees: 'עובדים',
  phones: 'ספר טלפונים',
  receipts: 'קבלות',
  access: 'סיסמאות והרשאות',
  sync: 'סנכרון',
};

export function AdminReports() {
  const { user } = useAuth();
  const [tabParam, setTab] = useUrlState('tab', 'reports');
  const tab = (TABS as readonly string[]).includes(tabParam) ? (tabParam as Tab) : 'reports';
  const isFullAdmin = user?.role === 'מנהל';
  const visibleTabs = isFullAdmin ? TABS : (['reports'] as const);

  return (
    <Layout title="ניהול">
      <div className="flex gap-2 mb-6 border-b">
        {visibleTabs.map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors ${
              tab === t ? 'border-gold text-navy' : 'border-transparent text-slate-400 hover:text-navy'
            }`}
          >
            {TAB_LABEL[t]}
          </button>
        ))}
      </div>

      {tab === 'reports' && <ReportsTab />}
      {tab === 'employees' && <EmployeesTab />}
      {tab === 'phones' && <PhoneBookTab />}
      {tab === 'receipts' && <ReceiptsTab />}
      {tab === 'sync' && <SyncTab />}
      {tab === 'access' && <AccessTab />}
    </Layout>
  );
}

function ReportsTab() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const canUnlock = user?.role === 'מנהל';
  const [monthClosed, setMonthClosed] = useState(false);
  const [unlocked, setUnlocked] = useState<{ employeeId: string; by: string | null; at: string }[]>([]);
  const [month, setMonth] = useUrlState('month', currentMonth());
  const [reports, setReports] = useState<ReportRow[]>([]);
  const [missing, setMissing] = useState<MissingEmployee[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('הכל');
  const [deptFilter, setDeptFilter] = useUrlState('dept', '');
  const [noteFor, setNoteFor] = useState<{ report: ReportRow; name: string } | null>(null);
  const [pendingReceipts, setPendingReceipts] = useState<PendingReceipts[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [recalcNotice, setRecalcNotice] = useState<string | null>(null);
  const [recalcId, setRecalcId] = useState<string | null>(null);
  const [printingId, setPrintingId] = useState<string | null>(null);

  async function print(employeeId: string) {
    setPrintingId(employeeId);
    setExportError(null);
    try {
      await printMonthlyReport(month, employeeId);
    } catch (err: any) {
      setExportError(err.message || 'שגיאה בהכנת ההדפסה');
    } finally {
      setPrintingId(null);
    }
  }

  async function load() {
    const data = await api.get<{
      reports: ReportRow[];
      missingEmployees: MissingEmployee[];
      pendingReceipts: PendingReceipts[];
      summary: any;
      monthClosed?: boolean;
      unlocked?: { employeeId: string; by: string | null; at: string }[];
    }>('/reports/getAllReports', { month });
    setMonthClosed(!!data.monthClosed);
    setUnlocked(data.unlocked || []);
    setReports(data.reports);
    setMissing(data.missingEmployees);
    setPendingReceipts(data.pendingReceipts || []);
    setSummary(data.summary);
  }

  // כל העובדים בטבלה אחת — כולל מי שעוד לא התחיל/ה דוח — לפי א'-ב' של שם המשפחה
  // עובדים בחופשה / לא פעילים — מוסתרים כברירת מחדל (ובכל מקרה בסוף הרשימה)
  const [showOnLeave, setShowOnLeave] = useState(false);
  // בחופשת לידה / חל"ת / מחלה — מוצגות תמיד (עם תגית); מוסתרים רק לא פעילים / סיום העסקה
  const onLeaveCount = useMemo(() => [...reports.map((r) => r.employee), ...missing].filter((e) => !isEmployed(e)).length, [reports, missing]);
  const rows = useMemo<EmployeeRow[]>(
    () =>
      [
        ...reports.map((r) => ({
          id: r.employee.id,
          name: r.employee.name,
          lastName: r.employee.lastName,
          department: r.department || r.employee.department,
          employeeStatus: r.employee.employeeStatus,
          lastWorkMonth: r.employee.lastWorkMonth,
          statusSince: r.employee.statusSince,
          status: r.status,
          report: r,
        })),
        ...missing.map((m) => ({ ...m, status: 'חסר' as const, report: null })),
      ].sort((a, b) => Number(!isEmployed(a)) - Number(!isEmployed(b)) || compareByFamilyName(a, b)),
    [reports, missing]
  );
  const departments = useMemo(() => [...new Set(rows.map((r) => r.department || ''))].sort((a, b) => a.localeCompare(b, 'he')), [rows]);
  const deptRows = useMemo(() => rows.filter((r) => !deptFilter || (r.department || '') === (deptFilter === '-' ? '' : deptFilter)), [rows, deptFilter]);
  const { sort: rSort, click: rSortClick } = useTableSort('rsort');
  const reportValue = (row: (typeof rows)[number], k: string): string | number | null | undefined => {
    const r = row.report;
    if (k === 'dept') return row.department;
    if (k === 'status') return row.status;
    if (!r) return null;
    return ({ hours: r.totalHours, overtime: r.totalOvertime, sick: r.sickDays, vacation: r.vacationDays, absence: r.absenceDays } as Record<string, number>)[k];
  };
  const shownRows = useMemo(
    () =>
      sortRows(
        deptRows.filter(
          (r) => r.name.includes(search.trim()) && (statusFilter === 'הכל' || r.status === statusFilter) && (showOnLeave || isEmployed(r))
        ),
        rSort,
        reportValue
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [deptRows, search, statusFilter, showOnLeave, rSort.key, rSort.dir]
  );

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);

  async function approve(id: string) {
    await api.post('/reports/approveReport', { reportId: id });
    await load();
  }

  /** דוח שהוגש "קופא" — אם המורה תיקנה ימים אחרי ההגשה, הסכום מתעדכן רק בחישוב מחדש. */
  async function recalculate(id: string, name: string) {
    setRecalcId(id);
    setRecalcNotice(null);
    setExportError(null);
    try {
      const r = await api.post<{ before: number; after: number }>('/reports/recalculateReport', { reportId: id });
      setRecalcNotice(
        r.before === r.after
          ? `הדוח של ${name} חושב מחדש — הסכום לא השתנה (${safeFixed(r.after)} שעות)`
          : `הדוח של ${name} חושב מחדש: ${safeFixed(r.before)} ← ${safeFixed(r.after)} שעות`
      );
      await load();
    } catch (err: any) {
      setExportError(err.message || 'שגיאה בחישוב מחדש');
    } finally {
      setRecalcId(null);
    }
  }

  async function togglePayroll(r: ReportRow) {
    if (r.payrollDoneAt && !confirm('לבטל את הסימון "שכר הוכן"?')) return;
    await api.post('/reports/markPayrollDone', { reportId: r.id, done: !r.payrollDoneAt });
    await load();
  }

  async function toggleUnlock(employeeId: string, name: string, isOpen: boolean) {
    if (!isOpen && !confirm(`לפתוח את החודש ל${name}? היא תוכל שוב להוסיף/לשנות נוכחות, להגיש את הדוח ולהעלות קבלות לחודש הזה.`)) return;
    await api.post('/reports/unlockMonth', { employeeId, month, unlock: !isOpen });
    await load();
  }

  async function revertToDraft(id: string) {
    if (!confirm('לבטל את ההגשה ולהחזיר את הדוח לטיוטה? החתימה תימחק ואפשר יהיה להגיש מחדש.')) return;
    await api.post('/reports/revertReportToDraft', { reportId: id });
    await load();
  }

  /**
   * מוריד את הקובץ ישירות למחשב (ולא פותח טאב ריק שמחכה לשרת) — קובץ של כל המורות יכול לקחת
   * זמן, ובטאב ריק לא רואים אם זה עדיין בהכנה או שנכשל. כאן מוצגת הודעת "מכין..." ושגיאה ברורה.
   */
  async function exportPdf(endpoint: string) {
    setBusy(true);
    setExportError(null);
    try {
      let r = await api.get<{ url: string; filename: string; jobId?: string }>(endpoint, { month, department: deptFilter || undefined });
      // קובץ גדול נבנה ברקע בשרת — בודקים כל כמה שניות אם הוא מוכן (עד 10 דקות)
      if (r.jobId) {
        const jobId = r.jobId;
        let failures = 0;
        for (let i = 0; ; i++) {
          if (i > 200) throw new Error('הכנת הקובץ לוקחת יותר מדי זמן. נא לנסות שוב.');
          await new Promise((ok) => setTimeout(ok, 3000));
          let job: { status: string; url?: string; filename?: string; error?: string };
          try {
            job = await api.get(`/reports/exportJob/${jobId}`);
            failures = 0;
          } catch (e: any) {
            // תקלה רגעית בתקשורת עם השרת — ממשיכים לחכות; רק אחרי כמה כישלונות ברצף עוצרים
            if (/נקטעה/.test(e.message || '') || ++failures >= 5) throw e;
            continue;
          }
          if (job.status === 'error') throw new Error(job.error || 'שגיאה בהכנת הקובץ');
          if (job.status === 'done') {
            r = { url: job.url!, filename: job.filename! };
            break;
          }
        }
      }
      const res = await fetch(r.url, { credentials: 'include' });
      if (res.status === 418) throw new Error(`הקובץ נוצר, אבל ההורדה ${FILTER_BLOCKED_MESSAGE}`);
      if (!res.ok) throw new Error(`הקובץ נוצר אבל ההורדה נכשלה (${res.status})`);
      const blobUrl = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = r.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
    } catch (err: any) {
      setExportError(err.message || 'שגיאה בהורדת הקובץ');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="input w-auto" />
        <div className="flex gap-2">
          <button
            className="btn-outline"
            onClick={() => exportPdf('/reports/exportSubmittedReportsPdf')}
            disabled={busy || !summary || summary.submitted + summary.approved === 0}
          >
            <FileText size={16} /> הורדת כל הדוחות שהוגשו
          </button>
          <button className="btn-outline" onClick={() => exportPdf('/reports/exportAllTeacherReportsPdf')} disabled={busy}>
            <Users size={16} /> הורדת דוחות כל המורות
          </button>
          <button className="btn-outline" onClick={() => exportPdf('/reports/exportSummaryPdf')} disabled={busy}>
            <Download size={16} /> ייצוא סיכום PDF
          </button>
        </div>
      </div>
      {busy && (
        <p className="text-sm text-navy bg-slate-100 rounded-lg px-3 py-2 mb-4">
          מכין את הקובץ... עם הרבה דוחות זה יכול לקחת כמה דקות — אפשר להשאיר את המסך פתוח ולחכות. ההורדה תתחיל לבד כשהקובץ מוכן.
        </p>
      )}
      {exportError && <p className="text-sm text-red-700 bg-red-50 rounded-lg px-3 py-2 mb-4">{exportError}</p>}
      {recalcNotice && <p className="text-sm text-green-800 bg-green-50 rounded-lg px-3 py-2 mb-4">{recalcNotice}</p>}

      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mb-6">
          {[
            ['סה"כ עובדים', summary.totalEmployees],
            ['הוגשו', summary.submitted],
            ['אושרו', summary.approved],
            ['חסרים', summary.missing],
            ['קבלות ממתינות לאישור', summary.pendingReceipts ?? 0],
          ].map(([l, v]) => (
            <div
              key={l as string}
              className={`card text-center py-4 ${l === 'קבלות ממתינות לאישור' && Number(v) > 0 ? 'bg-amber-50 border-amber-300' : ''}`}
            >
              <p className="text-slate-500 text-xs mb-1">{l}</p>
              <p className="text-xl font-bold text-navy">{v}</p>
            </div>
          ))}
        </div>
      )}

      <LateCompletionsPanel month={month} onChanged={load} />

      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <div className="relative flex-1 min-w-[200px] max-w-xs">
          <Search size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input className="input pr-9" placeholder="חיפוש לפי שם..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <select
          className="input w-auto"
          value={deptFilter}
          onChange={(e) => setDeptFilter(e.target.value)}
          title="סינון לפי מחלקה — חל גם על כפתורי ההורדה למעלה"
        >
          <option value="">כל המחלקות</option>
          {departments.map((d) => (
            <option key={d || '-'} value={d || '-'}>
              {d || 'בלי מחלקה'}
            </option>
          ))}
        </select>
        {onLeaveCount > 0 && (
          <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
            <input type="checkbox" checked={showOnLeave} onChange={(e) => setShowOnLeave(e.target.checked)} />
            גם לא פעילים / סיום העסקה ({onLeaveCount})
          </label>
        )}
        {STATUS_FILTERS.map((st) => (
          <button
            key={st}
            onClick={() => setStatusFilter(st)}
            className={`badge cursor-pointer px-3 py-1.5 text-xs border ${
              statusFilter === st ? 'bg-navy text-white border-navy' : `${st === 'הכל' ? 'bg-white text-slate-600' : STATUS_STYLE[st]} border-transparent`
            }`}
          >
            {st} ({st === 'הכל' ? deptRows.length : deptRows.filter((r) => r.status === st).length})
          </button>
        ))}
      </div>

      {monthClosed && (
        <div className="mb-3 text-sm bg-slate-100 border border-slate-300 text-slate-700 rounded-xl px-4 py-2">
          🔒 החודש נעול — העובדות לא יכולות עוד לשנות נוכחות, להגיש דוח או להעלות קבלות.
          {canUnlock ? ' אפשר לפתוח לעובדת מסוימת בכפתור "פתיחת נעילה" בשורה שלה.' : ' פתיחה — רק פנינה רוזנברג או עדינה דראי.'}
          {unlocked.length > 0 && ` (פתוח כרגע ל-${unlocked.length})`}
        </div>
      )}
      <div className="card overflow-x-auto p-0">
        <table className="w-full text-sm text-center">
          <thead>
            <tr className="text-slate-500 border-b bg-slate-50">
              <SortableTh className="py-2.5 pr-4 text-right" label="שם" k="name" sort={rSort} onClick={rSortClick} />
              <SortableTh label="מחלקה" k="dept" sort={rSort} onClick={rSortClick} />
              <SortableTh label="סטטוס" k="status" sort={rSort} onClick={rSortClick} />
              <SortableTh label="שעות" k="hours" sort={rSort} onClick={rSortClick} />
              <SortableTh label="עודפות" k="overtime" sort={rSort} onClick={rSortClick} />
              <SortableTh label="מחלה" k="sick" sort={rSort} onClick={rSortClick} />
              <SortableTh label="חופשה" k="vacation" sort={rSort} onClick={rSortClick} />
              <SortableTh label="היעדרות" k="absence" sort={rSort} onClick={rSortClick} />
              <th>⚠ שכר שונה</th>
              <th>הגשה / שכר</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {shownRows.map((row, i) => {
              const groupOf = (x: (typeof shownRows)[number]) => groupLabel(x, rSort, (k) => reportValue(x, k), ['dept', 'status']);
              const letter = groupOf(row);
              const showLetter = letter !== null && (i === 0 || groupOf(shownRows[i - 1]) !== letter);
              const r = row.report;
              const highlight = r && (r.specialRateHours > 0 || r.isNewEmployee || r.hasNewContract || !!r.employeeNote || r.attachments.length > 0);
              return (
                <Fragment key={row.id}>
                  {showLetter && (
                    <tr className="bg-white">
                      <td colSpan={11} className="pt-3 pb-1 pr-3 text-right">
                        <span className="inline-flex items-center justify-center min-w-[1.75rem] h-7 px-2 rounded-full bg-gold/20 text-navy font-bold">
                          {letter}
                        </span>
                      </td>
                    </tr>
                  )}
                  <tr className={`border-b hover:bg-slate-50 ${highlight ? 'bg-amber-50' : ''}`}>
                    <td className="py-2 pr-4 text-right">
                      <div>
                        <span className="font-bold text-navy">{familyName(row.name, row.lastName)}</span>{' '}
                        <span className="text-slate-600">{givenName(row.name, row.lastName)}</span>
                      </div>
                      {!isWorking(row) && isEmployed(row) && (
                        <div className="mt-1 inline-block badge bg-amber-100 text-amber-800 text-xs ml-1">
                          {row.employeeStatus}
                          {row.statusSince ? ` מ-${row.statusSince.split('-').reverse().join('/')}` : ''}
                        </div>
                      )}
                      {row.lastWorkMonth === month && (
                        <div className="mt-1 inline-block bg-red-100 border border-red-300 text-red-800 text-xs font-bold rounded-lg px-2 py-0.5 ml-1">
                          🔚 החודש האחרון
                        </div>
                      )}
                      {(r ? r.employee.employmentType : row.employmentType) === 'נגד קבלה' && (
                        <div className="mt-1 inline-block bg-violet-600 text-white text-xs font-bold rounded-lg px-2 py-0.5" title="השכר לפי הקבלות — אין להתייחס לדוח הנוכחות">
                          💳 בקבלות — לא לשכר
                        </div>
                      )}
                      {r && r.employee.employmentType === 'נגד קבלה' && (
                        <div className={`text-[11px] mt-0.5 ${bankLine(r.employee) ? 'text-slate-600' : 'text-red-600'}`}>
                          {bankLine(r.employee) || 'לא מילאה פרטי חשבון'}
                        </div>
                      )}
                      {!!r?.lateCompletions?.length && (
                        <div className="flex flex-wrap gap-1 mt-0.5">
                          {r.lateCompletions.map((c) => (
                            <span key={c.id} className="badge bg-orange-100 border border-orange-300 text-orange-900 text-[10px]" title="השלמה לחודש קודם — הפרשים, לא בסה״כ">
                              + השלמה ל-{c.forMonth.split('-').reverse().join('/')} ({c.status === 'אושר' ? 'אושרה' : 'ממתינה'})
                            </span>
                          ))}
                        </div>
                      )}
                      {r && (r.isNewEmployee || r.hasNewContract || r.pendingReceipts > 0) && (
                        <div className="flex flex-wrap gap-1 mt-0.5">
                          {r.isNewEmployee && (
                            <span className="badge bg-amber-200 border border-amber-400 text-amber-900 text-[10px]">עובד/ת חדשה</span>
                          )}
                          {r.hasNewContract && (
                            <span className="badge bg-amber-200 border border-amber-400 text-amber-900 text-[10px]">חוזה חדש</span>
                          )}
                          {r.pendingReceipts > 0 && (
                            <span className="badge bg-sky-100 border border-sky-300 text-sky-900 text-[10px]" title="קבלות שהוגשו וממתינות לאישור">
                              <Receipt size={10} className="inline" /> {r.pendingReceipts}{' '}
                              {r.pendingReceipts === 1 ? 'קבלה ממתינה' : 'קבלות ממתינות'}
                            </span>
                          )}
                        </div>
                      )}
                      {r && (r.employeeNote || r.attachments.length > 0) && (
                        <div className="mt-1 text-xs bg-white border border-gold/60 rounded-lg px-2 py-1 max-w-[280px]">
                          <div className="font-bold text-navy flex items-center gap-1">
                            <MessageSquareText size={11} /> הערה לחשבת השכר
                          </div>
                          {r.employeeNote && <div className="whitespace-pre-wrap text-slate-700">{r.employeeNote}</div>}
                          {r.attachments.length > 0 && (
                            <div className="flex flex-wrap gap-1 mt-0.5">
                              {r.attachments.map((a) => (
                                <a
                                  key={a.id}
                                  href={`/api/reports/attachments/${a.id}`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-0.5 text-navy hover:underline"
                                >
                                  <Paperclip size={10} /> {a.fileName}
                                </a>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="text-slate-500">{row.department || '—'}</td>
                    <td>
                      {r?.adminNote && (
                        <div className="mb-1 text-xs text-right bg-sky-50 border border-sky-300 rounded-lg px-2 py-1 max-w-[220px] whitespace-pre-wrap">
                          <b className="text-navy">הערת מזכירות:</b> {r.adminNote}
                        </div>
                      )}
                      <span className={`badge ${STATUS_STYLE[row.status]}`}>{row.status === 'חסר' ? 'לא התחיל/ה' : row.status}</span>
                    </td>
                    <td className="font-medium">
                      {r ? safeFixed(r.totalHours) : '—'}
                      {r && r.employee.role === 'מורה' && (
                        <div className="text-[11px] text-slate-500 font-normal" title="שעה אקדמית = 45 דקות">
                          {academicHours(r.totalHours)} אקד'
                        </div>
                      )}
                    </td>
                    <td>{r ? safeFixed(r.totalOvertime) : '—'}</td>
                    <td>{r ? r.sickDays || '' : '—'}</td>
                    <td>{r ? r.vacationDays || '' : '—'}</td>
                    <td>{r ? r.absenceDays || '' : '—'}</td>
                    <td>
                      {r && r.specialRateHours > 0 ? (
                        <div className="flex flex-col items-center gap-0.5">
                          <span className="inline-flex items-center gap-1 font-bold border-2 border-black rounded-full px-2 py-0.5 bg-amber-200">
                            {formatHours(r.specialRateHours)}
                          </span>
                          {r.specialRateDetails.map((d) => (
                            <span key={d.date} className="text-[11px] text-slate-700 max-w-[220px]" title={d.notes || ''}>
                              {Number(d.date.slice(8, 10))}/{Number(d.date.slice(5, 7))}: {d.notes || formatHours(d.hours)}
                            </span>
                          ))}
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="text-xs whitespace-nowrap">
                      {r?.submittedAt && (
                        <div className="text-slate-600" title={r.submittedAtEstimated ? 'משוער — הדוח הוגש לפני שהתחלנו לשמור תאריך הגשה' : 'תאריך ההגשה'}>
                          הוגש {formatStamp(r.submittedAt)}
                          {r.submittedAtEstimated ? ' ~' : ''}
                        </div>
                      )}
                      {r && (r.changedAfterPayroll || r.changedAfterSubmit) && (
                        <div
                          className="mt-0.5 badge bg-red-100 border border-red-300 text-red-800 text-[11px]"
                          title="המורה הוסיפה / שינתה / מחקה ימים בדוח אחרי ההגשה. כדאי לבדוק וללחוץ חישוב מחדש."
                        >
                          ⚠ שונה {r.changedAfterPayroll ? 'אחרי הכנת השכר' : 'אחרי ההגשה'} · {formatStamp(r.lastAttendanceChange!)}
                        </div>
                      )}
                      {r && r.status !== 'טיוטה' && (
                        <button
                          className={`mt-1 block mx-auto text-[11px] rounded-full px-2 py-0.5 border ${
                            r.payrollDoneAt ? 'bg-green-100 border-green-300 text-green-800' : 'bg-white border-slate-300 text-slate-500 hover:bg-slate-50'
                          }`}
                          onClick={() => togglePayroll(r)}
                          title={r.payrollDoneAt ? `סומן ע"י ${r.payrollDoneBy || ''} — לחיצה מבטלת` : 'לסמן שהמשכורת של החודש הוכנה'}
                        >
                          {r.payrollDoneAt ? `✓ שכר הוכן ${formatStamp(r.payrollDoneAt)}` : 'סימון: שכר הוכן'}
                        </button>
                      )}
                    </td>
                    <td className="py-1 pl-2">
                      <div className="flex gap-1 justify-center flex-wrap">
                        {monthClosed && canUnlock && (() => {
                          const open = unlocked.find((u) => u.employeeId === row.id);
                          return (
                            <button
                              className={`text-xs py-1 px-2 rounded-lg border ${open ? 'bg-green-50 border-green-300 text-green-800' : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'}`}
                              onClick={() => toggleUnlock(row.id, row.name, !!open)}
                              title={open ? `נפתח ע"י ${open.by || ''} — לחיצה נועלת שוב` : 'פתיחת החודש לעובדת הזו'}
                            >
                              {open ? '🔓 פתוח — נעילה מחדש' : '🔒 פתיחת נעילה'}
                            </button>
                          );
                        })()}
                        <button className="btn-outline text-xs py-1 px-2" onClick={() => navigate(`/report/${month}?userId=${row.id}`)}>
                          צפייה
                        </button>
                        {r && (
                          <button
                            className="btn-outline text-xs py-1 px-2"
                            onClick={() => print(row.id)}
                            disabled={printingId === row.id}
                            title="הדפסה מיידית של הדוח של עובד/ת זו"
                          >
                            <Printer size={14} /> {printingId === row.id ? 'מכין...' : 'הדפסה'}
                          </button>
                        )}
                        {r && (
                          <button
                            className="btn-outline text-xs py-1 px-2"
                            onClick={() => setNoteFor({ report: r, name: row.name })}
                            title="הערה שתופיע בהדפסת הדוח ובסיכום"
                          >
                            <MessageSquareText size={14} /> {r.adminNote ? 'עריכת הערה' : 'הערה'}
                          </button>
                        )}
                        {r?.status === 'הוגש' && (
                          <button className="btn-gold text-xs py-1 px-2" onClick={() => approve(r.id)}>
                            <CheckCircle2 size={14} /> אשר
                          </button>
                        )}
                        {r && (r.status === 'הוגש' || r.status === 'אושר') && (
                          <button
                            className="btn-outline text-xs py-1 px-2"
                            onClick={() => recalculate(r.id, row.name)}
                            disabled={recalcId === r.id}
                            title="עדכון הסכומים לפי הימים כמו שהם עכשיו (למשל אחרי שהמורה תיקנה ימים). הסטטוס והחתימה נשארים."
                          >
                            <RefreshCw size={14} className={recalcId === r.id ? 'animate-spin' : ''} /> חישוב מחדש
                          </button>
                        )}
                        {r && (r.status === 'הוגש' || r.status === 'אושר') && (
                          <button
                            className="btn-outline text-xs py-1 px-2 text-red-600 border-red-200 hover:bg-red-50"
                            onClick={() => revertToDraft(r.id)}
                          >
                            <Undo2 size={14} /> ביטול הגשה
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                </Fragment>
              );
            })}
          </tbody>
        </table>
        {shownRows.length === 0 && <p className="text-center text-slate-400 py-6">אין עובדים להצגה</p>}
      </div>
      {noteFor && (
        <AdminNoteModal
          report={noteFor.report}
          name={noteFor.name}
          onClose={() => setNoteFor(null)}
          onSaved={() => {
            setNoteFor(null);
            load();
          }}
        />
      )}
      <div className="mt-2">
        {pendingReceipts.length > 0 && (
          <p className="text-sky-800 text-sm mt-2">
            <Receipt size={14} className="inline ml-1" />
            מחכות קבלות לאישור (בלשונית "קבלות"): {pendingReceipts.map((p) => `${p.name} (${p.count})`).join(', ')}
          </p>
        )}
      </div>
    </div>
  );
}

function EmployeesTab() {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [contracts, setContracts] = useState<ContractRow[]>([]);
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState<Employee | null>(null);
  const [viewingContractsFor, setViewingContractsFor] = useState<Employee | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importResult, setImportResult] = useState<string | null>(null);
  const [reminderBusy, setReminderBusy] = useState(false);
  const [reminderResult, setReminderResult] = useState<string | null>(null);
  const [reminderStatus, setReminderStatus] = useState<ReminderStatus | null>(null);
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [workAreaFilter, setWorkAreaFilter] = useState('');
  // ברירת מחדל: רק פעילים; לא פעילים / בחופשה — בסינון נפרד, ובסוף הרשימה ב"כולם"
  const [activeFilter, setActiveFilter] = useState<'active' | 'inactive' | 'all'>('active');

  async function load() {
    const [employeesData, contractsData] = await Promise.all([
      api.get<{ employees: Employee[] }>('/employees/getEmployees'),
      api.get<{ contracts: ContractRow[] }>('/contracts/getContracts'),
    ]);
    setEmployees(employeesData.employees);
    setContracts(contractsData.contracts);
    // מצב התזכורת החודשית — רק למנהלת (למזכירת נוכחות אין הרשאה, ואז פשוט לא מוצג)
    api.get<ReminderStatus>('/reports/reminderStatus').then(setReminderStatus).catch(() => setReminderStatus(null));
  }
  useEffect(() => {
    load();
  }, []);

  const contractsByEmployee = useMemo(() => {
    const map: Record<string, ContractRow[]> = {};
    for (const c of contracts) {
      (map[c.employee.id] ||= []).push(c);
    }
    return map;
  }, [contracts]);

  async function remove(id: string) {
    if (!confirm('למחוק עובד? פעולה זו תמחק גם את כל הנתונים המשויכים אליו.')) return;
    await api.delete('/employees/deleteEmployee', { id });
    await load();
  }

  const departments = useMemo(
    () => Array.from(new Set(employees.map((e) => e.department).filter(Boolean))) as string[],
    [employees]
  );
  const filteredEmployees = useMemo(
    () =>
      employees
        .filter((e) => !departmentFilter || e.department === departmentFilter)
        .filter((e) => !workAreaFilter || e.workArea === workAreaFilter)
        .filter((e) => activeFilter === 'all' || (activeFilter === 'active') === isEmployed(e))
        .sort((a, b) => Number(!isEmployed(a)) - Number(!isEmployed(b)) || compareByFamilyName(a, b)),
    [employees, departmentFilter, workAreaFilter, activeFilter]
  );
  const { sort: eSort, click: eSortClick } = useTableSort('esort');
  const employeeValue = (e: Employee, k: string): string | null | undefined =>
    k === 'role' ? e.role : k === 'dept' ? e.department : k === 'workArea' ? e.workArea : k === 'active' ? (isWorking(e) ? 'כן' : !e.isActive ? 'לא' : e.employeeStatus) : null;
  const sortedEmployees = useMemo(
    () => sortRows(filteredEmployees, eSort, employeeValue),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filteredEmployees, eSort.key, eSort.dir]
  );

  async function importFromAirtable() {
    setImportBusy(true);
    setImportResult(null);
    try {
      const r = await api.post<{ created: number; createdNames: string[]; similarSkipped?: string[]; totalFoundInAirtable: number }>(
        '/employees/importFromAirtable'
      );
      setImportResult(
        (r.created > 0
          ? `נוספו ${r.created} עובדים חדשים: ${r.createdNames.join(', ')}`
          : `לא נמצאו עובדים חדשים להוספה (מתוך ${r.totalFoundInAirtable} שנמצאו ב-Airtable, כולם כבר קיימים)`) +
          (r.similarSkipped?.length ? ` · לא נוספו כי יש כבר שם דומה: ${r.similarSkipped.join(', ')}` : '')
      );
      await load();
    } catch (err: any) {
      setImportResult(err.message || 'שגיאה בייבוא');
    } finally {
      setImportBusy(false);
    }
  }

  async function sendTestEmail() {
    const to = prompt('לאיזו כתובת לשלוח מייל בדיקה? (ריק = המייל שלך במערכת)', '');
    if (to === null) return;
    setReminderBusy(true);
    setReminderResult(null);
    try {
      const r = await api.post<{ to: string }>('/reports/sendTestReminder', { to });
      setReminderResult(`מייל בדיקה נשלח אל ${r.to} — כדאי לבדוק שהגיע (גם בתיקיית הספאם)`);
    } catch (err: any) {
      setReminderResult(`מייל הבדיקה לא נשלח: ${err.message}`);
    } finally {
      setReminderBusy(false);
    }
  }

  async function sendReminders() {
    if (!confirm('לשלוח עכשיו תזכורת חודשית במייל לכל עובדות סמינר מאיר שעוד לא הגישו דוח החודש (חוץ ממי שסומנה "לא לקבל תזכורת")?')) return;
    setReminderBusy(true);
    setReminderResult(null);
    try {
      const r = await api.post<{ sent: number; errors: string[] }>('/reports/sendMonthlyReminders');
      setReminderResult(
        `נשלחו ${r.sent} תזכורות` + (r.errors.length ? ` — ${r.errors.length} שגיאות: ${r.errors.join('; ')}` : '')
      );
    } catch (err: any) {
      setReminderResult(err.message || 'שגיאה בשליחת תזכורות');
    } finally {
      setReminderBusy(false);
    }
  }

  return (
    <div>
      <div className="flex justify-between gap-2 mb-2 flex-wrap">
        <div className="flex gap-2 flex-wrap">
          <select className="input w-auto" value={departmentFilter} onChange={(e) => setDepartmentFilter(e.target.value)}>
            <option value="">כל המחלקות</option>
            {departments.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
          <select className="input w-auto" value={workAreaFilter} onChange={(e) => setWorkAreaFilter(e.target.value)}>
            <option value="">כל תחומי העיסוק</option>
            {WORK_AREAS.map((w) => (
              <option key={w} value={w}>{w}</option>
            ))}
          </select>
          <select className="input w-auto" value={activeFilter} onChange={(e) => setActiveFilter(e.target.value as 'active' | 'inactive' | 'all')}>
            <option value="active">פעילים, כולל בחופשה ({employees.filter(isEmployed).length})</option>
            <option value="inactive">לא פעילים / סיום העסקה ({employees.filter((e) => !isEmployed(e)).length})</option>
            <option value="all">כולם</option>
          </select>
        </div>
        <div className="flex gap-2">
          <button className="btn-outline" onClick={sendReminders} disabled={reminderBusy}>
            <Mail size={16} /> שלח תזכורת חודשית עכשיו
          </button>
          <button className="btn-outline" onClick={importFromAirtable} disabled={importBusy}>
            <RefreshCw size={16} className={importBusy ? 'animate-spin' : ''} /> ייבוא עובדים מ-Airtable
          </button>
          <button className="btn-primary" onClick={() => setShowAdd(true)}>
            <Plus size={16} /> הוספת עובד
          </button>
        </div>
      </div>
      {importResult && <p className="text-sm text-slate-600 mb-4 text-left">{importResult}</p>}
      {reminderStatus && (
        <div
          className={`text-sm rounded-xl px-4 py-2 mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 ${
            reminderStatus.emailConfigured ? 'bg-blue-50 text-blue-900' : 'bg-amber-50 text-amber-900'
          }`}
        >
          <Mail size={15} />
          {reminderStatus.emailConfigured ? (
            <span>
              {reminderStatus.nextSendKind === 'final' ? 'תזכורת אחרונה ("עדיין לא מילאת")' : 'תזכורת אוטומטית'} במייל תישלח ב-
              <strong>{reminderStatus.nextSendDate.split('-').reverse().join('/')}</strong> ל-
              {reminderStatus.recipients} עובדות שעוד לא הגישו דוח
              {reminderStatus.lastReminderMonth && ` · נשלחה לאחרונה: ${reminderStatus.lastReminderMonth.split('-').reverse().join('/')}`}
            </span>
          ) : (
            <span>
              <strong>שליחת מיילים עוד לא מוגדרת</strong> — התזכורת האוטומטית לא תצא עד שיוגדר ב-Render סקריפט השליחה של Google (EMAIL_SCRIPT_URL ו-EMAIL_SCRIPT_SECRET)
            </span>
          )}
          {reminderStatus.emailConfigured && (
            <button className="underline" onClick={sendTestEmail} disabled={reminderBusy}>
              שליחת מייל בדיקה
            </button>
          )}
          {reminderStatus.missingEmail.length > 0 && (
            <span className="basis-full text-amber-800">
              אין כתובת מייל ל: {reminderStatus.missingEmail.join(', ')}
            </span>
          )}
        </div>
      )}
      {reminderResult && <p className="text-sm text-slate-600 mb-4 text-left">{reminderResult}</p>}
      <div className="card overflow-x-auto">
        <table className="w-full text-sm text-center">
          <thead>
            <tr className="text-slate-500 border-b">
              <SortableTh className="py-2 text-right pr-4" label={<><Users size={14} className="inline" /> שם</>} k="name" sort={eSort} onClick={eSortClick} />
              <SortableTh label="תפקיד" k="role" sort={eSort} onClick={eSortClick} />
              <SortableTh label="מחלקה" k="dept" sort={eSort} onClick={eSortClick} />
              <SortableTh label="תחום עיסוק" k="workArea" sort={eSort} onClick={eSortClick} />
              <SortableTh label="פעיל" k="active" sort={eSort} onClick={eSortClick} />
              <th>חוזה</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {sortedEmployees.map((e) => {
              const employeeContracts = contractsByEmployee[e.id] || [];
              const hasPending = employeeContracts.some((c) => c.status === 'ממתין לחתימה');
              return (
                <tr key={e.id} className="border-b last:border-0 hover:bg-slate-50">
                  <td className="py-2 text-right pr-4">
                    <span className="font-bold text-navy">{familyName(e.name, e.lastName)}</span>{' '}
                    <span className="text-slate-600">{givenName(e.name, e.lastName)}</span>
                    {e.noHoursReport && (
                      <span className="badge bg-violet-100 text-violet-800 text-[10px] mr-1" title="מופיע/ה ברשימת העובדים, אבל לא בדוחות השעות">
                        לא חייב/ת דוח שעות
                      </span>
                    )}
                    {e.lastWorkMonth && (
                      <span className="badge bg-red-100 text-red-800 text-[10px] mr-1">
                        🔚 חודש אחרון: {e.lastWorkMonth.split('-').reverse().join('/')}
                      </span>
                    )}
                    {e.noMonthlyReminder && (
                      <span className="badge bg-slate-100 text-slate-500 text-[10px] mr-1" title="לא מקבל/ת את מייל התזכורת החודשית">
                        <MailX size={10} className="inline" /> בלי תזכורת
                      </span>
                    )}
                  </td>
                  <td>{e.role}</td>
                  <td>{e.department || '—'}</td>
                  <td>{e.workArea || '—'}</td>
                  <td>
                    {isWorking(e) ? (
                      'כן'
                    ) : (
                      <span className={isEmployed(e) ? 'badge bg-amber-100 text-amber-800' : 'text-slate-500'}>
                        {!e.isActive ? 'לא' : e.employeeStatus}
                        {e.isActive && e.statusSince ? ` מ-${e.statusSince.split('-').reverse().join('/')}` : ''}
                      </span>
                    )}
                  </td>
                  <td>
                    {employeeContracts.length > 0 ? (
                      <button
                        onClick={() => setViewingContractsFor(e)}
                        className={`badge inline-flex items-center gap-1 ${
                          hasPending ? 'bg-amber-100 text-amber-800' : 'bg-green-100 text-green-800'
                        }`}
                        title="צפייה בחוזה"
                      >
                        <FileSignature size={12} /> {hasPending ? 'ממתין לחתימה' : 'צפייה'}
                      </button>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    <div className="flex gap-1 justify-center">
                      <button onClick={() => setEditing(e)} className="p-1.5 rounded-lg hover:bg-slate-200">
                        <Pencil size={14} />
                      </button>
                      <button onClick={() => remove(e.id)} className="p-1.5 rounded-lg hover:bg-red-100 text-red-600">
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {showAdd && (
        <AddEmployeeModal
          onClose={() => setShowAdd(false)}
          onSaved={() => {
            setShowAdd(false);
            load();
          }}
        />
      )}
      {editing && (
        <EditEmployeeModal
          employee={editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
      {viewingContractsFor && (
        <EmployeeContractsModal
          employee={viewingContractsFor}
          contracts={contractsByEmployee[viewingContractsFor.id] || []}
          onClose={() => setViewingContractsFor(null)}
          onDeleted={load}
        />
      )}
    </div>
  );
}

function EmployeeContractsModal({
  employee,
  contracts,
  onClose,
  onDeleted,
}: {
  employee: Employee;
  contracts: ContractRow[];
  onClose: () => void;
  onDeleted: () => void;
}) {
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-2xl p-6 w-full max-w-md space-y-3 max-h-[85vh] overflow-y-auto">
        <h3 className="font-bold text-navy text-lg">חוזים — {employee.name}</h3>
        {contracts.map((c) => (
          <div key={c.id} className="card">
            <div className="flex items-center justify-between mb-2">
              <span className="font-bold text-navy flex items-center gap-2">
                <FileSignature size={16} className="text-gold-dark" /> {c.title}
              </span>
              <span className="flex items-center gap-1">
                <span className={`badge ${CONTRACT_STATUS_STYLE[c.status]}`}>{c.status}</span>
                <button
                  title="מחיקת החוזה"
                  className="p-1.5 rounded-lg text-red-600 hover:bg-red-50"
                  onClick={async () => {
                    if (await confirmAndDeleteContract(c)) onDeleted();
                  }}
                >
                  <Trash2 size={15} />
                </button>
              </span>
            </div>
            {c.fileName && (
              <a href={`/api/contracts/${c.id}/file`} target="_blank" rel="noreferrer" className="text-sm text-navy underline">
                צפייה בקובץ החוזה
              </a>
            )}
            {c.status === 'נחתם' && c.signedAt && (
              <div className="mt-2">
                <p className="text-green-700 text-xs flex items-center gap-1">
                  <CheckCircle2 size={14} /> נחתם ב-{new Date(c.signedAt).toLocaleDateString('he-IL')}
                </p>
                {c.employeeSignature && (
                  <div className="mt-2 border rounded-lg p-2 bg-slate-50">
                    <p className="text-[10px] text-slate-400 mb-1">חתימת העובד/ת:</p>
                    <img src={c.employeeSignature} alt="חתימה" className="max-h-16 bg-white rounded border" />
                  </div>
                )}
              </div>
            )}
          </div>
        ))}
        {contracts.length === 0 && <p className="text-slate-400 text-center py-6">אין חוזים</p>}
        <div className="flex justify-end pt-2">
          <button className="btn-outline" onClick={onClose}>סגירה</button>
        </div>
      </div>
    </div>
  );
}

function AddEmployeeModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({ name: '', email: '', role: 'עובד', department: '', workArea: '', dailyRequiredHours: 8 });
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    try {
      await api.post('/employees/addEmployee', form);
      onSaved();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-2xl p-6 w-full max-w-sm space-y-3">
        <h3 className="font-bold text-navy text-lg">הוספת עובד</h3>
        <input className="input" placeholder="שם מלא" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input className="input" placeholder="אימייל" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <select className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
          <option value="עובד">עובד</option>
          <option value="מורה">מורה</option>
          <option value="מנהל">מנהל</option>
        </select>
        <select className="input" value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })}>
          <option value="">מחלקה</option>
          <option>ישיבה קטנה</option>
          <option>ישיבה גדולה</option>
          <option>תיכון</option>
          <option>סמינר מאיר</option>
          <option>סמינר מעלות</option>
          <option>ניהול</option>
        </select>
        <select className="input" value={form.workArea} onChange={(e) => setForm({ ...form, workArea: e.target.value })}>
          <option value="">תחום עיסוק</option>
          {WORK_AREAS.map((w) => (
            <option key={w}>{w}</option>
          ))}
        </select>
        <div>
          <label className="label">שעות יומיות נדרשות</label>
          <input
            type="number"
            className="input"
            value={form.dailyRequiredHours}
            onChange={(e) => setForm({ ...form, dailyRequiredHours: Number(e.target.value) })}
          />
        </div>
        <div className="flex gap-2 justify-end pt-2">
          <button className="btn-outline" onClick={onClose}>ביטול</button>
          <button className="btn-primary" onClick={submit} disabled={busy || !form.name}>שמירה</button>
        </div>
      </div>
    </div>
  );
}

const DAY_HOUR_FIELDS = [
  ['sundayHours', 'ראשון'],
  ['mondayHours', 'שני'],
  ['tuesdayHours', 'שלישי'],
  ['wednesdayHours', 'רביעי'],
  ['thursdayHours', 'חמישי'],
  ['fridayHours', 'שישי'],
] as const;

function EditEmployeeModal({
  employee,
  onClose,
  onSaved,
}: {
  employee: Employee;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState({
    name: employee.name,
    lastName: employee.lastName || '',
    email: employee.email || '',
    role: employee.role,
    department: employee.department || '',
    workArea: employee.workArea || '',
    isActive: employee.isActive,
    idNumber: employee.idNumber || '',
    employmentType: employee.employmentType || '',
    dailyRequiredHours: employee.dailyRequiredHours,
    trackLessons: employee.trackLessons,
    dailyTravelCost: employee.dailyTravelCost ?? '',
    monthlyBusPass: employee.monthlyBusPass ?? '',
    employeeStatus: employee.employeeStatus,
    statusSince: employee.statusSince || '',
    lastWorkMonth: employee.lastWorkMonth || '',
    noHoursReport: !!employee.noHoursReport,
    sundayHours: employee.sundayHours ?? '',
    mondayHours: employee.mondayHours ?? '',
    tuesdayHours: employee.tuesdayHours ?? '',
    wednesdayHours: employee.wednesdayHours ?? '',
    thursdayHours: employee.thursdayHours ?? '',
    fridayHours: employee.fridayHours ?? '',
    isAttendanceManager: employee.isAttendanceManager,
    canManageAllStudentTracks: employee.canManageAllStudentTracks,
    noMonthlyReminder: employee.noMonthlyReminder,
    attendanceSnapshotAccess: !!employee.attendanceSnapshotAccess,
    studentFilesAccess: !!employee.studentFilesAccess,
    viewDepartment: employee.viewDepartment || '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function setField<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((f) => ({ ...f, [key]: value }));
  }

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await api.put('/employees/updateEmployee', {
        id: employee.id,
        ...form,
        lastName: form.lastName.trim() || null,
        department: form.department || null,
        workArea: form.workArea || null,
        viewDepartment: form.viewDepartment || null,
        statusSince: form.employeeStatus !== 'פעיל' && form.statusSince ? form.statusSince : null,
        lastWorkMonth: form.lastWorkMonth || null,
        idNumber: form.idNumber || null,
        employmentType: form.employmentType || null,
        dailyTravelCost: form.dailyTravelCost === '' ? null : Number(form.dailyTravelCost),
        monthlyBusPass: form.monthlyBusPass === '' ? null : Number(form.monthlyBusPass),
        sundayHours: form.sundayHours === '' ? null : Number(form.sundayHours),
        mondayHours: form.mondayHours === '' ? null : Number(form.mondayHours),
        tuesdayHours: form.tuesdayHours === '' ? null : Number(form.tuesdayHours),
        wednesdayHours: form.wednesdayHours === '' ? null : Number(form.wednesdayHours),
        thursdayHours: form.thursdayHours === '' ? null : Number(form.thursdayHours),
        fridayHours: form.fridayHours === '' ? null : Number(form.fridayHours),
      });
      onSaved();
    } catch (err: any) {
      setError(err.message || 'שגיאה בשמירה');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-2xl p-6 w-full max-w-lg space-y-4 max-h-[85vh] overflow-y-auto">
        <h3 className="font-bold text-navy text-lg">עריכת עובד — {employee.name}</h3>

        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <label className="label">שם מלא</label>
            <input className="input" value={form.name} onChange={(e) => setField('name', e.target.value)} />
          </div>
          <div>
            <label className="label">שם משפחה (למיון א'-ב')</label>
            <input
              className="input"
              placeholder={`אוטומטי: ${familyName(form.name)}`}
              value={form.lastName}
              onChange={(e) => setField('lastName', e.target.value)}
            />
          </div>
          <div>
            <label className="label">אימייל</label>
            <input className="input" value={form.email} onChange={(e) => setField('email', e.target.value)} />
          </div>
          <div>
            <label className="label">תפקיד</label>
            <select className="input" value={form.role} onChange={(e) => setField('role', e.target.value)}>
              <option value="עובד">עובד</option>
              <option value="מורה">מורה</option>
              <option value="מנהל">מנהל</option>
            </select>
          </div>
          <div>
            <label className="label">מחלקה</label>
            <select className="input" value={form.department} onChange={(e) => setField('department', e.target.value)}>
              <option value="">—</option>
              <option>ישיבה קטנה</option>
              <option>ישיבה גדולה</option>
              <option>תיכון</option>
              <option>סמינר מאיר</option>
              <option>סמינר מעלות</option>
              <option>ניהול</option>
            </select>
          </div>
          <div>
            <label className="label">תחום עיסוק</label>
            <select className="input" value={form.workArea} onChange={(e) => setField('workArea', e.target.value)}>
              <option value="">—</option>
              {WORK_AREAS.map((w) => (
                <option key={w}>{w}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label">תעודת זהות</label>
            <input className="input" value={form.idNumber} onChange={(e) => setField('idNumber', e.target.value)} />
          </div>
          <div>
            <label className="label">סוג העסקה</label>
            <select className="input" value={form.employmentType} onChange={(e) => setField('employmentType', e.target.value)}>
              <option value="">—</option>
              <option value="שעתי">שעתי</option>
              <option value="חודשי">חודשי</option>
              <option value="נגד קבלה">נגד קבלה</option>
              <option value="מורה לפי תקן">מורה לפי תקן</option>
            </select>
          </div>
          <div>
            <label className="label">סטטוס עובד</label>
            <select className="input" value={form.employeeStatus} onChange={(e) => setField('employeeStatus', e.target.value)}>
              <option value="פעיל">פעיל</option>
              <option value="חופשת לידה">חופשת לידה</option>
              <option value='חל"ת'>חל"ת</option>
              <option value="מחלה">מחלה</option>
              <option value="סיום העסקה">סיום העסקה</option>
            </select>
          </div>
          {form.employeeStatus !== 'פעיל' && (
            <div>
              <label className="label">
                {form.employeeStatus === 'חופשת לידה'
                  ? 'תאריך יציאה לחופשת לידה'
                  : form.employeeStatus === 'חל"ת'
                    ? 'תאריך יציאה לחל"ת'
                    : form.employeeStatus === 'סיום העסקה'
                      ? 'תאריך סיום העסקה'
                      : 'מתאריך'}
              </label>
              <input type="date" className="input" value={form.statusSince} onChange={(e) => setField('statusSince', e.target.value)} />
            </div>
          )}
          <div>
            <label className="label">החודש האחרון של העובד/ת (לא חובה)</label>
            <div className="flex gap-1">
              <input type="month" className="input" value={form.lastWorkMonth} onChange={(e) => setField('lastWorkMonth', e.target.value)} />
              {form.lastWorkMonth && (
                <button type="button" className="btn-outline px-2" onClick={() => setField('lastWorkMonth', '')} title="ניקוי">
                  ✕
                </button>
              )}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">יופיע בדוח השעות של החודש הזה</p>
          </div>
          <div>
            <label className="label">שעות יומיות נדרשות (ברירת מחדל)</label>
            <input
              type="number"
              className="input"
              value={form.dailyRequiredHours}
              onChange={(e) => setField('dailyRequiredHours', Number(e.target.value))}
            />
          </div>
          <div>
            <label className="label">עלות נסיעה יומית (₪)</label>
            <input
              type="number"
              className="input"
              value={form.dailyTravelCost}
              onChange={(e) => setField('dailyTravelCost', e.target.value === '' ? '' : Number(e.target.value))}
            />
          </div>
          <div>
            <label className="label">חופשי חודשי (₪)</label>
            <input
              type="number"
              className="input"
              value={form.monthlyBusPass}
              onChange={(e) => setField('monthlyBusPass', e.target.value === '' ? '' : Number(e.target.value))}
            />
          </div>
        </div>

        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" checked={form.isActive} onChange={(e) => setField('isActive', e.target.checked)} />
          פעיל/ה במערכת
        </label>
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input
            type="checkbox"
            checked={form.noMonthlyReminder}
            onChange={(e) => setField('noMonthlyReminder', e.target.checked)}
          />
          לא לשלוח תזכורת חודשית במייל
        </label>
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" checked={form.noHoursReport} onChange={(e) => setField('noHoursReport', e.target.checked)} />
          לא חייב/ת למלא דוח שעות (נשאר/ת ברשימת העובדים, לא מופיע/ה בדוחות)
        </label>
        <label className="flex items-center gap-2 text-sm cursor-pointer">
          <input type="checkbox" checked={form.trackLessons} onChange={(e) => setField('trackLessons', e.target.checked)} />
          מורה שמדווחת מספר שיעורים (trackLessons)
        </label>
        <label className="flex items-center gap-2 text-sm cursor-pointer bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
          <input
            type="checkbox"
            checked={form.attendanceSnapshotAccess}
            onChange={(e) => setField('attendanceSnapshotAccess', e.target.checked)}
          />
          גישה ל"תמונת מצב נוכחות" — כמה כל מורה מילאה נוכחות תלמידות וכמה חסר, והמייל השבועי
        </label>
        <label className="flex items-center gap-2 text-sm cursor-pointer bg-sky-50 border border-sky-200 rounded-lg px-3 py-2">
          <input
            type="checkbox"
            checked={form.studentFilesAccess}
            onChange={(e) => setField('studentFilesAccess', e.target.checked)}
          />
          גישה ל"תיק תלמידה" (בלי גישה לתשלומים)
        </label>
        <label className="flex flex-wrap items-center gap-2 text-sm bg-sky-50 border border-sky-200 rounded-lg px-3 py-2">
          צפייה בדוחות הנוכחות של עובדי מחלקה:
          <select className="input w-auto py-1" value={form.viewDepartment} onChange={(e) => setField('viewDepartment', e.target.value)}>
            <option value="">— אין —</option>
            {['סמינר מאיר', 'סמינר מעלות', 'ישיבה קטנה', 'ישיבה גדולה', 'תיכון', 'ניהול'].map((d) => (
              <option key={d}>{d}</option>
            ))}
          </select>
          <span className="text-xs text-slate-500">צפייה בלבד, רק בעובדים של המחלקה הזו</span>
        </label>
        <label className="flex items-center gap-2 text-sm cursor-pointer bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          <input
            type="checkbox"
            checked={form.isAttendanceManager}
            onChange={(e) => setField('isAttendanceManager', e.target.checked)}
          />
          הרשאת "מזכירת נוכחות" — יכולה לצפות, לאשר ולייצא דוחות של כל המורות, וגם למלא/לערוך עבורן ישירות
          נוכחות יומית במסך "נוכחות מורות" (למשל למורה מחליפה/מבוגרת שלא ממלאת בעצמה) — בלי גישה
          לתשלומים/עובדים/חוזים. גם מציגה כפתור "ניהול" בדף הבית.
        </label>
        <label className="flex items-center gap-2 text-sm cursor-pointer bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
          <input
            type="checkbox"
            checked={form.canManageAllStudentTracks}
            onChange={(e) => setField('canManageAllStudentTracks', e.target.checked)}
          />
          הרשאת "נוכחות תלמידות — כל המסלולים" — יכולה לראות ולסמן נוכחות תלמידות בכל המסלולים,
          לא רק במסלולים שמקושרים לשיעורים שלה (למשל מזכירה שממלאת עבור כמה מורות). לא מציגה
          כפתור "ניהול" ולא נותנת גישה לדוחות/נוכחות עובדים.
        </label>

        <div>
          <label className="label">שעות שבועיות מותאמות אישית (ריק = ברירת המחדל למעלה)</label>
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
            {DAY_HOUR_FIELDS.map(([key, label]) => (
              <div key={key}>
                <label className="text-xs text-slate-500 block mb-1">{label}</label>
                <input
                  type="number"
                  className="input py-1.5 text-sm"
                  value={form[key]}
                  onChange={(e) => setField(key, e.target.value === '' ? '' : Number(e.target.value))}
                />
              </div>
            ))}
          </div>
        </div>

        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex gap-2 justify-end pt-2">
          <button className="btn-outline" onClick={onClose}>ביטול</button>
          <button className="btn-primary" onClick={submit} disabled={busy || !form.name}>שמירה</button>
        </div>
      </div>
    </div>
  );
}

function ReceiptsTab() {
  const [receipts, setReceipts] = useState<ReceiptRow[]>([]);
  // ברירת מחדל: החודש הנוכחי; ריק = כל החודשים
  const [month, setMonth] = useState(currentMonth());
  const shown = month ? receipts.filter((r) => r.month === month) : receipts;
  const total = shown.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  // קבלות שממתינות לאישור בחודשים אחרים — שלא ייעלמו מהעין כשמסננים לחודש אחד
  const pendingElsewhere = month ? receipts.filter((r) => r.month !== month && r.status === 'ממתין') : [];

  async function load() {
    const data = await api.get<{ receipts: ReceiptRow[] }>('/receipts/getAllReceipts');
    setReceipts(data.receipts);
  }
  useEffect(() => {
    load();
  }, []);

  async function updateStatus(id: string, status: string) {
    await api.put('/receipts/updateReceiptStatus', { id, status });
    await load();
  }

  return (
    <div className="card overflow-x-auto">
      <div className="flex flex-wrap items-center gap-3 mb-3">
        <label className="text-sm text-slate-600">חודש:</label>
        <input type="month" className="input w-auto py-1.5" value={month} onChange={(e) => setMonth(e.target.value)} />
        {month ? (
          <button className="text-sm text-navy underline" onClick={() => setMonth('')}>
            כל החודשים
          </button>
        ) : (
          <button className="text-sm text-navy underline" onClick={() => setMonth(currentMonth())}>
            החודש הנוכחי
          </button>
        )}
        <span className="text-sm text-slate-500 mr-auto">
          {shown.length} קבלות · סה"כ {total.toLocaleString('he-IL')} ₪
        </span>
      </div>
      {pendingElsewhere.length > 0 && (
        <p className="mb-3 text-sm text-sky-900 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2">
          יש עוד {pendingElsewhere.length} קבלות שממתינות לאישור בחודשים אחרים (
          {Array.from(new Set(pendingElsewhere.map((r) => r.month))).sort().join(', ')}) —{' '}
          <button className="underline font-medium" onClick={() => setMonth('')}>
            הצגת כל החודשים
          </button>
        </p>
      )}
      <table className="w-full text-sm text-center">
        <thead>
          <tr className="text-slate-500 border-b">
            <th className="py-2"><Receipt size={14} className="inline" /> תיאור</th>
            <th>עובד</th>
            <th>פרטי חשבון</th>
            <th>חודש</th>
            <th>סכום</th>
            <th>סוג</th>
            <th>סטטוס</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.id} className="border-b last:border-0 hover:bg-slate-50">
              <td className="py-2">
                {r.description}
                {r.fileName && (
                  <>
                    {' '}
                    <a href={`/api/receipts/${r.id}/file`} target="_blank" rel="noreferrer" className="text-navy underline text-xs">
                      (קובץ)
                    </a>
                  </>
                )}
              </td>
              <td>{r.employee.name}</td>
              <td className={`text-xs ${bankLine(r.employee) ? 'text-slate-700' : 'text-red-600'}`}>
                {bankLine(r.employee) || 'לא מולאו'}
              </td>
              <td>{r.month}</td>
              <td>{r.amount} ₪</td>
              <td className="text-xs">
                {r.receiptForId ? 'קבלה על חשבונית' : r.docType || 'קבלה'}
                {r.docType === 'חשבונית' && r.status === 'אושר' && (
                  <div className={receipts.some((x) => x.receiptForId === r.id) ? 'text-green-700' : 'text-amber-700 font-semibold'}>
                    {receipts.some((x) => x.receiptForId === r.id) ? 'קבלה התקבלה ✓' : 'ממתין לקבלה'}
                  </div>
                )}
              </td>
              <td className={r.status === 'אושר' ? 'text-green-700 font-semibold' : ''}>
                {r.status === 'אושר'
                  ? `שולם ✓${r.paidAt ? ` ${new Date(r.paidAt).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' })}` : ''}`
                  : r.status === 'ממתין'
                  ? 'ממתין'
                  : r.status}
              </td>
              <td className="flex gap-1 justify-center py-1">
                <button className="btn-gold text-xs py-1 px-2" onClick={() => updateStatus(r.id, 'אושר')} title="הועבר תשלום">
                  סימון: שולם
                </button>
                <button className="btn-danger text-xs py-1 px-2" onClick={() => updateStatus(r.id, 'נדחה')}>
                  דחייה
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {shown.length === 0 && <p className="text-center text-slate-400 py-6">{month ? 'אין קבלות בחודש הזה' : 'אין קבלות'}</p>}
    </div>
  );
}

function SyncTab() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);

  async function sync() {
    setBusy(true);
    setResult(null);
    try {
      const r = await api.post('/sync/syncAttendanceToAirtable', { syncType: 'all' });
      setResult(r);
    } catch (err: any) {
      setResult({ error: err.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card max-w-lg">
      <h3 className="font-bold text-navy mb-3 flex items-center gap-2">
        <FileText size={18} /> סנכרון מלא ל-Airtable
      </h3>
      <p className="text-sm text-slate-500 mb-4">מסנכרן נוכחות, דוחות, קבלות ועובדים לפי מזהה מערכת (upsert).</p>
      <button className="btn-primary" onClick={sync} disabled={busy}>
        <RefreshCw size={16} className={busy ? 'animate-spin' : ''} /> {busy ? 'מסנכרן...' : 'סנכרון עכשיו'}
      </button>
      {result && (
        <pre className="mt-4 bg-slate-50 rounded-xl p-3 text-xs overflow-x-auto whitespace-pre-wrap">
          {JSON.stringify(result, null, 2)}
        </pre>
      )}
    </div>
  );
}

/** 3/11 14:05 — לפי שעון ישראל */
function formatStamp(iso: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric', timeZone: 'Asia/Jerusalem' });
  const time = d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jerusalem' });
  return `${date} ${time}`;
}

/** הערת המזכירות לדוח — מופיעה בהדפסת הדוח, ב-PDF ובסיכום */
function AdminNoteModal({ report, name, onClose, onSaved }: { report: ReportRow; name: string; onClose: () => void; onSaved: () => void }) {
  const [note, setNote] = useState(report.adminNote || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.post('/reports/adminNote', { reportId: report.id, note });
      onSaved();
    } catch (err: any) {
      setError(err.message || 'שגיאה בשמירה');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center p-4 z-50" onClick={onClose}>
      <div className="bg-white rounded-2xl p-6 w-full max-w-md space-y-3" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-bold text-navy text-lg">הערה לדוח — {name}</h3>
        <p className="text-xs text-slate-500">ההערה תופיע בהדפסת הדוח, בקובץ ה-PDF ובסיכום החודשי. העובד/ת לא רואה אותה במסך שלה.</p>
        <textarea className="input min-h-[120px]" value={note} onChange={(e) => setNote(e.target.value)} autoFocus />
        {error && <p className="text-sm text-red-700">{error}</p>}
        <div className="flex gap-2 justify-end">
          <button className="btn-outline" onClick={onClose}>
            ביטול
          </button>
          <button className="btn-primary" onClick={save} disabled={busy}>
            {busy ? 'שומר...' : note.trim() ? 'שמירה' : report.adminNote ? 'מחיקת ההערה' : 'שמירה'}
          </button>
        </div>
      </div>
    </div>
  );
}
