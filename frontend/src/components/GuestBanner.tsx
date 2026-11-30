import { useMe } from '../api/queries';
import { ta } from '../i18n/lv-admin';
import { formatLv } from '../pages/admin/guestForm';
import { Icon } from './Icon';

/** "Viesis · piekļuve līdz 1. dec. 23:00" — shown to guests only. */
export function GuestBanner() {
  const me = useMe();
  if (!me.data?.isGuest || !me.data.validUntil) return null;
  return (
    <p role="status" className="flex items-center gap-2 rounded-card border border-accent/40 bg-accent-soft px-4 py-3 text-sm">
      <Icon name="clock" className="size-4 shrink-0 text-accent" />
      {ta.guest.banner(formatLv(me.data.validUntil))}
    </p>
  );
}
