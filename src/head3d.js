/* The headstock as a real 3D model (three.js), drawn under the SVG labels.
   Everything is built in code: a bevelled, lacquered maple headstock, a
   rosewood fretboard, a bone nut, chrome tuners that reflect a studio room,
   wound and plain strings wrapped around their posts, and real shadows.
   Geometry comes from headstock.js, so labels and model always line up.
   Build: npm run build  (bundles this file and the parts of three.js it uses
   into ../head3d.js). */
import {
  WebGLRenderer, Scene, PerspectiveCamera, Group, Mesh, Vector3, Quaternion,
  Shape, ExtrudeGeometry, BoxGeometry, CylinderGeometry, SphereGeometry,
  TorusGeometry, ConeGeometry, PlaneGeometry, TubeGeometry, Curve,
  MeshStandardMaterial, MeshPhysicalMaterial, MeshBasicMaterial, ShadowMaterial,
  CanvasTexture, RepeatWrapping, SRGBColorSpace, Color,
  DirectionalLight, HemisphereLight, PMREMGenerator, ACESFilmicToneMapping,
  PCFShadowMap, DoubleSide, BackSide,
} from 'three';

const T = 9, BT = 1.4;               /* headstock thickness and bevel */
const BACK = -(T + 2 * BT);           /* z of the back face */
const POST_H = 10;                    /* post height above the face */
const AMBER = new Color('#f2a63b'), OK = new Color('#5fd99f'), OFF = new Color('#f2704f');
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/* SVG path (absolute M, L, C, Z) to a three.js shape; SVG y points down */
function shapeOf(d) {
  const t = d.match(/[MLCZ]|-?\d*\.?\d+/g), s = new Shape();
  let i = 0, cmd = 'M';
  const n = () => +t[i++];
  while (i < t.length) {
    if (/[MLCZ]/.test(t[i])) { cmd = t[i++]; if (cmd === 'Z') continue; }
    if (cmd === 'M') { const x = n(), y = n(); s.moveTo(x, -y); }
    else if (cmd === 'L') { const x = n(), y = n(); s.lineTo(x, -y); }
    else if (cmd === 'C') { const a = [n(), n(), n(), n(), n(), n()]; s.bezierCurveTo(a[0], -a[1], a[2], -a[3], a[4], -a[5]); }
  }
  return s;
}

class Helix extends Curve {
  constructor(cx, cy, r, a0, dir, turns, z0, z1) { super(); Object.assign(this, { cx, cy, r, a0, dir, turns, z0, z1 }); }
  getPoint(t, out = new Vector3()) {
    const a = this.a0 + this.dir * t * this.turns * 2 * Math.PI;
    return out.set(this.cx + this.r * Math.cos(a), this.cy + this.r * Math.sin(a), this.z0 + (this.z1 - this.z0) * t);
  }
}

function stripes(n, dark) {
  const c = document.createElement('canvas');
  c.width = 4; c.height = 16;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, 4, 16);
  g.fillStyle = dark; for (let y = 0; y < 16; y += 16 / n) g.fillRect(0, y, 4, 16 / n * 0.35);
  const t = new CanvasTexture(c);
  t.wrapS = t.wrapT = RepeatWrapping;
  return t;
}

/* soft line with transparent edges: a vibrating string looks like this */
function blurTex() {
  const c = document.createElement('canvas');
  c.width = 4; c.height = 64;
  const g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 0, 64);
  gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.5, 'rgba(255,255,255,.9)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 4, 64);
  return new CanvasTexture(c);
}

