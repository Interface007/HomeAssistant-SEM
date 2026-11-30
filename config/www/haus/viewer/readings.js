/*
 * Readings on the device, and window states as a color.
 *
 * The viewer knows no credentials. The values arrive by postMessage from the
 * page it is embedded in (Home Assistant card); which entities it needs for
 * that it announces itself after loading.
 *
 * The wire format (`haus-modell/messwerte`, `wert`, `einheit`, `alter`) and the
 * role names from the IFC pset (`Temperatur`, `Kontakt`, ...) stay German: both
 * are contracts with haus-modell-card.js and with the model data, not names
 * this file may pick. What is stored internally uses English keys.
 */
import * as THREE from "three";
import { byGid, byType, deviceLabels, meta, model, readings } from "haus/state.js";
import { clipPlane, scene } from "haus/scene.js";
import { makeLabel } from "haus/labels.js";

const STALE_S = 3600;   // from here on a value counts as old

const SHORT = { Temperatur: "", Feuchte: "", Batterie: "Batt ", CO2: "", Bodenfeuchte: "Erde ", Wasser: "", Schallpegel: "" };
// Two kinds of roles: readings become a label on the component, states color
// it in. A window contact needs no label - the color already says everything,
// and a label on every window would only be noise.
const READING_ROLES = new Set(["Temperatur", "Feuchte", "CO2", "Bodenfeuchte", "Wasser", "Schallpegel", "Batterie"]);
const WINDOW = { closed: 0x3f7d9c, open: 0xe0a615, tilted: 0xc0392b };
const TILT_THRESHOLD = 5;   // degrees; below this the window is not tilted
// Reading order, independent of how the properties sit in the pset - those
// arrive alphabetically from the sidecar file and would otherwise start with
// the battery.
const ROLE_ORDER = ["Wasser", "CO2", "Temperatur", "Feuchte", "Bodenfeuchte", "Schallpegel", "Batterie"];

// Decimal places by unit; anything else is shown as it arrives.
const DECIMALS = { "°C": 1, "%": 0, "ppm": 0 };

function germanNumber(s, unit) {
  if (!/^-?\d+([.,]\d+)?$/.test(s)) return s;
  const places = DECIMALS[unit];
  if (places == null) return s.replace(".", ",");
  return Number(s.replace(",", ".")).toFixed(places).replace(".", ",");
}

export function entitiesOf(gid) {
  const pset = meta[gid]?.psets?.Pset_HomeAssistant;
  if (!pset) return [];
  const rank = (k) => {
    const i = ROLE_ORDER.indexOf(k);
    return i < 0 ? ROLE_ORDER.length : i;
  };
  return Object.entries(pset)
    // `Geraet` is the stable name, `Area` the room reference, `id` the IFC
    // instance number - none of them is an entity one could subscribe to.
    // Without this filter the viewer ordered `bedroom` as a reading and would
    // never get an answer.
    .filter(([k]) => k !== "id" && k !== "Geraet" && k !== "Area")
    .map(([k, v]) => [k, String(v)])
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]));
}

function allEntities() {
  const out = new Set();
  for (const gid of Object.keys(meta)) {
    for (const [, e] of entitiesOf(gid)) out.add(e);
  }
  return [...out];
}

function ageText(seconds) {
  if (seconds == null) return "keine Daten";
  if (seconds < 90) return "gerade eben";
  if (seconds < 5400) return `vor ${Math.round(seconds / 60)} min`;
  if (seconds < 172800) return `vor ${Math.round(seconds / 3600)} h`;
  return `vor ${Math.round(seconds / 86400)} d`;
}

