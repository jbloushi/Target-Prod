// Hero scene: the official Target mark in 3D, the six core shapes orbiting it
// (the doodle pattern brought to life) and routes from China / Türkiye / UAE
// landing on the triangle's tip in Kuwait. Pure geometry, no models or
// textures; every colour comes from the CSS tokens via readBrand().
import {
  Scene, PerspectiveCamera, WebGLRenderer, Group, Mesh, Color, Vector2, Vector3,
  MeshStandardMaterial, MeshBasicMaterial, LineDashedMaterial, HemisphereLight, DirectionalLight,
  ExtrudeGeometry, TorusGeometry, TubeGeometry, BoxGeometry, BufferGeometry, Line,
  Shape, Path, QuadraticBezierCurve3, CatmullRomCurve3,
  SRGBColorSpace, MathUtils, LineLoop, LineBasicMaterial, ShapeGeometry, DoubleSide,
} from "three";
import { SVGLoader } from "three/examples/jsm/loaders/SVGLoader.js";
import { MARK, readBrand } from "../lib/brand.js";
import COUNTRIES from "../assets/countries.json";

const easeOutBack = (t) => 1 + 2.2 * (t - 1) ** 3 + 1.2 * (t - 1) ** 2;
const easeOutCubic = (t) => 1 - (1 - t) ** 3;
const clamp01 = (t) => Math.min(1, Math.max(0, t));