function logoTex(layout) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 256;
  const draw = () => {
    const g = c.getContext('2d');
    g.clearRect(0, 0, 512, 256);
    g.fillStyle = '#d8b25a';
    const pick = (x, y, s) => {
      g.beginPath(); g.moveTo(x, y + 9 * s);
      g.bezierCurveTo(x - 3 * s, y + 6 * s, x - 7 * s, y + s, x - 7 * s, y - 3 * s);
      g.bezierCurveTo(x - 7 * s, y - 6.4 * s, x - 4 * s, y - 8.6 * s, x, y - 8.6 * s);
      g.bezierCurveTo(x + 4 * s, y - 8.6 * s, x + 7 * s, y - 6.4 * s, x + 7 * s, y - 3 * s);
      g.bezierCurveTo(x + 7 * s, y + s, x + 3 * s, y + 6 * s, x, y + 9 * s);
      g.fill();
    };
    g.textAlign = 'center'; g.textBaseline = 'middle';
    if (layout === 'row') { pick(400, 128, 9); g.font = '700 92px Vazirmatn, system-ui, sans-serif'; g.fillText('تیونر', 200, 136); }
    else { pick(256, 80, 7.5); g.font = '700 96px Vazirmatn, system-ui, sans-serif'; g.fillText('تیونر', 256, 190); }
  };
  draw();
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  if (document.fonts) document.fonts.load('700 40px Vazirmatn').then(() => { draw(); t.needsUpdate = true; }).catch(() => {});
  return t;
}

/* box with rounded corners and edges, centred on the origin */
function roundBox(w, h, d, r) {
  const s = new Shape(), x = -w / 2 + r, y = -h / 2 + r, iw = w - 2 * r, ih = h - 2 * r;
  s.moveTo(x, y - r); s.lineTo(x + iw, y - r); s.quadraticCurveTo(x + iw + r, y - r, x + iw + r, y);
  s.lineTo(x + iw + r, y + ih); s.quadraticCurveTo(x + iw + r, y + ih + r, x + iw, y + ih + r);
  s.lineTo(x, y + ih + r); s.quadraticCurveTo(x - r, y + ih + r, x - r, y + ih);
  s.lineTo(x - r, y); s.quadraticCurveTo(x - r, y - r, x, y - r);
  const b = Math.min(1, d / 3), g = new ExtrudeGeometry(s, { depth: d - 2 * b, bevelEnabled: true, bevelThickness: b, bevelSize: b * 0.8, bevelSegments: 3, curveSegments: 8 });
  g.translate(0, 0, -d / 2 + b);
  return g;
}

/* a dark photo studio for reflections: a large softbox above and in front,
   a narrow strip light to the right, a faint warm bounce from below */
function studio() {
  const env = new Scene(), parts = [];
  const add = (g, m) => { const o = new Mesh(g, m); env.add(o); parts.push(g, m); return o; };
  add(new BoxGeometry(200, 200, 200), new MeshBasicMaterial({ color: 0x0b0908, side: BackSide }));
  const panel = (w, h, pos, c) => {
    const o = add(new PlaneGeometry(w, h), new MeshBasicMaterial({ color: new Color(c[0], c[1], c[2]), side: DoubleSide }));
    o.position.set(pos[0], pos[1], pos[2]); o.lookAt(0, 0, 0);
  };
  panel(70, 26, [-15, 55, 60], [2.6, 2.45, 2.25]);
  panel(12, 70, [80, 5, 35], [1.1, 1.1, 1.15]);
  panel(80, 30, [0, -70, 30], [0.12, 0.08, 0.05]);
  panel(220, 90, [0, 0, 95], [0.5, 0.48, 0.45]);
  return { env, dispose: () => parts.forEach(x => x.dispose()) };
}

/* why the 3D view is off, shown in settings to help with support */
function fail(why) { window.Head3D.error = String(why).slice(0, 160); console.warn('3D headstock off:', why); }