export function labelDevices() {
  // Every new reading rebuilds the labels; without this each one left its
  // canvas texture behind on the graphics card.
  for (const sprite of deviceLabels.children) {
    sprite.material.map?.dispose();
    sprite.material.dispose();
  }
  deviceLabels.clear();
  lastPose = "";                // check the new labels with the next frame
  const seen = new Set();
  for (const [group, meshes] of byType) {
    for (const mesh of meshes) {
      const gid = mesh.userData.gid;
      if (!gid || seen.has(gid)) continue;
      const entries = entitiesOf(gid).filter(([role]) => READING_ROLES.has(role));
      if (!entries.length) continue;
      seen.add(gid);

      const parts = [];
      let youngest = null;
      for (const [role, entity] of entries) {
        const r = readings.get(entity);
        const short = SHORT[role] ?? `${role} `;
        // A leak sensor reports on/off; as a label that has to read as words.
        const value = r && role === "Wasser"
          ? (readsOpen(r.value) ? "NASS" : "trocken") : r && germanNumber(r.value, r.unit.trim());
        parts.push(r ? `${short}${value} ${r.unit}`.trim()
                     : `${short}—`.trim());
        if (r?.age != null) {
          youngest = youngest == null ? r.age : Math.min(youngest, r.age);
        }
      }
      const stale = youngest == null || youngest > STALE_S;
      const lines = [meta[gid]?.name ?? group,
                     parts.join("  ·  "),
                     ageText(youngest)];

      const sprite = makeLabel(lines, stale);
      const own = byGid.get(gid) ?? [mesh];
      const place = placementOf(gid, own, sprite.scale);
      sprite.position.copy(place.position);
      sprite.userData.gid = gid;
      sprite.userData.mount = place.mount;
      sprite.visible = mesh.visible;
      const before = lastView.get(gid);
      withLead(sprite, before?.lead ?? 0.02);
      sprite.material.visible = before?.shown ?? true;
      deviceLabels.add(sprite);
    }
  }
  if (!deviceLabels.parent) scene.add(deviceLabels);
  deviceLabels.visible = document.getElementById("readings").checked;
}

// --- Where a label goes, and when it is seen ----------------------------
//
// One label per device, on the side where the room is. It used to be two, one
// left and one right of the wall, in the hope that the wall hides the wrong
// one - but a label 30 cm above the device also disappeared in shelves, the
// roof slope, the cabinet the device sits in, or the device itself.
//
// Placement: the surface the device sits on (wall, ceiling, floor, crate) is
// found by casting rays from the device a few centimetres outwards. The label
// goes to the opposite side, above the device (below with `label: unten`, or
// when the space above is taken - sloped roof, ceiling, shelf board), and if
// neither fits, beside it along the wall.
//
// Visibility: nothing less than one label size away from the device covers
// the label - not the device, not the wall it hangs on, not the window reveal,
// the roof slope or the sink cabinet it stands in. That is a rule per object,
// not per pixel: a cabinet that encloses the sensor is near even where its
// front is a metre away. Everything else covers as usual, pixel by pixel.
//
// So the label keeps the ordinary depth test, with a lead: its depth is moved
// towards the camera by as much as the near objects reach in front of it from
// the current view - measured by rays from the camera to middle, edges and
// corners of the label (`faceLabels`). A fixed lead was tried first; it is too
// short for the cabinet front seen at a slant. Drawing on top and deciding by
// rays whether the label is seen at all was tried second; one ray through a
// door opening was then enough to put a label from the next room or another
// storey on top of everything.
//
// A near object only earns the lead if the label sits in it or right behind
// its front: when the line of sight passes through it completely, it is a
// partition - the cellar ceiling over a cellar sensor, the side wall of a
// corner - and covers like anything else. Otherwise the label of the cellar
// showed through the floor of the ground floor.
//
// From behind the surface it hangs on - standing in the next room - the label
// is hidden as a whole.
//
// Placement and near set depend only on the geometry and are computed once per
// device and label size; new readings only redraw the text.

const MOUNT_GAP = 0.06;      // m: a surface this close to the device carries it
const LABEL_GAP = 0.04;      // m between device and label edge
const AXES = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]]
  .map((a) => new THREE.Vector3(...a));
const UP = new THREE.Vector3(0, 1, 0);
const ray = new THREE.Raycaster();
const placements = new Map();   // gid -> {key, own, position, mount, near}
let obstacleModel = null;
let obstacles = [];             // [{mesh, box}] of the whole model

function allObstacles() {
  if (obstacleModel !== model) {
    obstacleModel = model;
    obstacles = [];
    placements.clear();
    model?.updateMatrixWorld(true);
    model?.traverse((o) => {
      if (o.isMesh) obstacles.push({ mesh: o, box: new THREE.Box3().setFromObject(o) });
    });
  }
  return obstacles;
}

// Shortest distance from `point` to the surface of `mesh`. The bounding box
// alone would make a whole roof plane "near" to every sensor under it.
const tri = new THREE.Triangle(), onTri = new THREE.Vector3();
function distanceToMesh(mesh, point) {
  const pos = mesh.geometry.attributes.position;
  const index = mesh.geometry.index;
  const count = index ? index.count : pos.count;
  const local = mesh.worldToLocal(point.clone());
  const scale = mesh.matrixWorld.getMaxScaleOnAxis();
  const at = (i) => (index ? index.getX(i) : i);
  let best = Infinity;
  for (let i = 0; i + 2 < count; i += 3) {
    tri.a.fromBufferAttribute(pos, at(i));
    tri.b.fromBufferAttribute(pos, at(i + 1));
    tri.c.fromBufferAttribute(pos, at(i + 2));
    tri.closestPointToPoint(local, onTri);
    best = Math.min(best, onTri.distanceTo(local));
  }
  return best * scale;
}

