import { useMemo, useState, type FormEvent } from 'react';
import { ApiError } from '../../api/client';
import { isFingerprintCancel } from '../../auth/fingerprint';
import { useHaEntities } from '../../api/queries';
import { Icon } from '../../components/Icon';
import { ErrorState, Skeleton } from '../../components/States';
import { t } from '../../i18n/lv';
import { ta } from '../../i18n/lv-admin';
import { useAdminMutations, useGuests, type Guest } from './api';
import { useTheme } from '../../theme/theme';
import { useNow } from '../../apps/ha/Tiles';
import { GuestCardHud } from './hud';
import { formatLv, fromLocalInput, guestGroups, pastGuests, PRESETS, presetUntil, shareText, toggleAll, toLocalInput, type DurationPreset, type GuestGroup, type PastGuest } from './guestForm';

const groupLabel = (g: GuestGroup) => (g === 'gates' ? t.ha.gates : t.ha.groups[g]);

const input = 'h-12 w-full rounded-xl border border-line bg-surface-2 px-4 text-base text-text focus:border-accent focus:outline-none';

export function GuestsTab({ onError }: { onError: (m: string) => void }) {
  const q = useGuests();
  const m = useAdminMutations();
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<Guest | null>(null);
  const hud = useTheme() === 'hud';

  const fail = (err: unknown) =>
    onError(
      err instanceof ApiError
        ? (ta.admin.errors[err.code] ?? ta.admin.failed)
        : isFingerprintCancel(err)
          ? t.ha.actionErrors.stepUpCancelled
          : ta.admin.failed,
    );

  if (created) return <ShareCard guest={created} onDone={() => setCreated(null)} />;
  if (creating)
    return (
      <GuestForm
        onCancel={() => setCreating(false)}
        onCreated={(g) => {
          setCreating(false);
          setCreated(g);
        }}
        onError={fail}
        past={pastGuests(q.data?.guests ?? [])}
      />
    );

  return (
    <div className="space-y-4">
      <button
        type="button"
        onClick={() => setCreating(true)}
        className="tap flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-accent font-semibold text-bg hud:rounded-full hud:border hud:border-accent/60 hud:bg-accent-soft hud:font-medium hud:text-text hud:shadow-[0_0_18px_rgb(57_208_255/0.2)]"
      >
        <Icon name="plus" className="size-5" />
        {ta.admin.guests.add}
      </button>
      {q.isPending && <Skeleton className="h-40" />}
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && q.data.guests.length === 0 && <p className="rounded-card border border-line bg-surface p-6 text-muted">{ta.admin.guests.none}</p>}
      {hud && q.data && q.data.guests.length > 0 && <GuestListHud guests={q.data.guests} onRevoke={(g) => {
            if (window.confirm(ta.admin.guests.confirmRevoke(g.name))) m.revokeGuest.mutateAsync(g.id).catch(fail);
          }} />}
      {!hud && q.data && q.data.guests.length > 0 && (
        <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface">
          {q.data.guests.map((g) => (
            <li key={g.id} className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">
                  {g.name} <span className={`ml-1 text-xs ${g.status === 'active' ? 'text-ok' : 'text-muted'}`}>{ta.admin.guests.status[g.status]}</span>
                </p>
                <p className="truncate text-sm text-muted">
                  {g.email} · {ta.admin.guests.until} {formatLv(g.validUntil)} · {g.entities.length} {ta.admin.guests.devices.toLowerCase()}
                </p>
              </div>
              {(g.status === 'active' || g.status === 'scheduled') && (
                <button
                  type="button"
                  onClick={() => {
                    if (window.confirm(ta.admin.guests.confirmRevoke(g.name))) m.revokeGuest.mutateAsync(g.id).catch(fail);
                  }}
                  className="tap h-11 shrink-0 rounded-xl border border-line px-3 text-sm font-medium text-danger"
                >
                  {ta.admin.guests.revoke}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function GuestForm({
  onCancel,
  onCreated,
  onError,
  past,
}: {
  onCancel: () => void;
  onCreated: (g: Guest) => void;
  onError: (e: unknown) => void;
  past: PastGuest[];
}) {
  const ents = useHaEntities();
  const { addGuest } = useAdminMutations();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [preset, setPreset] = useState<DurationPreset>('tonight');
  const [custom, setCustom] = useState(() => toLocalInput(presetUntil('d1', new Date())));
  const [needsApproval, setNeedsApproval] = useState(true);

  const groups = useMemo(() => guestGroups(ents.data?.entities ?? []), [ents.data]);
  const until = preset === 'custom' ? fromLocalInput(custom) : presetUntil(preset, new Date());

  /** Earlier guest: fill name + email and tick the devices of their last grant that still exist. */
  const pick = (p: PastGuest) => {
    const existing = new Set((ents.data?.entities ?? []).map((e) => e.entityId));
    setEmail(p.email);
    setName(p.name);
    setSelected(new Set(p.entities.filter((id) => existing.has(id))));
  };
  const pickByEmail = (value: string) => {
    setEmail(value);
    const p = past.find((x) => x.email.toLowerCase() === value.trim().toLowerCase());
    if (p && !name.trim()) setName(p.name);
  };

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!until) return onError(new ApiError(400, 'invalid_window'));
    try {
      const { guest } = await addGuest.mutateAsync({
        email: email.trim(),
        name: name.trim(),
        entities: [...selected],
        validUntil: until.toISOString(),
        needsApprovalSecure: needsApproval,
      });
      onCreated(guest);
    } catch (err) {
      onError(err);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-5">
      <h2 className="text-lg font-semibold">{ta.admin.guests.add}</h2>
      {past.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-sm">{ta.admin.guests.previous}</p>
          <div className="flex flex-wrap gap-2">
            {past.map((p) => {
              const on = p.email.toLowerCase() === email.trim().toLowerCase();
              return (
                <button
                  key={p.email}
                  type="button"
                  aria-pressed={on}
                  onClick={() => pick(p)}
                  className={`tap flex min-h-11 max-w-full flex-col items-start justify-center rounded-xl border px-3 py-1 text-left ${on ? 'border-accent bg-accent-soft' : 'border-line bg-surface'}`}
                >
                  <span className="text-sm font-medium">{p.name}</span>
                  <span className="max-w-full truncate text-xs text-muted">{p.email}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      <label className="block space-y-1 text-sm">
        <span>{ta.admin.guests.name}</span>
        <input required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} className={input} />
      </label>
      <label className="block space-y-1 text-sm">
        <span>{ta.admin.guests.email}</span>
        <input
          type="email"
          required
          value={email}
          onChange={(e) => pickByEmail(e.target.value)}
          autoComplete="off"
          list="past-guest-emails"
          className={input}
        />
        <datalist id="past-guest-emails">
          {past.map((p) => (
            <option key={p.email} value={p.email}>
              {p.name}
            </option>
          ))}
        </datalist>
      </label>

      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm">{ta.admin.guests.devices}</legend>
        {ents.isPending && <Skeleton className="h-24" />}
        {groups.map(([group, list]) => {
          const ids = list.map((e) => e.entityId);
          const count = ids.filter((id) => selected.has(id)).length;
          return (
          <div key={group} className="space-y-1.5">
            <label className="tap flex min-h-11 items-center gap-2 text-xs font-semibold tracking-wider text-muted uppercase">
              <input
                type="checkbox"
                className="size-5 accent-[var(--color-accent)]"
                checked={count === ids.length}
                ref={(el) => {
                  if (el) el.indeterminate = count > 0 && count < ids.length;
                }}
                onChange={() => setSelected((prev) => toggleAll(prev, ids))}
                aria-label={`${ta.admin.guests.allInGroup}: ${groupLabel(group)}`}
              />
              <span className="flex-1">{groupLabel(group)}</span>
              <span className="font-normal normal-case tracking-normal">
                {count}/{ids.length}
              </span>
            </label>
            <div className="grid grid-cols-2 gap-2">
              {list.map((e) => (
                <label
                  key={e.entityId}
                  className={`tap flex min-h-12 items-center gap-2 rounded-xl border px-3 text-sm ${selected.has(e.entityId) ? 'border-accent bg-accent-soft' : 'border-line bg-surface'}`}
                >
                  <input type="checkbox" className="size-5 accent-[var(--color-accent)]" checked={selected.has(e.entityId)} onChange={() => toggle(e.entityId)} />
                  <span className="line-clamp-2">{e.name}</span>
                </label>
              ))}
            </div>
          </div>
          );
        })}
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm">{ta.admin.guests.duration}</legend>
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={preset === p}
              onClick={() => setPreset(p)}
              className={`tap h-11 rounded-xl border px-3 text-sm ${preset === p ? 'border-accent bg-accent-soft font-medium' : 'border-line'}`}
            >
              {ta.admin.guests.presets[p]}
            </button>
          ))}
        </div>
        {preset === 'custom' && (
          <input type="datetime-local" aria-label={ta.admin.guests.until} value={custom} onChange={(e) => setCustom(e.target.value)} className={input} />
        )}
        {until && (
          <p className="text-sm text-muted">
            {ta.admin.guests.until} {formatLv(until)}
          </p>
        )}
      </fieldset>

      <label className="flex items-start gap-3 rounded-card border border-line bg-surface p-4">
        <input type="checkbox" className="mt-0.5 size-5 accent-[var(--color-accent)]" checked={needsApproval} onChange={(e) => setNeedsApproval(e.target.checked)} />
        <span>
          <span className="block font-medium">{ta.admin.guests.needsApproval}</span>
          <span className="block text-sm text-muted">{ta.admin.guests.needsApprovalHint}</span>
        </span>
      </label>

      <div className="grid grid-cols-2 gap-2.5">
        <button type="button" onClick={onCancel} className="tap h-14 rounded-2xl border border-line bg-surface-2 font-medium">
          {ta.admin.cancel}
        </button>
        <button type="submit" disabled={addGuest.isPending || selected.size === 0} className="tap h-14 rounded-2xl bg-accent font-semibold text-bg disabled:opacity-60">
          {ta.admin.guests.create}
        </button>
      </div>
    </form>
  );
}

function ShareCard({ guest, onDone }: { guest: Guest; onDone: () => void }) {
  const text = shareText(guest.name, guest.email, guest.validUntil);
  const [copied, setCopied] = useState(false);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  return (
    <section className="space-y-4 rounded-card border border-ok/40 bg-ok/10 p-4">
      <h2 className="flex items-center gap-2 font-semibold">
        <Icon name="check" className="size-5 text-ok" />
        {ta.admin.guests.shareTitle}
      </h2>
      <p className="rounded-xl bg-surface p-3 text-sm">{text}</p>
      <div className="grid grid-cols-2 gap-2.5">
        {canShare ? (
          <button type="button" onClick={() => void navigator.share({ text }).catch(() => undefined)} className="tap flex h-12 items-center justify-center gap-2 rounded-xl bg-accent font-semibold text-bg">
            <Icon name="share" className="size-5" />
            {ta.admin.guests.share}
          </button>
        ) : (
          <span />
        )}
        <button
          type="button"
          onClick={() =>
            void navigator.clipboard
              ?.writeText(text)
              .then(() => setCopied(true))
              .catch(() => undefined)
          }
          className="tap flex h-12 items-center justify-center gap-2 rounded-xl border border-line bg-surface font-medium"
        >
          <Icon name={copied ? 'check' : 'copy'} className="size-5" />
          {copied ? ta.admin.guests.copied : ta.admin.guests.copy}
        </button>
      </div>
      <button type="button" onClick={onDone} className="tap h-12 w-full rounded-xl border border-line font-medium">
        {ta.admin.guests.done}
      </button>
    </section>
  );
}

/** HUD: live / planned guests as cards with a time-left ring, ended ones as one line. */
function GuestListHud({ guests, onRevoke }: { guests: Guest[]; onRevoke: (g: Guest) => void }) {
  const now = useNow().getTime();
  const live = guests.filter((g) => g.status === 'active' || g.status === 'scheduled');
  const ended = guests.filter((g) => g.status === 'expired' || g.status === 'revoked');
  return (
    <div className="flex flex-col gap-3">
      {live.map((g) => (
        <GuestCardHud key={g.id} guest={g} now={now} onRevoke={() => onRevoke(g)} />
      ))}
      {ended.length > 0 && (
        <>
          <p className="hud-label mt-2 text-[10px] text-muted">{ta.admin.guests.ended}</p>
          <p className="flex flex-wrap gap-x-5 gap-y-1 px-1 text-sm text-muted">
            {ended.map((g) => (
              <span key={g.id}>
                {g.name} · {formatLv(g.validUntil)}
              </span>
            ))}
          </p>
        </>
      )}
    </div>
  );
}
