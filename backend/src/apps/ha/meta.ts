import type { HaApi } from '../../ha/client.js';

/** Room and device of an entity, as configured in Home Assistant. */
export interface EntityMeta {
  /** HA area name ('' = none) */
  area: string;
  /** device name ('' = no device) */
  device: string;
}

const NO_META: EntityMeta = { area: '', device: '' };

/** Only plain entity IDs are put into the template (nothing that could break out of the Jinja string). */
export const SAFE_ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;

export function metaTemplate(ids: string[]): string {
  const safe = ids.filter((id) => SAFE_ENTITY_ID.test(id));
  return [
    `{%- set ns = namespace(out=[]) -%}`,
    `{%- for e in ${JSON.stringify(safe)} -%}`,
    `{%- set ns.out = ns.out + [[e, area_name(e) or '', device_attr(e, 'name_by_user') or device_attr(e, 'name') or '']] -%}`,
    `{%- endfor -%}`,
    `{{ ns.out | tojson }}`,
  ].join('');
}

/** Parses `[[id, area, device], …]`; anything malformed is skipped. */
export function parseMeta(text: string): Map<string, EntityMeta> {
  const out = new Map<string, EntityMeta>();
  try {
    const v: unknown = JSON.parse(text);
    if (!Array.isArray(v)) return out;
    for (const row of v) {
      if (Array.isArray(row) && typeof row[0] === 'string') {
        out.set(row[0], {
          area: typeof row[1] === 'string' ? row[1] : '',
          device: typeof row[2] === 'string' ? row[2] : '',
        });
      }
    }
  } catch {
    // keep empty
  }
  return out;
}

/**
 * HA builds names of device entities as "<device> <entity>" (e.g. "Output 1 Virtuve").
 * The portal shows only the entity part; the device's main entity (name = device name) stays as is.
 */
export function shortName(name: string, device: string): string {
  const d = device.trim();
  if (!d || name.length <= d.length + 1) return name;
  if (name.toLocaleLowerCase('lv').startsWith(`${d.toLocaleLowerCase('lv')} `)) return name.slice(d.length + 1).trim() || name;
  return name;
}

export interface MetaSource {
  /** Makes sure these entities are resolved (cached; never throws). */
  load(ids: string[]): Promise<void>;
  /** Last known meta (synchronous, for the live stream). */
  get(id: string): EntityMeta;
}

/** Resolves area/device through HA's template API, at most once per `refreshMs` (or when new IDs appear). */
export class MetaResolver implements MetaSource {
  private cache = new Map<string, EntityMeta>();
  private fetchedAt = -Infinity;
  private inflight: Promise<void> | null = null;
  private warned = false;

  constructor(
    private readonly ha: Pick<HaApi, 'renderTemplate'>,
    private readonly log: { warn(obj: object, msg: string): void } = { warn: () => {} },
    private readonly refreshMs = 5 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  async load(ids: string[]): Promise<void> {
    const stale = this.now() - this.fetchedAt >= this.refreshMs;
    const unknown = ids.some((id) => !this.cache.has(id));
    if (!stale && !unknown) return;
    this.inflight ??= this.refresh(ids).finally(() => {
      this.inflight = null;
    });
    await this.inflight;
  }

  get(id: string): EntityMeta {
    return this.cache.get(id) ?? NO_META;
  }

  private async refresh(ids: string[]): Promise<void> {
    try {
      const next = parseMeta(await this.ha.renderTemplate(metaTemplate(ids)));
      // IDs HA didn't answer for are remembered as "no meta" so we don't ask again every request
      for (const id of ids) if (!next.has(id)) next.set(id, NO_META);
      this.cache = next;
      this.warned = false;
    } catch (err) {
      // keep what we know; new IDs get plain names until the next refresh (no retry storm)
      for (const id of ids) if (!this.cache.has(id)) this.cache.set(id, NO_META);
      if (!this.warned) {
        this.warned = true;
        this.log.warn({ reason: (err as Error).message }, 'could not resolve HA areas/devices (showing plain names)');
      }
    }
    this.fetchedAt = this.now();
  }
}

export const NO_META_SOURCE: MetaSource = { load: async () => {}, get: () => NO_META };
