// The three.js world: grey-box objects (with an articulated mannequin), ground, helpers and looks.
import * as THREE from 'three';
import { CATALOG, GROUNDS } from '../core/model.js';
import { evaluate, keyWorldPos, takes, sceneAt, outputAt, objectState } from '../core/evaluate.js';

export const LAYER_CONTENT = 0;
export const LAYER_HELPERS = 1;
const RED = 0xe10600;

// ---------- materials per look ----------
function makeMats(base = 0x9a9a9a) {
  return {
    grey: new THREE.MeshStandardMaterial({ color: base, roughness: 0.85, metalness: 0 }),
    sketch: new THREE.MeshBasicMaterial({ color: 0xffffff, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }),
  };
}

export const depthMaterial = new THREE.ShaderMaterial({
  uniforms: { far: { value: 60 } },
  vertexShader: 'varying float vZ; void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vZ = -mv.z; gl_Position = projectionMatrix * mv; }',
  fragmentShader: 'uniform float far; varying float vZ; void main(){ float d = clamp(vZ / far, 0.0, 1.0); float c = pow(1.0 - d, 1.4); gl_FragColor = vec4(vec3(c), 1.0); }',
  side: THREE.DoubleSide,
});

function addEdges(mesh) {
  const eg = new THREE.EdgesGeometry(mesh.geometry, 28);
  const line = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0x111111 }));
  line.userData.sketchOnly = true;
  line.visible = false;
  mesh.add(line);
}

function partMesh(pt, mats) {
  let g;
  if (pt.shape === 'box') g = new THREE.BoxGeometry(pt.size[0], pt.size[1], pt.size[2]);
  else if (pt.shape === 'cyl') g = new THREE.CylinderGeometry(pt.size[0], pt.size[0], pt.size[1], 20);
  else if (pt.shape === 'cone') g = new THREE.ConeGeometry(pt.size[0], pt.size[1], 20);
  else g = new THREE.SphereGeometry(pt.size[0], 20, 14);
  const m = new THREE.Mesh(g, mats.grey);
  m.userData.mats = mats;
  m.castShadow = true; m.receiveShadow = true;
  if (pt.scale) m.scale.set(...pt.scale);
  if (pt.rot) m.rotation.set(...pt.rot.map((d) => (d * Math.PI) / 180));
  addEdges(m);
  if (pt.wheel) {
    const holder = new THREE.Group();
    holder.position.set(...pt.at);
    holder.add(m);
    holder.userData.wheel = pt.size[0];
    return holder;
  }
  m.position.set(...pt.at);
  return m;
}

// ---------- mannequin ----------
function limb(len, r, mats) {
  const g = new THREE.CapsuleGeometry(r, Math.max(0.01, len - 2 * r), 4, 10);
  g.translate(0, -len / 2, 0);
  const m = new THREE.Mesh(g, mats.grey);
  m.userData.mats = mats; m.castShadow = true;
  addEdges(m);
  return m;
}
function joint(parent, x, y, z) { const j = new THREE.Group(); j.position.set(x, y, z); parent.add(j); return j; }

