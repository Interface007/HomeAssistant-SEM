/*
 * Walking through a storey - with the controls one knows from games.
 *
 * Still no physics engine, but a body instead of a point: a vertical cylinder
 * of RADIUS that is pushed out of walls by a ring of short rays at knee, chest
 * and eye height. That is what lets one slide along a wall and round a door
 * frame instead of getting stuck on it. Movement has inertia (it takes a tenth
 * of a second to get going and to stop), steps are climbed smoothly, and
 * whoever walks off an edge falls under gravity until the next floor.
 */
import * as THREE from "three";
import { PointerLockControls } from "three/addons/controls/PointerLockControls.js";
import {
  byStorey, byType, collidables, esc, meta, model, roomLabels, wallLabels,
} from "haus/state.js";
import { camera, controls, FOV_ORBIT, infoEl, main, renderer } from "haus/scene.js";
import { applyClip, clipInput } from "haus/section.js";
import { setRealistic } from "haus/appearance.js";

// Eye level from the body height: eyes sit at roughly 93 % of the body height.
const EYE_FACTOR = 0.93;
let eyeHeight = 1.87 * EYE_FACTOR;
// Where a room has no modelled floor build-up (block `bodenbelaege`), one
// stands on the bare slab - in reality 11 cm higher. So the build-up is added
// on slabs only, not on a floor finish or a stair tread: those are the real
// walking surface, and the top tread of TR-EG-DG lies flush with the parquet.
// Per storey (QC V6): EG and DG 0.11 (ffb - hoehe in haus.yaml), KG 0.05
// (ffb -2.640 - hoehe -2.690). The KG slab top lies below -2.6, every other
// walkable slab at or above -0.11, so -1.0 separates them.
const FLOOR_BUILDUP = 0.11;
const FLOOR_BUILDUP_KG = 0.05;
const KG_BELOW = -1.0;

const RADIUS = 0.25;          // m, half a shoulder width
const PROBE_HEIGHTS = [0.55, 1.2];   // m above the feet, plus eye level
const SPEED = 1.8;            // m/s, a brisk indoor walk
const RUN = 2.0;              // factor with Shift
const ACCEL = 10;             // 1/s, how quickly the speed follows the keys
const STEP_UP = 0.45;         // m that count as a step, not as a wall
const SNAP_DOWN = 0.45;       // m one steps down without falling
const GRAVITY = 9.81;
const MAX_SUBSTEP = 0.08;     // m, keeps a slow frame from tunnelling a wall

const walkControls = new PointerLockControls(camera, renderer.domElement);
export const isLocked = () => walkControls.isLocked;
const crosshair = document.getElementById("crosshair");
const walkBtn = document.getElementById("walk");
export const walkStoreySel = document.getElementById("walkStorey");
export const keys = new Set();
const ray = new THREE.Raycaster();
export let walking = false;

const velocity = new THREE.Vector3();   // horizontal, m/s
let fallSpeed = 0;
let feet = 0;                           // y of the surface one stands on

const bodyHeightEl = document.getElementById("bodyHeight");
const fovEl = document.getElementById("fov");
const fovValueEl = document.getElementById("fovValue");
const realisticEl = document.getElementById("realistic");

function setEyeHeight() {
  const h = parseFloat(bodyHeightEl.value);
  if (!Number.isFinite(h)) return;
  eyeHeight = h * EYE_FACTOR;
}
bodyHeightEl.addEventListener("input", setEyeHeight);

// The field of view is given horizontally, as in games (Unreal defaults to
// 90 degrees). A fixed vertical angle made narrow or portrait windows - the
// sidebar open, the dashboard tile - look like a view through a letterbox:
// at an aspect of 0.8, 60 degrees vertically leave only 50 horizontally.
// The vertical angle follows from the window; it is capped so that a
// portrait phone does not turn into a fisheye.
function applyFov() {
  fovValueEl.textContent = `${fovEl.value}°`;
  if (!walking) return;
  const h = THREE.MathUtils.degToRad(parseFloat(fovEl.value));
  const aspect = main.clientWidth / Math.max(main.clientHeight, 1);
  const v = 2 * Math.atan(Math.tan(h / 2) / aspect);
  camera.fov = Math.min(THREE.MathUtils.radToDeg(v), 100);
  camera.updateProjectionMatrix();
}
fovEl.addEventListener("input", applyFov);
new ResizeObserver(applyFov).observe(main);

