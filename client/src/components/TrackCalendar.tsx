import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { api } from '../lib/api';
import { todayStr } from '../lib/utils';

type CalendarDay = { date: string; lessons: number; slots: number; missing: number; marked: boolean };

const HE_MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const DOW_SHORT = ["א'", "ב'", "ג'", "ד'", "ה'", "ו'", 'ש'];

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * לוח חודשי מתומצת למסך נוכחות תלמידות של מסלול: על כל יום רואים אם היו בו שיעורים ואם הנוכחות מולאה
 * (טבעת ירוקה מלאה = הושלם, טבעת חלקית = חסר חלק, טבעת אדומה = לא מולא כלום). לחיצה על יום פותחת אותו למטה.
 */
export function TrackCalendar({
  trackId,
  selectedDate,
  onSelect,
  refreshKey,
}: {
  trackId: string;
  selectedDate: string;
  onSelect: (date: string) => void;
  refreshKey: number;
}) {
  const [month, setMonth] = useState(selectedDate.slice(0, 7));
  const [days, setDays] = useState<CalendarDay[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);
  const today = todayStr();

  // מעבר ליום בחודש אחר (למשל מרשימת "נוכחות חסרה") — הלוח עובר לאותו חודש
  useEffect(() => {
    setMonth(selectedDate.slice(0, 7));
  }, [selectedDate]);

  useEffect(() => {
    const id = ++requestId.current;
    setError(null);
    api
      .get<{ days: CalendarDay[] }>('/students/trackCalendar', { trackId, month })
      .then((r) => id === requestId.current && setDays(r.days))
      .catch((e) => id === requestId.current && setError(e.message));
  }, [trackId, month, refreshKey]);

  const [y, m] = month.split('-').map(Number);
  const firstDow = new Date(y, m - 1, 1).getDay();
  const daysInMonth = new Date(y, m, 0).getDate();
  const byDate = new Map((days && days[0]?.date.startsWith(month) ? days : []).map((d) => [d.date, d]));
  const cells: (string | null)[] = [...Array(firstDow).fill(null)];
  for (let d = 1; d <= daysInMonth; d++) cells.push(`${month}-${String(d).padStart(2, '0')}`);
  const isCurrentMonth = month === today.slice(0, 7);
  const loading = !days || !days[0]?.date.startsWith(month);

  return (
    <div className="card mb-4">
      <div className="flex items-center justify-between mb-3">
        <button onClick={() => setMonth(shiftMonth(month, -1))} className="p-2 rounded-lg hover:bg-slate-100 text-slate-500" title="חודש קודם">
          <ChevronRight size={20} />
        </button>
        <div className="flex items-center gap-2">
          <span className="font-bold text-navy text-lg">
            {HE_MONTHS[m - 1]} {y}
          </span>
          {!isCurrentMonth && (
            <button onClick={() => onSelect(today)} className="badge bg-navy text-white cursor-pointer">
              חזרה להיום
            </button>
          )}
        </div>
        <button onClick={() => setMonth(shiftMonth(month, 1))} className="p-2 rounded-lg hover:bg-slate-100 text-slate-500" title="חודש הבא">
          <ChevronLeft size={20} />
        </button>
      </div>

      {error && <p className="text-sm text-red-600 mb-2">{error}</p>}

      <div className={`grid grid-cols-7 gap-1 text-center ${loading ? 'animate-pulse opacity-60' : ''}`}>
        {DOW_SHORT.map((d) => (
          <div key={d} className="text-xs text-slate-400 pb-1">
            {d}
          </div>
        ))}
        {cells.map((date, i) => {
          if (!date) return <div key={`e${i}`} />;
          const info = byDate.get(date);
          const isSelected = date === selectedDate;
          const isToday = date === today;
          const isFuture = date > today;
          const hasLessons = !!info && info.lessons > 0;
          const done = hasLessons && !isFuture ? (info!.slots - info!.missing) / info!.slots : 0;

          // הטבעת סביב המספר: ירוק מלא = הושלם; כתום חלקי = חסר חלק; אדום = לא מולא; אפור = שיעור עתידי
          let ring = 'transparent';
          if (hasLessons) {
            if (isFuture) ring = 'conic-gradient(#cbd5e1 0 100%)';
            else if (done >= 1) ring = 'conic-gradient(#16a34a 0 100%)';
            else if (done > 0) ring = `conic-gradient(#f59e0b 0 ${Math.round(done * 100)}%, #fecaca ${Math.round(done * 100)}% 100%)`;
            else ring = 'conic-gradient(#ef4444 0 100%)';
          }
          const title = !hasLessons
            ? 'אין שיעורים'
            : isFuture
              ? `${info!.lessons} שיעורים — עוד לא הגיע`
              : info!.missing === 0
                ? 'הנוכחות מולאה'
                : `חסרה נוכחות ב-${info!.missing} מתוך ${info!.slots} שיעורים`;

          return (
            <button
              key={date}
              onClick={() => onSelect(date)}
              title={title}
              className={`flex items-center justify-center py-1 rounded-xl transition-colors ${
                isSelected ? 'bg-amber-50 ring-2 ring-navy' : 'hover:bg-slate-100'
              }`}
            >
              <span className="relative w-10 h-10 rounded-full flex items-center justify-center" style={{ background: ring }}>
                <span
                  className={`w-8 h-8 rounded-full flex items-center justify-center text-sm ${
                    isToday ? 'bg-navy text-white font-bold' : hasLessons ? 'bg-white text-navy font-bold' : 'bg-white text-slate-300'
                  }`}
                >
                  {Number(date.slice(8))}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap justify-center gap-x-4 gap-y-1 mt-3 text-xs text-slate-500">
        <Legend color="#16a34a" label="הנוכחות מולאה" />
        <Legend color="#f59e0b" label="מולא חלקית" />
        <Legend color="#ef4444" label="לא מולא" />
        <Legend color="#cbd5e1" label="שיעור שעוד לא הגיע" />
      </div>
    </div>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1">
      <span className="w-3 h-3 rounded-full border-[3px]" style={{ borderColor: color }} />
      {label}
    </span>
  );
}
