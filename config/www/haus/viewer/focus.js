/*
 * Look where something happens: when a sensor reports a change, the camera
 * turns to it - a window from outside, a device in its room from above with
 * the house cut open over it. A leak sensor that reads wet blinks red (also
 * with the mode switched off: that is an alarm, not a view).
 *
 * What counts as a change and in which order the views come is changes.js;
 * this file only turns entities into components and moves the camera.
 *
 * The camera position is searched, not configured: from the component rays go
 * out in many directions, and the first one that is free for the whole
 * distance is where the camera goes. That finds the outside for a window (the
 * room behind it ends at the opposite wall), and the room side of a wall for a
 * thermostat on it, without the viewer having to know rooms or mounting sides.
 */
import * as THREE from "three";
import { byGid, meta, model, readings } from "haus/state.js";
import { camera, controls, invalidate, renderer, scene } from "haus/scene.js";
import { applyClip, clipInput } from "haus/section.js";
import { entitiesOf, onReadings, readsOpen, windowState } from "haus/readings.js";
import { ownMaterials, restore } from "haus/selection.js";
import { walking } from "haus/walk.js";
import { roomAt } from "haus/neon.js";
import { Queue, Watch } from "haus/changes.js";

const $ = (id) => document.getElementById(id);
const onBox = $("focusOn");
const readingsBox = $("focusReadings");
const statusEl = $("focusStatus");

const FACADE_DIST = 13;     // m, camera in front of a window: the whole wall in view
const ROOM_DIST = 3.2;      // m, camera above a device: close enough to read its label
const CLIP_ABOVE = 0.6;     // m, the section above the device's top
const FLIGHT_S = 1.8;
const BLINK_MS = 450;
const ALARM = 0xff1a1a;

const watch = new Watch();
const queue = new Queue({ dwell: 20, idle: 10, maxAge: 120 });
const now = () => performance.now() / 1000;
let userAt = -Infinity;
let keptClip = null;        // section before the first focus, back when switched off

// ------------------------------------------------------------ Switches
const KEY = "housemodel.focus";
try {
  const s = JSON.parse(localStorage.getItem(KEY) ?? "null");
  if (s) { onBox.checked = !!s.on; readingsBox.checked = s.readings !== false; }
} catch {}
// `?fokus=1` / `?fokus_messwerte=0` at the URL - set by the Home Assistant card
// (`fokus: true`, `fokus_messwerte: false`) - wins over what the browser
// remembers, on every load: a wall tablet then needs no tapping in the sidebar
// and survives cleared site data. Changed by hand, it holds until the reload.
const params = new URLSearchParams(location.search);
const flag = (name) => {
  const v = params.get(name);
  return v == null ? null : !/^(0|false|nein|aus|off)$/i.test(v);
};
if (flag("fokus") != null) onBox.checked = flag("fokus");
if (flag("fokus_messwerte") != null) readingsBox.checked = flag("fokus_messwerte");
function store() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ on: onBox.checked, readings: readingsBox.checked }));
  } catch {}
}
onBox.onchange = () => {
  store();
  if (!onBox.checked) {
    queue.clear();
    flight++;
    if (keptClip != null) { clipInput.value = keptClip; applyClip(); keptClip = null; }
  }
  status();
};
readingsBox.onchange = store;

// The user's own hand on the camera stops a flight and holds the next view
// back for a while (Queue `idle`). Only on the canvas: the sidebar is not the
// camera.
for (const type of ["pointerdown", "wheel"]) {
  renderer.domElement.addEventListener(type, () => { userAt = now(); flight++; },
                                       { passive: true });
}

// ------------------------------------------------------------ Entities
// entity -> {role, gids}. Contact and tilt become "Fenster": what changes is
// the window, and the window state needs both (readings.js windowState).
let indexed = null;
let byEntity = new Map();
function index() {
  if (indexed === meta) return byEntity;
  indexed = meta;
  byEntity = new Map();
  for (const gid of Object.keys(meta)) {
    for (const [role, entity] of entitiesOf(gid)) {
      const r = role === "Kontakt" || role === "Neigung" ? "Fenster" : role;
      if (!byEntity.has(entity)) byEntity.set(entity, { role: r, gids: [] });
      const e = byEntity.get(entity);
      if (!e.gids.includes(gid)) e.gids.push(gid);
    }
  }
  return byEntity;
}