function create(svg, type, onLost) {
  const geom = window.Headstock && window.Headstock.geom;
  if (!geom) { fail('headstock.js missing'); return null; }
  let renderer;
  try {
    renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  } catch (e) { fail(e && e.message || 'WebGL unavailable'); return null; }
  if (!renderer.getContext()) { fail('no WebGL context'); return null; }

  const L = geom.LAYOUTS[type] || geom.LAYOUTS.six;
  const vb = L.viewBox.split(' ').map(Number);
  const [vx, vy, vw, vh] = vb, cx = vx + vw / 2, cy = vy + vh / 2;
  const P = [0, 1, 2, 3, 4, 5].map(i => L.post(i));
  const V = (x, y, z = 0) => new Vector3(x, -y, z);

  renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  renderer.setClearColor(0x000000, 0);
  const canvas = renderer.domElement;
  canvas.className = 'head3d';
  canvas.setAttribute('aria-hidden', 'true');
  const host = svg.parentNode;
  host.classList.add('has3d');
  host.insertBefore(canvas, svg);

  const scene = new Scene();
  const pmrem = new PMREMGenerator(renderer);
  const st = studio();
  scene.environment = pmrem.fromScene(st.env, 0.02).texture;
  scene.environmentIntensity = 1;
  st.dispose(); pmrem.dispose();

  const camera = new PerspectiveCamera(22, vw / vh, 10, 4000);
  const dist = (vh / 2) / Math.tan(22 / 2 * Math.PI / 180) * 1.04;
  camera.position.set(cx, -cy, dist);
  camera.lookAt(cx, -cy, 0);

  /* pivot at the centre of the view, model in SVG coordinates under it */
  const pivot = new Group(), model = new Group();
  pivot.position.set(cx, -cy, 0);
  model.position.set(-cx, cy, 0);
  pivot.add(model);
  scene.add(pivot);

  /* light: a soft key from the upper left that casts shadows, plus a fill */
  const key = new DirectionalLight(0xfff0dc, 2.4);
  key.position.set(cx - 260, -cy + 320, 200);
  key.target.position.set(cx, -cy, 0);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -260, right: 260, top: 260, bottom: -260, near: 50, far: 1200 });
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.4;
  key.shadow.radius = 4;
  scene.add(key, key.target, new HemisphereLight(0xfff4e6, 0x1a120c, 0.45));

  const disposables = [];
  const keep = x => { disposables.push(x); return x; };
  const mesh = (g, m, { cast = true, receive = true } = {}) => {
    const o = new Mesh(keep(g), m);
    o.castShadow = cast; o.receiveShadow = receive;
    return o;
  };

  /* ---------- materials ---------- */
  const wood = geom.woodCanvases();
  const tex = (c, rx, ry, ox, oy) => {
    const t = keep(new CanvasTexture(c));
    t.colorSpace = SRGBColorSpace;
    t.wrapS = t.wrapT = RepeatWrapping;
    t.repeat.set(rx, ry); t.offset.set(ox, oy);
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    return t;
  };
  const [wx, wy, ww, wh] = L.wood;
  const mapleMap = tex(wood.maple, 1 / ww, 1 / wh, -wx / ww, 1 + wy / wh);
  const maple = keep(new MeshPhysicalMaterial({
    map: mapleMap, bumpMap: mapleMap, bumpScale: 0.35,
    roughness: 0.55, clearcoat: 0.7, clearcoatRoughness: 0.12, envMapIntensity: 0.25,
  }));
  const roseMap = tex(wood.rose, 1 / 150, 1 / 58, 0.4, 0.5);
  const rose = keep(new MeshStandardMaterial({ map: roseMap, bumpMap: roseMap, bumpScale: 0.6, roughness: 0.78, envMapIntensity: 0.4 }));
  const chrome = keep(new MeshStandardMaterial({ color: 0xffffff, metalness: 1, roughness: 0.17 }));
  const satin = keep(new MeshStandardMaterial({ color: 0x8c8c8c, metalness: 1, roughness: 0.45, envMapIntensity: 0.55 }));
  const dark = keep(new MeshStandardMaterial({ color: 0x151210, roughness: 0.6 }));
  const bone = keep(new MeshStandardMaterial({ color: 0xe6dcc4, roughness: 0.5, envMapIntensity: 0.5 }));

  /* ---------- headstock, neck, fretboard, nut ---------- */
  const hs = new ExtrudeGeometry(shapeOf(L.body), { depth: T, bevelEnabled: true, bevelThickness: BT, bevelSize: BT, bevelSegments: 5, curveSegments: 48 });
  hs.translate(0, 0, -(T + BT));
  model.add(mesh(hs, maple, { cast: true }));

  const NUT = geom.NUT_X;
  const neck = mesh(new BoxGeometry(170, 60, T), maple);
  neck.position.set(NUT - 85 + 6, -90, BACK + T / 2 + 1);
  const board = mesh(new BoxGeometry(160, 58, 4), rose);
  board.position.set(NUT - 2 - 80, -90, 2);
  const fret = mesh(new CylinderGeometry(1.05, 1.05, 58, 12), satin);
  fret.position.set(-16, -90, 4.1);
  const nut = mesh(new BoxGeometry(6, 60, 6), bone);
  nut.position.set(NUT + 1, -90, 3.4);
  model.add(neck, board, fret, nut);

  /* decal */
  const [lx, ly, lk] = L.logo;
  const logo = new Mesh(keep(new PlaneGeometry(lk === 'row' ? 52 : 44, lk === 'row' ? 26 : 22)), keep(new MeshBasicMaterial({
    map: keep(logoTex(lk)), transparent: true, opacity: 0.85, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
  })));
  logo.position.copy(V(lx, ly, 0.05));
  logo.receiveShadow = false;
  model.add(logo);

  /* ---------- tuners ---------- */
  const posts = [];
  P.forEach((p, i) => {
    /* face side: washer, hex bushing, rotating post with its slot */
    const washer = mesh(new CylinderGeometry(7.4, 7.4, 0.5, 40), chrome);
    washer.rotation.x = Math.PI / 2; washer.position.copy(V(p.x, p.y, 0.25));
    const hex = mesh(new CylinderGeometry(6, 6, 1.8, 6), chrome);
    hex.rotation.x = Math.PI / 2; hex.position.copy(V(p.x, p.y, 1.4));
    const post = new Group();
    post.position.copy(V(p.x, p.y, 0));
    const shaft = mesh(new CylinderGeometry(2.7, 2.9, POST_H, 28), chrome);
    shaft.rotation.x = Math.PI / 2; shaft.position.z = POST_H / 2;
    const cap = mesh(new SphereGeometry(2.7, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), chrome);
    cap.rotation.x = Math.PI / 2; cap.scale.set(1, 0.35, 1); cap.position.z = POST_H;
    const slot = mesh(new BoxGeometry(5.8, 0.8, 1.2), dark, { cast: false });
    slot.position.z = POST_H + 0.5;
    post.add(shaft, cap, slot);
    /* back side: gear housing, shaft out past the edge, the button */
    const up = p.side < 0, hy0 = up ? p.housing : p.y - 6, hy1 = up ? p.y + 6 : p.housing + 17;
    const housing = mesh(roundBox(14, hy1 - hy0, 4.6, 2.2), satin);
    housing.position.copy(V(p.x, (hy0 + hy1) / 2, BACK - 5.3));
    const s0 = up ? p.btn + 8 : p.housing + 17, s1 = up ? p.housing : p.btn - 8;
    const rod = mesh(new CylinderGeometry(1.9, 1.9, Math.abs(s1 - s0), 16), chrome);
    rod.position.copy(V(p.x, (s0 + s1) / 2, BACK - 3));
    const ferrule = mesh(new CylinderGeometry(3.2, 2.6, 3, 24), chrome);
    ferrule.position.copy(V(p.x, up ? p.btn + 10.5 : p.btn - 10.5, BACK - 3));
    const btn = mesh(new SphereGeometry(1, 40, 24), chrome);
    btn.scale.set(9.2, 12, 3.8);
    btn.position.copy(V(p.x, p.btn, BACK - 3));
    /* turn guide: an arrow circling the post, shown on the string you tune */
    const ring = new Group();
    ring.position.copy(V(p.x, p.y, POST_H + 1.6));
    const arcMat = keep(new MeshBasicMaterial({ color: AMBER, transparent: true, opacity: 0, depthWrite: false, toneMapped: false, side: DoubleSide }));
    const END = Math.PI * 1.45;
    const arc = new Mesh(keep(new TorusGeometry(12, 1.3, 10, 56, END)), arcMat);
    /* arrowhead at the end of the arc, pointing on counterclockwise */
    const head = new Mesh(keep(new ConeGeometry(3.6, 7, 20)), arcMat);
    head.position.set(12 * Math.cos(END), 12 * Math.sin(END), 0);
    head.rotation.z = END;
    ring.add(arc, head);
    model.add(washer, hex, post, housing, rod, ferrule, btn, ring);
    /* winding direction seen from the front: strings meet the post on the
       side facing the centre line, so pulling the string tighter turns the
       post counterclockwise on the upper row and clockwise on the lower */
    posts.push({ post, btn, ring, arc, head, arcMat, wind: up ? 1 : -1, angle: 0, show: 0 });
  });

  /* ---------- strings ---------- */
  const strings = [];
  const blur = keep(blurTex());
  const nutTop = 6.4;
  const tree = L.tree ? { x: 210, y: [] } : null;
  for (let i = 0; i < 6; i++) {
    const p = P[i], r = geom.GAUGE[i] * 0.42, wound = geom.WOUND[i];
    const yN = geom.nutY(i);
    const mat = keep(new MeshStandardMaterial({ color: wound ? 0xc9c0b0 : 0xe2e2e2, metalness: 1, roughness: wound ? 0.42 : 0.2, emissive: 0x000000 }));
    const bumps = [];
    if (wound) mat.bumpScale = 0.8;
    /* where the string leaves the nut and touches the post (tangent point) */
    const R = 2.8 + r, pc = new Vector3(p.x, -p.y, 0);
    const N = V(NUT + 1, yN, nutTop + r);
    const d = Math.hypot(N.x - pc.x, N.y - pc.y), phi = Math.atan2(N.y - pc.y, N.x - pc.x);
    const wind = p.side < 0 ? 1 : -1, a0 = phi + wind * Math.acos(R / d);
    const zc = 6.2 - i % 3 * 0.4;
    const C = new Vector3(pc.x + R * Math.cos(a0), pc.y + R * Math.sin(a0), zc);
    const pts = [V(-260, yN, 4 + 3.2 + r), N];
    if (tree && i >= 4) { const t = (tree.x - N.x) / (C.x - N.x), ty = N.y + (C.y - N.y) * t; tree.y.push(ty); pts.push(new Vector3(tree.x, ty, 2.4 + r)); }
    pts.push(C);
    const group = new Group();
    let speaking = null;
    for (let k = 0; k + 1 < pts.length; k++) {
      const a = pts[k], b = pts[k + 1], len = a.distanceTo(b);
      const g = new CylinderGeometry(r, r, len, 10, 1, true);
      const m = wound ? mat.clone() : mat;
      if (wound) { const bt = keep(stripes(1, '#555')); bt.repeat.set(1, len / 1.1); m.bumpMap = bt; bumps.push(m); keep(m); }
      const o = mesh(g, m, { receive: false });
      o.position.copy(a).add(b).multiplyScalar(0.5);
      o.quaternion.copy(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), b.clone().sub(a).normalize()));
      group.add(o);
      if (!k) speaking = { a, b, len };
    }
    /* the coils around the post, then the cut end poking out of its hole */
    const helix = new TubeGeometry(new Helix(pc.x, pc.y, R, a0, wind, 2.3, zc, 2.6), 90, r, 8, false);
    group.add(mesh(helix, mat, { receive: false }));
    const endA = a0 + Math.PI, stub = mesh(new CylinderGeometry(r * 0.9, r * 0.9, 5, 8), mat, { receive: false });
    stub.position.set(pc.x + (R + 2) * Math.cos(endA), pc.y + (R + 2) * Math.sin(endA), 5.2);
    stub.rotation.z = endA - Math.PI / 2;
    group.add(stub);
    /* motion blur of the vibrating length over the fretboard */
    const ghost = new Mesh(keep(new PlaneGeometry(speaking.len, 1)), keep(new MeshBasicMaterial({
      map: blur, color: wound ? 0xd8cfc0 : 0xf2f2f2, transparent: true, opacity: 0, depthWrite: false, toneMapped: false,
    })));
    ghost.position.copy(speaking.a).add(speaking.b).multiplyScalar(0.5);
    ghost.position.z += 0.3;
    model.add(group, ghost);
    strings.push({ mat, bumps, ghost, glow: 0, color: new Color(0), amp: 0, phase: Math.random() * 6 });
  }

  /* string tree */
  if (tree) {
    /* a short bar across the two thin strings, on a screw */
    const [ya, yb] = tree.y, my = (ya + yb) / 2;
    const bar = mesh(new CylinderGeometry(2.4, 2.4, Math.abs(yb - ya) + 8, 20), chrome);
    bar.position.set(tree.x, my, 4.6);
    const screw = mesh(new CylinderGeometry(1.5, 1.5, 4.4, 12), chrome);
    screw.rotation.x = Math.PI / 2; screw.position.set(tree.x, my, 2.2);
    model.add(bar, screw);
  }

  /* table under the guitar: only its shadow is drawn */
  const floor = mesh(new PlaneGeometry(3000, 3000), keep(new ShadowMaterial({ opacity: 0.32 })), { cast: false });
  floor.position.set(cx, -cy, BACK - 22);
  scene.add(floor);

  /* ---------- sizing ---------- */
  let cw = 0, ch = 0;
  function fit() {
    const sr = svg.getBoundingClientRect(), hr = host.getBoundingClientRect();
    if (!sr.width) return;
    canvas.style.left = (sr.left - hr.left) + 'px';
    canvas.style.top = (sr.top - hr.top) + 'px';
    if (sr.width !== cw || sr.height !== ch) {
      cw = sr.width; ch = sr.height;
      renderer.setSize(cw, ch, true);
      camera.aspect = cw / ch;
      camera.updateProjectionMatrix();
    }
    dirty = true;
  }
  const ro = new ResizeObserver(fit);
  ro.observe(svg); ro.observe(host);

  /* ---------- tilt: a fixed three-quarter pose, plus parallax with the pointer on desktop ---------- */
  const base = { x: -0.2, y: 0.16 };
  const tilt = { x: base.x, y: base.y }, aim = { x: base.x, y: base.y };
  const onMove = e => {
    if (e.pointerType !== 'mouse' || reduced()) return;
    aim.x = base.x + (e.clientY / innerHeight - 0.5) * 0.12;
    aim.y = base.y + (e.clientX / innerWidth - 0.5) * 0.16;
  };
  addEventListener('pointermove', onMove);

  /* labels follow the buttons on screen */
  let keys = [], stringEls = [];
  const shift = [];
  const tmp = new Vector3();
  function placeKeys() {
    keys.forEach((k, i) => {
      posts[i].btn.getWorldPosition(tmp).project(camera);
      const sx = vx + (tmp.x + 1) / 2 * vw, sy = vy + (1 - tmp.y) / 2 * vh;
      const dx = sx - P[i].x, dy = sy - P[i].btn;
      if (!shift[i] || Math.abs(shift[i][0] - dx) > 0.05 || Math.abs(shift[i][1] - dy) > 0.05) {
        shift[i] = [dx, dy];
        k.setAttribute('transform', `translate(${dx.toFixed(2)} ${dy.toFixed(2)})`);
      }
    });
  }

  /* tapping a button in the model taps its key */
  let dirty = true, last = 0, lost = false;
  const onContextLost = e => { e.preventDefault(); lost = true; if (onLost) onLost(); };
  canvas.addEventListener('webglcontextlost', onContextLost);

  function frame(info, now) {
    if (lost) return;
    const dt = Math.min(0.05, (now - (last || now)) / 1000);
    last = now;
    let moving = false;
    tilt.x += (aim.x - tilt.x) * Math.min(1, dt * 6);
    tilt.y += (aim.y - tilt.y) * Math.min(1, dt * 6);
    if (Math.abs(aim.x - tilt.x) + Math.abs(aim.y - tilt.y) > 1e-4) moving = true;
    pivot.rotation.set(tilt.x, tilt.y, 0);

    const still = reduced();
    strings.forEach((s, i) => {
      const cls = stringEls[i] ? stringEls[i].getAttribute('class') || '' : '';
      const sel = cls.includes('sel'), good = cls.includes('good');
      const want = sel ? 1 : good ? 0.55 : 0;
      const col = good ? OK : info.far && sel ? OFF : AMBER;
      if (Math.abs(s.glow - want) > 0.003 || !s.color.equals(col)) {
        s.glow += (want - s.glow) * Math.min(1, dt * 8);
        s.color.lerp(col, Math.min(1, dt * 8));
        const e = s.color.clone().multiplyScalar(s.glow * 0.9);
        s.mat.emissive.copy(e); s.bumps.forEach(m => m.emissive.copy(e));
        moving = true;
      }
      /* the plucked string shivers: show its blur over the fretboard */
      const ring = info.ringing && (sel || (info.strum && info.level > 0.15));
      const ampWant = ring ? Math.max(0, info.level - 0.12) * 7 : 0;
      s.amp += (ampWant - s.amp) * Math.min(1, dt * (ampWant > s.amp ? 14 : 3));
      if (s.amp > 0.02 || s.ghost.material.opacity > 0) {
        const wob = still ? 1 : 0.8 + 0.2 * Math.sin(now / 1000 * 31 + s.phase);
        s.ghost.scale.y = Math.max(0.01, (geom.GAUGE[i] * 0.84 + s.amp * 2.4) * wob);
        s.ghost.material.opacity = Math.min(0.75, s.amp * 0.35);
        if (s.amp <= 0.02) s.ghost.material.opacity = 0;
        moving = true;
      }
    });

    posts.forEach((p, i) => {
      const on = info.string === i && info.turn !== 0;
      const want = on ? 1 : 0;
      if (p.show !== want) {
        p.show += Math.sign(want - p.show) * Math.min(Math.abs(want - p.show), dt * 5);
        p.arcMat.opacity = p.show * 0.95;
        moving = true;
      }
      if (on) {
        p.arcMat.color.copy(info.far ? OFF : AMBER);
        const dir = info.turn * p.wind;      /* +1 counterclockwise */
        p.ring.scale.set(1, dir, 1);          /* mirror the arrow for clockwise */
        if (!still) {
          p.angle += dir * dt * 1.4;
          p.post.rotation.z = p.angle;
          p.ring.rotation.z = dir * ((now / 1000 * 1.6) % (Math.PI * 2)); /* sweep with the arrow */
          moving = true;
        }
      }
    });

    if (moving || dirty) {
      renderer.render(scene, camera);
      placeKeys();
      dirty = false;
    }
  }

  function bind(k, s) { keys = k; stringEls = s; shift.length = 0; dirty = true; fit(); }

  function dispose() {
    canvas.removeEventListener('webglcontextlost', onContextLost);
    ro.disconnect();
    removeEventListener('pointermove', onMove);
    scene.traverse(o => { if (o.isMesh) { o.geometry.dispose(); } });
    disposables.forEach(x => x.dispose && x.dispose());
    if (scene.environment) scene.environment.dispose();
    renderer.dispose();
    if (!lost) renderer.forceContextLoss();
    canvas.remove();
    host.classList.remove('has3d');
    keys.forEach(k => k.removeAttribute('transform'));
  }

  fit();
  return { type, bind, frame, dispose };
}

window.Head3D = { create, error: '' };
