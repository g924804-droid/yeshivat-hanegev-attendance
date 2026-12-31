import { useUrlState } from '../lib/useUrlState';
import { compareByFamilyName, familyName, givenName } from '../lib/utils';

/**
 * מיון טבלה בלחיצה על כותרת עמודה (בקשת המשתמשת):
 * - "שם": לחיצה ראשונה — לפי שם משפחה א'-ב', לחיצה נוספת — לפי שם פרטי א'-ב', וחוזר חלילה.
 * - כל עמודה אחרת: לחיצה — מסדר לפי העמודה (מחלקה — כל מחלקה ביחד), לחיצה נוספת — בסדר הפוך.
 * בתוך אותו ערך — לפי שם משפחה. המיון נשמר בכתובת הדף (חוזרים מדוח — המיון נשאר).
 */
export type SortState = { key: string; dir: 1 | -1 };
type Named = { name: string | null | undefined; lastName?: string | null };

export function useTableSort(urlKey: string) {
  const [raw, setRaw] = useUrlState(urlKey, 'family');
  const [key, d] = raw.split(':');
  const sort: SortState = { key, dir: d === 'desc' ? -1 : 1 };
  const click = (k: string) => {
    if (k === 'name') return setRaw(key === 'family' ? 'given' : 'family');
    setRaw(key === k && sort.dir === 1 ? `${k}:desc` : k);
  };
  return { sort, click };
}

/** משווה לפי המיון הנבחר. value(row, key) מחזיר את הערך של העמודה (מחרוזת או מספר) */
export function sortRows<T extends Named>(rows: T[], sort: SortState, value: (row: T, key: string) => string | number | null | undefined): T[] {
  const cmpName = (a: T, b: T) =>
    sort.key === 'given'
      ? givenName(a.name, a.lastName).localeCompare(givenName(b.name, b.lastName), 'he') ||
        familyName(a.name, a.lastName).localeCompare(familyName(b.name, b.lastName), 'he')
      : compareByFamilyName(a, b);
  if (sort.key === 'family' || sort.key === 'given') return [...rows].sort(cmpName);
  return [...rows].sort((a, b) => {
    const va = value(a, sort.key);
    const vb = value(b, sort.key);
    // ערך ריק — תמיד בסוף
    const ea = va === null || va === undefined || va === '';
    const eb = vb === null || vb === undefined || vb === '';
    if (ea !== eb) return ea ? 1 : -1;
    let c = 0;
    if (!ea) c = typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb), 'he');
    return c * sort.dir || compareByFamilyName(a, b);
  });
}

/** כותרת של קבוצה (אות / מחלקה) לשורה — כדי להציג מפריד כשהקבוצה מתחלפת. null = בלי מפרידים */
export function groupLabel(row: Named, sort: SortState, value: (key: string) => string | number | null | undefined, textKeys: string[]): string | null {
  if (sort.key === 'family') return familyName(row.name, row.lastName).charAt(0);
  if (sort.key === 'given') return givenName(row.name, row.lastName).charAt(0);
  if (textKeys.includes(sort.key)) return String(value(sort.key) || '—');
  return null;
}

export function SortableTh({
  label,
  k,
  sort,
  onClick,
  className = '',
}: {
  label: React.ReactNode;
  k: string;
  sort: SortState;
  onClick: (k: string) => void;
  className?: string;
}) {
  const isName = k === 'name';
  const active = isName ? sort.key === 'family' || sort.key === 'given' : sort.key === k;
  const hint = isName ? (sort.key === 'given' ? ' (פרטי)' : sort.key === 'family' ? ' (משפחה)' : '') : '';
  const arrow = active && !isName ? (sort.dir === 1 ? ' ▲' : ' ▼') : '';
  return (
    <th
      className={`cursor-pointer select-none hover:text-navy ${active ? 'text-navy font-bold' : ''} ${className}`}
      onClick={() => onClick(k)}
      title={isName ? 'לחיצה: שם משפחה / שם פרטי' : 'לחיצה: מיון לפי העמודה, לחיצה נוספת: סדר הפוך'}
    >
      {label}
      <span className="text-[11px] font-normal">{hint}{arrow}</span>
    </th>
  );
}
