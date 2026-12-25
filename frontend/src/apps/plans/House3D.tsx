import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { t as tr } from '../../i18n/lv';
import { DEFAULT_LOCATION, sunPosition } from './sun';
import { EYE, floorAt, move, startPoint } from './walk';
import { ceilingMaterial, floorMaterial, paintColor, slopeUV, textured } from './textures';
import { PLAN_TO_WORLD_SCALE, planToWorld, bearingVector, bounds, centroid, houseBounds, openingSpans, roofHeightAt, roofPlanes, topAt, wallFrame, wallPoint, wallTopLine, insidePolygon } from './geometry';
import type { Buildup, House, Pt, Wall } from './schema';
import type { Selection } from './selection';

/**
 * 3D model (loaded lazily — three.js is only downloaded when the 3D view is opened).
 * Units in the scene are metres: plan x → x, plan y → z, height → y.
 * Procedural textures (textures.ts) for facade, roof, ground and floors; image-based light from RoomEnvironment.
 */

const M = 1 / 1000;
const MAT = {
  flatRoof: new THREE.MeshStandardMaterial({ color: 0x8e9296, roughness: 0.45, metalness: 0.5 }),
  wallExt: new THREE.MeshStandardMaterial({ color: 0xefe9dc, roughness: 0.9 }),
  wallInt: new THREE.MeshStandardMaterial({ color: 0xf4f4f2, roughness: 0.95 }),
  floor: new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.8 }),
  floorOut: new THREE.MeshStandardMaterial({ color: 0x8a6b4a, roughness: 0.9 }),
  roof: new THREE.MeshStandardMaterial({ color: 0x6b3f2a, roughness: 0.85, side: THREE.DoubleSide }),
  frame: new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 }),
  glass: new THREE.MeshStandardMaterial({ color: 0x9fc6e0, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.35 }),
  door: new THREE.MeshStandardMaterial({ color: 0x5a4636, roughness: 0.7 }),
  garage: new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.6 }),
  ground: new THREE.MeshStandardMaterial({ color: 0x5f8a4a, roughness: 1 }),
  paving: new THREE.MeshStandardMaterial({ color: 0xa3a3a0, roughness: 0.95 }),
  deck: new THREE.MeshStandardMaterial({ color: 0x7d6a58, roughness: 0.9 }),
  fence: new THREE.MeshStandardMaterial({ color: 0x3b2c24, roughness: 0.7 }),
  chimney: new THREE.MeshStandardMaterial({ color: 0x4a4a4a, roughness: 0.9 }),
  plant: new THREE.MeshStandardMaterial({ color: 0x3f7a3a, roughness: 1 }),
  trunk: new THREE.MeshStandardMaterial({ color: 0x5a4032, roughness: 1 }),
  fixture: new THREE.MeshStandardMaterial({ color: 0xb9c2ff, roughness: 0.6 }),
  stair: new THREE.MeshStandardMaterial({ color: 0x3a2a22, roughness: 0.7 }),
  frosted: new THREE.MeshStandardMaterial({ color: 0xdfe8ee, roughness: 0.6, transparent: true, opacity: 0.85 }),
  plinth: new THREE.MeshStandardMaterial({ color: 0x5b5d60, roughness: 0.95 }),
  wood: new THREE.MeshStandardMaterial({ color: 0x8a6a4a, roughness: 0.8 }),
  steel: new THREE.MeshStandardMaterial({ color: 0x2b2d30, roughness: 0.4, metalness: 0.6 }),
  stone: new THREE.MeshStandardMaterial({ color: 0x8a8a88, roughness: 0.95 }),
  firebox: new THREE.MeshStandardMaterial({ color: 0x1a1210, emissive: 0xff6a1a, emissiveIntensity: 0.35, roughness: 0.2 }),
};
const FIXTURE_MAT: Record<string, THREE.Material> = { fireplace: MAT.stone, chimney: MAT.stone, firebox: MAT.firebox, post: MAT.wood, step: MAT.wood, column: MAT.frame };
const HILITE = new THREE.Color(0x39d0ff);
const colorMats = new Map<string, THREE.MeshStandardMaterial>();
function colorMat(hex: string, kind: string) {
  const key = hex + kind;
  let m = colorMats.get(key);
  if (!m) {
    const shiny = ['tv', 'monitor', 'pc', 'fridge', 'hood', 'kitchen'].includes(kind);
    const glass = kind === 'cabinet' && hex.toLowerCase() === '#c9d6dc';
    m = new THREE.MeshStandardMaterial({ color: hex, roughness: shiny ? 0.25 : glass ? 0.3 : 0.75, metalness: kind === 'hood' || hex === '#9aa0a6' ? 0.6 : 0 });
    colorMats.set(key, m);
  }
  return m;
}

/** One material per wall face (caps: first half = local −z face = the wall's −n side, second half = +n side). */
function splitFaces(mesh: THREE.Mesh, minus: THREE.Material, plus: THREE.Material, edges: THREE.Material) {
  const geo = mesh.geometry as THREE.BufferGeometry;
  const [caps, sides] = geo.groups;
  if (!caps || !sides) return;
  const half = caps.count / 2;
  geo.clearGroups();
  geo.addGroup(caps.start, half, 0);
  geo.addGroup(caps.start + half, half, 1);
  geo.addGroup(sides.start, sides.count, 2);
  mesh.material = [minus, plus, edges];
}

/** A cached copy of a material with its colour replaced (design variants: facade, roof, trim, paint). */
const tints = new Map<string, THREE.Material>();
function tint(base: THREE.Material, hex: string | undefined): THREE.Material {
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return base;
  const key = base.uuid + hex;
  let m = tints.get(key);
  if (!m) {
    const c = (base as THREE.MeshStandardMaterial).clone();
    // textured materials: the texture carries the pattern, the colour multiplies it (lighten the texture's own tone)
    c.color.set(hex);
    if (c.map) c.color.multiplyScalar(1.25);
    tints.set(key, (m = c));
  }
  return m;
}

/** Insulation thickness of a build-up (mm of wool / EPS / XPS / PIR layers). */
export function insulationMm(b: Buildup | undefined): number {
  if (!b) return 0;
  return b.layers.filter((l) => /vate|eps|xps|pir|putupolist|ekovate|ecowool/i.test(l.material)).reduce((s, l) => s + (l.thickness ?? 0), 0);
}
/** Heat view colour: red = little insulation, green = good (≥ 250 mm). */
export function heatColor(mm: number): string {
  return mm < 50 ? '#d0402f' : mm < 120 ? '#e8833a' : mm < 180 ? '#e9c23d' : mm < 250 ? '#9cc75a' : '#3fa34d';
}
const heatMats = new Map<string, THREE.Material>();
function heatMat(hex: string) {
  let m = heatMats.get(hex);
  if (!m) heatMats.set(hex, (m = new THREE.MeshStandardMaterial({ color: hex, roughness: 0.9, side: THREE.DoubleSide })));
  return m;
}

const v3 = (p: Pt, z: number) => new THREE.Vector3(p[0] * M, z * M, p[1] * M);

