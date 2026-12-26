import { useEffect, useRef, useState } from 'react';
import { t } from '../../i18n/lv';
import { projectDot, type ShownSet } from './panoData';

/**
 * 360° panorama with jump markers and instant recolouring (WebGL2, no libraries).
 * Recolour: beauty × T(L·A·k + G) / T(L·A + G) with the render's own light (L), gloss (G) and albedo (A) passes
 * and the surface mask, so light and shadows stay; T = AgX curve. See the render tool for the pass encoding.
 */

const VS = `#version 300 es
in vec2 p; out vec2 q; void main(){ q = p; gl_Position = vec4(p, 0., 1.); }`;
const FS = `#version 300 es
precision highp float;
in vec2 q; out vec4 o;
uniform sampler2D beauty, light, gloss, albedo; uniform highp usampler2D mask; uniform sampler2D surf;
uniform vec3 fwd, rgt, up; uniform float tanh_, aspect, expo, rgbm, recolour;
const float PI = 3.14159265;
vec3 dec(vec4 c){ return c.rgb * c.a * rgbm; }
vec3 lin(vec3 s){ return mix(s / 12.92, pow((s + .055) / 1.055, vec3(2.4)), step(.04045, s)); }
vec3 agx(vec3 c){
  const mat3 m = mat3(.842479062253094, .0423282422610123, .0423756549057051, .0784335999999992, .878468636469772, .0784336, .0792237451477643, .0791661274605434, .879142973793104);
  const float lo = -12.47393, hi = 4.026069;
  c = clamp(log2(max(m * c, 1e-10)), lo, hi); c = (c - lo) / (hi - lo);
  vec3 x2 = c * c, x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * c + 31.96 * x4 - 6.868 * x2 * c + .4298 * x2 + .1191 * c - .00232;
}
void main(){
  vec3 d = normalize(fwd + q.x * aspect * tanh_ * rgt + q.y * tanh_ * up);
  float bearing = atan(d.x, d.y);
  float el = asin(clamp(d.z, -1., 1.));
  vec2 uv = vec2(.5 + bearing / (2. * PI), .5 - el / PI);
  vec3 b = texture(beauty, uv).rgb;
  if (recolour > .5) {
    ivec2 ms = textureSize(mask, 0);
    ivec2 mp = ivec2(clamp(uv * vec2(ms), vec2(0), vec2(ms) - 1.));
    uint idx = texelFetch(mask, mp, 0).r;
    if (idx > 0u) {
      vec4 k = texelFetch(surf, ivec2(int(idx), 0), 0);
      if (k.a > .5) {
        vec3 L = dec(texelFetch(light, mp, 0)), G = dec(texelFetch(gloss, mp, 0)), A = lin(texelFetch(albedo, mp, 0).rgb);
        float e = exp2(expo);
        vec3 r = agx((L * A * k.rgb + G) * e) / max(agx((L * A + G) * e), vec3(1e-4));
        b = clamp(b * r, 0., 1.);
      }
    }
  }
  o = vec4(b, 1.);
}`;

const hexLin = (h: string) =>
  [1, 3, 5].map((i) => {
    const s = parseInt(h.slice(i, i + 2), 16) / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });

async function fetchBitmap(url: string, onBytes: (got: number, total: number) => void, signal: AbortSignal): Promise<ImageBitmap> {
  const res = await fetch(url, { credentials: 'same-origin', signal });
  if (!res.ok || !res.body) throw new Error(`${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    onBytes(got, total);
  }
  return createImageBitmap(new Blob(parts as BlobPart[]), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}

interface Gl {
  gl: WebGL2RenderingContext;
  U: Record<string, WebGLUniformLocation | null>;
  tex: Record<string, WebGLTexture | null>;
}

function initGl(cv: HTMLCanvasElement): Gl | null {
  const gl = cv.getContext('webgl2', { antialias: false, premultipliedAlpha: false });
  if (!gl) return null;
  const sh = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
    return s;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  gl.useProgram(prog);
  const U: Gl['U'] = {};
  for (const n of ['beauty', 'light', 'gloss', 'albedo', 'mask', 'surf', 'fwd', 'rgt', 'up', 'tanh_', 'aspect', 'expo', 'rgbm', 'recolour']) U[n] = gl.getUniformLocation(prog, n);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  return { gl, U, tex: {} };
}

function makeTex(g: Gl, unit: number, img: ImageBitmap, integer = false): WebGLTexture {
  const { gl } = g;
  const tx = gl.createTexture()!;
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tx);
  if (integer) {
    // mask: R channel as an unsigned integer texture (exact surface index, no filtering)
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const x = c.getContext('2d', { willReadFrequently: true })!;
    x.drawImage(img, 0, 0);
    const px = x.getImageData(0, 0, c.width, c.height).data;
    const r = new Uint8Array(c.width * c.height);
    for (let i = 0; i < r.length; i++) r[i] = px[i * 4]!;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8UI, c.width, c.height, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, r);
  } else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
  const f = integer ? gl.NEAREST : gl.LINEAR;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tx;
}

export interface PanoPoint { id: string; label: string; at: [number, number]; floor: number }

export function PanoViewer({
  set,
  from,
  yaw0,
  links,
  colours,
  onJump,
}: {
  set: ShownSet;
  from: { id: string; at: [number, number]; floor: number; eye: number };
  /** start direction (degrees from plan +y, clockwise) */
  yaw0: number;
  links: PanoPoint[];
  /** surface index → #rrggbb */
  colours: Record<number, string>;
  onJump: (id: string) => void;
}) {
  const s = t.plans.skati;
  const cv = useRef<HTMLCanvasElement>(null);
  const g = useRef<Gl | null>(null);
  const cam = useRef({ yaw: yaw0, pitch: -5, fov: 80 });
  const [dots, setDots] = useState<{ id: string; label: string; x: number; y: number }[]>([]);
  const [load, setLoad] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const state = useRef({ set, from, links, colours, recolour: false, raf: 0 });
  state.current = { ...state.current, set, from, links };

  const draw = () => {
    if (state.current.raf) return;
    state.current.raf = requestAnimationFrame(() => {
      state.current.raf = 0;
      const c = cv.current;
      const G = g.current;
      if (!c || !G || !G.tex['beauty']) return;
      const { gl, U } = G;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.round(c.clientWidth * dpr);
      const h = Math.round(c.clientHeight * dpr);
      if (c.width !== w || c.height !== h) [c.width, c.height] = [w, h];
      gl.viewport(0, 0, w, h);
      const { yaw, pitch, fov } = cam.current;
      const rad = Math.PI / 180;
      const fwd = [Math.sin(yaw * rad) * Math.cos(pitch * rad), Math.cos(yaw * rad) * Math.cos(pitch * rad), Math.sin(pitch * rad)];
      const rgt = [Math.cos(yaw * rad), -Math.sin(yaw * rad), 0];
      const up = [rgt[1]! * fwd[2]! - rgt[2]! * fwd[1]!, rgt[2]! * fwd[0]! - rgt[0]! * fwd[2]!, rgt[0]! * fwd[1]! - rgt[1]! * fwd[0]!];
      gl.uniform3fv(U['fwd']!, fwd);
      gl.uniform3fv(U['rgt']!, rgt);
      gl.uniform3fv(U['up']!, up);
      gl.uniform1f(U['tanh_']!, Math.tan((fov * rad) / 2));
      gl.uniform1f(U['aspect']!, w / h);
      gl.uniform1f(U['expo']!, state.current.set.exposure ?? 0);
      gl.uniform1f(U['rgbm']!, state.current.set.rgbmRange ?? 16);
      gl.uniform1f(U['recolour']!, state.current.recolour && G.tex['light'] ? 1 : 0);
      ['beauty', 'light', 'gloss', 'albedo', 'mask', 'surf'].forEach((n, i) => gl.uniform1i(U[n]!, i));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      const aspect = c.clientWidth / Math.max(c.clientHeight, 1);
      const next = state.current.links.flatMap((l) => {
        const p = projectDot(state.current.from, l, { ...cam.current, aspect });
        return p ? [{ id: l.id, label: l.label, x: Math.round(p.x * 1000) / 10, y: Math.round(p.y * 1000) / 10 }] : [];
      });
      setDots((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    });
  };

  // surface colour table (index → new/old albedo ratio)
  const surfTexture = () => {
    const G = g.current;
    if (!G) return;
    const { gl } = G;
    const a = new Float32Array(256 * 4);
    let any = false;
    for (const sf of state.current.set.surfaces) {
      const hex = state.current.colours[sf.index];
      if (!hex) continue;
      const nw = hexLin(hex);
      const old = hexLin(sf.albedo || '#e3e4df');
      a.set([nw[0]! / Math.max(old[0]!, 1e-4), nw[1]! / Math.max(old[1]!, 1e-4), nw[2]! / Math.max(old[2]!, 1e-4), 1], sf.index * 4);
      any = true;
    }
    gl.activeTexture(gl.TEXTURE5);
    if (!G.tex['surf']) G.tex['surf'] = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, G.tex['surf']);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 256, 1, 0, gl.RGBA, gl.FLOAT, a);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    state.current.recolour = any;
    draw();
  };

  useEffect(() => {
    if (!cv.current) return;
    try {
      g.current = initGl(cv.current);
    } catch {
      g.current = null;
    }
    if (!g.current) setLoad(s.noWebgl);
    const ro = new ResizeObserver(draw);
    ro.observe(cv.current);
    return () => ro.disconnect();
  }, []);

  // load a new image set
  useEffect(() => {
    const G = g.current;
    if (!G) return;
    const ac = new AbortController();
    const u = set.urls;
    const urls = [u.beauty, ...(u.light && u.mask && u.albedo && u.gloss ? [u.light, u.gloss, u.albedo, u.mask] : [])];
    const got = urls.map(() => 0);
    const tot = urls.map(() => 0);
    setLoad(s.loading('0.0'));
    setReady(false);
    Promise.all(
      urls.map((url, i) =>
        fetchBitmap(
          url,
          (a, b) => {
            got[i] = a;
            tot[i] = b;
            const sum = (x: number[]) => (x.reduce((p, q) => p + q, 0) / 1e6).toFixed(1);
            setLoad(s.loading(sum(got), tot.every(Boolean) ? sum(tot) : undefined));
          },
          ac.signal,
        ),
      ),
    )
      .then((imgs) => {
        if (ac.signal.aborted) return;
        const { gl } = G;
        for (const k of ['beauty', 'light', 'gloss', 'albedo', 'mask']) {
          if (G.tex[k]) gl.deleteTexture(G.tex[k]!);
          G.tex[k] = null;
        }
        G.tex['beauty'] = makeTex(G, 0, imgs[0]!);
        if (imgs.length === 5) {
          G.tex['light'] = makeTex(G, 1, imgs[1]!);
          G.tex['gloss'] = makeTex(G, 2, imgs[2]!);
          G.tex['albedo'] = makeTex(G, 3, imgs[3]!);
          G.tex['mask'] = makeTex(G, 4, imgs[4]!, true);
        }
        imgs.forEach((im) => im.close());
        setLoad(null);
        setReady(true);
        surfTexture();
      })
      .catch((e: Error) => {
        if (!ac.signal.aborted) setLoad(s.loadFailed(e.message));
      });
    return () => ac.abort();
  }, [set.urls.beauty, set.urls.light]);

  // a new viewpoint: start looking its way
  useEffect(() => {
    cam.current = { ...cam.current, yaw: yaw0, pitch: -5 };
    draw();
  }, [from.id]);

  useEffect(() => {
    state.current.colours = colours;
    if (ready) surfTexture();
  }, [colours, ready]);

  useEffect(draw, [links, set.exposure]);

  // drag / pinch / wheel / keys
  const pts = useRef(new Map<number, [number, number]>());
  const last = useRef<[number, number] | null>(null);
  const pinch = useRef(0);
  const onDown = (e: React.PointerEvent) => {
    cv.current?.setPointerCapture(e.pointerId);
    pts.current.set(e.pointerId, [e.clientX, e.clientY]);
    last.current = [e.clientX, e.clientY];
  };
  const onMove = (e: React.PointerEvent) => {
    if (!pts.current.has(e.pointerId)) return;
    pts.current.set(e.pointerId, [e.clientX, e.clientY]);
    const c = cam.current;
    if (pts.current.size === 2) {
      const [a, b] = [...pts.current.values()] as [[number, number], [number, number]];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (pinch.current) c.fov = Math.min(100, Math.max(30, c.fov * (pinch.current / d)));
      pinch.current = d;
    } else if (last.current) {
      const k = c.fov / (cv.current?.clientHeight || 1);
      c.yaw -= (e.clientX - last.current[0]) * k;
      c.pitch = Math.min(85, Math.max(-85, c.pitch + (e.clientY - last.current[1]) * k));
      last.current = [e.clientX, e.clientY];
    }
    draw();
  };
  const onUp = (e: React.PointerEvent) => {
    pts.current.delete(e.pointerId);
    if (pts.current.size < 2) pinch.current = 0;
    last.current = pts.current.size ? [...pts.current.values()][0]! : null;
  };
  useEffect(() => {
    const c = cv.current;
    if (!c) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      cam.current.fov = Math.min(100, Math.max(30, cam.current.fov * Math.exp(e.deltaY * 0.001)));
      draw();
    };
    c.addEventListener('wheel', onWheel, { passive: false });
    return () => c.removeEventListener('wheel', onWheel);
  }, []);
  const onKey = (e: React.KeyboardEvent) => {
    const step = ({ ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, 5], ArrowDown: [0, -5] } as Record<string, [number, number]>)[e.key];
    if (!step) return;
    e.preventDefault();
    cam.current.yaw += step[0];
    cam.current.pitch = Math.min(85, Math.max(-85, cam.current.pitch + step[1]));
    draw();
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-black select-none">
      <canvas
        ref={cv}
        tabIndex={0}
        aria-label={s.canvasLabel}
        className="block h-full w-full cursor-grab touch-none outline-none active:cursor-grabbing"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onKeyDown={onKey}
      />
      {ready &&
        dots.map((d) => (
          <button
            key={d.id}
            type="button"
            onClick={() => onJump(d.id)}
            className="absolute flex min-h-11 min-w-11 -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center"
            style={{ left: `${d.x}%`, top: `${d.y}%` }}
          >
            <i className="block size-7 rounded-full border-2 border-white/90 bg-white/25 shadow-[0_0_0_2px_rgba(0,0,0,.35)] backdrop-blur-sm" />
            <span className="mt-1 rounded-full bg-black/60 px-2 py-0.5 text-xs whitespace-nowrap text-white">{d.label}</span>
          </button>
        ))}
      {load && <div className="absolute inset-x-0 bottom-3 mx-auto w-fit max-w-[90%] rounded-full bg-black/70 px-4 py-2 text-center text-sm text-white">{load}</div>}
    </div>
  );
}