export async function mountHero(stage) {
  const yieldFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  const brand = readBrand();
  const small = matchMedia("(max-width: 767px)").matches;
  const WHITE = new Color(brand.white);
  const ROYAL = new Color(brand.royal);

  /* ---------- renderer ---------- */
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(devicePixelRatio, small ? 1.25 : 1.5));
  renderer.outputColorSpace = SRGBColorSpace;
  const canvas = renderer.domElement;
  canvas.className = "pointer-events-none absolute -inset-[14%] size-[128%] max-w-none";
  canvas.setAttribute("aria-hidden", "true");
  stage.appendChild(canvas);

  const scene = new Scene();
  const camera = new PerspectiveCamera(32, 1, 0.1, 100);
  camera.position.set(0, 0, 17);

  scene.add(new HemisphereLight(WHITE, ROYAL, 1.6));
  const key = new DirectionalLight(WHITE, 2.6);
  key.position.set(-4, 5, 8);
  scene.add(key);
  const rim = new DirectionalLight(new Color(brand.tint), 1.2);
  rim.position.set(5, -2, -6);
  scene.add(rim);

  const world = new Group(); // pointer parallax + scroll
  scene.add(world);

  /* ---------- the mark: triangle + t, extruded from the logo paths ---------- */
  const svg = new SVGLoader().parse(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${MARK.viewBox}"><path d="${MARK.triangle}"/><path d="${MARK.t}"/></svg>`
  );
  const extrude = { depth: 9, bevelEnabled: true, bevelThickness: 2.4, bevelSize: 1.8, bevelSegments: small ? 3 : 6, curveSegments: small ? 10 : 20 };
  const markMat = new MeshStandardMaterial({ color: WHITE, roughness: 0.32, metalness: 0.05 });
  const S = 0.056; // svg units -> world
  const mark = new Group();
  mark.scale.set(S, -S, S); // flip svg y (three handles the negative determinant)
  mark.position.set(-35 * S, 36 * S, 0); // centre of the 70x72 box
  const [triMesh, tMesh] = svg.paths.map((p, i) => {
    const g = new ExtrudeGeometry(SVGLoader.createShapes(p), extrude);
    g.translate(0, 0, -extrude.depth / 2);
    const m = new Mesh(g, i ? markMat.clone() : markMat);
    mark.add(m);
    return m;
  });
  const markPivot = new Group(); // rotate around the visual centre
  markPivot.add(mark);
  world.add(markPivot);
  // the triangle's tip (svg 24.5, 21.6) in world space: where the routes land
  const tip = new Vector3((24.5 - 35) * S, -(21.6 - 36) * S, 0.7);

  await yieldFrame(); // keep each setup step a short task

  /* ---------- the six core shapes (circle, triangle, square, wave, cross, plus) ---------- */
  const lineMat = new MeshBasicMaterial({ color: WHITE, transparent: true, opacity: 0.9 });
  const R = 0.36, W = 0.05;
  const outline = (pts) => {
    const outer = new Shape(pts.map(([x, y]) => new Vector2(x * R, y * R)));
    const inner = new Path(pts.map(([x, y]) => new Vector2(x * (R - W * 1.6), y * (R - W * 1.6))).reverse());
    outer.holes.push(inner);
    return new ExtrudeGeometry(outer, { depth: W * 1.4, bevelEnabled: false });
  };
  const bar = (rot) => { const g = new BoxGeometry(R * 2, W * 1.7, W * 1.7); g.rotateZ(rot); return g; };
  const makers = {
    circle: () => [new TorusGeometry(R * 0.9, W * 0.9, 10, 48)],
    triangle: () => [outline([[0, 1.05], [0.95, -0.6], [-0.95, -0.6]])],
    square: () => [outline([[-0.8, -0.8], [0.8, -0.8], [0.8, 0.8], [-0.8, 0.8]])],
    wave: () => [new TubeGeometry(new CatmullRomCurve3(
      Array.from({ length: 9 }, (_, i) => new Vector3((i / 8 - 0.5) * R * 2.6, Math.sin(i * Math.PI / 2) * R * 0.35, 0))
    ), 48, W * 0.85, 8)],
    cross: () => [bar(Math.PI / 4), bar(-Math.PI / 4)],
    plus: () => [bar(0), bar(Math.PI / 2)],
  };
  // two counter-rotating orbit rings around the mark, tilted so shapes pass
  // behind it and in front of it (depth = parallax)
  const ORBIT = small ? { a: 2.55, b: 2.2, z: 1.5 } : { a: 3.15, b: 2.55, z: 1.7 };
  const shapes = Object.keys(makers).map((id, i) => {
    const g = new Group();
    makers[id]().forEach((geo) => g.add(new Mesh(geo, lineMat)));
    const ring = i % 2; // 0: outer clockwise, 1: inner counter-clockwise
    g.userData = {
      ring,
      angle: (i >> 1) * ((Math.PI * 2) / 3) + ring * 0.9,
      speed: ring ? -0.16 : 0.12,
      scaleR: ring ? 0.78 : 1,
      tilt: ring ? -0.35 : 0.3,
      spin: (ring ? 1 : -1) * (0.2 + i * 0.03),
      phase: i * 1.3,
    };
    g.rotation.set(0, 0, 0.4 * i);
    world.add(g);
    return g;
  });

  await yieldFrame();

  /* ---------- routes: CN, TR, AE -> Kuwait (the tip) ---------- */
  // origin country drawn as its own outline (Natural Earth, see tools/make-country-outlines.mjs)
  const country = (key, size) => {
    const g = new Group();
    const outlineMat = new LineBasicMaterial({ color: WHITE, transparent: true, opacity: 0 });
    const fillMat = new MeshBasicMaterial({ color: WHITE, transparent: true, opacity: 0.14, side: DoubleSide, depthWrite: false });
    const pts = COUNTRIES[key].map(([x, y]) => new Vector2(x * size, y * size));
    g.add(new Mesh(new ShapeGeometry(new Shape(pts)), fillMat));
    g.add(new LineLoop(new BufferGeometry().setFromPoints(pts.map((v) => new Vector3(v.x, v.y, 0.01))), outlineMat));
    return g;
  };
  const SIZE = small ? { cn: 0.75, tr: 0.62, ae: 0.45 } : { cn: 0.95, tr: 0.8, ae: 0.55 };
  const origins = small
    ? { cn: [3.0, 3.1, -1], tr: [-3.1, 3.0, -0.6], ae: [2.9, -3.2, 0.4] }
    : { cn: [4.2, 3.2, -1.2], tr: [-4.2, 3.0, -0.8], ae: [4.0, -3.3, 0.6] };
  const packetGeo = new ExtrudeGeometry(new Shape([new Vector2(-0.12, -0.11), new Vector2(0.16, 0), new Vector2(-0.12, 0.11)]), { depth: 0.04, bevelEnabled: false });
  const routes = Object.entries(origins).map(([id, p], i) => {
    const from = new Vector3(...p);
    const mid = from.clone().lerp(tip, 0.45).add(new Vector3(0, 0.9, -2.2)); // arcs bow up and behind the mark, landing on the tip
    const curve = new QuadraticBezierCurve3(from, mid, tip);
    const pts = curve.getPoints(80);
    const geo = new BufferGeometry().setFromPoints(pts);
    const mat = new LineDashedMaterial({ color: WHITE, dashSize: 0.09, gapSize: 0.13, transparent: true, opacity: 0.6 });
    const line = new Line(geo, mat);
    line.computeLineDistances();
    geo.setDrawRange(0, 0);
    world.add(line);
    const map = country(id, SIZE[id]);
    map.position.copy(from);
    map.userData.base = from.clone();
    world.add(map);
    const packets = [0, 0.5].map((off) => {
      const m = new Mesh(packetGeo, new MeshBasicMaterial({ color: WHITE, transparent: true }));
      m.userData.off = off + i * 0.17;
      world.add(m);
      return m;
    });
    return { id, curve, line, mat, map, packets, count: pts.length, speed: 0.16, target: { opacity: 0.6, speed: 0.16 } };
  });
  // Kuwait beacon on the tip
  const beacon = new Mesh(new TorusGeometry(0.16, 0.025, 8, 40), new MeshBasicMaterial({ color: WHITE, transparent: true }));
  beacon.position.copy(tip).add(new Vector3(0, 0, 0.3));
  world.add(beacon);

  if (renderer.compileAsync) await renderer.compileAsync(scene, camera); // parallel shader compile where supported

  /* ---------- interaction ---------- */
  const pointer = new Vector2();
  const onPointer = (e) => {
    const r = stage.getBoundingClientRect();
    pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -(((e.clientY - r.top) / r.height) * 2 - 1));
  };
  addEventListener("pointermove", onPointer, { passive: true });

  const onOrigin = (e) => {
    const sel = e.detail;
    routes.forEach((r) => {
      const on = sel === "all" || sel === r.id;
      r.target.opacity = on ? (sel === "all" ? 0.6 : 1) : 0.15;
      r.target.speed = on && sel !== "all" ? 0.42 : 0.16;
    });
  };
  document.addEventListener("target:origin", onOrigin);

  /* ---------- sizing / visibility ---------- */
  const resize = () => {
    const { width, height } = canvas.getBoundingClientRect(); // canvas bleeds past the stage
    if (!width || !height) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(stage);
  resize();

  let visible = true;
  const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) loop(); }, { threshold: 0 });
  io.observe(stage);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) loop(); });

  /* ---------- animation ---------- */
  const hero = stage.closest("section");
  const t0 = performance.now();
  let raf = 0, last = t0, shown = false;
  function frame(now) {
    raf = 0;
    const t = (now - t0) / 1000;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;

    // intro (non-blocking, ~1.4s): triangle slides in, t rises, shapes pop, routes draw
    const a = clamp01(t / 0.9), b = clamp01((t - 0.25) / 0.8);
    triMesh.position.x = MathUtils.lerp(-60, 0, easeOutCubic(a));
    tMesh.position.y = MathUtils.lerp(28, 0, easeOutBack(b)); // svg units: +y is down, so it rises into place
    tMesh.material.opacity = b;
    tMesh.material.transparent = b < 1;

    // scroll: the mark turns and lifts away as the hero leaves
    const hr = hero.getBoundingClientRect();
    const sp = clamp01(-hr.top / Math.max(1, hr.height));

    // pointer parallax (eased)
    world.rotation.y += ((pointer.x * 0.18 + sp * 0.5) - world.rotation.y) * 0.06;
    world.rotation.x += ((-pointer.y * 0.12) - world.rotation.x) * 0.06;
    markPivot.rotation.y = Math.sin(t * 0.6) * 0.16 + sp * 1.2;
    markPivot.rotation.x = Math.cos(t * 0.5) * 0.06;
    markPivot.position.y = Math.sin(t * 0.9) * 0.08 + sp * 1.2;

    shapes.forEach((g, i) => {
      const k = easeOutBack(clamp01((t - 0.35 - i * 0.07) / 0.6));
      const u = g.userData;
      u.angle += u.speed * dt;
      const spread = 1 + sp * 0.5, ra = ORBIT.a * u.scaleR * spread, rb = ORBIT.b * u.scaleR * spread;
      const x = Math.cos(u.angle) * ra, y = Math.sin(u.angle) * rb;
      // tilt the ring: shapes dip behind the mark on one side and come forward on the other
      g.position.set(x, y * Math.cos(u.tilt) + Math.sin(t * 0.8 + u.phase) * 0.08, Math.sin(u.angle) * ORBIT.z * Math.sign(u.tilt || 1) * -1);
      g.scale.setScalar(Math.max(0.001, k * (1 + sp * 0.6) * (0.85 + 0.15 * Math.cos(u.angle))));
      g.rotation.z += u.spin * dt;
      g.rotation.y = Math.sin(t * 0.5 + u.phase) * 0.5; // sway, but keep facing the viewer
    });

    const draw = clamp01((t - 0.5) / 0.9);
    routes.forEach((r) => {
      r.line.geometry.setDrawRange(0, Math.floor(r.count * easeOutCubic(draw)));
      r.mat.opacity += (r.target.opacity - r.mat.opacity) * 0.08;
      r.map.children[1].material.opacity = Math.min(1, r.mat.opacity * 1.6) * easeOutCubic(draw);
      r.map.position.y = r.map.userData.base.y + Math.sin(t * 0.7 + r.count) * 0.05;
      r.speed += (r.target.speed - r.speed) * 0.05;
      r.packets.forEach((m) => {
        m.userData.off = (m.userData.off + r.speed * dt) % 1;
        const u = m.userData.off;
        const p = r.curve.getPointAt(u);
        m.position.copy(p);
        const tan = r.curve.getTangentAt(u);
        m.rotation.z = Math.atan2(tan.y, tan.x);
        m.material.opacity = draw < 1 ? 0 : Math.min(1, r.mat.opacity * 1.6) * Math.sin(u * Math.PI);
      });
    });
    const bp = (t * 0.6) % 1;
    beacon.scale.setScalar(1 + bp * 2.2);
    beacon.material.opacity = (1 - bp) * 0.9 * draw;

    renderer.render(scene, camera);
    if (!shown) {
      shown = true;
      stage.classList.add("is-3d");
      setTimeout(() => stage.querySelector(".hero-art")?.pauseAnimations?.(), 700); // fallback hidden: stop its SMIL work
    }
    if (visible && !document.hidden) loop();
  }
  function loop() { if (!raf) raf = requestAnimationFrame(frame); }
  loop();

  return () => {
    cancelAnimationFrame(raf);
    ro.disconnect(); io.disconnect();
    removeEventListener("pointermove", onPointer);
    document.removeEventListener("target:origin", onOrigin);
    renderer.dispose();
    canvas.remove();
    stage.classList.remove("is-3d");
  };
}