/** A flat polygon slab between z0 and z1 (mm). */
function slab(poly: Pt[], z0: number, z1: number, mat: THREE.Material) {
  const shape = new THREE.Shape(poly.map(([x, y]) => new THREE.Vector2(x * M, -y * M)));
  const geo = new THREE.ExtrudeGeometry(shape, { depth: Math.max(z1 - z0, 1) * M, bevelEnabled: false });
  geo.rotateX(-Math.PI / 2); // shape XY → XZ, extrusion along +Y; y' = −(−y) → plan y on +z
  geo.translate(0, z0 * M, 0);
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = m.receiveShadow = true;
  return m;
}

/** A box along a wall: u0..u1 along, v0..v1 across the centreline, z0..z1 absolute (mm). */
function wallBox(w: { a: Pt; b: Pt }, u0: number, u1: number, v0: number, v1: number, z0: number, z1: number, mat: THREE.Material) {
  const f = wallFrame(w);
  const geo = new THREE.BoxGeometry((u1 - u0) * M, (z1 - z0) * M, (v1 - v0) * M);
  const m = new THREE.Mesh(geo, mat);
  const uc = (u0 + u1) / 2;
  const vc = (v0 + v1) / 2;
  m.position.set((w.a[0] + f.dir[0] * uc + f.normal[0] * vc) * M, ((z0 + z1) / 2) * M, (w.a[1] + f.dir[1] * uc + f.normal[1] * vc) * M);
  m.rotation.y = -Math.atan2(f.dir[1], f.dir[0]);
  m.castShadow = m.receiveShadow = true;
  return m;
}

/** A whole wall as one shape: bottom at base, top along `line`, openings cut as holes; extruded across the thickness. */
/** The part of a wall's top line above z = cut, from the first to the last crossing (the gable). */
function lineAbove(line: [number, number][], cut: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < line.length; i++) {
    const [u, z] = line[i]!;
    const prev = line[i - 1];
    if (prev && (prev[1] - cut) * (z - cut) < 0) out.push([prev[0] + ((cut - prev[1]) / (z - prev[1])) * (u - prev[0]), cut]);
    if (z >= cut) out.push([u, z]);
  }
  while (out.length > 1 && out[0]![1] <= cut && out[1]![1] <= cut) out.shift();
  while (out.length > 1 && out[out.length - 1]![1] <= cut && out[out.length - 2]![1] <= cut) out.pop();
  return out;
}

function wallShape(w: Wall, base: number, line: [number, number][], holes: { u0: number; u1: number; z0: number; z1: number; tri?: 'u0' | 'u1' }[], mat: THREE.Material) {
  const f = wallFrame(w);
  const first = line[0]![0];
  const last = line[line.length - 1]![0];
  const shape = new THREE.Shape([
    new THREE.Vector2(first * M, base * M),
    new THREE.Vector2(last * M, base * M),
    ...[...line].reverse().map(([u, z]) => new THREE.Vector2(u * M, Math.max(z, base + 10) * M)),
  ]);
  // holes must stay strictly inside the outline (doors start 2 mm above the base)
  let prevU1 = -Infinity;
  for (const h of [...holes].sort((a, b) => a.u0 - b.u0)) {
    const u0 = Math.max(h.u0, first + 2, prevU1 + 2);
    const u1 = Math.min(h.u1, last - 2);
    const z0 = Math.max(h.z0, base + 2);
    if (u1 <= u0 + 10 || h.z1 <= z0 + 10) continue;
    const pts = h.tri === 'u1' ? [[u0, z0], [u1, h.z1], [u1, z0]] : h.tri === 'u0' ? [[u0, z0], [u0, h.z1], [u1, z0]] : [[u0, z0], [u0, h.z1], [u1, h.z1], [u1, z0]];
    shape.holes.push(new THREE.Path(pts.map(([u, z]) => new THREE.Vector2(u! * M, z! * M))));
    prevU1 = u1;
  }
  const geo = new THREE.ExtrudeGeometry(shape, { depth: w.thickness * M, bevelEnabled: false });
  geo.translate(0, 0, (-w.thickness / 2) * M);
  const m = new THREE.Mesh(geo, mat);
  m.position.set(w.a[0] * M, 0, w.a[1] * M);
  m.rotation.y = -Math.atan2(f.dir[1], f.dir[0]);
  m.castShadow = m.receiveShadow = true;
  return m;
}

/** A glazed wall: frame posts about every 900 mm, sill, transom at 2100 above base, head, glass between (openings left free). */
function glassWall(w: Wall, z0: number, z1: number, spans: { u0: number; u1: number }[]) {
  const g = new THREE.Group();
  const { length } = wallFrame(w);
  const t = w.thickness / 2;
  const ft = 60;
  const posts = [0, length];
  const n = Math.max(1, Math.round(length / 900));
  for (let i = 1; i < n; i++) posts.push((length * i) / n);
  for (const s of spans) posts.push(s.u0, s.u1);
  posts.sort((a, b) => a - b);
  for (const u of posts) g.add(wallBox(w, u - ft / 2, u + ft / 2, -t, t, z0, z1, MAT.frame));
  const tr = Math.min(z0 + 2100, z1 - ft);
  const solid = w.glazedFrom ? z0 + w.glazedFrom : z0;
  for (const z of [z0, tr, z1 - ft, ...(w.glazedFrom ? [solid - ft] : [])]) g.add(wallBox(w, 0, length, -t, t, z, z + ft, MAT.frame));
  if (w.glazedFrom) {
    for (let i = 1; i < posts.length; i++) {
      const a = posts[i - 1]!;
      const b = posts[i]!;
      if (spans.some((s) => a >= s.u0 - 1 && b <= s.u1 + 1)) continue;
      g.add(wallBox(w, a, b, -t / 2, t / 2, z0, solid - ft, MAT.frame));
    }
  }
  for (let i = 1; i < posts.length; i++) {
    const a = posts[i - 1]!;
    const b = posts[i]!;
    if (b - a < ft * 2 || spans.some((s) => a >= s.u0 - 1 && b <= s.u1 + 1)) continue;
    g.add(wallBox(w, a + ft / 2, b - ft / 2, -12, 12, (spans.length || !w.glazedFrom ? z0 : solid) + ft, z1 - ft, MAT.glass));
  }
  return g;
}

/** A right triangle in a wall's plane (right angle at the bottom on side `tri`), inset by `inset` mm, v0..v1 across. */
function wallTriangle(w: Wall, u0: number, u1: number, z0: number, z1: number, tri: 'u0' | 'u1', v0: number, v1: number, mat: THREE.Material, inset: number) {
  const f = wallFrame(w);
  const a = tri === 'u1' ? [[u0 + inset * 2, z0 + inset], [u1 - inset, z1 - inset * 2], [u1 - inset, z0 + inset]] : [[u0 + inset, z0 + inset], [u0 + inset, z1 - inset * 2], [u1 - inset * 2, z0 + inset]];
  const shape = new THREE.Shape(a.map(([u, z]) => new THREE.Vector2(u! * M, z! * M)));
  const geo = new THREE.ExtrudeGeometry(shape, { depth: (v1 - v0) * M, bevelEnabled: false });
  geo.translate(0, 0, v0 * M);
  const m = new THREE.Mesh(geo, mat);
  m.position.set(w.a[0] * M, 0, w.a[1] * M);
  m.rotation.y = -Math.atan2(f.dir[1], f.dir[0]);
  return m;
}