// Raycasting counts front faces only; from inside a wall or under a slab it
// would see nothing. While placing, every surface counts from both sides.
function castBothSides(meshes, from, dir, far) {
  const sides = [];
  for (const m of meshes) {
    for (const mat of [m.material].flat()) {
      sides.push([mat, mat.side]);
      mat.side = THREE.DoubleSide;
    }
  }
  ray.set(from, dir);
  ray.near = 0;
  ray.far = far;
  const hits = ray.intersectObjects(meshes, false);
  for (const [mat, side] of sides) mat.side = side;
  return hits;
}

function placementOf(gid, own, scale) {
  const key = `${scale.x.toFixed(2)}x${scale.y.toFixed(2)}`;
  const all = allObstacles();
  const cached = placements.get(gid);
  if (cached && cached.key === key && cached.own === own[0]) return cached;

  const box = new THREE.Box3();
  for (const m of own) box.expandByObject(m);
  const c = box.getCenter(new THREE.Vector3());
  const half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
  const extent = (d) => Math.abs(d.x) * half.x + Math.abs(d.y) * half.y + Math.abs(d.z) * half.z;
  const w = scale.x, h = scale.y;
  // "One label size", measured from the device's outline - approximated as
  // half its diagonal around the centre.
  const reach = Math.max(w, h) + half.length();
  const close = all.filter(({ mesh, box: b }) => !own.includes(mesh)
    && b.distanceToPoint(c) < reach).map(({ mesh }) => mesh);
  const near = new Set([...own,
    ...close.filter((m) => distanceToMesh(m, c) < reach)]);

  // The carrying surface: the nearest one right next to the device.
  let mount = null, out = null, best = Infinity;
  for (const d of AXES) {
    const hit = castBothSides(close, c, d, extent(d) + MOUNT_GAP)[0];
    if (hit && hit.distance < best) {
      best = hit.distance;
      mount = hit.object;
      out = d.clone().negate();
    }
  }

  // Is the stretch from `from` along `dir` free for `length` - checked along
  // the label's middle and both of its ends?
  const free = (from, dir, length, across) => [0, 1, -1].every((s) => {
    const start = from.clone().addScaledVector(across, s * w / 2);
    return castBothSides(close, start, dir, length).length === 0;
  });

  const horizontal = out && Math.abs(out.y) < 0.5;
  const base = c.clone();
  if (horizontal) base.addScaledVector(out, extent(out) + LABEL_GAP);
  const across = horizontal
    ? new THREE.Vector3().crossVectors(UP, out).normalize()
    : new THREE.Vector3(1, 0, 0);
  const lift = half.y + h / 2 + LABEL_GAP;

  const candidates = [];
  const wantsBelow = meta[gid]?.psets?.Pset_Sensorlage?.Label === "unten";
  const vertical = out && !horizontal
    ? [out.y > 0 ? 1 : -1]                  // on the floor up, on the ceiling down
    : wantsBelow ? [-1, 1] : [1, -1];
  for (const v of vertical) {
    candidates.push({
      position: base.clone().addScaledVector(UP, v * lift),
      ok: () => free(base, UP.clone().multiplyScalar(v), lift + h / 2, across),
    });
  }
  if (horizontal) {
    for (const s of [1, -1]) {
      const sideways = across.clone().multiplyScalar(s);
      const length = extent(sideways) + w / 2 + LABEL_GAP;
      candidates.push({
        position: base.clone().addScaledVector(sideways, length),
        ok: () => castBothSides(close, base, sideways, length + w / 2).length === 0,
      });
    }
  }
  const chosen = candidates.find((k) => k.ok()) ?? candidates[0];

  const nearOthers = [...near].filter((m) => !own.includes(m));
  // Near objects the label sits inside (closed in all six directions): the
  // sink cabinet around the leak sensor. Open shapes - a crate, a shelf - are
  // not, and get no lead beyond what lies within reach of the device.
  const enclosing = new Set(nearOthers.filter((m) => AXES.every(
    (d) => castBothSides([m], chosen.position, d, 100).length % 2 === 1)));
  const place = {
    key, own: own[0], mount, near, position: chosen.position,
    centre: c, reach, enclosing, ownSet: new Set(own), nearOthers,
  };
  placements.set(gid, place);
  return place;
}

