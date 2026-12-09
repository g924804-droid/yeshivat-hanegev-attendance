import { Fragment, useEffect, useState } from 'react';
import { CheckCircle, ChevronDown, ChevronLeft, FileText } from 'lucide-react';
import { Layout } from '../components/Layout';
import { api } from '../lib/api';

type Report = {
  status: string;
  totalWorkDays: number;
  totalHours: number;
  totalLessons: number;
  sickDays: number;
  vacationDays: number;
  absenceDays: number;
  submittedAt: string | null;
} | null;
type Row = { id: string; name: string; role: string; employmentType: string | null; report: Report };
type Day = {
  date: string;
  holiday?: { name: string };
  isAbsence: boolean;
  record: { type: string; clockIn: string | null; clockOut: string | null; clockIn2: string | null; clockOut2: string | null; totalHours: number; lessonsCount: number; notes: string | null } | null;
};

const STATUS_CLS: Record<string, string> = {
  טיוטה: 'bg-slate-100 text-slate-700',
  הוגש: 'bg-amber-100 text-amber-800',
  אושר: 'bg-green-100 text-green-800',
};
const heDate = (d: string) => d.split('-').reverse().slice(0, 2).join('/');
const thisMonth = () => new Date().toISOString().slice(0, 7);

/** צפייה בלבד בדוחות הנוכחות של העובדות במחלקה שהוגדרה למשתמשת (למשל "סמינר מעלות") */
export function DeptReportsPage() {
  const [month, setMonth] = useState(thisMonth());
  const [data, setData] = useState<{ department: string; employees: Row[] } | null>(null);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Record<string, Day[] | 'loading'>>({});

  useEffect(() => {
    setData(null);
    setDetail({});
    setOpenId(null);
    api
      .get<{ department: string; employees: Row[] }>('/deptReports/list', { month })
      .then(setData)
      .catch((e) => setError(e.message));
  }, [month]);

  const [busy, setBusy] = useState<string | null>(null);
  async function openPdf(id: string) {
    setError('');
    const win = window.open('', '_blank');
    try {
      const res = await fetch(`/api/deptReports/pdf?employeeId=${id}&month=${month}`, { credentials: 'include' });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `שגיאה (${res.status})`);
      const url = URL.createObjectURL(await res.blob());
      if (win) win.location.href = url;
      else window.open(url, '_blank');
    } catch (e: any) {
      win?.close();
      setError(e.message);
    }
  }
  async function approve(r: Row) {
    if (!confirm(`לאשר את הדוח של ${r.name}?`)) return;
    setBusy(r.id);
    try {
      await api.post('/deptReports/approve', { employeeId: r.id, month });
      setData((d) => d && { ...d, employees: d.employees.map((e) => (e.id === r.id && e.report ? { ...e, report: { ...e.report, status: 'אושר' } } : e)) });
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  }

  function toggle(id: string) {
    if (openId === id) return setOpenId(null);
    setOpenId(id);
    if (!detail[id]) {
      setDetail((p) => ({ ...p, [id]: 'loading' }));
      api
        .get<{ days: Day[] }>('/deptReports/detail', { employeeId: id, month })
        .then((r) => setDetail((p) => ({ ...p, [id]: r.days })))
        .catch((e) => setError(e.message));
    }
  }

  const rows = data?.employees || [];
  const count = (s: string) => rows.filter((r) => r.report?.status === s).length;

  return (
    <Layout title={`דוחות נוכחות${data ? ` — ${data.department}` : ''}`}>
      {error && <div className="card bg-red-50 text-red-700 mb-4">{error}</div>}
      <div className="card mb-4 flex flex-wrap items-center gap-4">
        <label className="text-sm flex items-center gap-2">
          חודש
          <input type="month" className="input w-auto py-1.5" value={month} onChange={(e) => setMonth(e.target.value)} />
        </label>
        {data && (
          <span className="text-sm text-slate-600">
            {rows.length} עובדות · הוגשו {count('הוגש')} · אושרו {count('אושר')} · טיוטה {count('טיוטה')} · בלי דוח{' '}
            {rows.filter((r) => !r.report).length}
          </span>
        )}
        <span className="text-xs text-slate-400 mr-auto">צפייה, הדוח המלא ואישור דוחות שהוגשו</span>
      </div>

      <div className="card overflow-x-auto">
        {!data ? (
          <p className="text-slate-500">טוען...</p>
        ) : !rows.length ? (
          <p className="text-slate-500">אין עובדות פעילות במחלקה הזו.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-slate-500 border-b text-right">
                <th className="w-6"></th>
                <th className="py-2">עובדת</th>
                <th>סטטוס</th>
                <th>ימי עבודה</th>
                <th>שעות</th>
                <th>שיעורים</th>
                <th>מחלה</th>
                <th>חופשה</th>
                <th>היעדרות</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <Fragment key={r.id}>
                  <tr className="border-b hover:bg-slate-50 cursor-pointer" onClick={() => toggle(r.id)}>
                    <td className="text-slate-400">{openId === r.id ? <ChevronDown size={16} /> : <ChevronLeft size={16} />}</td>
                    <td className="py-2 font-medium text-navy">{r.name}</td>
                    <td>
                      <span className={`badge ${r.report ? STATUS_CLS[r.report.status] || '' : 'bg-red-50 text-red-700'}`}>
                        {r.report?.status || 'אין דוח'}
                      </span>
                    </td>
                    <td>{r.report?.totalWorkDays ?? ''}</td>
                    <td>{r.report ? Math.round(r.report.totalHours * 100) / 100 : ''}</td>
                    <td>{r.report?.totalLessons || ''}</td>
                    <td>{r.report?.sickDays || ''}</td>
                    <td>{r.report?.vacationDays || ''}</td>
                    <td>{r.report?.absenceDays || ''}</td>
                    <td className="whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      {r.report && (
                        <button className="p-1.5 rounded-lg hover:bg-slate-200 text-navy" title="הדוח המלא (PDF)" onClick={() => openPdf(r.id)}>
                          <FileText size={16} />
                        </button>
                      )}
                      {r.report?.status === 'הוגש' && (
                        <button
                          className="btn-outline py-1 px-2 text-xs text-green-700 border-green-300 mr-1 inline-flex items-center gap-1"
                          disabled={busy === r.id}
                          onClick={() => approve(r)}
                        >
                          <CheckCircle size={14} /> אישור
                        </button>
                      )}
                    </td>
                  </tr>
                  {openId === r.id && (
                    <tr className="bg-slate-50 border-b">
                      <td colSpan={10} className="p-3">
                        {detail[r.id] === 'loading' || !detail[r.id] ? (
                          <p className="text-slate-500 text-xs">טוען...</p>
                        ) : !(detail[r.id] as Day[]).length ? (
                          <p className="text-slate-500 text-xs">אין רישומי נוכחות בחודש הזה.</p>
                        ) : (
                          <table className="w-full text-xs bg-white rounded">
                            <thead>
                              <tr className="text-slate-500 border-b text-right">
                                <th className="py-1 px-2">תאריך</th>
                                <th>סוג</th>
                                <th>כניסה</th>
                                <th>יציאה</th>
                                <th>שעות</th>
                                <th>שיעורים</th>
                                <th>הערות</th>
                              </tr>
                            </thead>
                            <tbody>
                              {(detail[r.id] as Day[]).map((d) => (
                                <tr key={d.date} className="border-b">
                                  <td className="py-1 px-2">{heDate(d.date)}</td>
                                  <td>{d.record?.type || (d.isAbsence ? <span className="text-red-600">היעדרות</span> : '')}</td>
                                  <td>{[d.record?.clockIn, d.record?.clockIn2].filter(Boolean).join(' / ')}</td>
                                  <td>{[d.record?.clockOut, d.record?.clockOut2].filter(Boolean).join(' / ')}</td>
                                  <td>{d.record ? Math.round(d.record.totalHours * 100) / 100 : ''}</td>
                                  <td>{d.record?.lessonsCount || ''}</td>
                                  <td className="text-slate-500">{d.record?.notes || d.holiday?.name || ''}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Layout>
  );
}
