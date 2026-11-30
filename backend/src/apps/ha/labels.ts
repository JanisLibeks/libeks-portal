import type { HaApi } from '../../ha/client.js';

/** Members of Home Assistant labels, by label name. */
export type LabelMembers = ReadonlyMap<string, ReadonlySet<string>>;

export interface LabelSource {
  /** Current members of every configured label (cached; never throws). */
  members(): Promise<LabelMembers>;
}

/** Only plain label names are templated; anything else could break out of the Jinja string. */
export const SAFE_LABEL = /^[\p{L}\p{N} _-]{1,64}$/u;

export function labelTemplate(label: string): string {
  if (!SAFE_LABEL.test(label)) throw new Error(`unsafe label name: ${label}`);
  return `{{ label_entities('${label}') | tojson }}`;
}

/** Parses the template output: a JSON array of entity IDs. Anything else → empty. */
export function parseEntityList(text: string): string[] {
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.includes('.')) : [];
  } catch {
    return [];
  }
}

/**
 * Resolves label members through HA's template API, at most once per `refreshMs`.
 * On error the last known members are kept and the problem is logged once per label.
 */
export class LabelResolver implements LabelSource {
  private cache = new Map<string, Set<string>>();
  private fetchedAt = -Infinity;
  private inflight: Promise<void> | null = null;
  private readonly warned = new Set<string>();

  constructor(
    private readonly ha: Pick<HaApi, 'renderTemplate'>,
    labels: string[],
    private readonly log: { warn(obj: object, msg: string): void } = { warn: () => {} },
    private readonly refreshMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {
    this.labels = [...new Set(labels.map((l) => l.trim()).filter(Boolean))];
  }

  private readonly labels: string[];

  async members(): Promise<LabelMembers> {
    if (this.labels.length > 0 && this.now() - this.fetchedAt >= this.refreshMs) {
      this.inflight ??= this.refresh().finally(() => {
        this.inflight = null;
      });
      await this.inflight;
    }
    return this.cache;
  }

  private async refresh(): Promise<void> {
    await Promise.all(
      this.labels.map(async (label) => {
        try {
          const text = await this.ha.renderTemplate(labelTemplate(label));
          this.cache.set(label, new Set(parseEntityList(text)));
          this.warned.delete(label);
        } catch (err) {
          if (!this.warned.has(label)) {
            this.warned.add(label);
            this.log.warn({ label, reason: (err as Error).message }, 'could not resolve HA label (keeping last known members)');
          }
        }
      }),
    );
    this.fetchedAt = this.now();
  }
}

export const NO_LABELS: LabelSource = { members: async () => new Map() };
