"use client";
/**
 * Original hand-plotted line icons (whisk, rolling pin, croissant, cupcake,
 * oven mitt, mixing bowl, wheat) drawn as Three.js line geometry.
 * Style: single-weight charcoal line, icons draw themselves in when scrolled
 * into view, gentle float + cursor parallax, small cursor interactions
 * (whisk stirs, rolling pin rolls, cupcake swirl pours). Hovering (or
 * tapping) an icon re-traces its strokes in sequence.
 * prefers-reduced-motion: static, fully drawn, no parallax.
 */
import { useEffect, useRef } from "react";
import * as THREE from "three";

type Pt = [number, number];
type Stroke = { pts: Pt[]; faint?: boolean; accent?: boolean; pour?: boolean };

const arc = (cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, n = 40): Pt[] =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / n;
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)] as Pt;
  });
const bez = (p0: Pt, p1: Pt, p2: Pt, p3: Pt, n = 36): Pt[] =>
  Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n, u = 1 - t;
    return [
      u ** 3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t ** 3 * p3[0],
      u ** 3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t ** 3 * p3[1],
    ] as Pt;
  });
const join = (...segs: Pt[][]): Pt[] => segs.flatMap((s, i) => (i ? s.slice(1) : s));
const leaf = (cx: number, cy: number, len: number, wid: number, ang: number): Pt[] => {
  const d: Pt = [Math.cos(ang), Math.sin(ang)], n: Pt = [-d[1], d[0]];
  const tip: Pt = [cx + d[0] * len, cy + d[1] * len];
  const side = (s: number) =>
    bez([cx, cy],
      [cx + d[0] * len * 0.35 + n[0] * wid * s, cy + d[1] * len * 0.35 + n[1] * wid * s],
      [cx + d[0] * len * 0.75 + n[0] * wid * 0.55 * s, cy + d[1] * len * 0.75 + n[1] * wid * 0.55 * s],
      tip, 20);
  return join(side(1), side(-1).reverse());
};