/** Roof build-up thickness used for sloped ceilings and the roof underside (mm). */
const ROOF_T = 300;
const ROOF_WINDOW_FRAME = new THREE.MeshStandardMaterial({ color: 0xc9a26b, roughness: 0.6 });
const ROOF_WINDOW_SKY = new THREE.MeshStandardMaterial({ color: 0xd6e6f2, emissive: 0xa9c8e2, emissiveIntensity: 0.7, roughness: 0.1 });
const ROOF_UNDERSIDE = new THREE.MeshStandardMaterial({ color: 0xf3f2ee, roughness: 0.95, side: THREE.DoubleSide });

/** Keep the part of a polygon where a linear function a·x + b·y + c ≥ 0. */
function clipLinear(poly: Pt[], a: number, b: number, c: number): Pt[] {
  const f = (p: Pt) => a * p[0] + b * p[1] + c;
  const out: Pt[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    const fp = f(p);
    const fq = f(q);
    if (fp >= 0) out.push(p);
    if ((fp > 0 && fq < 0) || (fp < 0 && fq > 0)) {
      const k = fp / (fp - fq);
      out.push([p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k]);
    }
  }
  return out;
}

/** The part of a room outline where a ceiling at zc stays under every roof above it (its underside). */
function underRoofs(poly: Pt[], zc: number, roofs: House['roofs']): Pt[] {
  let out = poly;
  for (const r of roofs) {
    if (!poly.some((p) => insidePolygon(p, r.footprint)) && !insidePolygon(centroid(poly), r.footprint)) continue;
    if (r.kind === 'flat') {
      if (r.eaveZ - 200 < zc) return [];
      continue;
    }
    for (const pl of roofPlanes(r)) {
      const [p0, p1, p2] = pl.pts;
      if (!p0 || !p1 || !p2) continue;
      // plane z = a·x + b·y + c through three of its points
      const x1 = p1[0] - p0[0], y1 = p1[1] - p0[1], z1 = pl.z[1]! - pl.z[0]!;
      const x2 = p2[0] - p0[0], y2 = p2[1] - p0[1], z2 = pl.z[2]! - pl.z[0]!;
      const det = x1 * y2 - x2 * y1;
      if (Math.abs(det) < 1e-6) continue;
      const a = (z1 * y2 - z2 * y1) / det;
      const b = (x1 * z2 - x2 * z1) / det;
      const c = pl.z[0]! - a * p0[0] - b * p0[1];
      out = clipLinear(out, a, b, c - ROOF_T - zc);
      if (out.length < 3) return [];
    }
  }
  return out;
}

/** A ceiling: one face looking down (invisible from above, so the roof-off view still shows the rooms). */
function ceilingMesh(poly: Pt[], z: number, mat: THREE.Material) {
  const tris = THREE.ShapeUtils.triangulateShape(poly.map(([x, y]) => new THREE.Vector2(x, y)), []);
  const pos: number[] = [];
  const uv: number[] = [];
  for (const [i = 0, j = 0, k = 0] of tris) {
    let [a, b, c] = [poly[i]!, poly[j]!, poly[k]!];
    // plan-counter-clockwise triangles face down in the local (x, z, y) frame
    if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) < 0) [b, c] = [c, b];
    for (const p of [a, b, c]) {
      pos.push(p[0] * M, z * M, p[1] * M);
      uv.push(p[0] * M, p[1] * M);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.computeVertexNormals();
  const m = new THREE.Mesh(geo, mat);
  m.receiveShadow = true;
  return m;
}

const tag = (o: THREE.Object3D, sel: Selection) => {
  o.traverse((c) => (c.userData.sel = sel));
  return o;
};

export interface Build {
  group: THREE.Group;
  levels: Map<string, THREE.Group>;
  roofs: THREE.Group;
}