const isOpening = (gid) => /^Ifc(Window|Door)$/.test(meta[gid]?.typ ?? "");
// The window itself, not the contact sensor in its corner - both carry the entity.
const mainGid = (gids) => gids.find(isOpening) ?? gids[0];

function valueOf({ role, gids }, entity) {
  if (role === "Fenster") return windowState(mainGid(gids));
  const r = readings.get(entity);
  if (!r || /^(unavailable|unknown|—|)$/i.test(r.value)) return null;
  if (role === "Wasser") return readsOpen(r.value);
  return parseFloat(r.value.replace(",", "."));
}

onReadings((entities) => {
  const idx = index();
  const seen = new Set();
  const wet = new Set();
  for (const [entity, e] of idx) {
    if (e.role === "Wasser" && readsOpen(readings.get(entity)?.value)) {
      for (const g of e.gids) wet.add(g);
    }
  }
  for (const entity of entities) {
    const e = idx.get(entity);
    if (!e) continue;
    const key = [...e.gids].sort().join(",");
    const watchKey = e.role === "Fenster" ? key : entity;
    if (seen.has(watchKey)) continue;
    seen.add(watchKey);
    // Watched also with the mode off: switched on later, it must not take
    // a change from an hour ago for news.
    const ch = watch.see(watchKey, e.role, valueOf(e, entity));
    if (!ch || !onBox.checked) continue;
    if (ch.kind === "reading" && !readingsBox.checked) continue;
    queue.push({ key, kind: ch.kind, gids: e.gids, role: e.role,
                 before: ch.before, after: ch.after }, now());
  }
  setBlink(wet);
  tick();
});

// ------------------------------------------------------------ Blinking
const blinking = new Map();   // gid -> halo mesh
let blinkTimer = null;
let blinkOn = false;

function paint(gid, on) {
  for (const mesh of byGid.get(gid) ?? []) {
    for (const m of ownMaterials(mesh)) {
      if (!m.emissive) continue;
      if (on) { m.emissive.setHex(ALARM); m.emissiveIntensity = 1.2; } else restore(m);
    }
  }
  const halo = blinking.get(gid);
  if (halo) halo.visible = on;
}

// A leak sensor is 8 cm; from across the room the blinking alone is easy to
// miss. The halo is drawn through walls, so it shows where to look even
// before the camera got there.
function haloFor(gid) {
  const box = new THREE.Box3();
  for (const mesh of byGid.get(gid) ?? []) box.expandByObject(mesh);
  if (box.isEmpty()) return null;
  const halo = new THREE.Mesh(
    new THREE.SphereGeometry(0.22, 24, 16),
    new THREE.MeshBasicMaterial({ color: ALARM, transparent: true, opacity: 0.35,
                                  depthTest: false, depthWrite: false }));
  halo.position.copy(box.getCenter(new THREE.Vector3()));
  halo.renderOrder = 10;
  halo.visible = false;
  scene.add(halo);
  return halo;
}

function setBlink(gids) {
  for (const [gid, halo] of blinking) {
    if (gids.has(gid)) continue;
    blinking.delete(gid);
    paint(gid, false);
    if (halo) { scene.remove(halo); halo.geometry.dispose(); halo.material.dispose(); }
  }
  for (const gid of gids) if (!blinking.has(gid)) blinking.set(gid, haloFor(gid));
  if (blinking.size && !blinkTimer) {
    blinkTimer = setInterval(() => {
      blinkOn = !blinkOn;
      for (const gid of blinking.keys()) paint(gid, blinkOn);
      invalidate();
    }, BLINK_MS);
  } else if (!blinking.size && blinkTimer) {
    clearInterval(blinkTimer);
    blinkTimer = null;
  }
}

// ------------------------------------------------------------ Camera
// Positions as in tour.js: `az` 0 = seen from the south (+z), 90 = from the
// east (+x), `el` the elevation, `r` the distance to `target`.
function current() {
  const d = camera.position.clone().sub(controls.target);
  const r = d.length();
  return {
    az: THREE.MathUtils.radToDeg(Math.atan2(d.x, d.z)),
    el: THREE.MathUtils.radToDeg(Math.asin(d.y / r)),
    r, target: controls.target.clone(),
  };
}
function direction(az, el) {
  const a = THREE.MathUtils.degToRad(az), e = THREE.MathUtils.degToRad(el);
  return new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e));
}
function place({ az, el, r, target }) {
  camera.position.copy(target).addScaledVector(direction(az, el), r);
  controls.target.copy(target);
  camera.near = r / 500; camera.far = Math.max(r * 12, 200);
  camera.updateProjectionMatrix();
  controls.update();
  invalidate();
}

