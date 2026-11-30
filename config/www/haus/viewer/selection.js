/*
 * Picking a component and the info panel that describes it.
 *
 * Picking takes a double click - with the mouse as with a finger. A single
 * click or tap belongs to the camera: on a phone every touch that turns the
 * house is also a tap, and a selection that jumped with each of them made the
 * info panel flicker over the model. Two taps count as a double tap when they
 * come within DOUBLE_MS of each other, lie within DOUBLE_PX and neither moved
 * further than TAP_PX between down and up; a pinch (two fingers) is no tap.
 */
import * as THREE from "three";
import { meta, model } from "haus/state.js";
import { camera, infoEl, renderer } from "haus/scene.js";
import { mitRaster } from "haus/raster.js";
import { isLocked, walking } from "haus/walk.js";

const ray = new THREE.Raycaster();
ray.params.Line = { threshold: 0.1 };
let selected = null;

const TAP_PX = 10;
const DOUBLE_PX = 30;
const DOUBLE_MS = 400;
const down = new Map();          // pointerId -> {x, y, t}
let multi = false;               // a second finger joined: pinch, no tap
let lastTap = null;              // {x, y, t} of the previous single tap

renderer.domElement.addEventListener("pointerdown", (e) => {
  down.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.timeStamp });
  if (down.size > 1) multi = true;
});
renderer.domElement.addEventListener("pointercancel", (e) => {
  down.delete(e.pointerId);
  if (!down.size) multi = false;
  lastTap = null;
});
renderer.domElement.addEventListener("pointerup", (e) => {
  const start = down.get(e.pointerId);
  down.delete(e.pointerId);
  const wasMulti = multi;
  if (!down.size) multi = false;
  if (!start || wasMulti || e.button > 0) { lastTap = null; return; }
  // Under pointer lock the cursor stands still; the movement is in movementX.
  if (!isLocked() && Math.hypot(e.clientX - start.x, e.clientY - start.y) > TAP_PX) {
    lastTap = null; return;
  }
  const tap = { x: e.clientX, y: e.clientY, t: e.timeStamp };
  if (lastTap && tap.t - lastTap.t < DOUBLE_MS
      && Math.hypot(tap.x - lastTap.x, tap.y - lastTap.y) < DOUBLE_PX) {
    lastTap = null;
    pick(e);
  } else {
    lastTap = tap;
  }
});

function pick(e) {
  if (!model) return;
  const r = renderer.domElement.getBoundingClientRect();
  // With the mouse pointer captured (walking at the desktop) the crosshair
  // applies; otherwise the point that was tapped or clicked.
  const pos = walking && isLocked()
    ? new THREE.Vector2(0, 0)
    : new THREE.Vector2(
        ((e.clientX - r.left) / r.width) * 2 - 1,
        -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(pos, camera);
  const hit = ray.intersectObject(model, true)
    .find((h) => h.object.visible && h.object.material.visible);
  select(hit ? hit.object : null);
}

// All materials of a mesh (plan, realistic, neon, see appearance.js), so the
// highlight survives switching between them. The realistic and neon materials
// are shared between components of a kind; a picked one gets its own copy
// first, otherwise every wall would light up with it.
export function ownMaterials(o) {
  for (const key of ["realMaterial", "neonMaterial"]) {
    const shared = o.userData[key];
    if (!shared || shared.userData.own !== false) continue;
    // clone() nimmt onBeforeCompile nicht mit - sonst verliert genau das
    // angeklickte Bauteil sein Raster.
    const copy = mitRaster(shared.clone());
    copy.userData = { glow: shared.userData.glow };
    o.userData[key] = copy;
    if (o.material === shared) o.material = copy;
  }
  return [o.userData.planMaterial ?? o.material, o.userData.realMaterial,
          o.userData.neonMaterial].filter(Boolean);
}

// Neon devices glow by themselves; deselecting must bring that glow back
// instead of leaving them black. focus.js uses both for the blinking alarm.
export function restore(m) {
  m.emissive?.setHex(m.userData.glow?.color ?? 0x000000);
  if (m.userData.glow) m.emissiveIntensity = m.userData.glow.intensity;
}

export function select(obj) {
  if (selected) ownMaterials(selected).forEach(restore);
  selected = obj;
  if (!obj) { infoEl.classList.remove("on"); return; }
  for (const m of ownMaterials(obj)) {
    if (!m.emissive) continue;
    m.emissive.setHex(0x0d5c63);
    m.emissiveIntensity = 0.35;
  }
  const m = meta[obj.userData.gid];
  const rows = [
    ["Typ", m?.typ?.replace(/^Ifc/, "") ?? "unbekannt"],
    ["Geschoss", m?.geschoss ?? "—"],
  ];
  if (m?.material) rows.push(["Material", m.material]);
  rows.push(["GlobalId", obj.userData.gid ?? "—"]);
  for (const [pset, props] of Object.entries(m?.psets ?? {})) {
    for (const [k, v] of Object.entries(props)) {
      if (k === "id") continue;
      rows.push([`${pset}.${k}`, String(v)]);
    }
  }
  // The close button sits outside .title: walk.js compares the title's text.
  infoEl.innerHTML =
    `<button type="button" class="close" aria-label="Auswahl aufheben"
       title="Auswahl aufheben (Esc)">×</button>` +
    `<div class="title">${m?.name || "ohne Namen"}</div><dl>` +
    rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("") + "</dl>";
  infoEl.classList.add("on");
}

// Taking the selection back: the × in the panel, or Esc. Walking and the tour
// claim Esc for themselves; there the panel stays until they are left.
infoEl.addEventListener("click", (e) => {
  if (e.target.closest(".close")) select(null);
});
addEventListener("keydown", (e) => {
  if (e.code !== "Escape" || !selected || walking) return;
  if (document.body.classList.contains("touring")) return;
  if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
  select(null);
});