/** Build the whole model from the house data. */
export function buildHouse(house: House, opts: { heat?: boolean } = {}): Build {
  const group = new THREE.Group();
  const st = house.style ?? {};
  const heat = (id: string | undefined) => heatMat(heatColor(insulationMm(id ? house.buildups[id] : undefined)));
  const facade = tint(textured().siding, st.facade);
  const trim = tint(MAT.frame, st.trim);
  const plinthMat = tint(MAT.plinth, st.plinth);
  const levels = new Map<string, THREE.Group>();
  const sorted = [...house.levels].sort((a, b) => a.z - b.z);

  for (const l of sorted) {
    const g = new THREE.Group();
    const nextUp = sorted.find((h) => h.z > l.z);
    g.name = l.id;
    for (const r of l.rooms) {
      const z = r.z ?? l.z;
      const fm = opts.heat && !r.outdoor ? heat(r.floor) : tint(floorMaterial(r.finishes?.floor) ?? (r.outdoor ? textured().deck : MAT.floor), r.floorColor);
      g.add(tag(slab(r.polygon, z - 60, z, fm), { kind: 'room', id: r.id }));
      if (!r.outdoor) {
        // ceiling: under the next floor up (its build-up ~300 mm), else at the room's own height;
        // cut away where the roof underside comes lower (sloped ceilings follow the roof, see roofs below)
        const zc = r.ceiling ? z + r.ceiling : nextUp ? nextUp.z - 300 : z + l.height;
        const poly = underRoofs(r.polygon, zc, house.roofs);
        if (poly.length >= 3) g.add(tag(ceilingMesh(poly, zc, ceilingMaterial(r.finishes?.ceiling)), { kind: 'room', id: r.id }));
      }
    }
    // Walls under a higher floor keep their own height; all others meet the roof above them.
    const higher = sorted.filter((h) => h.z > l.z).map((h) => bounds(h.walls.flatMap((w) => [w.a, w.b])));
    const isCovered = (p: Pt) => higher.some((b) => p[0] > b.minX - 150 && p[0] < b.maxX + 150 && p[1] > b.minY - 150 && p[1] < b.maxY + 150);
    for (const w of l.walls) {
      const base = w.baseZ ?? l.z;
      const mat = opts.heat && w.exterior ? heat(w.buildup) : w.exterior ? MAT.wallExt : MAT.wallInt;
      const wg = new THREE.Group();
      const { length } = wallFrame(w);
      const line = wallTopLine(w, base + (w.height ?? l.height), house.roofs, isCovered(wallPoint(w, length / 2)), base, 200, ROOF_T);
      // triangle windows: the right angle sits on the side where the wall top is higher
      const triSide = (s: { spec: { shape?: string }; u0: number; u1: number }): 'u0' | 'u1' | undefined =>
        s.spec.shape === 'triangle' ? (topAt(line, s.u0) > topAt(line, s.u1) ? 'u0' : 'u1') : undefined;
      const spans = openingSpans(w, l.openings, house.specs).map((s) => {
        // an opening never reaches above the wall's (roof-trimmed) top
        const lim = Math.min(topAt(line, s.u0), topAt(line, s.u1)) - base - 40;
        return { ...s, z1: Math.min(s.z1, lim) };
      }).filter((s) => s.z1 > s.z0 + 100);
      const cut = base + (w.height ?? l.height);
      const holes = spans.map((s) => ({ u0: s.u0, u1: s.u1, z0: base + s.z0, z1: base + s.z1, tri: triSide(s) }));
      if (w.glazed) wg.add(glassWall(w, base, cut, spans));
      else if (!line.some(([, z]) => z > cut + 20)) wg.add(wallShape(w, base, line, holes, mat));
      else {
        // below the level's own wall height, and the gable part above it (hidden together with the roof)
        wg.add(wallShape(w, base, line.map(([u, z]) => [u, Math.min(z, cut)] as [number, number]), holes.filter((o) => o.z1 <= cut + 1), mat));
        const up = wallShape(w, cut, lineAbove(line, cut), holes.filter((o) => o.z1 > cut + 1).map((o) => ({ ...o, z0: Math.max(o.z0, cut + 3) })), mat);
        up.userData.gable = true;
        wg.add(up);
      }
      const ground = house.site?.ground;
      // plinth from the ground up to the wall base (also under glazed walls, e.g. the porch, so nothing floats)
      if (l === sorted[0] && w.exterior && ground !== undefined && ground < base && base <= l.z + 50) {
        const pt = Math.max(w.thickness, 200) / 2 + 10;
        wg.add(wallBox(w, -w.thickness / 2, length + w.thickness / 2, -pt, pt, ground - 50, base, plinthMat));
      }
      // inner ground-floor walls reach down to the lowest floor next to them (garage, boiler room are lower)
      if (l === sorted[0] && !w.exterior && !w.glazed) wg.add(wallBox(w, 0, length, -w.thickness / 2, w.thickness / 2, base - 400, base, MAT.wallInt));
      if (!w.glazed && !(opts.heat && w.exterior)) {
        // which (indoor) room is on each side of the wall? Vote over several points: a single probe
        // can land between two rooms, in an inner wall. No room on a side of an exterior wall = facade.
        const f = wallFrame(w);
        const nx = -f.dir[1];
        const ny = f.dir[0];
        // a double-height space (stairwell) has no room on this level: the rooms below count
        const below = sorted.filter((h) => h.z < l.z).flatMap((h) => h.rooms);
        const side = (sign: 1 | -1, rooms = l.rooms): { room: (typeof l.rooms)[number] | undefined; n: number } => {
          const votes = new Map<string, number>();
          for (const k of [0.15, 0.3, 0.5, 0.7, 0.85]) {
            const p = wallPoint(w, f.length * k);
            const d = (w.thickness / 2 + 300) * sign;
            const r = rooms.find((r) => !r.outdoor && insidePolygon([p[0] + nx * d, p[1] + ny * d], r.polygon));
            if (r) votes.set(r.id, (votes.get(r.id) ?? 0) + 1);
          }
          let best: string | null = null;
          for (const [id, n] of votes) if (n > (best ? votes.get(best)! : 0)) best = id;
          const room = best ? rooms.find((r) => r.id === best) : undefined;
          if (!room && rooms === l.rooms && below.length) return side(sign, below);
          return { room, n: best ? votes.get(best)! : 0 };
        };
        const plus = side(1);
        const minus = side(-1);
        const fac = w.color ? tint(textured().siding, w.color) : facade;
        // exterior: the side with more room hits is inside (a tie puts the facade on the + side, as before)
        const plusOutside = w.exterior && !(plus.n > minus.n);
        const minusOutside = w.exterior && !plusOutside;
        const paint = (s: ReturnType<typeof side>) => s.room?.wallColor ?? paintColor(s.room?.finishes?.walls) ?? undefined;
        const pc = paint(plus);
        const mc = paint(minus);
        if (w.exterior || pc || mc) {
          const pm = plusOutside ? fac : tint(MAT.wallInt, pc);
          const mm = minusOutside ? fac : tint(MAT.wallInt, mc);
          wg.traverse((o) => { if (o instanceof THREE.Mesh && o.geometry instanceof THREE.ExtrudeGeometry) splitFaces(o, mm, pm, w.exterior ? fac : MAT.wallInt); });
        }
      }
      g.add(tag(wg, { kind: 'wall', id: w.id }));
      for (const s of spans) {
        const og = new THREE.Group();
        const z0 = base + s.z0;
        const z1 = base + s.z1;
        const tri = triSide(s);
        if (tri) {
          // triangle window: white frame triangle with glass in front
          og.add(wallTriangle(w, s.u0, s.u1, z0, z1, tri, -w.thickness / 6, w.thickness / 6, MAT.frame, 0));
          og.add(wallTriangle(w, s.u0, s.u1, z0, z1, tri, -15, 15, MAT.glass, 70));
          if (z1 > base + (w.height ?? l.height) + 1) og.userData.gable = true;
          g.add(tag(og, { kind: 'opening', id: s.opening.id }));
          continue;
        }
        const ft = 60; // frame size
        const v = [-w.thickness / 6, w.thickness / 6] as const;
        og.add(wallBox(w, s.u0, s.u0 + ft, v[0], v[1], z0, z1, trim));
        og.add(wallBox(w, s.u1 - ft, s.u1, v[0], v[1], z0, z1, trim));
        og.add(wallBox(w, s.u0, s.u1, v[0], v[1], z1 - ft, z1, trim));
        if (s.z0 > 0) og.add(wallBox(w, s.u0, s.u1, v[0], v[1], z0, z0 + ft, trim));
        const fill = s.spec.glazing === 'obscured' ? MAT.frosted : s.spec.glazed ? MAT.glass : s.spec.kind === 'door' ? MAT.door : s.spec.kind === 'garage-door' ? MAT.garage : MAT.glass;
        og.add(wallBox(w, s.u0 + ft, s.u1 - ft, -15, 15, z0 + (s.z0 > 0 ? ft : 0), z1 - ft, fill));
        // mullions between sashes (spec.sashes = positions 0..1 across the width)
        let acc = 0;
        const sashes = s.spec.sashes ?? [];
        for (const sh of sashes.slice(0, -1)) {
          acc += sh.width;
          const u = s.u0 + acc * ((s.u1 - s.u0) / (s.spec.width || 1));
          og.add(wallBox(w, u - ft / 2, u + ft / 2, v[0], v[1], z0, z1, trim));
        }
        if (s.spec.transom && z1 - s.spec.transom > z0 + ft) og.add(wallBox(w, s.u0, s.u1, v[0], v[1], z1 - s.spec.transom - ft / 2, z1 - s.spec.transom + ft / 2, trim));
        if (base + s.z1 > cut + 1) og.userData.gable = true;
        g.add(tag(og, { kind: 'opening', id: s.opening.id }));
      }
    }
    for (const f of (l.fixtures ?? []).filter((f) => f.kind === 'railing')) {
      const rg = new THREE.Group();
      const z = f.z ?? l.z;
      const top = z + (f.height ?? 1070);
      for (let i = 1; i < f.polygon.length; i++) {
        const seg = { a: f.polygon[i - 1]!, b: f.polygon[i]! };
        const len = wallFrame(seg).length;
        rg.add(wallBox(seg, -25, len + 25, -55, 55, top - 50, top, MAT.frame));
        for (let k = 0; k < 4; k++) rg.add(wallBox(seg, 0, len, -15, 15, z + 200 + k * 200, z + 230 + k * 200, MAT.frame));
        for (let u = 0; u <= len; u += 1200) rg.add(wallBox(seg, u - 25, u + 25, -25, 25, z, top, MAT.frame));
      }
      g.add(tag(rg, { kind: 'fixture', id: f.id }));
    }
    for (const f of (l.fixtures ?? []).filter((f) => f.kind === 'balustrade')) {
      const z = f.z ?? l.z;
      g.add(tag(balustrade(f.polygon, () => z, f.height ?? 1000, colorMat(f.color ?? '#3b2a22', 'balustrade')), { kind: 'fixture', id: f.id }));
    }
    for (const f of (l.fixtures ?? []).filter((f) => f.kind !== 'railing' && f.kind !== 'balustrade')) {
      const m = tag(slab(f.polygon, f.z ?? l.z, (f.z ?? l.z) + (f.height ?? 900), (f.color ? colorMat(f.color, f.kind) : undefined) ?? FIXTURE_MAT[f.kind] ?? MAT.fixture), { kind: 'fixture', id: f.id });
      // furniture, appliances and electronics can be hidden (empty-house view)
      if (f.category && f.category !== 'built-in') m.userData.movable = true;
      g.add(m);
    }
    for (const s of l.stairs ?? []) {
      const sg = s.treads?.length ? treadMesh(s.treads, s.from, s.to, s.steps) : stairMesh(s.polygon, s.from, s.to, s.steps);
      if (s.treads?.length) {
        // the handrail follows the treads under it (the nearest one where the line runs along an edge)
        const tz = s.treads.map((_, i) => s.from + ((s.to - s.from) * (i + 1)) / s.steps);
        const cs = s.treads.map((tr) => centroid(tr));
        const treadZ = (p: Pt) => {
          const i = s.treads!.findIndex((tr) => insidePolygon(p, tr));
          if (i >= 0) return tz[i]!;
          let best = 0;
          for (let k = 1; k < cs.length; k++) if (Math.hypot(cs[k]![0] - p[0], cs[k]![1] - p[1]) < Math.hypot(cs[best]![0] - p[0], cs[best]![1] - p[1])) best = k;
          return tz[best]!;
        };
        for (const rail of s.rails ?? []) sg.add(balustrade(rail, treadZ, 900, colorMat('#3b2a22', 'balustrade')));
      }
      g.add(tag(sg, { kind: 'stair', id: s.id }));
    }
    levels.set(l.id, g);
    group.add(g);
  }

  const roofs = new THREE.Group();
  for (const r of house.roofs) {
    const rg = new THREE.Group();
    // flat roofs (bay cap): a solid metal-clad slab with a visible fascia
    if (r.kind === 'flat') {
      const m = slab(r.footprint, r.eaveZ - 180, r.eaveZ, opts.heat ? heat(r.buildup) : tint(MAT.flatRoof, r.color));
      m.castShadow = m.receiveShadow = true;
      rg.add(m);
    }
    for (const plane of r.kind === 'flat' ? [] : roofPlanes(r)) {
      const tris = THREE.ShapeUtils.triangulateShape(plane.pts.map(([x, y]) => new THREE.Vector2(x, y)), []);
      const pos: number[] = [];
      for (const tri of tris) for (const i of tri) pos.push(plane.pts[i]![0] * M, plane.z[i]! * M, plane.pts[i]![1] * M);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.computeVertexNormals();
      const uv: number[] = [];
      const puv = slopeUV(plane.pts, plane.z, M);
      for (const tri of tris) for (const i of tri) uv.push(...puv[i]!);
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      const m = new THREE.Mesh(geo, opts.heat ? heat(r.buildup) : tint(textured().roof, r.color ?? st.roof));
      m.castShadow = m.receiveShadow = true;
      rg.add(m);
      // underside: white plaster (sloped ceilings inside, soffits outside), one roof build-up lower
      const under = new THREE.Mesh(geo.clone(), ROOF_UNDERSIDE);
      under.position.y = -ROOF_T * M;
      under.receiveShadow = true;
      rg.add(under);
    }
    for (const c of r.chimneys ?? []) {
      const [x, y] = c.at;
      const [sx, sy] = c.size;
      const base = roofHeightAt(r, c.at) - 300;
      rg.add(slab([[x - sx / 2, y - sy / 2], [x + sx / 2, y - sy / 2], [x + sx / 2, y + sy / 2], [x - sx / 2, y + sy / 2]], base, c.topZ, MAT.chimney));
    }
    for (const o of r.openings ?? []) {
      const spec = house.specs[o.spec];
      if (!spec) continue;
      const z = roofHeightAt(r, o.at);
      // surface normal from the height gradient
      const d = 10;
      const gx = (roofHeightAt(r, [o.at[0] + d, o.at[1]]) - roofHeightAt(r, [o.at[0] - d, o.at[1]])) / (2 * d);
      const gy = (roofHeightAt(r, [o.at[0], o.at[1] + d]) - roofHeightAt(r, [o.at[0], o.at[1] - d])) / (2 * d);
      const n = new THREE.Vector3(-gx, 1, -gy).normalize();
      const win = new THREE.Mesh(new THREE.BoxGeometry(spec.width * M, spec.height * M, 0.06), MAT.glass.clone());
      (win.material as THREE.MeshStandardMaterial).opacity = 0.8;
      (win.material as THREE.MeshStandardMaterial).color.set(0x34495e);
      const p = v3(o.at, z).add(n.clone().multiplyScalar(0.03));
      win.position.copy(p);
      // local z → surface normal, local y → up the slope
      const up = new THREE.Vector3(gx, 0, gy).lengthSq() > 1e-9 ? new THREE.Vector3(gx, gx * gx + gy * gy, gy).normalize() : new THREE.Vector3(0, 0, -1);
      const x = new THREE.Vector3().crossVectors(up, n).normalize();
      win.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, up.clone().projectOnPlane(n).normalize(), n));
      rg.add(win);
      // seen from inside: a pine frame with daylight in it, on the plaster underside (the light well)
      const inner = new THREE.Group();
      const frame = new THREE.Mesh(new THREE.BoxGeometry((spec.width + 120) * M, (spec.height + 120) * M, 0.02), ROOF_WINDOW_FRAME);
      const sky = new THREE.Mesh(new THREE.BoxGeometry((spec.width - 60) * M, (spec.height - 60) * M, 0.022), ROOF_WINDOW_SKY);
      inner.add(frame, sky);
      inner.quaternion.copy(win.quaternion);
      inner.position.copy(v3(o.at, z)).add(n.clone().multiplyScalar(-(ROOF_T * M) / n.y - 0.012));
      rg.add(inner);
    }
    roofs.add(tag(rg, { kind: 'roof', id: r.id }));
  }
  group.add(roofs);

  const s = house.site;
  if (s) {
    const b = houseBounds(house);
    const ground = s.boundary ?? [[b.minX - 10000, b.minY - 10000], [b.maxX + 10000, b.minY - 10000], [b.maxX + 10000, b.maxY + 10000], [b.minX - 10000, b.maxY + 10000]];
    const gm = slab(ground as Pt[], s.ground - 200, s.ground, textured().grass);
    gm.castShadow = false;
    group.add(gm);
    for (const p of s.paving ?? []) group.add(tag(slab(p.polygon, s.ground, s.ground + 20, textured().pavers), { kind: 'paving', id: p.id }));
    for (const d of s.decks ?? []) {
      const dg = new THREE.Group();
      dg.add(slab(d.polygon, d.z - 50, d.z, textured().deck));
      for (const rail of d.railing ?? []) for (let i = 1; i < rail.length; i++) {
        const seg = { a: rail[i - 1]!, b: rail[i]! };
        const len = wallFrame(seg).length;
        for (let k = 0; k < 5; k++) dg.add(wallBox(seg, 0, len, -15, 15, d.z + 120 + k * 190, d.z + 240 + k * 190, MAT.deck));
        const n = Math.max(1, Math.round(len / 1500));
        for (let k = 0; k <= n; k++) dg.add(wallBox(seg, (len * k) / n - 45, (len * k) / n + 45, -45, 45, d.z, d.z + 1100, MAT.deck));
      }
      group.add(tag(dg, { kind: 'deck', id: d.id }));
    }
    for (const f of s.fences ?? []) {
      const fg = new THREE.Group();
      for (let i = 1; i < f.path.length; i++) {
        const w = { a: f.path[i - 1]!, b: f.path[i]! };
        fg.add(wallBox(w, 0, wallFrame(w).length, -20, 20, s.ground, s.ground + f.height, MAT.fence));
      }
      group.add(tag(fg, { kind: 'fence', id: f.id }));
    }
    for (const pl of s.plants ?? [])
      for (const at of pl.at) {
        if (pl.kind === 'tree') {
          const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.15, (pl.height * 0.4) * M), MAT.trunk);
          trunk.position.copy(v3(at, s.ground + pl.height * 0.2));
          const crown = new THREE.Mesh(new THREE.SphereGeometry((pl.height * 0.3) * M, 16, 12), MAT.plant);
          crown.position.copy(v3(at, s.ground + pl.height * 0.65));
          trunk.castShadow = crown.castShadow = true;
          group.add(trunk, crown);
        } else {
          const bush = new THREE.Mesh(new THREE.ConeGeometry((pl.height * 0.25) * M, pl.height * M, 10), MAT.plant);
          bush.position.copy(v3(at, s.ground + pl.height / 2));
          bush.castShadow = true;
          group.add(bush);
        }
      }
  }
  return { group, levels, roofs };
}

