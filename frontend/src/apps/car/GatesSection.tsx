import { useState } from 'react';
import { ApiError } from '../../api/client';
import { useHaEntities } from '../../api/queries';
import { isFingerprintCancel } from '../../auth/fingerprint';
import { BottomSheet } from '../../components/BottomSheet';
import { t } from '../../i18n/lv';
import { useCarGateMutations, useCarGates, type GateDevice, type GateGrant, type GateRule } from './api';

/** Which gates each phone may open from the Android Auto screen. Approving needs the admin's fingerprint. */
export function GatesSection() {
  const g = t.car.gates;
  const gates = useCarGates();
  const { revoke } = useCarGateMutations();
  const [open, setOpen] = useState<GateDevice | null>(null);
  // An older backend does not have this yet: show nothing.
  if (!gates.data) return null;
  const devices = gates.data.devices.filter((d) => d.status !== 'none');

  return (
    <div className="space-y-2 border-t border-line pt-3">
      <h3 className="font-medium">{g.title}</h3>
      {devices.length === 0 && <p className="text-sm text-muted">{g.none}</p>}
      {devices.length > 0 && (
        <ul className="divide-y divide-line rounded-xl border border-line text-sm">
          {devices.map((d) => (
            <li key={d.id} className="flex items-center gap-1 px-3 py-2">
              <span className="min-w-0 flex-1">
                {d.name}
                <span className={`block text-xs ${d.status === 'pending' ? 'text-warn' : 'text-muted'}`}>
                  {g.status[d.status]}
                  {d.grants.length > 0 ? ` · ${d.grants.length}` : ''}
                </span>
              </span>
              <button type="button" className="tap h-11 rounded-xl px-3 text-sm text-accent active:bg-surface-2" onClick={() => setOpen(d)}>
                {d.status === 'pending' ? g.approve : g.change}
              </button>
              {d.status === 'approved' && (
                <button
                  type="button"
                  className="tap h-11 rounded-xl px-3 text-sm text-danger active:bg-surface-2"
                  onClick={() => {
                    if (window.confirm(g.revokeConfirm(d.name))) revoke.mutate(d.id);
                  }}
                >
                  {g.revoke}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {revoke.isError && <p className="text-sm text-danger">{g.failed}</p>}
      {open && <GatesSheet device={open} candidates={gates.data.candidates} onClose={() => setOpen(null)} />}
    </div>
  );
}

function GatesSheet({ device, candidates, onClose }: { device: GateDevice; candidates: string[]; onClose: () => void }) {
  const g = t.car.gates;
  const entities = useHaEntities();
  const { approve } = useCarGateMutations();
  const [picked, setPicked] = useState<Record<string, GateRule | undefined>>(() => Object.fromEntries(device.grants.map((x) => [x.entityId, x.rule])));
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const known = new Map((entities.data?.entities ?? []).map((e) => [e.entityId, e]));
  const isGate = (id: string) => known.get(id)?.requiresStepUp === true || picked[id] !== undefined;
  const shown = candidates.filter((id) => all || isGate(id));
  const grants: GateGrant[] = candidates.flatMap((id) => (picked[id] ? [{ entityId: id, rule: picked[id] }] : []));

  const save = async () => {
    setError(null);
    try {
      await approve.mutateAsync({ device, grants });
      onClose();
    } catch (err) {
      setError(isFingerprintCancel(err) ? g.cancelled : ((err instanceof ApiError && err.code && g.errors[err.code]) || g.failed));
    }
  };

  return (
    <BottomSheet open onClose={onClose} title={g.sheetTitle(device.name)} tone="warn">
      <div className="space-y-4">
        <div className="rounded-xl bg-surface-2 p-3">
          <p className="text-xs text-muted">{g.code}</p>
          <p className="font-mono text-lg">{device.fingerprint}</p>
          <p className="mt-1 text-xs text-muted">{g.codeHint}</p>
        </div>
        <p className="text-xs text-muted">{g.rulesHint}</p>
        <ul className="space-y-3">
          {shown.map((id) => (
            <li key={id}>
              <p className="mb-1 text-sm font-medium">{known.get(id)?.name ?? id}</p>
              <div className="grid grid-cols-3 gap-1.5" role="group" aria-label={known.get(id)?.name ?? id}>
                {([undefined, 'near-home', 'fingerprint'] as const).map((rule) => (
                  <button
                    key={rule ?? 'off'}
                    type="button"
                    aria-pressed={picked[id] === rule}
                    onClick={() => setPicked((p) => ({ ...p, [id]: rule }))}
                    className={`tap min-h-11 rounded-xl border px-1 text-xs ${picked[id] === rule ? 'border-accent bg-accent-soft text-accent' : 'border-line text-muted'}`}
                  >
                    {rule ? g.rules[rule] : g.off}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ul>
        {!all && shown.length < candidates.length && (
          <button type="button" className="tap h-11 text-sm text-muted underline" onClick={() => setAll(true)}>
            {g.showAll}
          </button>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <button
          type="button"
          disabled={grants.length === 0 || approve.isPending}
          onClick={() => void save()}
          className="tap h-12 w-full rounded-xl bg-accent text-sm font-medium text-bg disabled:opacity-50"
        >
          {approve.isPending ? g.saving : g.save}
        </button>
      </div>
    </BottomSheet>
  );
}
