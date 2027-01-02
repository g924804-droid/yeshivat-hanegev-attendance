import { useState } from 'react';
import { api } from '../lib/api';
import { useAuth, type CurrentUser } from '../lib/permissions';
import { familyName, givenName } from '../lib/utils';

/**
 * ספר טלפונים (בקשת ההנהלה): כל מורה בסמינר מאיר שנכנסת למערכת ועוד לא מילאה את הפרטים —
 * חלון שלא נסגר עד שממלאים שם פרטי, שם משפחה, ת.ז., כתובת, עיר ופלאפון. ממלאים פעם אחת.
 */
export function needsContactDetails(user: CurrentUser | null): boolean {
  if (!user || user.role !== 'מורה' || user.department !== 'סמינר מאיר') return false;
  return [user.firstName, user.lastName, user.idNumber, user.address, user.city, user.phone].some((v) => !(v || '').trim());
}

export function ContactDetailsPrompt() {
  const { user, refresh } = useAuth();
  const [form, setForm] = useState(() => ({
    firstName: user?.firstName || givenName(user?.name, user?.lastName) || '',
    lastName: user?.lastName || familyName(user?.name, user?.lastName) || '',
    idNumber: user?.idNumber || '',
    address: user?.address || '',
    city: user?.city || '',
    phone: user?.phone || '',
  }));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  if (!needsContactDetails(user)) return null;

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const complete = Object.values(form).every((v) => v.trim());

  async function save() {
    setError('');
    setSaving(true);
    try {
      await api.put('/employees/updateMyProfile', form);
      await refresh();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6 space-y-3 text-right max-h-[95vh] overflow-y-auto">
        <h2 className="text-lg font-bold text-navy">נא למלא פרטים אישיים</h2>
        <p className="text-sm text-slate-600">ההנהלה מבקשת מכל המורות למלא את הפרטים לספר הטלפונים של הסמינר. ממלאים פעם אחת בלבד.</p>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">שם פרטי *</label>
            <input className="input" value={form.firstName} onChange={set('firstName')} />
          </div>
          <div>
            <label className="label">שם משפחה *</label>
            <input className="input" value={form.lastName} onChange={set('lastName')} />
          </div>
        </div>
        <div>
          <label className="label">מספר תעודת זהות *</label>
          <input
            className="input tracking-widest"
            inputMode="numeric"
            placeholder="9 ספרות"
            value={form.idNumber}
            onChange={(e) => setForm((f) => ({ ...f, idNumber: e.target.value.replace(/\D/g, '').slice(0, 9) }))}
          />
        </div>
        <div>
          <label className="label">כתובת מגורים (רחוב ומספר) *</label>
          <input className="input" value={form.address} onChange={set('address')} />
        </div>
        <div>
          <label className="label">עיר *</label>
          <input className="input" value={form.city} onChange={set('city')} />
        </div>
        <div>
          <label className="label">מספר פלאפון *</label>
          <input className="input" inputMode="tel" dir="ltr" placeholder="05X-XXXXXXX" value={form.phone} onChange={set('phone')} />
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <button className="btn-primary w-full" disabled={!complete || saving} onClick={save}>
          {saving ? 'שומר...' : 'שמירה'}
        </button>
      </div>
    </div>
  );
}
