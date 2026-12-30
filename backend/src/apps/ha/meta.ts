import type { HaApi } from '../../ha/client.js';

export interface EntityMeta {
  area: string;
  device: string;
  aliases?: string[];
}

const NO_META: EntityMeta = { area: '', device: '' };

export type AliasSource = (ids: string[]) => Promise<Map<string, string[]>>;

export function parseAliases(result: unknown): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!result || typeof result !== 'object') return out;
  for (const [id, entry] of Object.entries(result as Record<string, unknown>)) {
    const list = (entry as { aliases?: unknown } | null)?.aliases;
    if (!Array.isArray(list)) continue;
    const names = list.filter((a): a is string => typeof a === 'string' && a.trim() !== '').map((a) => a.trim().slice(0, 100));
    if (names.length > 0) out.set(id, names.slice(0, 10));
  }
  return out;
}

export const registryAliases =
  (ws: { command<T>(msg: Record<string, unknown>): Promise<T> }): AliasSource =>
  async (ids) =>
    parseAliases(await ws.command({ type: 'config/entity_registry/get_entries', entity_ids: ids.filter((id) => SAFE_ENTITY_ID.test(id)) }));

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
  } catch {}
  return out;
}

export function shortName(name: string, device: string): string {
  const d = device.trim();
  if (!d || name.length <= d.length + 1) return name;
  if (name.toLocaleLowerCase('lv').startsWith(`${d.toLocaleLowerCase('lv')} `)) return name.slice(d.length + 1).trim() || name;
  return name;
}

export function ambiguousShortNames(entries: { id: string; name: string; device: string }[]): Set<string> {
  const byName = new Map<string, { id: string; shortened: boolean }[]>();
  for (const e of entries) {
    const short = shortName(e.name, e.device);
    const key = short.trim().toLocaleLowerCase('lv');
    byName.set(key, [...(byName.get(key) ?? []), { id: e.id, shortened: short !== e.name }]);
  }
  const out = new Set<string>();
  for (const list of byName.values()) {
    if (list.length < 2) continue;
    for (const e of list) if (e.shortened) out.add(e.id);
  }
  return out;
}

export interface MetaSource {
  load(ids: string[]): Promise<void>;
  get(id: string): EntityMeta;
}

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
    private readonly aliases?: AliasSource,
  ) {}

  private aliasMap = new Map<string, string[]>();
  private aliasWarned = false;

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
    const m = this.cache.get(id) ?? NO_META;
    const aliases = this.aliasMap.get(id);
    return aliases ? { ...m, aliases } : m;
  }

  private async refresh(ids: string[]): Promise<void> {
    await Promise.all([this.refreshMeta(ids), this.refreshAliases(ids)]);
    this.fetchedAt = this.now();
  }

  private async refreshAliases(ids: string[]): Promise<void> {
    if (!this.aliases) return;
    try {
      this.aliasMap = await this.aliases(ids);
      this.aliasWarned = false;
    } catch (err) {
      if (!this.aliasWarned) {
        this.aliasWarned = true;
        this.log.warn({ reason: (err as Error).message }, 'could not read HA entity aliases (voice commands use names only)');
      }
    }
  }

  private async refreshMeta(ids: string[]): Promise<void> {
    try {
      const next = parseMeta(await this.ha.renderTemplate(metaTemplate(ids)));
      for (const id of ids) if (!next.has(id)) next.set(id, NO_META);
      this.cache = next;
      this.warned = false;
    } catch (err) {
      for (const id of ids) if (!this.cache.has(id)) this.cache.set(id, NO_META);
      if (!this.warned) {
        this.warned = true;
        this.log.warn({ reason: (err as Error).message }, 'could not resolve HA areas/devices (showing plain names)');
      }
    }
  }
}

export const NO_META_SOURCE: MetaSource = { load: async () => {}, get: () => NO_META };
