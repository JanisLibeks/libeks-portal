import * as THREE from 'three';

/**
 * Procedural textures drawn on a canvas (no image downloads). Every texture covers
 * 1 × 1 m and repeats; mesh UVs are in metres, so one tile = one metre.
 */

const SIZE = 512;

function canvas(draw: (c: CanvasRenderingContext2D, s: number) => void) {
  const el = document.createElement('canvas');
  el.width = el.height = SIZE;
  const c = el.getContext('2d')!;
  draw(c, SIZE);
  return el;
}

/** Deterministic pseudo-random numbers, so the textures look the same every load. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function noise(c: CanvasRenderingContext2D, s: number, amount: number, seed: number, dot = 2) {
  const r = rng(seed);
  for (let i = 0; i < (s * s) / (dot * dot) / 3; i++) {
    const v = (r() - 0.5) * amount;
    c.fillStyle = v > 0 ? `rgba(255,255,255,${v})` : `rgba(0,0,0,${-v})`;
    c.fillRect(r() * s, r() * s, dot, dot);
  }
}

function tex(el: HTMLCanvasElement, color = true) {
  const t = new THREE.CanvasTexture(el);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const shade = (hex: string, k: number) => {
  const c = new THREE.Color(hex);
  c.multiplyScalar(k);
  return `#${c.getHexString()}`;
};

/** Horizontal facade boards (~143 mm), cream. */
function boards(base: string, rows: number, seed: number) {
  return canvas((c, s) => {
    const r = rng(seed);
    const h = s / rows;
    for (let i = 0; i < rows; i++) {
      c.fillStyle = shade(base, 0.96 + r() * 0.06);
      c.fillRect(0, i * h, s, h);
      const g = c.createLinearGradient(0, i * h, 0, (i + 1) * h);
      g.addColorStop(0, 'rgba(255,255,255,0.10)');
      g.addColorStop(0.85, 'rgba(0,0,0,0)');
      g.addColorStop(1, 'rgba(0,0,0,0.28)');
      c.fillStyle = g;
      c.fillRect(0, i * h, s, h);
    }
    noise(c, s, 0.06, seed + 1);
  });
}

/** Wavy concrete roof tiles: rows of ~330 mm, waves ~300 mm. */
function roofTiles(base: string) {
  return canvas((c, s) => {
    const r = rng(7);
    const rows = 3;
    const cols = 3;
    const h = s / rows;
    const w = s / cols;
    for (let i = 0; i < rows; i++)
      for (let j = 0; j < cols; j++) {
        c.fillStyle = shade(base, 0.9 + r() * 0.18);
        c.fillRect(j * w, i * h, w, h);
        // wave: light on one flank, dark on the other
        const g = c.createLinearGradient(j * w, 0, (j + 1) * w, 0);
        g.addColorStop(0, 'rgba(0,0,0,0.25)');
        g.addColorStop(0.35, 'rgba(255,255,255,0.12)');
        g.addColorStop(0.6, 'rgba(0,0,0,0.05)');
        g.addColorStop(1, 'rgba(0,0,0,0.25)');
        c.fillStyle = g;
        c.fillRect(j * w, i * h, w, h);
        // overlap shadow at the lower edge of each row
        const v = c.createLinearGradient(0, i * h, 0, (i + 1) * h);
        v.addColorStop(0, 'rgba(0,0,0,0)');
        v.addColorStop(0.8, 'rgba(0,0,0,0.05)');
        v.addColorStop(1, 'rgba(0,0,0,0.45)');
        c.fillStyle = v;
        c.fillRect(j * w, i * h, w, h);
      }
    noise(c, s, 0.12, 8, 2);
  });
}

function grass() {
  return canvas((c, s) => {
    c.fillStyle = '#577f3f';
    c.fillRect(0, 0, s, s);
    const r = rng(3);
    for (let i = 0; i < 9000; i++) {
      const g = 90 + r() * 70;
      c.strokeStyle = `rgba(${40 + r() * 40},${g},${30 + r() * 30},0.6)`;
      const x = r() * s;
      const y = r() * s;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x + (r() - 0.5) * 6, y - 4 - r() * 6);
      c.stroke();
    }
  });
}