realisticEl.addEventListener("change", () => {
  if (walking) setRealistic(realisticEl.checked);
});

addEventListener("keydown", (e) => {
  // Typing in a field (measurement, search) must not walk (QC V7).
  if (/INPUT|SELECT|TEXTAREA/.test(e.target?.tagName ?? "")) return;
  if (walking && [" ", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]
    .includes(e.key)) e.preventDefault();
  if (walking && e.code === "Escape") { leave(); return; }
  keys.add(e.code);
});
addEventListener("keyup", (e) => keys.delete(e.code));
// Keys held while the window loses focus never see their keyup - without this
// one keeps walking into the wall after an alt-tab.
addEventListener("blur", () => keys.clear());

// Not every environment grants access to the pointer lock API (embedded views,
// some browser profiles, every phone). Then one looks around with the mouse
// button held down or with a finger on the picture - the same movement, only
// without a captured pointer. The step comes from clientX/Y of the one pointer
// that started the drag, not from movementX: touch events do not reliably
// carry it, and a second finger must not turn the view as well.
const look = new THREE.Euler(0, 0, 0, "YXZ");
let dragging = null;                 // {id, x, y} of the looking pointer
renderer.domElement.addEventListener("pointerdown", (e) => {
  if (walking && !walkControls.isLocked && !dragging) {
    dragging = { id: e.pointerId, x: e.clientX, y: e.clientY };
  }
});
const endDrag = (e) => { if (dragging?.id === e.pointerId) dragging = null; };
addEventListener("pointerup", endDrag);
addEventListener("pointercancel", endDrag);
renderer.domElement.addEventListener("pointermove", (e) => {
  if (!dragging || dragging.id !== e.pointerId || !walking
      || walkControls.isLocked) return;
  const dx = e.clientX - dragging.x, dy = e.clientY - dragging.y;
  dragging.x = e.clientX; dragging.y = e.clientY;
  // A finger sweeps a short phone screen: a little more turn per pixel.
  const k = e.pointerType === "touch" ? 0.005 : 0.0022;
  look.setFromQuaternion(camera.quaternion);
  look.y -= dx * k;
  look.x -= dy * k;
  look.x = Math.max(-Math.PI / 2 + 0.01,
                    Math.min(Math.PI / 2 - 0.01, look.x));
  camera.quaternion.setFromEuler(look);
});

// ------------------------------------------------------------ Touch
// Phones have no keys. On a touch screen (coarse pointer, or as soon as a
// finger touches the page) a stick appears bottom left while walking: the
// further it is pushed, the faster one walks; pushed beyond its ring one
// runs. Looking is the finger on the picture (above), leaving the button
// top right - Esc does not exist there either.
const stickEl = document.getElementById("walkStick");
const knobEl = document.getElementById("walkKnob");
const exitEl = document.getElementById("walkExit");
const STICK_RUN = 1.25;              // beyond the ring (radius 1): running
const stick = { x: 0, y: 0, id: null };
let isTouch = matchMedia("(pointer: coarse)").matches;
document.body.classList.toggle("touch", isTouch);
addEventListener("pointerdown", (e) => {
  if (e.pointerType === "touch" && !isTouch) {
    isTouch = true;
    document.body.classList.add("touch");
  }
}, true);