// Depth lead in the vertex shader: geometry less than `lead` in front of the
// label does not cover it. Only the depth moves - place and size on screen
// stay. The clamp keeps the depth inside the near plane instead of clipping
// the label away when the camera is closer than the lead.
function withLead(sprite, lead) {
  const material = sprite.material;
  material.userData.lead = { value: lead };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uLead = material.userData.lead;
    shader.vertexShader = "uniform float uLead;\n" + shader.vertexShader.replace(
      "#include <logdepthbuf_vertex>",
      `{
        vec4 ahead = projectionMatrix
          * vec4(mvPosition.xy, min(mvPosition.z + uLead, -1e-4), 1.0);
        gl_Position.z = max(ahead.z / ahead.w, -0.9999) * gl_Position.w;
      }
      #include <logdepthbuf_vertex>`);
  };
  material.customProgramCacheKey = () => "deviceLabelLead";
  material.needsUpdate = true;
}

function shownInScene(o) {
  for (; o; o = o.parent) if (!o.visible) return false;
  return true;
}

// Is this hit drawn at all? What the section removes is not.
const drawn = (hit) => hit.point.y <= clipPlane.constant;

// What the last check found per device, so a label rebuilt for a new reading
// starts out as its predecessor ended, not unchecked.
const lastView = new Map();     // gid -> {lead, shown}
let lastPose = "";
let lastCheck = 0;

// Points on the label the rays aim at: middle, corners, edge midpoints. A
// near surface in front of the label is planar or nearly so, its depth
// difference to the label is largest at the edges - the lead taken there
// covers the inside.
const AIM = [[0, 0], [1, 1], [1, -1], [-1, 1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]];
const toPoint = new THREE.Vector3();
const aim = new THREE.Vector3();
const camRight = new THREE.Vector3(), camUp = new THREE.Vector3();
const frustum = new THREE.Frustum(), viewProjection = new THREE.Matrix4();