/** Square tiles with grout lines; `n` tiles per metre. */
function tiles(base: string, n: number, seed: number, grout = 'rgba(0,0,0,0.25)') {
  return canvas((c, s) => {
    const r = rng(seed);
    const t = s / n;
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) {
        c.fillStyle = shade(base, 0.95 + r() * 0.08);
        c.fillRect(j * t, i * t, t, t);
      }
    noise(c, s, 0.05, seed + 2);
    c.strokeStyle = grout;
    c.lineWidth = Math.max(1, s / 300);
    for (let i = 0; i <= n; i++) {
      c.beginPath(); c.moveTo(0, i * t); c.lineTo(s, i * t); c.stroke();
      c.beginPath(); c.moveTo(i * t, 0); c.lineTo(i * t, s); c.stroke();
    }
  });
}

/** Wood planks along x; `n` planks per metre, with staggered ends. */
function planks(base: string, n: number, seed: number) {
  return canvas((c, s) => {
    const r = rng(seed);
    const h = s / n;
    for (let i = 0; i < n; i++) {
      let x = -r() * s * 0.6;
      while (x < s) {
        const len = s * (0.5 + r() * 0.6);
        c.fillStyle = shade(base, 0.85 + r() * 0.25);
        c.fillRect(x, i * h, len, h);
        // grain
        for (let k = 0; k < 6; k++) {
          c.strokeStyle = `rgba(0,0,0,${0.04 + r() * 0.06})`;
          const y = i * h + r() * h;
          c.beginPath(); c.moveTo(x, y); c.bezierCurveTo(x + len / 3, y + (r() - 0.5) * 4, x + (2 * len) / 3, y + (r() - 0.5) * 4, x + len, y); c.stroke();
        }
        c.fillStyle = 'rgba(0,0,0,0.3)';
        c.fillRect(x, i * h, 1.5, h);
        x += len;
      }
      c.fillStyle = 'rgba(0,0,0,0.3)';
      c.fillRect(0, i * h, s, 1.5);
    }
  });
}

function speckle(base: string) {
  return canvas((c, s) => {
    c.fillStyle = base;
    c.fillRect(0, 0, s, s);
    const r = rng(11);
    for (let i = 0; i < 6000; i++) {
      const v = r();
      c.fillStyle = v < 0.33 ? '#2f3136' : v < 0.66 ? '#f3f3f3' : '#7b7f86';
      c.fillRect(r() * s, r() * s, 1.5, 1.5);
    }
  });
}

function pavers() {
  return canvas((c, s) => {
    const r = rng(5);
    const rows = 10;
    const h = s / rows;
    const w = h * 2;
    for (let i = 0; i < rows; i++)
      for (let x = (i % 2) * -w / 2; x < s; x += w) {
        c.fillStyle = shade('#9c9a94', 0.85 + r() * 0.25);
        c.fillRect(x + 1, i * h + 1, w - 2, h - 2);
      }
    noise(c, s, 0.1, 6);
  });
}

function rotated(t: THREE.Texture) {
  t.rotation = Math.PI / 2;
  return t;
}

function material(map: THREE.Texture, rough: number, bumpScale = 0, extra: THREE.MeshStandardMaterialParameters = {}) {
  return new THREE.MeshStandardMaterial({ map, roughness: rough, bumpMap: bumpScale ? map : null, bumpScale, ...extra });
}

let cache: ReturnType<typeof make> | null = null;
function make() {
  return {
    siding: material(tex(boards('#e9dfc6', 7, 1)), 0.85, 1.5),
    roof: material(tex(roofTiles('#6e3b26')), 0.8, 3, { side: THREE.DoubleSide }),
    grass: material(tex(grass()), 1),
    pavers: material(tex(pavers()), 0.95, 1),
    // terrace boards run north–south (plan y), along the house walls (photos)
    deck: material(rotated(tex(planks('#7a5f45', 7, 4))), 0.85, 1),
    tileGrey: material(tex(tiles('#8d8f90', 1.6667, 21)), 0.35),
    tileBeige: material(tex(tiles('#d9cdb3', 1.6667, 22)), 0.4),
    tileSmall: material(tex(tiles('#d9c7a2', 6.6667, 23)), 0.5),
    tileBrown: material(tex(tiles('#5a3f37', 3.3333, 24)), 0.35),
    tileMid: material(tex(tiles('#857669', 3.3333, 25)), 0.5),
    oakDark: material(tex(planks('#6a4a33', 5, 31)), 0.45),
    pineLight: material(tex(planks('#c9a26b', 5, 32)), 0.5),
    epoxy: material(tex(speckle('#b9bcc0')), 0.4),
  };
}
/** Shared textured materials (created on first use, in the browser only). */
export function textured() {
  return (cache ??= make());
}