const ray = new THREE.Raycaster();
const STRUCTURE = /^Ifc(Wall|Slab|Roof|Covering|Window|Door|Stair|Railing|Column|Beam|Chimney|Footing)/;
const CEILING = /^Ifc(Slab|Roof|Covering)/;
export function viewFor(gids) {
  const box = new THREE.Box3();
  for (const gid of gids) for (const mesh of byGid.get(gid) ?? []) box.expandByObject(mesh);
  if (box.isEmpty() || !model) return null;
  const outside = gids.some(isOpening);
  const target = box.getCenter(new THREE.Vector3());
  // Readings stand 0.30 m above the device (below with `label: unten`,
  // readings.js): aim between the two, so both are in the picture.
  const below = meta[mainGid(gids)]?.psets?.Pset_Sensorlage?.Label === "unten";
  if (!outside) target.y += below ? -0.15 : 0.15;

  const mine = new Set(gids);
  const visible = [];
  model.traverse((o) => {
    if (o.isMesh && o.visible && o.material?.visible !== false && !mine.has(o.userData.gid)) {
      visible.push(o);
    }
  });

  // A window is seen whole from outside. A device inside gets everything above
  // it cut away - walls, ceiling, the storey above, the roof: the section goes
  // CLIP_ABOVE over the device, but never higher than just under the ceiling
  // or roof straight above it (a thermostat at 2 m would keep its ceiling).
  const top = parseFloat(clipInput.max);
  let clipY = top;
  if (!outside) {
    ray.set(new THREE.Vector3(target.x, box.max.y, target.z), new THREE.Vector3(0, 1, 0));
    ray.far = CLIP_ABOVE + 0.05;
    const ceiling = ray.intersectObjects(visible.filter(
      (o) => CEILING.test(meta[o.userData.gid]?.typ ?? "")), false)[0];
    clipY = Math.min(top, box.max.y + CLIP_ABOVE,
                     ceiling ? Math.max(ceiling.point.y - 0.02, box.max.y + 0.05) : Infinity);
  }
  const dist = outside ? FACADE_DIST : ROOM_DIST;
  const elevations = outside ? [20, 30, 12, 40] : [50, 40, 60, 30, 70, 82];
  // A flat component (window, device on a wall) is looked at face on: both
  // normals of its thin side first - the one into the wall or the room behind
  // the window is blocked anyway. Anything else: of two free directions the
  // one that turns the house less.
  const from = current();
  const size = box.getSize(new THREE.Vector3());
  const flat = Math.min(size.x, size.z) < 0.6 * Math.max(size.x, size.z);
  const normal = size.x < size.z ? 90 : 0;
  const bases = flat ? [normal, normal + 180] : [from.az];
  const apart = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180);
  const azimuths = [];
  for (let a = 0; a < 360; a += 15) azimuths.push(Math.round(from.az / 15) * 15 + a);
  if (!flat) azimuths.push(from.az);
  azimuths.sort((a, b) =>
    Math.min(...bases.map((x) => apart(a, x))) - Math.min(...bases.map((x) => apart(b, x)))
    || apart(a, from.az) - apart(b, from.az));

  // What stands over the device (the leak sensor under the washbasin cabinet)
  // blocks every direction; it is looked through - the halo shows the device
  // behind it. Never the building itself, or a camera could end up behind the
  // wall a sensor hangs on.
  const column = new THREE.Box3(target.clone().setY(box.min.y).addScalar(-0.02),
                                target.clone().setY(clipY).addScalar(0.02));
  const meshes = visible.filter((o) => STRUCTURE.test(meta[o.userData.gid]?.typ ?? "")
    || !new THREE.Box3().setFromObject(o).intersectsBox(column));
  let best = null;
  // Direction before height: face on at a steeper angle beats a low but
  // oblique view.
  for (const az of azimuths) {
    for (const el of elevations) {
      ray.set(target, direction(az, el));
      ray.far = dist;
      // The raycaster knows nothing of the section; what lies above it is not
      // there for the eye either.
      const hit = ray.intersectObjects(meshes, false).find((h) => h.point.y <= clipY + 1e-3);
      if (!hit) return { az, el, r: dist, target, clipY };
      if (!best || hit.distance > best.clear) best = { az, el, clear: hit.distance };
    }
  }
  // Nowhere free for the full distance: as far back as it goes.
  return { az: best.az, el: best.el, r: Math.max(1, best.clear - 0.3), target, clipY };
}