/** A beam (box) between two points in plan mm + height, w × h thick. */
function beam(a: Pt, za: number, b: Pt, zb: number, w: number, h: number, mat: THREE.Material) {
  const A = v3(a, za);
  const B = v3(b, zb);
  const len = A.distanceTo(B);
  const m = new THREE.Mesh(new THREE.BoxGeometry(len, h * M, w * M), mat);
  m.position.copy(A).add(B).multiplyScalar(0.5);
  if (len > 1e-6) m.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), B.clone().sub(A).normalize());
  m.castShadow = true;
  return m;
}

/**
 * Wooden balustrade along a polyline: square balusters every ~120 mm, a handrail on top, newel posts at
 * the corners. baseZ(p) gives the walking surface under p (constant on a gallery, the treads on a stair).
 */
function balustrade(line: Pt[], baseZ: (p: Pt) => number, height: number, mat: THREE.Material) {
  const g = new THREE.Group();
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!;
    const b = line[i]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.round(len / 120));
    let prev: { p: Pt; z: number } | null = null;
    for (let k = 0; k <= n; k++) {
      const p: Pt = [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
      const z = baseZ(p);
      const post = k === 0 || k === n;
      g.add(slab(rectAround(p, post ? 45 : 20), z, z + height + (post ? 60 : 0), mat));
      if (prev) g.add(beam(prev.p, prev.z + height, p, z + height, 60, 50, mat));
      prev = { p, z };
    }
  }
  return g;
}
const rectAround = ([x, y]: Pt, r: number): Pt[] => [[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r]];