/** Picks a floor material from the room's finish text (photos → data). */
export function floorMaterial(finish: string | undefined): THREE.Material | null {
  if (!finish) return null;
  const f = finish.toLowerCase();
  const t = textured();
  if (f.includes('epoks')) return t.epoxy;
  if (f.includes('lamin') || f.includes('parket')) return f.includes('gaiš') || f.includes('priede') ? t.pineLight : t.oakDark;
  if (f.includes('mazas') || f.includes('15×15')) return t.tileSmall;
  if (f.includes('flīz')) {
    if (f.includes('tumši brūn')) return t.tileBrown;
    if (f.includes('brūni pelēk')) return t.tileMid;
    if (f.includes('bēš') || f.includes('gaiš')) return t.tileBeige;
    return t.tileGrey;
  }
  if (f.includes('dēļ') || f.includes('koka')) return t.deck;
  return null;
}

/** Roof-plane UVs in metres: u along the eave, v up the slope (true length). */
export function slopeUV(pts: [number, number][], z: number[], scale: number) {
  // fit z = a·x + b·y + c through the first three points
  const [p0, p1, p2] = pts;
  let a = 0;
  let b = 0;
  if (p0 && p1 && p2) {
    const x1 = p1[0] - p0[0], y1 = p1[1] - p0[1], z1 = z[1]! - z[0]!;
    const x2 = p2[0] - p0[0], y2 = p2[1] - p0[1], z2 = z[2]! - z[0]!;
    const det = x1 * y2 - x2 * y1;
    if (Math.abs(det) > 1e-6) {
      a = (z1 * y2 - z2 * y1) / det;
      b = (x1 * z2 - x2 * z1) / det;
    }
  }
  const gl = Math.hypot(a, b);
  const up: [number, number] = gl > 1e-6 ? [a / gl, b / gl] : [0, 1];
  const along: [number, number] = [-up[1], up[0]];
  const stretch = Math.sqrt(1 + gl * gl);
  return pts.map(([x, y]) => [(x * along[0] + y * along[1]) * scale, (x * up[0] + y * up[1]) * scale * stretch] as [number, number]);
}

/**
 * Paint colour from a Latvian wall-finish text ("Gaiši pelēka krāsa", "… augšā krēmkrāsa"): the colour
 * of the upper / main part. null when the text names no colour (tiles, panelling …).
 */
export function paintColor(finish: string | undefined): string | null {
  if (!finish) return null;
  let f = finish.toLowerCase();
  const up = f.lastIndexOf('augšā');
  if (up >= 0) f = f.slice(up);
  const light = /gaiš/.test(f);
  const table: [RegExp, string, string][] = [
    [/krēm/, '#efe6d2', '#efe6d2'],
    [/violet|lillā/, '#cfc3dc', '#a996c0'],
    [/oranž/, '#f0b27a', '#e58f45'],
    [/zil/, '#cfe0ec', '#8fb3cf'],
    [/bēš/, '#ece3d3', '#d9c9ae'],
    [/zaļ/, '#d6e3c8', '#9fb98a'],
    [/pelēk/, '#d9dadb', '#a7a9ab'],
    [/balt/, '#f4f4f2', '#f4f4f2'],
    [/gaiša krāsa/, '#eeeeea', '#eeeeea'],
  ];
  for (const [re, l, d] of table) if (re.test(f)) return light ? l : d;
  return null;
}

/** Ceiling material from its finish text: board panelling as wood, otherwise white plaster. */
export function ceilingMaterial(finish: string | undefined): THREE.Material {
  const f = (finish ?? '').toLowerCase();
  if (/dēl|koka|panel|līst/.test(f)) return textured().pineLight;
  return CEILING_WHITE;
}
const CEILING_WHITE = new THREE.MeshStandardMaterial({ color: 0xf6f6f3, roughness: 0.95 });