function whisk(): Stroke[] {
  const loop = (w: number): Pt[] => join(
    bez([-0.045, 0.28], [-w, 0.05], [-w, -0.55], [0, -0.88]),
    bez([0, -0.88], [w, -0.55], [w, 0.05], [0.045, 0.28]));
  return [
    { pts: [[-0.045, 0.28], [-0.045, 0.88]] },
    { pts: [[0.045, 0.28], [0.045, 0.88]] },
    { pts: arc(0, 0.88, 0.045, 0.045, Math.PI, 0, 16) },
    { pts: arc(0, 0.97, 0.07, 0.07, 0, Math.PI * 2, 28), faint: true },
    { pts: [[-0.09, 0.28], [0.09, 0.28]] },
    { pts: loop(0.36) },
    { pts: loop(0.2), faint: true },
    { pts: bez([-0.02, 0.28], [-0.05, -0.3], [0.05, -0.6], [0, -0.88]), faint: true },
  ];
}
function rollingPin(): Stroke[] {
  return [
    { pts: join([[-0.52, 0.17], [0.52, 0.17]], arc(0.52, 0, 0.09, 0.17, Math.PI / 2, -Math.PI / 2, 20),
        [[-0.52, -0.17]], arc(-0.52, 0, 0.09, 0.17, -Math.PI / 2, -Math.PI * 1.5, 20)) },
    { pts: [[-0.61, 0.055], [-0.92, 0.055]] }, { pts: [[-0.61, -0.055], [-0.92, -0.055]] },
    { pts: arc(-0.92, 0, 0.035, 0.055, Math.PI / 2, Math.PI * 1.5, 14) },
    { pts: [[0.61, 0.055], [0.92, 0.055]] }, { pts: [[0.61, -0.055], [0.92, -0.055]] },
    { pts: arc(0.92, 0, 0.035, 0.055, -Math.PI / 2, Math.PI / 2, 14) },
    { pts: [[-0.45, 0.07], [0.45, 0.07]], faint: true },
  ];
}
function croissant(): Stroke[] {
  const seg = (x: number, top: number, bot: number): Pt[] =>
    bez([x, top], [x - 0.09, (top + bot) / 2], [x - 0.09, (top + bot) / 2], [x + 0.04, bot], 24);
  return [
    { pts: join(
        bez([-0.88, -0.16], [-0.72, 0.34], [-0.34, 0.56], [0, 0.56]),
        bez([0, 0.56], [0.34, 0.56], [0.72, 0.34], [0.88, -0.16]),
        bez([0.88, -0.16], [0.6, -0.42], [0.3, -0.3], [0, -0.3]),
        bez([0, -0.3], [-0.3, -0.3], [-0.6, -0.42], [-0.88, -0.16])) },
    { pts: seg(-0.42, 0.44, -0.34), faint: true },
    { pts: seg(-0.14, 0.55, -0.3), faint: true },
    { pts: seg(0.16, 0.55, -0.3), faint: true },
    { pts: seg(0.44, 0.42, -0.34), faint: true },
  ];
}
function cupcake(): Stroke[] {
  const swirl: Pt[] = [];
  for (let i = 0; i <= 90; i++) {
    const t = i / 90, a = t * Math.PI * 4.4, r = 0.34 * (1 - t * 0.82);
    swirl.push([r * Math.cos(a), 0.08 + t * 0.42 + 0.05 * Math.sin(a)]);
  }
  return [
    { pts: [[-0.44, -0.02], [0.44, -0.02], [0.33, -0.78], [-0.33, -0.78], [-0.44, -0.02]] },
    { pts: [[-0.22, -0.02], [-0.17, -0.78]], faint: true },
    { pts: [[0, -0.02], [0, -0.78]], faint: true },
    { pts: [[0.22, -0.02], [0.17, -0.78]], faint: true },
    { pts: join(
        bez([-0.5, -0.02], [-0.56, 0.3], [-0.3, 0.34], [-0.26, 0.2]),
        bez([-0.26, 0.2], [-0.3, 0.48], [0.02, 0.52], [0.06, 0.36]),
        bez([0.06, 0.36], [0.1, 0.6], [0.34, 0.58], [0.34, 0.38]),
        bez([0.34, 0.38], [0.56, 0.34], [0.56, 0.02], [0.5, -0.02])) },
    { pts: swirl, faint: true, pour: true },
    { pts: arc(0.02, 0.74, 0.11, 0.11, 0, Math.PI * 2, 30), accent: true },
    { pts: bez([0.02, 0.85], [0.08, 0.95], [0.16, 0.97], [0.22, 0.94], 16), accent: true },
  ];
}
function ovenMitt(): Stroke[] {
  return [
    { pts: join(
        [[-0.3, -0.82], [-0.32, 0.28]],
        bez([-0.32, 0.28], [-0.32, 0.72], [0.22, 0.78], [0.24, 0.34]),
        bez([0.24, 0.34], [0.52, 0.3], [0.6, 0.02], [0.42, -0.16]),
        bez([0.42, -0.16], [0.3, -0.26], [0.28, -0.4], [0.28, -0.82])) },
    { pts: [[-0.3, -0.82], [0.28, -0.82]] },
    { pts: [[-0.31, -0.58], [0.28, -0.58]], faint: true },
    { pts: [[-0.31, -0.7], [0.28, -0.7]], faint: true },
    { pts: arc(-0.03, 0.18, 0.17, 0.2, Math.PI * 0.15, Math.PI * 1.85, 36), faint: true },
  ];
}
function mixingBowl(): Stroke[] {
  return [
    { pts: arc(0, 0.22, 0.76, 0.17, 0, Math.PI * 2, 56) },
    { pts: bez([-0.76, 0.22], [-0.72, -0.42], [-0.36, -0.66], [0, -0.66]) },
    { pts: bez([0, -0.66], [0.36, -0.66], [0.72, -0.42], [0.76, 0.22]) },
    { pts: [[-0.3, -0.8], [0.3, -0.8]], faint: true },
    { pts: bez([-0.44, 0.2], [-0.2, 0.34], [0.18, 0.1], [0.42, 0.24], 30), faint: true },
    { pts: [[0.18, 0.18], [0.62, 0.86]] },
    { pts: [[0.3, 0.12], [0.72, 0.78]], faint: true },
    { pts: arc(0.67, 0.82, 0.055, 0.055, Math.PI * 0.9, Math.PI * 2.4, 18) },
  ];
}
function wheat(): Stroke[] {
  const strokes: Stroke[] = [
    { pts: bez([0, -0.9], [0.04, -0.3], [-0.03, 0.3], [0, 0.62], 30) },
    { pts: leaf(0, 0.58, 0.42, 0.09, Math.PI / 2) },
  ];
  for (let i = 0; i < 4; i++) {
    const y = 0.42 - i * 0.24;
    strokes.push({ pts: leaf(0, y, 0.46, 0.1, Math.PI / 2 - 0.72), faint: i % 2 === 1 });
    strokes.push({ pts: leaf(0, y, 0.46, 0.1, Math.PI / 2 + 0.72), faint: i % 2 === 0 });
  }
  strokes.push({ pts: bez([-0.05, 0.72], [-0.22, 0.92], [-0.3, 1.0], [-0.36, 1.04], 14), faint: true });
  strokes.push({ pts: bez([0.05, 0.72], [0.22, 0.92], [0.3, 1.0], [0.36, 1.04], 14), faint: true });
  return strokes;
}