export function buildMannequin(mats) {
  const root = new THREE.Group();
  const hips = joint(root, 0, 0.95, 0);
  const pelvis = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.16, 0.2), mats.grey); pelvis.userData.mats = mats; pelvis.castShadow = true; addEdges(pelvis); hips.add(pelvis);
  const spine = joint(hips, 0, 0.08, 0);
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.5, 0.21), mats.grey); torso.position.y = 0.27; torso.userData.mats = mats; torso.castShadow = true; addEdges(torso); spine.add(torso);
  const neck = joint(spine, 0, 0.55, 0);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.115, 18, 12), mats.grey); head.scale.set(0.9, 1.1, 1); head.position.y = 0.14; head.userData.mats = mats; head.castShadow = true; addEdges(head); neck.add(head);
  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.04, 0.06), mats.grey); nose.position.set(0, 0.13, 0.11); nose.userData.mats = mats; neck.add(nose);
  const shL = joint(spine, 0.23, 0.48, 0), shR = joint(spine, -0.23, 0.48, 0);
  const uaL = limb(0.3, 0.05, mats), uaR = limb(0.3, 0.05, mats); shL.add(uaL); shR.add(uaR);
  const elL = joint(shL, 0, -0.3, 0), elR = joint(shR, 0, -0.3, 0);
  elL.add(limb(0.3, 0.045, mats)); elR.add(limb(0.3, 0.045, mats));
  const hipL = joint(hips, 0.1, -0.05, 0), hipR = joint(hips, -0.1, -0.05, 0);
  hipL.add(limb(0.44, 0.07, mats)); hipR.add(limb(0.44, 0.07, mats));
  const knL = joint(hipL, 0, -0.44, 0), knR = joint(hipR, 0, -0.44, 0);
  knL.add(limb(0.44, 0.06, mats)); knR.add(limb(0.44, 0.06, mats));
  const ftL = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.06, 0.24), mats.grey); ftL.position.set(0, -0.46, 0.06); ftL.userData.mats = mats; knL.add(ftL);
  const ftR = ftL.clone(); knR.add(ftR);
  root.userData.rig = { hips, spine, neck, shL, shR, elL, elR, hipL, hipR, knL, knR };
  return root;
}

export function poseMannequin(root, pose, dist, speed) {
  const r = root.userData.rig;
  if (!r) return;
  for (const k of Object.keys(r)) r[k].rotation.set(0, 0, 0);
  r.hips.position.y = 0.95; r.hips.rotation.set(0, 0, 0);
  r.shL.rotation.z = 0.08; r.shR.rotation.z = -0.08;
  r.elL.rotation.x = -0.15; r.elR.rotation.x = -0.15;
  const run = pose === 'run';
  if (pose === 'walk' || run) {
    const stride = run ? 2.6 : 1.5;
    const ph = (dist / stride) * Math.PI * 2;
    const amp = run ? 0.85 : 0.45;
    const sw = Math.sin(ph);
    r.hipL.rotation.x = -sw * amp; r.hipR.rotation.x = sw * amp;
    r.knL.rotation.x = Math.max(0, Math.sin(ph + 1.2)) * (run ? 1.6 : 0.7);
    r.knR.rotation.x = Math.max(0, Math.sin(ph + Math.PI + 1.2)) * (run ? 1.6 : 0.7);
    r.shL.rotation.x = sw * amp * 0.9; r.shR.rotation.x = -sw * amp * 0.9;
    r.elL.rotation.x = run ? -1.4 : -0.3; r.elR.rotation.x = run ? -1.4 : -0.3;
    r.spine.rotation.x = run ? 0.28 : 0.05;
    r.hips.position.y = 0.95 - (run ? 0.06 : 0.02) + Math.abs(Math.cos(ph)) * (run ? 0.07 : 0.03);
  } else if (pose === 'sit') {
    r.hips.position.y = 0.5;
    r.hipL.rotation.x = r.hipR.rotation.x = -1.5;
    r.knL.rotation.x = r.knR.rotation.x = 1.5;
    r.shL.rotation.x = r.shR.rotation.x = -0.5; r.elL.rotation.x = r.elR.rotation.x = -0.9;
  } else if (pose === 'crouch') {
    r.hips.position.y = 0.58;
    r.hipL.rotation.x = -1.6; r.hipR.rotation.x = -0.9;
    r.knL.rotation.x = 2.1; r.knR.rotation.x = 2.2;
    r.spine.rotation.x = 0.55; r.shL.rotation.x = r.shR.rotation.x = -0.6; r.elL.rotation.x = r.elR.rotation.x = -0.6;
  } else if (pose === 'point') {
    r.shR.rotation.x = -1.5; r.elR.rotation.x = 0; r.neck.rotation.y = -0.15;
  } else if (pose === 'arms-up') {
    r.shL.rotation.x = r.shR.rotation.x = -2.9; r.elL.rotation.x = r.elR.rotation.x = -0.1;
    r.hipL.rotation.x = -0.5; r.knL.rotation.x = 0.9; r.hipR.rotation.x = 0.3; r.knR.rotation.x = 0.4;
  } else if (pose === 'fight') {
    r.hipL.rotation.x = -0.3; r.hipR.rotation.x = 0.25; r.knL.rotation.x = 0.35; r.knR.rotation.x = 0.3; r.hips.position.y = 0.9;
    r.shL.rotation.x = r.shR.rotation.x = -0.9; r.elL.rotation.x = r.elR.rotation.x = -1.9; r.spine.rotation.x = 0.12;
  } else if (pose === 'fall') {
    r.hips.position.y = 0.16; r.hips.rotation.x = -1.45;
    r.shL.rotation.z = 1.2; r.shR.rotation.z = -1.2; r.hipL.rotation.z = 0.2; r.hipR.rotation.z = -0.2;
  }
}