let flight = 0;
function fly(to) {
  const gen = ++flight;
  const from = current();
  const d = (((to.az - from.az) % 360) + 540) % 360 - 180;   // the short way round
  const t0 = performance.now();
  const ease = (k) => k * k * (3 - 2 * k);
  const step = () => {
    if (gen !== flight) return;
    const k = ease(Math.min((performance.now() - t0) / 1000 / FLIGHT_S, 1));
    place({
      az: from.az + d * k, el: from.el + (to.el - from.el) * k,
      r: from.r + (to.r - from.r) * k,
      target: from.target.clone().lerp(to.target, k),
    });
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function tick() {
  if (!onBox.checked || !model) return;
  const busy = walking || document.body.classList.contains("touring");
  const ev = queue.take(now(), { userAt, busy });
  if (!ev) return;
  const view = viewFor(ev.gids);
  if (!view) return;
  if (keptClip == null) keptClip = clipInput.value;
  clipInput.value = view.clipY;
  applyClip();
  fly(view);
  status(ev);
}
setInterval(tick, 1000);

// ------------------------------------------------------------ Status
// Two places say what made the view turn: the status line in the sidebar and
// the note at the bottom of the model - the sidebar is usually closed on the
// wall tablet. Texts only through textContent: names and values come from
// Home Assistant.
const WINDOW_TEXT = { open: "geöffnet", tilted: "gekippt", closed: "geschlossen" };
const UNIT = { Temperatur: "°C", Feuchte: "%", CO2: "ppm", Bodenfeuchte: "%" };
const DECIMALS = { Temperatur: 1 };   // the rest are whole numbers
const number = (v, role) => v.toFixed(DECIMALS[role] ?? 0).replace(".", ",");
const noteEl = $("focusNote");
noteEl.querySelector(".close").onclick = () => { noteEl.hidden = true; };

function describe(ev) {
  const name = meta[mainGid(ev.gids)]?.name ?? "";
  if (ev.role === "Fenster") return `Fenster ${name} ${WINDOW_TEXT[ev.after] ?? ev.after}`;
  if (ev.role === "Wasser") return ev.after ? "Wassermelder meldet WASSER" : "Wassermelder wieder trocken";
  return `${ev.role} ${number(ev.before, ev.role)} → ${number(ev.after, ev.role)} ${UNIT[ev.role] ?? ""}`.trim();
}

// The room from the outlines (neon.js): sensors know theirs only as an id,
// windows not at all. A window sits in the wall, `roomAt` takes the nearest.
function placeOf(ev) {
  const gid = mainGid(ev.gids);
  const box = new THREE.Box3();
  for (const mesh of byGid.get(gid) ?? []) box.expandByObject(mesh);
  const room = box.isEmpty() ? null : roomAt(box.getCenter(new THREE.Vector3()), meta[gid]?.geschoss);
  return room?.name ?? meta[gid]?.geschoss ?? "";
}

let last = null;
function status(ev) {
  if (ev) {
    const time = new Date().toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
    const where = placeOf(ev);
    const what = describe(ev);
    // The sensor's own name only where the text does not already carry it.
    const device = ev.role === "Fenster" ? "" : meta[mainGid(ev.gids)]?.name ?? "";
    const waiting = queue.size ? ` · ${queue.size} weitere ${queue.size === 1 ? "wartet" : "warten"}` : "";
    last = `${where}: ${what} (${time})`;
    noteEl.querySelector(".focus-where").textContent = where;
    noteEl.querySelector(".focus-what").textContent = what;
    noteEl.querySelector(".focus-when").textContent =
      [device, time].filter(Boolean).join(" · ") + waiting;
    noteEl.classList.toggle("alarm", ev.kind === "alarm");
    noteEl.hidden = false;
  }
  if (!onBox.checked) noteEl.hidden = true;
  statusEl.textContent = !onBox.checked ? "Aus"
    : last ? `Zuletzt: ${last}` : "Wartet auf eine Änderung";
}
status();