const ICONS: Record<string, () => Stroke[]> = {
  whisk, rollingPin, croissant, cupcake, ovenMitt, mixingBowl, wheat,
};

type Placed = {
  group: THREE.Group;
  lines: { geo: THREE.BufferGeometry; count: number; pour?: boolean; start: number; end: number }[];
  xFrac: number; y: number; scale: number; rot: number; phase: number; kind: string; delay: number;
  retraceStart: number; hovered: boolean;
};

export default function BakingIcons({ variant = "hero" }: { variant?: "hero" | "empty" }) {
  const mount = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = mount.current;
    if (!el) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      return; // No WebGL on this device: decorative icons simply don't draw.
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, 0.1, 20);
    camera.position.z = 6;
    const root = new THREE.Group();
    scene.add(root);

    const mats = {
      ink: new THREE.LineBasicMaterial({ color: 0x3d362c, transparent: true, opacity: 0.78 }),
      faint: new THREE.LineBasicMaterial({ color: 0xa08b6d, transparent: true, opacity: 0.6 }),
      accent: new THREE.LineBasicMaterial({ color: 0x9a3b26, transparent: true, opacity: 0.85 }),
    };

    const layout: [string, number, number, number, number][] =
      variant === "hero"
        ? [ // kind, xFrac of half-width, y, scale, base rotation
            ["whisk", 0.62, 0.78, 0.62, -0.32],
            ["croissant", 0.86, -0.72, 0.66, 0.1],
            ["cupcake", 0.44, -0.92, 0.55, 0.04],
            ["rollingPin", 0.82, 1.28, 0.6, -0.16],
            ["mixingBowl", 0.95, 0.28, 0.5, 0],
            ["wheat", 0.3, 0.95, 0.5, 0.14],
            ["ovenMitt", 0.18, -0.55, 0.42, -0.1],
          ]
        : [
            ["whisk", -0.34, 0, 0.72, -0.3],
            ["cupcake", 0, 0.05, 0.72, 0],
            ["croissant", 0.34, -0.05, 0.78, 0.08],
          ];

    const placed: Placed[] = layout.map(([kind, xFrac, y, scale, rot], i) => {
      const group = new THREE.Group();
      const strokes = ICONS[kind]();
      // Stroke lengths, so tracing draws strokes one after another in
      // sequence instead of all at once.
      const lengths = strokes.map((s) => s.pts.reduce((sum, p, j) =>
        j ? sum + Math.hypot(p[0] - s.pts[j - 1][0], p[1] - s.pts[j - 1][1]) : sum, 0));
      const total = lengths.reduce((a, b) => a + b, 0) || 1;
      let acc = 0;
      const lines: Placed["lines"] = strokes.map((s, j) => {
        const geo = new THREE.BufferGeometry().setFromPoints(
          s.pts.map(([x, yy]) => new THREE.Vector3(x, yy, 0)));
        const line = new THREE.Line(geo, s.accent ? mats.accent : s.faint ? mats.faint : mats.ink);
        group.add(line);
        const start = acc / total; acc += lengths[j];
        geo.setDrawRange(0, reduced ? s.pts.length : 0);
        return { geo, count: s.pts.length, pour: s.pour, start, end: acc / total };
      });
      group.scale.setScalar(scale);
      group.rotation.z = rot;
      root.add(group);
      return { group, lines, xFrac, y, scale, rot, phase: i * 1.37, kind,
        delay: i * 0.16, retraceStart: 0, hovered: false };
    });

    let halfW = 2, halfH = variant === "hero" ? 1.9 : 1.25;
    const resize = () => {
      const w = el.clientWidth || 1, h = el.clientHeight || 1;
      renderer.setSize(w, h);
      const aspect = w / h; halfH = variant === "hero" ? 1.9 : 1.25;
      halfW = halfH * aspect;
      camera.left = -halfW; camera.right = halfW; camera.top = halfH; camera.bottom = -halfH;
      camera.updateProjectionMatrix();
      for (const p of placed) p.group.position.set(p.xFrac * halfW, p.y, 0);
      if (reduced) renderer.render(scene, camera);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);

    if (reduced) {
      return () => { ro.disconnect(); renderer.dispose(); el.removeChild(renderer.domElement); };
    }

    let mx = 0, my = 0, activity = 0, started = 0, visible = false, raf = 0;
    // Hover/tap an icon and it re-traces its strokes. The canvas itself is
    // pointer-events:none, so this never blocks page clicks or scrolling;
    // we just listen on the hero and hit-test in world coordinates.
    const traceAt = (clientX: number, clientY: number, force = false) => {
      const r = el.getBoundingClientRect();
      const wx = (((clientX - r.left) / Math.max(r.width, 1)) * 2 - 1) * halfW;
      const wy = -(((clientY - r.top) / Math.max(r.height, 1)) * 2 - 1) * halfH;
      for (const p of placed) {
        const near = Math.hypot(wx - p.group.position.x, wy - p.group.position.y)
          < Math.max(0.55, p.scale * 1.05);
        if (near && (force || !p.hovered)) p.retraceStart = performance.now();
        p.hovered = near;
      }
    };
    const onMove = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const nx = ((e.clientX - r.left) / Math.max(r.width, 1)) * 2 - 1;
      const ny = ((e.clientY - r.top) / Math.max(r.height, 1)) * 2 - 1;
      activity = Math.min(1, activity + Math.abs(nx - mx) * 1.6 + Math.abs(ny - my));
      mx = Math.max(-1, Math.min(1, nx)); my = Math.max(-1, Math.min(1, ny));
      traceAt(e.clientX, e.clientY);
    };
    const onDown = (e: PointerEvent) => traceAt(e.clientX, e.clientY, true);
    const host = variant === "hero" ? el.parentElement ?? el : el;
    host.addEventListener("pointermove", onMove as EventListener);
    host.addEventListener("pointerdown", onDown as EventListener);

    const io = new IntersectionObserver(
      (entries) => { visible = entries[0].isIntersecting; if (visible && !started) started = performance.now(); },
      { threshold: 0.15 });
    io.observe(el);

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (!visible || document.hidden) return;
      const t = now / 1000;
      const since = started ? (now - started) / 1000 : 0;
      activity *= 0.96;
      root.position.x += (mx * 0.16 - root.position.x) * 0.05;
      root.position.y += (-my * 0.1 - root.position.y) * 0.05;
      root.rotation.y += (mx * 0.05 - root.rotation.y) * 0.05;
      for (const p of placed) {
        // Intro trace once, then a fresh trace whenever hovered/tapped.
        let draw = Math.max(0, Math.min(1, (since - p.delay) / 1.5));
        let tracing = draw < 1;
        if (p.retraceStart) {
          const rp = (now - p.retraceStart) / 1400;
          if (rp >= 1) { p.retraceStart = 0; draw = 1; tracing = false; }
          else { draw = rp; tracing = true; }
        }
        const eased = 1 - (1 - draw) ** 3;
        for (const l of p.lines) {
          let frac = tracing
            ? Math.max(0, Math.min(1, (eased - l.start) / Math.max(l.end - l.start, 0.001)))
            : 1;
          if (l.pour && !tracing) frac = Math.min(1, 0.25 + 0.75 * ((mx + 1) / 2));
          l.geo.setDrawRange(0, frac <= 0 ? 0 : Math.max(2, Math.floor(l.count * frac)));
        }
        let x = p.xFrac * halfW, y = p.y + Math.sin(t * 0.7 + p.phase) * 0.055;
        let rot = p.rot + Math.sin(t * 0.5 + p.phase) * 0.035;
        if (p.kind === "whisk") rot += Math.sin(t * 3.1) * 0.09 * (0.25 + activity);
        if (p.kind === "rollingPin") { x += mx * 0.34; rot += mx * 0.1; }
        if (p.kind === "cupcake") y += Math.sin(t * 0.9 + p.phase) * 0.03;
        p.group.position.set(x, y, 0);
        p.group.rotation.z = rot;
      }
      renderer.render(scene, camera);
    };
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      io.disconnect(); ro.disconnect();
      host.removeEventListener("pointermove", onMove as EventListener);
      host.removeEventListener("pointerdown", onDown as EventListener);
      placed.forEach((p) => p.lines.forEach((l) => l.geo.dispose()));
      Object.values(mats).forEach((m) => m.dispose());
      renderer.dispose();
      if (renderer.domElement.parentElement === el) el.removeChild(renderer.domElement);
    };
  }, [variant]);

  return <div ref={mount} className={`baking-icons baking-icons-${variant}`} aria-hidden="true" />;
}