export function faceLabels(camera) {
  if (!deviceLabels.visible || !deviceLabels.children.length) return;
  // The rays cost a few milliseconds; only after a camera move, a section
  // change or a rebuild of the labels, and else at most twice a second.
  const pose = camera.matrixWorld.elements.map((v) => v.toFixed(3)).join()
    + clipPlane.constant.toFixed(3);
  const now = performance.now();
  if (pose === lastPose && now - lastCheck < 500) return;
  lastPose = pose;
  lastCheck = now;

  camera.updateMatrixWorld();
  frustum.setFromProjectionMatrix(
    viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  const inView = deviceLabels.children.filter((s) => s.visible
    && placements.has(s.userData.gid) && frustum.containsPoint(s.position));
  if (!inView.length) return;
  const blockers = allObstacles().map(({ mesh }) => mesh).filter(shownInScene);
  camRight.setFromMatrixColumn(camera.matrixWorld, 0);
  camUp.setFromMatrixColumn(camera.matrixWorld, 1);
  // Out of view a label keeps its last state; the next move into view checks it.
  for (const sprite of inView) {
    const gid = sprite.userData.gid;
    const place = placements.get(gid);

    // From behind the carrying surface: hidden. With the lead it would
    // otherwise shine through the wall into the next room.
    let shown = true;
    const mount = place.mount;
    if (mount && shownInScene(mount)) {
      toPoint.subVectors(camera.position, sprite.position);
      ray.set(sprite.position, toPoint.clone().normalize());
      ray.near = 0;
      ray.far = toPoint.length();
      shown = !ray.intersectObject(mount, false).some(drawn);
    }

    // Lead: how far the near objects reach in front of the label from this
    // camera. Along each ray:
    // * The first hit on anything not near ends the count - that object
    //   covers, by the ordinary depth test.
    // * A near object the ray passes through completely (in and out again
    //   before the label) is a partition: the ceiling above a cellar sensor
    //   seen from the ground floor, the side wall of a corner seen from the
    //   next room. It ends the count as well.
    // * A near object the ray enters but does not leave before the label, at
    //   a point within reach of the device, stands right in front of it - a
    //   window reveal, the device itself. An object the label sits inside
    //   (the sink cabinet around the leak sensor) counts wherever the ray
    //   enters it. Only those set the lead; everything else covers.
    let lead = 0.02;
    if (shown) {
      const nearShown = place.nearOthers.filter(shownInScene);
      const w = sprite.scale.x / 2, h = sprite.scale.y / 2;
      for (const [sx, sy] of AIM) {
        aim.copy(sprite.position)
          .addScaledVector(camRight, sx * w).addScaledVector(camUp, sy * h);
        toPoint.subVectors(aim, camera.position);
        const length = toPoint.length();
        const dir = toPoint.clone().normalize();
        ray.set(camera.position, dir);
        ray.near = 0;
        ray.far = length;
        let cut = length;
        const entered = [];
        for (const hit of ray.intersectObjects(blockers, false)) {
          if (!drawn(hit)) continue;
          if (!place.near.has(hit.object)) { cut = hit.distance; break; }
          if (place.ownSet.has(hit.object)) entered.push(hit.distance);
        }
        // Near objects other than the device: count surfaces from both sides.
        const crossings = new Map();
        for (const hit of castBothSides(nearShown, camera.position, dir, length)) {
          if (!drawn(hit)) continue;
          const c = crossings.get(hit.object)
            ?? { n: 0, first: hit.distance, point: hit.point };
          c.n += 1;
          crossings.set(hit.object, c);
        }
        for (const [object, { n, first, point }] of crossings) {
          const inReach = point.distanceTo(place.centre) < place.reach;
          if (place.enclosing.has(object) || (n % 2 === 1 && inReach)) {
            entered.push(first);
          } else {
            cut = Math.min(cut, first);
          }
        }
        for (const d of entered) {
          if (d < cut) lead = Math.max(lead, length - d + 0.02);
        }
      }
    }
    sprite.material.visible = shown;
    sprite.material.userData.lead.value = lead;
    lastView.set(gid, { lead, shown });
  }
}

export function readsOpen(value) {
  return /^(on|open|offen|true|geoeffnet)$/i.test(String(value ?? ""));
}

// null: the window has no contact in the model. `closed` is also what a known
// contact without a value yet reads as - the plan view has always shown it so.
export function windowState(gid) {
  const roles = Object.fromEntries(entitiesOf(gid));
  if (!roles.Kontakt && !roles.Neigung) return null;
  const contact = readings.get(roles.Kontakt);
  const tilt = readings.get(roles.Neigung);
  const angle = tilt ? parseFloat(String(tilt.value).replace(",", ".")) : NaN;
  // Tilted beats open: a tilted window usually reports both, and the tilt
  // state is the sharper statement.
  if (Number.isFinite(angle) && angle > TILT_THRESHOLD) return "tilted";
  return contact && readsOpen(contact.value) ? "open" : "closed";
}

export function colorWindows() {
  let found = false;
  for (const [gid, meshes] of byGid) {
    const state = windowState(gid);
    if (!state) continue;
    found = true;
    const color = WINDOW[state];

    // Plan material only: in the realistic view a window stays glass.
    for (const mesh of meshes) {
      (mesh.userData.planMaterial ?? mesh.material).color.setHex(color);
    }
  }
  document.getElementById("windowLegend").hidden = !found;
}

// Whoever wants to hear of new values (focus.js): called after every message
// with the entities it brought, once labels and window colors are current.
const listeners = [];
export function onReadings(fn) { listeners.push(fn); }

// The content is exclusively drawn into a canvas, never inserted as HTML.
export function applyValues(werte) {
  if (!werte || typeof werte !== "object") return;
  const entities = [];
  for (const [entity, w] of Object.entries(werte)) {
    if (typeof entity !== "string" || !w) continue;
    const key = entity.slice(0, 120);
    readings.set(key, {
      value: String(w.wert ?? "—").slice(0, 24),
      unit: String(w.einheit ?? "").slice(0, 12),
      age: Number.isFinite(w.alter) ? w.alter : null,
    });
    entities.push(key);
  }
  labelDevices();
  colorWindows();
  for (const fn of listeners) {
    try { fn(entities); } catch (err) { console.error("Messwerte:", err); }
  }
}

// Only the embedding page may send values.
addEventListener("message", (e) => {
  if (window.parent === window || e.source !== window.parent) return;
  const d = e.data;
  if (!d || d.typ !== "haus-modell/messwerte" || typeof d.werte !== "object") return;
  applyValues(d.werte);
});

export function announceEntities() {
  if (window.parent === window) return;
  const entitaeten = allEntities();
  if (!entitaeten.length) return;
  // Target origin "*": only a list of entity ids goes out, and the viewer does
  // not know the origin of the embedding page.
  window.parent.postMessage({ typ: "haus-modell/entitaeten", entitaeten }, "*");
}

document.getElementById("readings").onchange = (e) => {
  deviceLabels.visible = e.target.checked;
};