// ---------- world ----------
export class World {
  constructor() {
    this.scene = new THREE.Scene();
    this.content = new THREE.Group();
    this.helpers = new THREE.Group();
    this.scene.add(this.content, this.helpers);
    this.objects = new Map();
    this.sig = '';
    this.pathsVersion = -1;
    this.look = 'grey';

    const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1.4);
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(30, 60, 25);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -60, right: 60, top: 60, bottom: -60, near: 1, far: 200 });
    this.sun = sun;
    this.content.add(hemi, sun, sun.target);

    this.groundMats = makeMats(0x8d8d8d);
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), this.groundMats.grey);
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.ground.userData.mats = this.groundMats;
    this.ground.userData.ground = true;
    this.content.add(this.ground);
    this.grid = new THREE.GridHelper(400, 200, 0x666666, 0x777777);
    this.grid.material.transparent = true; this.grid.material.opacity = 0.35;
    this.grid.position.y = 0.005;
    this.content.add(this.grid);
    this.sketchGrid = new THREE.GridHelper(400, 100, 0xbbbbbb, 0xdddddd);
    this.sketchGrid.position.y = 0.01; this.sketchGrid.visible = false;
    this.content.add(this.sketchGrid);

    // camera rig marker (helpers)
    this.camMarker = this.makeCameraMarker();
    this.helpers.add(this.camMarker);
    this.pathGroup = new THREE.Group();
    this.helpers.add(this.pathGroup);
    this.handles = [];
    this.helpers.traverse((o) => o.layers.set(LAYER_HELPERS));
  }

  makeCameraMarker() {
    const g = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: RED });
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.22, 0.4), mat);
    body.position.z = 0.2;
    g.add(body);
    const pts = [];
    const w = 0.8, h = 0.45, d = 1.4;
    const c = [[w, h, -d], [-w, h, -d], [-w, -h, -d], [w, -h, -d]];
    for (const q of c) pts.push(0, 0, 0, ...q);
    for (let i = 0; i < 4; i++) pts.push(...c[i], ...c[(i + 1) % 4]);
    pts.push(-0.3, h + 0.05, -d, 0, h + 0.35, -d, 0, h + 0.35, -d, 0.3, h + 0.05, -d); // up marker
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    g.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: RED })));
    this.frustum = g.children[1];
    return g;
  }

  setLook(look) {
    this.look = look;
    const sk = look === 'sketch';
    this.scene.overrideMaterial = null;
    this.content.traverse((o) => {
      if (o.userData.sketchOnly) o.visible = sk;
      if (o.isMesh && o.userData.mats) o.material = sk ? o.userData.mats.sketch : o.userData.mats.grey;
    });
    this.grid.visible = look === 'grey';
    this.sketchGrid.visible = sk;
  }

  bg() { return this.look === 'sketch' ? 0xffffff : this.look === 'depth' ? 0x000000 : 0xd6d6d6; }

  syncObjects(p) {
    const sig = p.objects.map((o) => `${o.id}:${o.type}:${o.scale.join(',')}`).join('|') + '|' + p.world.ground;
    if (sig === this.sig) return;
    this.sig = sig;
    for (const [, g] of this.objects) this.content.remove(g);
    this.objects.clear();
    const gc = GROUNDS[p.world.ground]?.color || '#8d8d8d';
    this.groundMats.grey.color.set(gc);
    for (const o of p.objects) {
      const mats = makeMats(o.type === 'water' ? 0x7f8c95 : 0x9a9a9a);
      let g;
      if (o.type === 'person') g = buildMannequin(mats);
      else {
        g = new THREE.Group();
        for (const pt of (CATALOG[o.type] || CATALOG.box).parts) g.add(partMesh(pt, mats));
      }
      const outer = new THREE.Group();
      outer.add(g);
      g.scale.set(...o.scale);
      outer.userData.objId = o.id;
      outer.userData.inner = g;
      outer.traverse((m) => { m.userData.objId = o.id; });
      this.objects.set(o.id, outer);
      this.content.add(outer);
    }
    this.setLook(this.look);
  }

  // Place everything at output time t.
  update(p, t) {
    this.syncObjects(p);
    const ev = evaluate(p, t);
    for (const o of p.objects) {
      const g = this.objects.get(o.id);
      const st = ev.objects[o.id];
      if (!g || !st) continue;
      g.position.set(...st.pos);
      g.rotation.set(0, (st.rotY * Math.PI) / 180, 0);
      const inner = g.userData.inner;
      if (o.type === 'person') poseMannequin(inner, st.pose, st.dist, st.speed);
      else inner.traverse((c) => { if (c.userData.wheel) c.rotation.x = st.dist / c.userData.wheel; });
    }
    const c = ev.camera;
    this.camMarker.position.set(...c.pos);
    this.camMarker.quaternion.set(...c.quat);
    return ev;
  }

  // Camera path lines (per take), subject paths and key handles.
  rebuildPaths(p, sel) {
    for (const c of [...this.pathGroup.children]) { this.pathGroup.remove(c); c.geometry?.dispose?.(); }
    this.handles = [];
    const fps = 24;
    for (const tk of takes(p)) {
      const pts = [];
      for (let t = tk.start; t <= tk.end - 0.005; t += 1 / fps) {
        const c = evaluate(p, t).camera;
        pts.push(new THREE.Vector3(...c.pos));
      }
      if (pts.length > 1) {
        const ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: RED }));
        this.pathGroup.add(ln);
      }
    }
    const hg = new THREE.SphereGeometry(0.28, 14, 10);
    for (const k of p.camera.keys) {
      const isSel = sel?.kind === 'camkey' && sel.id === k.id;
      const m = new THREE.Mesh(hg, new THREE.MeshBasicMaterial({ color: isSel ? 0xffffff : RED, depthTest: false, transparent: true, opacity: 0.95 }));
      m.renderOrder = 10;
      m.position.set(...keyWorldPos(p, k));
      if (isSel) m.scale.setScalar(1.35);
      m.userData.handle = { kind: 'camkey', id: k.id };
      this.pathGroup.add(m); this.handles.push(m);
    }
    // subject paths
    const bg = new THREE.BoxGeometry(0.34, 0.34, 0.34);
    for (const o of p.objects) {
      if (o.keys.length < 2) continue;
      const s0 = o.keys[0].s, s1 = o.keys[o.keys.length - 1].s;
      const pts = [];
      for (let s = s0; s <= s1 + 1e-6; s += Math.max(0.04, (s1 - s0) / 300)) { const st = objectState(o, s); pts.push(new THREE.Vector3(st.pos[0], st.pos[1] + 0.05, st.pos[2])); }
      const ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineDashedMaterial({ color: 0x333333, dashSize: 0.6, gapSize: 0.4 }));
      ln.computeLineDistances();
      this.pathGroup.add(ln);
      o.keys.forEach((k, i) => {
        const isSel = sel?.kind === 'objkey' && sel.id === o.id && sel.index === i;
        const m = new THREE.Mesh(bg, new THREE.MeshBasicMaterial({ color: isSel ? 0xe10600 : 0x222222, depthTest: false, transparent: true, opacity: 0.9 }));
        m.renderOrder = 9;
        m.position.set(k.pos[0], k.pos[1] + 0.2, k.pos[2]);
        m.userData.handle = { kind: 'objkey', id: o.id, index: i };
        this.pathGroup.add(m); this.handles.push(m);
      });
    }
    this.pathGroup.traverse((o) => o.layers.set(LAYER_HELPERS));
  }
}

export { sceneAt, outputAt };