/** Explicit tread outlines (winders, landings), 45 mm thick. */
function treadMesh(treads: Pt[][], from: number, to: number, steps: number) {
  const g = new THREE.Group();
  treads.forEach((t, i) => {
    const z = from + ((to - from) * (i + 1)) / steps;
    g.add(slab(t, z - 45, z, MAT.stair));
  });
  return g;
}

function stairMesh(poly: Pt[], from: number, to: number, steps: number) {
  const g = new THREE.Group();
  if (poly.length !== 4 || steps < 1) return g;
  const [a, b, c, d] = poly as [Pt, Pt, Pt, Pt];
  const long = Math.hypot(b[0] - a[0], b[1] - a[1]) > Math.hypot(d[0] - a[0], d[1] - a[1]);
  const [p0, p1, q0, q1] = long ? [a, b, d, c] : [a, d, b, c];
  const lerp = (p: Pt, q: Pt, k: number): Pt => [p[0] + (q[0] - p[0]) * k, p[1] + (q[1] - p[1]) * k];
  for (let i = 0; i < steps; i++) {
    const k0 = i / steps;
    const k1 = (i + 1) / steps;
    const z = from + ((to - from) * (i + 1)) / steps;
    g.add(slab([lerp(p0, p1, k0), lerp(p0, p1, k1), lerp(q0, q1, k1), lerp(q0, q1, k0)], z - 40, z, MAT.stair));
  }
  return g;
}

/** Camera kept across rebuilds (variant switch, heat view) and tab changes. */
let savedView: { pos: THREE.Vector3; target: THREE.Vector3 } | null = null;

type Walker = { p: Pt; z: number; yaw: number; pitch: number };
const MOVE_KEYS: Record<string, string> = { KeyW: 'f', ArrowUp: 'f', KeyS: 'b', ArrowDown: 'b', KeyA: 'l', KeyD: 'r', ArrowLeft: 'tl', ArrowRight: 'tr', KeyQ: 'tl', KeyE: 'tr' };

