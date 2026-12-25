import { t } from '../../i18n/lv';
import { areaM2, m2, roofPitch, wallFrame } from './geometry';
import type { Buildup, House, Sash } from './schema';

/** What the user tapped, in 2D or 3D. */
export type SelKind = 'room' | 'wall' | 'opening' | 'fixture' | 'stair' | 'roof' | 'deck' | 'paving' | 'fence';
export interface Selection { kind: SelKind; id: string }

/** Everything the info sheet shows for a selection. */
export interface Details {
  title: string;
  subtitle?: string;
  rows: [string, string][];
  buildups: Buildup[];
  notes: string[];
  /** Sash layout of a window / door (drawn as a small diagram) */
  sashes?: { width: number; height: number; transom?: number; sashes: Sash[] };
  /** Drawing id for "Skatīt rasējumā" */
  drawing?: string;
}

const mmTxt = (v: number) => `${Math.round(v)} mm`;
const level = (z: number) => (z >= 0 ? '+' : '−') + (Math.abs(z) / 1000).toFixed(3);

export function describe(house: House, sel: Selection): Details | null {
  const p = t.plans;
  const bu = (id?: string) => (id && house.buildups[id] ? [house.buildups[id]!] : []);
  const drawingOf = (b: Buildup[]) => b.find((x) => x.drawing)?.drawing;

  for (const l of house.levels) {
    if (sel.kind === 'room') {
      const r = l.rooms.find((x) => x.id === sel.id);
      if (!r) continue;
      const b = bu(r.floor);
      const rows: [string, string][] = [
        [p.area, `${m2(r.area)} m²`],
        [p.measured, `${m2(areaM2(r.polygon))} m²`],
        [p.floorLevel, level(r.z ?? l.z)],
      ];
      if (r.ceiling) rows.push([p.ceiling, mmTxt(r.ceiling)]);
      if (r.finishes?.floor) rows.push([p.finishFloor, r.finishes.floor]);
      if (r.finishes?.walls) rows.push([p.finishWalls, r.finishes.walls]);
      if (r.finishes?.ceiling) rows.push([p.finishCeiling, r.finishes.ceiling]);
      return { title: r.name, subtitle: `${l.name} · ${p.roomNo(r.no)}`, rows, buildups: b, notes: r.notes ?? [], drawing: r.drawing ?? drawingOf(b) };
    }
    if (sel.kind === 'wall') {
      const w = l.walls.find((x) => x.id === sel.id);
      if (!w) continue;
      const b = bu(w.buildup);
      return {
        title: b[0]?.name ?? (w.exterior ? p.exteriorWall : p.interiorWall),
        subtitle: `${l.name} · ${w.exterior ? p.exteriorWall : p.interiorWall}`,
        rows: [
          [p.length, mmTxt(wallFrame(w).length)],
          [p.thickness, mmTxt(w.thickness)],
          [p.height, mmTxt(w.height ?? l.height)],
          [p.openings, String(l.openings.filter((o) => o.wall === w.id).length)],
        ],
        buildups: b,
        notes: b[0]?.asBuilt ? [b[0].asBuilt] : [],
        drawing: drawingOf(b),
      };
    }
    if (sel.kind === 'opening') {
      const o = l.openings.find((x) => x.id === sel.id);
      if (!o) continue;
      const s = house.specs[o.spec];
      const rows: [string, string][] = [[p.mark, o.spec]];
      if (s) {
        rows.push([p.size, `${s.width} × ${s.height} mm`]);
        if (s.kind !== 'door' && s.kind !== 'garage-door') rows.push([p.sill, mmTxt(o.sill)]);
        if (s.hinge) rows.push([p.hinge, s.hinge === 'left' ? p.left : p.right]);
        if (s.sashes?.length) rows.push([p.sashCount, String(s.sashes.length)]);
        s.sashes?.forEach((sh, i) => rows.push([`${p.sash} ${i + 1}`, `${sh.width} mm · ${p.opens[sh.opens]}${sh.hinge ? ' · ' + (sh.hinge === 'left' ? p.left : p.right) : ''}`]));
        if (s.transom) rows.push([p.transom, mmTxt(s.transom)]);
        if (s.glazing) rows.push([p.glazing, s.glazing === 'obscured' ? p.obscured : p.clear]);
        if (s.frame) rows.push([p.frame, s.frame]);
        if (s.count) rows.push([p.count, String(s.count)]);
      }
      const sashes = s?.sashes?.length ? { width: s.width, height: s.height, transom: s.transom, sashes: s.sashes } : undefined;
      return { title: s?.name ?? o.spec, subtitle: `${l.name} · ${p.kinds[s?.kind ?? 'window']}`, rows, buildups: [], notes: s?.note ? [s.note] : [], sashes };
    }
    if (sel.kind === 'fixture') {
      const f = l.fixtures?.find((x) => x.id === sel.id);
      if (!f) continue;
      return { title: f.name, subtitle: l.name, rows: [[p.area, `${m2(areaM2(f.polygon))} m²`]], buildups: [], notes: f.note ? [f.note] : [] };
    }
    if (sel.kind === 'stair') {
      const s = l.stairs?.find((x) => x.id === sel.id);
      if (!s) continue;
      return {
        title: p.stair,
        subtitle: l.name,
        rows: [[p.steps, String(s.steps)], [p.rise, `${level(s.from)} → ${level(s.to)}`], [p.stepRise, mmTxt((s.to - s.from) / Math.max(s.steps, 1))]],
        buildups: [],
        notes: s.note ? [s.note] : [],
      };
    }
  }
  if (sel.kind === 'roof') {
    const r = house.roofs.find((x) => x.id === sel.id);
    if (!r) return null;
    const b = bu(r.buildup);
    const rows: [string, string][] = [[p.covering, r.covering], [p.eave, level(r.eaveZ)]];
    if (r.ridgeZ !== undefined) rows.push([p.ridge, level(r.ridgeZ)]);
    rows.push([p.pitch, `${roofPitch(r).toFixed(0)}°`]);
    if (r.openings?.length) rows.push([p.roofWindows, String(r.openings.length)]);
    return { title: r.name, subtitle: p.roof, rows, buildups: b, notes: b[0]?.asBuilt ? [b[0].asBuilt] : [], drawing: drawingOf(b) };
  }
  const s = house.site;
  if (sel.kind === 'deck') {
    const d = s?.decks?.find((x) => x.id === sel.id);
    if (!d) return null;
    return { title: d.name, subtitle: p.site, rows: [[p.area, `${m2(areaM2(d.polygon))} m²`], [p.material, d.material], [p.floorLevel, level(d.z)]], buildups: [], notes: [] };
  }
  if (sel.kind === 'paving') {
    const d = s?.paving?.find((x) => x.id === sel.id);
    if (!d) return null;
    return { title: d.name, subtitle: p.site, rows: [[p.area, `${m2(areaM2(d.polygon))} m²`], [p.material, d.material]], buildups: [], notes: [] };
  }
  if (sel.kind === 'fence') {
    const f = s?.fences?.find((x) => x.id === sel.id);
    if (!f) return null;
    let len = 0;
    for (let i = 1; i < f.path.length; i++) len += wallFrame({ a: f.path[i - 1]!, b: f.path[i]! }).length;
    const rows: [string, string][] = [[p.length, `${(len / 1000).toFixed(1)} m`], [p.height, mmTxt(f.height)], [p.material, f.material]];
    for (const g of f.gates ?? []) rows.push([g.kind === 'sliding' ? p.slidingGate : p.gate, mmTxt(g.width)]);
    return { title: f.name, subtitle: p.site, rows, buildups: [], notes: [] };
  }
  return null;
}

/** Colour for a layer in the build-up stack, from its material / name. */
export function layerColor(material: string, name = ''): string {
  const s = `${material} ${name}`.toLowerCase();
  const pick: [RegExp, string][] = [
    [/insul|paroc|izol|vate|eps|polistir/, '#f2c14e'],
    [/membran|plēv|film|barrier|hidro|tvaik|vēj/, '#6fb6ff'],
    [/gyps|ģipš/, '#e8e8e8'],
    [/osb|plywood|skaid/, '#c9935a'],
    [/wood|timber|koks|dēļ|lāg|spār|karkas|latojum|lamin|parket/, '#a8743f'],
    [/concrete|betons|screed|klon|java|cement/, '#9aa3ad'],
    [/tile|flīz|dakst|šķemb|gravel|smilt/, '#c0705a'],
    [/metal|tēr|metāl/, '#7f8c99'],
  ];
  return pick.find(([re]) => re.test(s))?.[1] ?? '#8b9dff';
}