function stickMove(e) {
  const r = stickEl.getBoundingClientRect();
  const radius = r.width / 2;
  let x = (e.clientX - (r.left + radius)) / radius;
  let y = (e.clientY - (r.top + radius)) / radius;
  const len = Math.hypot(x, y);
  const max = STICK_RUN + 0.1;
  if (len > max) { x *= max / len; y *= max / len; }
  stick.x = x; stick.y = y;
  const shown = Math.min(1, Math.hypot(x, y)) / Math.max(Math.hypot(x, y), 1e-6);
  knobEl.style.transform =
    `translate(${x * shown * radius}px, ${y * shown * radius}px)`;
  stickEl.classList.toggle("run", Math.hypot(x, y) > STICK_RUN);
}
function stickEnd(e) {
  if (e.pointerId !== stick.id) return;
  stick.x = stick.y = 0; stick.id = null;
  knobEl.style.transform = "";
  stickEl.classList.remove("run");
}
stickEl.addEventListener("pointerdown", (e) => {
  e.preventDefault();
  stick.id = e.pointerId;
  try { stickEl.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
  stickMove(e);
});
stickEl.addEventListener("pointermove", (e) => {
  if (e.pointerId === stick.id) stickMove(e);
});
stickEl.addEventListener("pointerup", stickEnd);
stickEl.addEventListener("pointercancel", stickEnd);
exitEl.addEventListener("click", () => leave());

export function enter() {
  if (!model) return;
  const name = walkStoreySel.value;
  const meshes = byStorey.get(name) || [];
  if (!meshes.length) return;

  const box = new THREE.Box3();
  meshes.forEach((m) => box.expandByObject(m));
  const start = freeSpot(box);
  feet = box.min.y;
  feet = floorBelow(start, start.y) ?? box.min.y;
  camera.position.copy(start).setY(feet + eyeHeight);
  velocity.set(0, 0, 0);
  fallSpeed = 0;

  // Keep the compass direction of the overview, but look straight ahead. The
  // overview looks down on the house at 30-40 degrees; carried into the
  // storey that is a view of one's own shoes.
  look.setFromQuaternion(camera.quaternion);
  look.set(0, look.y, 0);
  camera.quaternion.setFromEuler(look);

  // A low section plane would make the storey invisible
  clipInput.value = clipInput.max;
  applyClip();

  controls.enabled = false;
  walking = true;
  document.body.classList.add("walking");
  walkBtn.textContent = "Verlassen";
  setRealistic(realisticEl.checked);
  crosshair.hidden = false;
  applyFov();
  // Pointer lock on a touch screen would only fail or, on a laptop with a
  // touch screen, capture the mouse one is not using.
  if (!isTouch) {
    try { walkControls.lock(); } catch { /* fallback takes over */ }
  }
  const hint = isTouch
    ? [["Begehen", "Stick links laufen"], ["", "ueber den Ring: rennen"],
       ["", "Wischen schauen"], ["", "Doppeltipp: Bauteil"],
       ["", "Zurueck oben rechts"]]
    : [["Begehen", "WASD laufen"], ["", "Pfeile drehen / schieben"],
       ["", "Maus schauen"], ["", "Umschalt rennen"],
       ["", "Doppelklick: Bauteil"], ["", "Esc oder Zurueck oben rechts"]];
  infoEl.innerHTML = `<div class="title">${esc(name)}</div><dl>`
    + hint.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("") + "</dl>";
  infoEl.classList.add("on");
  // On a phone the panel would cover the picture; it goes after a moment.
  if (isTouch) {
    setTimeout(() => {
      if (walking && infoEl.querySelector(".title")?.textContent === name) {
        infoEl.classList.remove("on");
      }
    }, 4000);
  }
}

export function leave() {
  if (!walking) return;
  walking = false;
  document.body.classList.remove("walking");
  walkBtn.textContent = "Betreten";
  keys.clear();
  stick.x = stick.y = 0; stick.id = null;
  knobEl.style.transform = "";
  dragging = null;
  setRealistic(false);
  fadeNearby(true);
  camera.fov = FOV_ORBIT;
  camera.updateProjectionMatrix();
  infoEl.classList.remove("on");
  crosshair.hidden = true;
  controls.enabled = true;
  controls.target.copy(camera.position).add(
    camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(4));
  controls.update();
}
walkControls.addEventListener("unlock", leave);
// The same button leaves again: the way back must not depend on Esc.
walkBtn.onclick = () => (walking ? leave() : enter());

// The centre of the storey bbox often sits in the middle of a wall. So probe a
// coarse grid, collect all points with enough clearance to the nearest
// component and take the most central of those.
//
// Not the point with the *largest* clearance: that reliably sits in a door
// opening, because there the ray runs off into the open and never hits
// anything.
function freeSpot(box) {
  const y = box.min.y + eyeHeight;
  const N = 16;
  const MIN_CLEARANCE = 0.8;
  const directions = [];
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    directions.push(new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
  }
  const probe = new THREE.Raycaster();
  probe.far = 12;
  const center = box.getCenter(new THREE.Vector3()).setY(y);

  let best = center.clone();
  let bestScore = -Infinity;
  let fallback = center.clone();
  let fallbackClearance = -1;

  for (let i = 1; i < N; i++) {
    for (let j = 1; j < N; j++) {
      const q = new THREE.Vector3(
        THREE.MathUtils.lerp(box.min.x, box.max.x, i / N), y,
        THREE.MathUtils.lerp(box.min.z, box.max.z, j / N));
      let nearest = Infinity;
      for (const d of directions) {
        probe.set(q, d);
        const hits = probe.intersectObjects(collidables, false);
        nearest = Math.min(nearest, hits.length ? hits[0].distance : probe.far);
        if (nearest < MIN_CLEARANCE) break;
      }
      if (nearest > fallbackClearance) { fallbackClearance = nearest; fallback = q; }
      if (nearest < MIN_CLEARANCE) continue;
      const score = -q.distanceTo(center);      // the more central, the better
      if (score > bestScore) { bestScore = score; best = q; }
    }
  }
  return bestScore > -Infinity ? best : fallback;
}

// ------------------------------------------------------------ Body
const DOWN = new THREE.Vector3(0, -1, 0);

// Height of the surface under a point, looked for from one step above the
// feet downwards - so a stair tread ahead is found, a table top is not.
// Doors are not in `collidables`, so a door leaf is never stood upon.
function floorBelow(p, from = feet + STEP_UP, reach = 3.5) {
  ray.set(new THREE.Vector3(p.x, from, p.z), DOWN);
  ray.far = from - feet + reach;
  const hit = ray.intersectObjects(collidables, false)[0];
  if (!hit) return null;
  // A slab with its own surface (Pset_Belag, the terrace) is walked on as
  // it is - it lies at FFB EG already.
  const m = meta[hit.object.userData.gid];
  const bare = m?.typ === "IfcSlab" && !m.psets?.Pset_Belag;
  if (!bare) return hit.point.y;
  return hit.point.y + (hit.point.y < KG_BELOW ? FLOOR_BUILDUP_KG : FLOOR_BUILDUP);
}

// A foot is not a point. Narrow joints - the 3 cm `spalt` between the top
// tread and the floor, covered on site by a transition strip - must not read
// as "no floor", or the body stops at the top of the stair. So where the
// centre finds nothing, a ring of half a sole length around it decides.
const SOLE = 0.08;
function floorUnder(p) {
  const centre = floorBelow(p);
  if (centre !== null) return centre;
  let best = null;
  for (const [dx, dz] of [[SOLE, 0], [-SOLE, 0], [0, SOLE], [0, -SOLE]]) {
    const f = floorBelow(new THREE.Vector3(p.x + dx, p.y, p.z + dz));
    if (f !== null && (best === null || f > best)) best = f;
  }
  return best;
}

// Ring of rays around the body axis. Each hit closer than RADIUS pushes the
// body out along the hit surface's normal - not back along the ray, which is
// what makes it slide along walls and round corners.
const RING = Array.from({ length: 12 }, (_, k) => {
  const a = (k / 12) * Math.PI * 2;
  return new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
});
const normal = new THREE.Vector3();

function pushOut(pos) {
  for (const h of [...PROBE_HEIGHTS, eyeHeight - 0.05]) {
    const origin = new THREE.Vector3(pos.x, feet + h, pos.z);
    for (const dir of RING) {
      ray.set(origin, dir);
      ray.far = RADIUS;
      const hit = ray.intersectObjects(collidables, false)[0];
      if (!hit?.face) continue;
      normal.copy(hit.face.normal).transformDirection(hit.object.matrixWorld);
      normal.y = 0;
      if (normal.lengthSq() < 1e-4) continue;    // floor or ceiling
      normal.normalize();
      if (normal.dot(dir) > 0) normal.negate();  // double-sided: face us
      const gap = hit.distance * -normal.dot(dir);
      if (gap >= RADIUS) continue;
      pos.addScaledVector(normal, RADIUS - gap);
      origin.x = pos.x; origin.z = pos.z;
    }
  }
}

function moveBody(delta) {
  const pos = camera.position.clone();
  const steps = Math.max(1, Math.ceil(delta.length() / MAX_SUBSTEP));
  const part = delta.clone().divideScalar(steps);
  for (let i = 0; i < steps; i++) {
    const before = pos.clone();
    pos.add(part);
    pushOut(pos);
    // No floor within reach: the terrace door opens onto the unmodelled
    // terrain. Stay inside instead of falling into nothing.
    if (floorUnder(pos) === null) { pos.copy(before); break; }
  }
  return pos;
}

function settle(dt) {
  const floor = floorUnder(camera.position);
  if (floor === null) return;
  const grounded = fallSpeed === 0;
  if (floor > feet || (grounded && floor >= feet - SNAP_DOWN)) {
    // Step up or down: glide instead of jumping, a stair should feel like one.
    feet += (floor - feet) * (1 - Math.exp(-18 * dt));
    if (Math.abs(floor - feet) < 0.002) feet = floor;
  } else {
    fallSpeed += GRAVITY * dt;
    feet = Math.max(floor, feet - fallSpeed * dt);
    if (feet === floor) fallSpeed = 0;
  }
  camera.position.y = feet + eyeHeight;
}

// ------------------------------------------------------------ Near things
// Doors are closed leaves in the model but no obstacles while walking. Walking
// through an opaque board is irritating, so a door fades out as one comes
// close and back in behind. Labels do the same: a room name at eye level
// would otherwise fill the whole screen when one stands next to it.
const smooth = (x, a, b) => THREE.MathUtils.smoothstep(x, a, b);

function fadeNearby(reset = false) {
  const eye = camera.position;
  for (const door of byType.get("IfcDoor") ?? []) {
    const box = door.userData.box ??= new THREE.Box3().setFromObject(door);
    const f = reset ? 1 : 0.12 + 0.88 * smooth(box.distanceToPoint(eye), 0.3, 1.4);
    for (const mat of [door.userData.planMaterial, door.userData.realMaterial]) {
      if (!mat) continue;
      mat.userData.opacity ??= mat.opacity;
      mat.userData.transparent ??= mat.transparent;
      mat.opacity = mat.userData.opacity * f;
      mat.transparent = mat.userData.transparent || f < 0.999;
    }
  }
  for (const [group, near, far] of [[roomLabels, 1.2, 3.5], [wallLabels, 0.2, 0.7]]) {
    for (const sprite of group.children) {
      sprite.material.opacity = reset ? 1
        : smooth(sprite.position.distanceTo(eye), near, far);
    }
  }
}

export function walk(dt) {
  const shift = keys.has("ShiftLeft") || keys.has("ShiftRight");
  const arrowRight = keys.has("ArrowRight");
  const arrowLeft = keys.has("ArrowLeft");
  const arrowSide = arrowRight || arrowLeft;
  const run = shift && !arrowSide;
  const forward = camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
  const sideways = new THREE.Vector3().crossVectors(forward, camera.up).normalize();

  let f = 0, s = 0;
  if (keys.has("KeyW") || keys.has("ArrowUp")) f += 1;
  if (keys.has("KeyS") || keys.has("ArrowDown")) f -= 1;
  if (keys.has("KeyD")) s += 1;
  if (keys.has("KeyA")) s -= 1;

  if (shift && arrowSide) {
    if (arrowRight) s += 1;
    if (arrowLeft) s -= 1;
  } else if (arrowSide) {
    const direction = arrowRight ? 1 : -1;
    if (walkControls.isLocked) {
      walkControls.getObject().rotation.y -= direction * 1.8 * dt;
    } else {
      camera.rotateY(-direction * 1.8 * dt);
    }
  }

  const wish = forward.clone().multiplyScalar(f).addScaledVector(sideways, s);
  if (wish.lengthSq() > 0) wish.normalize().multiplyScalar(SPEED * (run ? RUN : 1));
  // The stick is analog: half pushed is half the speed.
  const push = Math.hypot(stick.x, stick.y);
  if (push > 0.12) {
    const gain = push > STICK_RUN ? RUN : Math.min(push, 1);
    wish.addScaledVector(forward, -stick.y / push * SPEED * gain)
        .addScaledVector(sideways, stick.x / push * SPEED * gain);
  }
  velocity.lerp(wish, 1 - Math.exp(-ACCEL * dt));
  if (velocity.lengthSq() < 1e-6) velocity.set(0, 0, 0);

  if (velocity.lengthSq() > 0) {
    const start = camera.position.clone();
    const end = moveBody(velocity.clone().multiplyScalar(dt));
    camera.position.x = end.x;
    camera.position.z = end.z;
    // What the walls took away is gone from the speed as well - otherwise one
    // sticks to a wall with full momentum and shoots off at its end.
    const moved = end.sub(start).setY(0).divideScalar(Math.max(dt, 1e-6));
    if (moved.lengthSq() < velocity.lengthSq()) velocity.copy(moved);
  }
  settle(dt);
  fadeNearby();
}