/** The 3D view. */
export default function House3D({
  house,
  roofOff,
  showLevel,
  sel,
  onSelect,
  furniture = true,
  heat = false,
  sunAt,
  walk = false,
}: {
  house: House;
  roofOff: boolean;
  /** show levels up to and including this id; null = all */
  showLevel: string | null;
  sel: Selection | null;
  onSelect: (s: Selection | null) => void;
  /** show furniture, appliances and electronics */
  furniture?: boolean;
  /** colour the envelope by insulation thickness */
  heat?: boolean;
  /** sun for this moment (default: today 13:00) */
  sunAt?: Date;
  /** walk through at eye height */
  walk?: boolean;
}) {
  const p = tr.plans;
  const host = useRef<HTMLDivElement>(null);
  const state = useRef<{
    build: Build;
    render: () => void;
    setSun: (d: Date) => void;
    setWalk: (on: boolean) => void;
    exportGlb: () => Promise<Blob>;
  } | null>(null);
  const keys = useRef(new Set<string>());
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    el.appendChild(renderer.domElement);
    renderer.domElement.style.touchAction = 'none';

    const scene = new THREE.Scene();
    const sky = new THREE.Color(0xbcd4e6);
    scene.background = sky;
    scene.fog = new THREE.Fog(0xbcd4e6, 80, 220);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);

    const build = buildHouse(house, { heat });
    // meshes are built with plan y → local +z; the root mirror makes it world −z (not mirrored)
    build.group.scale.set(...PLAN_TO_WORLD_SCALE);
    scene.add(build.group);

    const b = houseBounds(house);
    const levelsOnly = house.levels.length ? (() => {
      const pts: Pt[] = house.levels.flatMap((l) => l.walls.flatMap((w) => [w.a, w.b]));
      const xs = pts.map((q) => q[0]);
      const ys = pts.map((q) => q[1]);
      return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
    })() : b;
    const [cx, , cz] = planToWorld([(levelsOnly.minX + levelsOnly.maxX) / 2, (levelsOnly.minY + levelsOnly.maxY) / 2], 0);
    const center = new THREE.Vector3(cx, 2.5, cz);
    const span = Math.max(levelsOnly.maxX - levelsOnly.minX, levelsOnly.maxY - levelsOnly.minY) * M;

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.45;
    pmrem.dispose();
    const hemi = new THREE.HemisphereLight(0xdfefff, 0x4a5a3a, 0.55);
    scene.add(hemi);
    // walking indoors: soft warm room light (lamps + daylight bounced around the rooms)
    const room = new THREE.AmbientLight(0xfff4e6, 0);
    scene.add(room);
    const sun = new THREE.DirectionalLight(0xfff3e0, 2.6);
    const dist = span * 2 + 20;
    sun.target.position.copy(center);
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096, 4096);
    sun.shadow.normalBias = 0.02;
    const sc = sun.shadow.camera;
    sc.left = sc.bottom = -span * 1.2;
    sc.right = sc.top = span * 1.2;
    sc.near = 1;
    sc.far = dist * 2.5;
    sun.shadow.bias = -0.0005;
    scene.add(sun, sun.target);

    /** Real sun: azimuth/elevation for the house location and moment; dusk light below the horizon. */
    const loc = house.meta.location ?? DEFAULT_LOCATION;
    const setSun = (d: Date) => {
      const { azimuth, elevation } = sunPosition(d, loc.lat, loc.lon);
      const [sx, sy] = bearingVector(house.meta.northDeg, azimuth);
      const el = (Math.max(elevation, 2) * Math.PI) / 180;
      // plan vector (sx, sy) → world (sx, ·, −sy)
      sun.position.set(center.x + sx * Math.cos(el) * dist, Math.sin(el) * dist, center.z - sy * Math.cos(el) * dist);
      const day = THREE.MathUtils.clamp(elevation / 25, 0, 1); // 0 at the horizon, 1 from 25° up
      const up = elevation > 0;
      sun.intensity = up ? 0.6 + 2.2 * day : 0;
      sun.color.setHSL(0.09, 0.9 - 0.6 * day, 0.6 + 0.3 * day); // warm and low → white and high
      const dusk = THREE.MathUtils.clamp((elevation + 8) / 10, 0, 1); // civil twilight fades the sky
      hemi.intensity = 0.12 + 0.43 * dusk;
      scene.environmentIntensity = 0.1 + 0.35 * dusk;
      sky.setRGB(0.07 + 0.67 * dusk, 0.09 + 0.74 * dusk, 0.16 + 0.74 * dusk, THREE.SRGBColorSpace);
      (scene.fog as THREE.Fog).color.copy(sky);
      render();
    };

    camera.position.set(center.x + span * 1.1, span * 0.9, center.z + span * 1.4);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(center);
    if (savedView) {
      camera.position.copy(savedView.pos);
      controls.target.copy(savedView.target);
    }
    // ?cam=x,y,z,tx,ty,tz (plan mm, z = height): a fixed view, e.g. for checking one spot or a screenshot
    const cam = new URLSearchParams(window.location.search).get('cam')?.split(',').map(Number);
    if (cam?.length === 6 && cam.every(Number.isFinite)) {
      camera.position.set(...planToWorld([cam[0]!, cam[1]!], cam[2]!));
      controls.target.set(...planToWorld([cam[3]!, cam[4]!], cam[5]!));
    }
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.minDistance = 2;
    controls.maxDistance = span * 6 + 30;
    controls.update();

    // ---- walk-through: eye-height camera, keys / on-screen pad to move, drag to look
    let walker: Walker | null = null;
    let last = 0;
    const placeWalker = () => {
      if (!walker) return;
      const eye = planToWorld(walker.p, walker.z + EYE);
      camera.position.set(...eye);
      const cp = Math.cos(walker.pitch);
      // heading: 0 = plan +y; plan dir (sin, cos) → world (sin, ·, −cos)
      camera.lookAt(eye[0] + Math.sin(walker.yaw) * cp, eye[1] + Math.sin(walker.pitch), eye[2] - Math.cos(walker.yaw) * cp);
    };
    const step = (now: number) => {
      if (!walker) return false;
      const dt = Math.min(0.1, last ? (now - last) / 1000 : 0);
      last = now;
      const k = keys.current;
      if (k.size === 0) return false;
      const turn = (k.has('tl') ? -1 : 0) + (k.has('tr') ? 1 : 0);
      walker.yaw += turn * 1.6 * dt;
      const fwd = (k.has('f') ? 1 : 0) - (k.has('b') ? 1 : 0);
      const strafe = (k.has('r') ? 1 : 0) - (k.has('l') ? 1 : 0);
      if (fwd || strafe) {
        const v = (k.has('run') ? 3200 : 1400) * dt;
        const sy = Math.sin(walker.yaw);
        const cy = Math.cos(walker.yaw);
        const q: Pt = [walker.p[0] + (sy * fwd + cy * strafe) * v, walker.p[1] + (cy * fwd - sy * strafe) * v];
        const r = move(house, walker.p, walker.z, q);
        walker.p = r.p;
        walker.z = r.z;
      }
      placeWalker();
      return true;
    };
    const setWalk = (on: boolean) => {
      if (on && !walker) {
        savedView = { pos: camera.position.clone(), target: controls.target.clone() };
        const s = startPoint(house);
        const w = new URLSearchParams(window.location.search).get('walk')?.split(',').map(Number);
        const ok = !!w && (w.length === 3 || w.length === 4) && w.every(Number.isFinite);
        const at: Pt = ok ? [w[0]!, w[1]!] : s.p;
        // stand on the highest floor reachable from the ground there (a room floor, not the roof)
        const z = (ok ? floorAt(house, at, 1e6) : floorAt(house, at, 1000)) ?? house.site?.ground ?? 0;
        walker = { p: at, z, yaw: ok ? (w[2]! * Math.PI) / 180 : s.heading, pitch: ok && w.length === 4 ? (w[3]! * Math.PI) / 180 : -0.05 };
        controls.enabled = false;
        room.intensity = 0.9;
        camera.fov = 70;
        camera.near = 0.05;
        camera.updateProjectionMatrix();
        placeWalker();
      } else if (!on && walker) {
        walker = null;
        room.intensity = 0;
        controls.enabled = true;
        camera.fov = 45;
        camera.near = 0.1;
        camera.updateProjectionMatrix();
        if (savedView) {
          camera.position.copy(savedView.pos);
          controls.target.copy(savedView.target);
        }
        controls.update();
      }
      render();
    };

    let frame = 0;
    const render = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame((now) => {
        const moving = step(now);
        if (!walker && controls.update()) render();
        else if (moving) render();
        else last = 0;
        renderer.render(scene, camera);
      });
    };
    controls.addEventListener('change', render);

    const exportGlb = () =>
      new Promise<Blob>((resolve, reject) => {
        // export the whole model (all levels, roof, site) in plan-true orientation, Y up, metres
        new GLTFExporter().parse(
          build.group,
          (out) => resolve(new Blob([out as ArrayBuffer], { type: 'model/gltf-binary' })),
          (e) => reject(e),
          { binary: true, onlyVisible: false },
        );
      });
    state.current = { build, render, setSun, setWalk, exportGlb };

    const resize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      renderer.setSize(w, h);
      camera.aspect = w / Math.max(h, 1);
      camera.updateProjectionMatrix();
      render();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    // Tap to select (ignore drags); in walk mode a drag looks around
    let down: { x: number; y: number } | null = null;
    let lastPt: { x: number; y: number } | null = null;
    const ray = new THREE.Raycaster();
    const onDown = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY };
      lastPt = down;
    };
    const onMoveP = (e: PointerEvent) => {
      if (!walker || !lastPt) return;
      walker.yaw += (e.clientX - lastPt.x) * 0.005;
      walker.pitch = THREE.MathUtils.clamp(walker.pitch - (e.clientY - lastPt.y) * 0.005, -1.2, 1.2);
      lastPt = { x: e.clientX, y: e.clientY };
      placeWalker();
      render();
    };
    const onUp = (e: PointerEvent) => {
      lastPt = null;
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) return;
      const r = renderer.domElement.getBoundingClientRect();
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
      const hit = ray.intersectObject(build.group, true).find((h) => h.object.visible && visibleUp(h.object) && h.object.userData.sel);
      onSelectRef.current(hit ? (hit.object.userData.sel as Selection) : null);
    };
    renderer.domElement.addEventListener('pointerdown', onDown);
    renderer.domElement.addEventListener('pointermove', onMoveP);
    renderer.domElement.addEventListener('pointerup', onUp);
    const onKey = (e: KeyboardEvent) => {
      if (!walker || (e.target as HTMLElement)?.closest?.('input,textarea,select')) return;
      const k = e.shiftKey ? 'run' : null;
      const m = MOVE_KEYS[e.code];
      if (e.type === 'keydown') {
        if (m) keys.current.add(m);
        if (k) keys.current.add(k);
      } else {
        if (m) keys.current.delete(m);
        if (!e.shiftKey) keys.current.delete('run');
      }
      if (m) {
        e.preventDefault();
        render();
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);

    return () => {
      if (!walker) savedView = { pos: camera.position.clone(), target: controls.target.clone() };
      cancelAnimationFrame(frame);
      ro.disconnect();
      controls.dispose();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
      renderer.domElement.removeEventListener('pointerdown', onDown);
      renderer.domElement.removeEventListener('pointermove', onMoveP);
      renderer.domElement.removeEventListener('pointerup', onUp);
      build.group.traverse((o) => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
      renderer.dispose();
      el.removeChild(renderer.domElement);
      state.current = null;
    };
  }, [house, heat]);

  // Sun position
  const sunKey = sunAt?.getTime();
  useEffect(() => {
    const d = sunKey === undefined ? (() => { const n = new Date(); n.setHours(13, 0, 0, 0); return n; })() : new Date(sunKey);
    state.current?.setSun(d);
  }, [sunKey, house, heat]);

  // Walk mode on/off (also after a rebuild)
  useEffect(() => {
    keys.current.clear();
    state.current?.setWalk(walk);
  }, [walk, house, heat]);

  // Visibility: roof off, levels up to the chosen one, furniture
  useEffect(() => {
    const s = state.current;
    if (!s) return;
    const order = [...house.levels].sort((a, b) => a.z - b.z).map((l) => l.id);
    // walking: every level and the roof (you are inside the house)
    const maxIdx = showLevel && !walk ? order.indexOf(showLevel) : order.length - 1;
    for (const [id, g] of s.build.levels) g.visible = order.indexOf(id) <= maxIdx;
    const roofOn = walk || (!roofOff && (showLevel === null || maxIdx === order.length - 1));
    s.build.roofs.visible = roofOn;
    s.build.group.traverse((o) => {
      if (o.userData.gable) o.visible = roofOn;
      if (o.userData.movable) o.visible = furniture;
    });
    s.render();
  }, [roofOff, showLevel, house, heat, furniture, walk]);

  // Highlight the selection
  useEffect(() => {
    const s = state.current;
    if (!s) return;
    const touched: THREE.Mesh[] = [];
    s.build.group.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const hit = sel && o.userData.sel?.kind === sel.kind && o.userData.sel?.id === sel.id;
      if (hit) {
        if (!o.userData.baseMat) o.userData.baseMat = o.material;
        const glow = (b: THREE.Material) => {
          const m = (b as THREE.MeshStandardMaterial).clone();
          m.emissive = HILITE;
          m.emissiveIntensity = 0.35;
          return m;
        };
        const base = o.userData.baseMat as THREE.Material | THREE.Material[];
        o.material = Array.isArray(base) ? base.map(glow) : glow(base);
        touched.push(o);
      }
    });
    s.render();
    return () => {
      for (const o of touched) {
        for (const m of [o.material].flat()) m.dispose();
        o.material = o.userData.baseMat as THREE.Material | THREE.Material[];
      }
      state.current?.render();
    };
  }, [sel, house, heat]);

  const hold = (k: string) => ({
    onPointerDown: (e: React.PointerEvent) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      keys.current.add(k);
      state.current?.render();
    },
    onPointerUp: () => keys.current.delete(k),
    onPointerCancel: () => keys.current.delete(k),
  });
  const pad = 'tap grid size-12 place-items-center rounded-full border border-line bg-surface/85 text-lg text-text active:bg-accent-soft select-none';

  const download = async () => {
    if (!state.current) return;
    setExporting(true);
    try {
      const blob = await state.current.exportGlb();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'maja.glb';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="relative h-full w-full">
      <div ref={host} className="h-full w-full" />
      {walk && (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 flex items-end justify-between px-3">
          <div className="pointer-events-auto grid grid-cols-3 gap-1" aria-label={p.walkPad}>
            <span />
            <button type="button" aria-label={p.walkFwd} className={pad} {...hold('f')}>▲</button>
            <span />
            <button type="button" aria-label={p.walkLeft} className={pad} {...hold('tl')}>⟲</button>
            <button type="button" aria-label={p.walkBack} className={pad} {...hold('b')}>▼</button>
            <button type="button" aria-label={p.walkRight} className={pad} {...hold('tr')}>⟳</button>
          </div>
          <p className="hidden max-w-48 rounded-xl bg-surface/85 px-3 py-2 text-right text-xs text-muted sm:block">{p.walkHint}</p>
        </div>
      )}
      {!walk && (
        <button type="button" onClick={() => void download()} disabled={exporting}
          className="tap absolute right-2 bottom-2 hidden h-11 rounded-full border border-line bg-surface/85 px-4 text-sm text-text disabled:opacity-50 sm:block">
          {exporting ? p.exporting : p.exportGlb}
        </button>
      )}
    </div>
  );
}

function visibleUp(o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}
