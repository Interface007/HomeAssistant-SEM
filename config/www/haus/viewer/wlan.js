/*
 * WLAN coverage: received level of the access points as a point cloud.
 *
 * Everything this module needs comes from the metadata: the access points
 * carry `Pset_Funk_AP` (EIRP per band, frequency, cap per component), every
 * damping component carries `Pset_Funk` (dB/m inside the material, loss per
 * surface, fixed loss per passage). Both are written by build_ifc.py from the
 * `funk` block in haus.yaml - the derivation of every number lives there, not
 * here.
 *
 * Per sample point and access point one straight ray:
 *   level = EIRP - receive offset - free space loss - sum over the components
 *   receive offset  `Empfang_Abschlag_dB_*`: lost even in plain sight (phone,
 *                   body, antenna pattern), measured
 *   free space   20 lg(d/m) + 20 lg(f/GHz) + 32.45
 *   component    min(cap, 2 x surface + dB/m x path inside + fixed)
 *   whole ray    sum of components and soil, at most `Grenze_Gesamt_dB`
 * The path inside is measured on the mesh itself, so thickness and angle of
 * incidence are both in it. A damping core inside a piece of furniture
 * (`Pset_Funk_Kern_<n>`: water, iron frame) is a component of its own. No reflection, no diffraction, no antenna pattern:
 * a lower bound rather than a forecast. A point shows the best access point.
 *
 * Sample points fill the rooms (IfcSpace outline, floor and height from the
 * metadata). The 5 GHz grid is offset by half a spacing in all three axes, so
 * with both bands on the clouds interleave instead of covering each other -
 * every point is still computed exactly where it is drawn.
 *
 * Outside, one layer of points reaches OUTDOOR_REACH beyond the outer walls,
 * OUTDOOR_HEIGHT above the terrain, at twice the indoor spacing (the area is
 * twenty times the floor plan). The terrain is not modelled; its height comes
 * from the lot boundary, whose band carries the terrain heights of the site
 * plan, and from the markers of the measured terrain points, by inverse
 * distance weighting - an estimate, as in haus.yaml. These
 * points belong to the storey "Grundstück", so the component tree switches
 * them together with boundary and neighbouring house. The neighbouring house
 * has no `Pset_Funk` and does not damp; points inside it are left out.
 *
 * Soil: the part of a ray below that terrain and outside the house counts as
 * one more damping body, `Erdreich_dB_m_*` from `Pset_Funk_AP`, with the same
 * cap as a component. Terrain and floor plan are put on a grid once per
 * computation, the ray is sampled every SOIL_STEP.
 *
 * The pset and property names (`Pset_Funk`, `dB_m_ghz_5`, ...) are German on
 * purpose: they are the data format of the converter.
 */
import * as THREE from "three";
import { byGid, meta, model } from "haus/state.js";
import { clipPlane, scene } from "haus/scene.js";
import { displayStorey } from "haus/tree.js";

const BANDS = [
  { key: "ghz_2_4", label: "2,4 GHz", color: 0xffd400, input: "wlan24", offset: 0 },
  { key: "ghz_5", label: "5 GHz", color: 0x18b84a, input: "wlan5", offset: 0.5 },
];
// Display range of the level. Above TOP every point is full size; below
// BOTTOM there is no usable connection and no point is drawn.
const TOP = -35, BOTTOM = -90;
const MIN_DISTANCE = 0.5;     // m; inside that the far field formula is moot
const DEDUPE = 1e-4;          // m; hits closer than that are one surface
const TOUCH = 0.01;           // m; parts of one component closer than that are one passage
const OUTDOOR_REACH = 20;     // m beyond the outer walls
const OUTDOOR_HEIGHT = 1.0;   // m above terrain: a phone in the hand
const OUTDOOR_SPACING = 2;    // times the indoor spacing
// Outer wall face from the room outlines: the thickest outer wall plus
// plaster is under half a metre. A point closer than that to a room is the
// house, not the garden.
const WALL_MARGIN = 0.5;
const OUTDOOR = "Grundstück"; // storey key of the outdoor points (displayStorey)
const OUTDOOR_ROOM = "__aussen__";
const GRID = 0.25;            // m; cell of the terrain and floor plan grid
const SOIL_STEP = 0.1;        // m; sampling of a ray against the terrain

const statusEl = document.getElementById("wlanStatus");
const roomsEl = document.getElementById("wlanRooms");
const spacingSel = document.getElementById("wlanSpacing");
const apsEl = document.getElementById("wlanAps");
// Switched-off access points by GlobalId. Kept across a new model and a new
// spacing: a switch the user set should not flip back on by itself.
const disabledAps = new Set();
// Senders already shown once. A sender that is not WLAN (`Dienst`, e.g. the
// Bluetooth adapter) starts switched off the first time it appears, so it
// does not flatter the WLAN figures; after that the user's switch counts.
const seenAps = new Set();

let result = null;            // { spacing, bands: { key: [...] }, rooms }
let running = null;           // promise of the computation in progress
let generation = 0;           // bumped on every new model: stale runs give up
const clouds = new Map();     // band key -> THREE.Group (one Points per storey)
let visibleStoreys = null;    // null: all

// ------------------------------------------------------------ Geometry
const lossOf = (f) => BANDS.map((b) => ({
  perM: Number(f[`dB_m_${b.key}`]) || 0,
  surface: Number(f[`Grenzflaeche_dB_${b.key}`]) || 0,
  fixed: Number(f[`Fest_dB_${b.key}`]) || 0,
}));

function collect() {
  model.updateMatrixWorld(true);
  const proxies = [], aps = [];
  // Own proxies instead of the scene meshes: those change their material
  // (plan, realistic, neon) and with it the side that a ray can hit. The
  // proxies share the geometry and are always double sided.
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  for (const [gid, meshes] of byGid) {
    const psets = meta[gid]?.psets;
    if (psets?.Pset_Funk_AP) {
      const box = new THREE.Box3();
      for (const o of meshes) box.expandByObject(o);
      aps.push({ gid, name: meta[gid].name || gid,
                 pos: box.getCenter(new THREE.Vector3()),
                 pset: psets.Pset_Funk_AP });
      continue;
    }
    // Damping cores (`Pset_Funk_Kern_<n>`): an axis-parallel box in model
    // coordinates inside a piece of furniture - the water of the aquarium,
    // the iron frame of the piano. Each is a body of its own on the ray,
    // next to the casing that carries `Pset_Funk`.
    for (const [name, k] of Object.entries(psets ?? {})) {
      if (!name.startsWith("Pset_Funk_Kern_")) continue;
      const loss = lossOf(k);
      if (loss.every((l) => !l.perM && !l.fixed)) continue;
      const size = [k.X1 - k.X0, k.Z1 - k.Z0, k.Y1 - k.Y0];
      if (!size.every((v) => v > 0)) continue;
      const p = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
      p.position.set((k.X0 + k.X1) / 2, (k.Z0 + k.Z1) / 2, -(k.Y0 + k.Y1) / 2);
      p.updateMatrixWorld(true);
      p.userData.loss = loss;
      p.userData.gid = `${gid}#${name}`;
      proxies.push(p);
    }
    const f = psets?.Pset_Funk;
    if (!f) continue;
    const loss = lossOf(f);
    if (loss.every((l) => !l.perM && !l.fixed)) continue;
    for (const o of meshes) {
      const p = new THREE.Mesh(o.geometry, material);
      p.matrixAutoUpdate = false;
      p.matrixWorld.copy(o.matrixWorld);
      p.userData.loss = loss;
      p.userData.gid = gid;
      proxies.push(p);
    }
  }
  return { proxies, aps };
}

function inside(poly, x, y) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

// Sample points in model coordinates (X east, Y north, Z up), per room.
function samples(spacing, offset) {
  const out = [];
  for (const [gid, m] of Object.entries(meta)) {
    // Rooms of a further building (the neighbour's house) get no points.
    if (m.typ !== "IfcSpace" || !m.umriss?.length || m.gebaeude_geschoss) continue;
    const poly = m.umriss.map(([x, y]) => [Number(x), Number(y)]);
    const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
    const d = spacing * offset;
    const z0 = Number(m.boden) + 0.2, z1 = Number(m.boden) + Number(m.raumhoehe) - 0.1;
    const storey = displayStorey(m);
    for (let x = Math.min(...xs) + spacing / 2 + d; x < Math.max(...xs); x += spacing) {
      for (let y = Math.min(...ys) + spacing / 2 + d; y < Math.max(...ys); y += spacing) {
        if (!inside(poly, x, y)) continue;
        for (let z = z0 + d; z < z1; z += spacing) {
          out.push({ room: gid, storey, x, y, z });
        }
      }
    }
  }
  return out;
}

// Distance from (x, y) to the polygon outline; 0 inside.
function distanceTo(poly, x, y) {
  if (inside(poly, x, y)) return 0;
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, ay] = poly[j], [bx, by] = poly[i];
    const dx = bx - ax, dy = by - ay;
    const t = THREE.MathUtils.clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1), 0, 1);
    best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }
  return best;
}

// Mesh vertices in model coordinates for the lot elements of one kind.
function lotMeshes(art) {
  const out = [];
  for (const [gid, meshes] of byGid) {
    if (meta[gid]?.psets?.Pset_Grundstueck?.Art === art) out.push(...meshes);
  }
  return out;
}

// Terrain height under (x, y): inverse distance weighting over the vertices
// of the boundary band and of the terrain point markers (`gelaendepunkte`).
// Band and markers are 10 cm high; the band has its top on the terrain, the
// markers their bottom: +5 / -5 cm. Without either: 0.
function terrain() {
  const pts = [];
  const v = new THREE.Vector3();
  for (const [art, dz] of [["Grenze", 0.05], ["Gelaendepunkte", -0.05]]) {
    for (const o of lotMeshes(art)) {
      const pos = o.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
        pts.push([v.x, -v.z, v.y + dz]);
      }
    }
  }
  if (!pts.length) return () => 0;
  return (x, y) => {
    let w = 0, z = 0;
    for (const [px, py, pz] of pts) {
      const d2 = (px - x) ** 2 + (py - y) ** 2;
      if (d2 < 1e-6) return pz;
      w += 1 / d2;
      z += pz / d2;
    }
    return z / w;
  };
}

function roomOutlines() {
  return Object.values(meta)
    .filter((m) => m.typ === "IfcSpace" && m.umriss?.length && !m.gebaeude_geschoss)
    .map((m) => m.umriss.map(([x, y]) => [Number(x), Number(y)]));
}

// Everything outside the walls, built once per computation: the outer wall
// rectangle, the terrain height and a grid that knows for each cell the
// terrain and whether the house stands there.
function site() {
  const rooms = roomOutlines();
  if (!rooms.length) return null;
  const xs = rooms.flat().map((p) => p[0]), ys = rooms.flat().map((p) => p[1]);
  const box = {
    x0: Math.min(...xs) - WALL_MARGIN, x1: Math.max(...xs) + WALL_MARGIN,
    y0: Math.min(...ys) - WALL_MARGIN, y1: Math.max(...ys) + WALL_MARGIN,
  };
  const ground = terrain();
  const isHouse = (x, y) => rooms.some((poly) => distanceTo(poly, x, y) < WALL_MARGIN);
  // Grid a little beyond the outdoor ring; outside it no soil is counted.
  const r = OUTDOOR_REACH + 2;
  const gx0 = box.x0 - r, gy0 = box.y0 - r;
  const nx = Math.ceil((box.x1 - box.x0 + 2 * r) / GRID);
  const ny = Math.ceil((box.y1 - box.y0 + 2 * r) / GRID);
  const height = new Float32Array(nx * ny);
  const house = new Uint8Array(nx * ny);
  let top = -Infinity;
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      const x = gx0 + (i + 0.5) * GRID, y = gy0 + (j + 0.5) * GRID;
      const k = i * ny + j;
      house[k] = x > box.x0 && x < box.x1 && y > box.y0 && y < box.y1 && isHouse(x, y) ? 1 : 0;
      height[k] = ground(x, y);
      if (!house[k]) top = Math.max(top, height[k]);
    }
  }
  // Light wells in front of the cellar windows (`Pset_Lichtschacht`): air
  // from the shaft floor up, a box in model coordinates.
  const wells = Object.values(meta).map((m) => m?.psets?.Pset_Lichtschacht)
    .filter((w) => w && [w.X0, w.X1, w.Y0, w.Y1, w.Z0].every(Number.isFinite));
  const inWell = (x, y, z) => wells.some((w) =>
    x > w.X0 && x < w.X1 && y > w.Y0 && y < w.Y1 && z > w.Z0);
  // Model coordinates -> metres of soil overhead at that point (0: air or house).
  const soilDepth = (x, y, z) => {
    if (inWell(x, y, z)) return 0;
    const i = Math.floor((x - gx0) / GRID), j = Math.floor((y - gy0) / GRID);
    if (i < 0 || j < 0 || i >= nx || j >= ny) return 0;
    const k = i * ny + j;
    return house[k] ? 0 : height[k] - z;
  };
  return { rooms, box, ground, isHouse, soilDepth, top };
}

function outdoorSamples(spacing, offset, s) {
  if (!s) return [];
  const { x0, x1, y0, y1 } = s.box;
  const neighbours = lotMeshes("Nachbargebaeude").map((o) => {
    const b = new THREE.Box3().setFromObject(o);
    return { x0: b.min.x, x1: b.max.x, y0: -b.max.z, y1: -b.min.z };
  });
  const step = spacing * OUTDOOR_SPACING, d = step * offset;
  const out = [];
  for (let x = x0 - OUTDOOR_REACH + step / 2 + d; x < x1 + OUTDOOR_REACH; x += step) {
    for (let y = y0 - OUTDOOR_REACH + step / 2 + d; y < y1 + OUTDOOR_REACH; y += step) {
      if (Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(y0 - y, 0, y - y1)) > OUTDOOR_REACH) continue;
      if (s.isHouse(x, y)) continue;
      if (neighbours.some((b) => x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1)) continue;
      out.push({ room: OUTDOOR_ROOM, storey: OUTDOOR, x, y, z: s.ground(x, y) + OUTDOOR_HEIGHT });
    }
  }
  return out;
}

// Metres of the straight path a -> b (scene coordinates) that run through
// soil. Rays that stay above the highest terrain cost nothing.
function soilPath(a, b, s) {
  if (!s || Math.min(a.y, b.y) >= s.top) return 0;
  const length = a.distanceTo(b);
  const n = Math.max(1, Math.ceil(length / SOIL_STEP));
  let inSoil = 0;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const x = a.x + (b.x - a.x) * t, y = -(a.z + (b.z - a.z) * t), z = a.y + (b.y - a.y) * t;
    if (s.soilDepth(x, y, z) > 0) inSoil++;
  }
  return inSoil * length / n;
}

// ------------------------------------------------------------ Physics
const raycaster = new THREE.Raycaster();
const dir = new THREE.Vector3();

// Is point p inside the mesh? Odd number of surfaces towards far away,
// by majority over three axes: furniture is built from several boxes in
// one mesh, a single ray along a shared face or edge miscounts.
const probe = new THREE.Raycaster();
const AXES = [new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1)];
function insideMesh(mesh, p) {
  let votes = 0;
  for (const d of AXES) {
    probe.set(p, d);
    probe.far = 100;
    let n = 0, last = -Infinity;
    for (const h of probe.intersectObject(mesh, false)) {
      if (h.distance - last > DEDUPE) { n++; last = h.distance; }
    }
    votes += n % 2;
  }
  return votes >= 2;
}

// Loss in dB per band along the straight line a -> b.
// opts (radio links between two devices, funk.js):
//   exclude  Set of GlobalIds left out - the devices at both ends
//   ends     a may sit inside a body as well (a sensor in its pot)
//   parts    array that receives { gid, db } per passage, 2.4 GHz
function pathLoss(a, b, proxies, cap, opts = {}) {
  dir.subVectors(b, a);
  const length = dir.length();
  dir.divideScalar(length);
  raycaster.set(a, dir);
  raycaster.far = length;
  const byMesh = new Map();
  for (const h of raycaster.intersectObjects(proxies, false)) {
    if (opts.exclude?.has(String(h.object.userData.gid).split("#")[0])) continue;
    if (!byMesh.has(h.object)) byMesh.set(h.object, []);
    const list = byMesh.get(h.object);
    if (!list.length || h.distance - list[list.length - 1] > DEDUPE) list.push(h.distance);
  }
  // Links: either end may sit inside a body (a sensor in its pot). Only
  // what the test confirms is added; a surface still without partner is a
  // graze along a face or edge and is dropped, not run to the end.
  if (opts.ends) {
    for (const [mesh, ds] of byMesh) {
      if (!(ds.length % 2)) continue;
      if (insideMesh(mesh, a)) ds.unshift(0);
      if (ds.length % 2 && insideMesh(mesh, b)) ds.push(length);
      if (ds.length % 2) ds.pop();
      if (!ds.length) byMesh.delete(mesh);
    }
  }
  // A component with several colours arrives as one mesh per colour (the
  // aquarium: frame, gravel, water, cover). Its fixed loss and surfaces
  // count once per passage through the COMPONENT, not once per mesh: the
  // spans of all its meshes are merged where they touch.
  const byElement = new Map();
  for (const [mesh, ds] of byMesh) {
    // In and out in pairs. An odd count means the point sits inside the
    // body (a sample inside a piece of furniture): the path ends there.
    if (ds.length % 2) ds.push(length);
    const key = mesh.userData.gid ?? mesh;
    if (!byElement.has(key)) byElement.set(key, { loss: mesh.userData.loss, spans: [] });
    for (let i = 0; i < ds.length; i += 2) byElement.get(key).spans.push([ds[i], ds[i + 1]]);
  }
  const total = BANDS.map(() => 0);
  let current = null;
  const add = (loss, path) => loss.forEach((l, k) => {
    const db = Math.min(cap, 2 * l.surface + l.perM * path + l.fixed);
    total[k] += db;
    if (k === 0 && opts.parts) opts.parts.push({ gid: current, path, db });
  });
  for (const [key, { loss, spans }] of byElement) {
    current = key;
    spans.sort((a, b) => a[0] - b[0]);
    let [from, to] = spans[0], path = to - from;
    for (const [a, b] of spans.slice(1)) {
      if (a - to > TOUCH) { add(loss, path); [from, to] = [a, b]; path = b - a; continue; }
      path += Math.max(0, b - Math.max(a, to));
      to = Math.max(to, b);
    }
    add(loss, path);
  }
  return total;
}

function freeSpace(d, ghz) {
  return 20 * Math.log10(Math.max(d, MIN_DISTANCE)) + 20 * Math.log10(ghz) + 32.45;
}

const toScene = (p) => new THREE.Vector3(p.x, p.z, -p.y);

async function compute(spacing, gen) {
  const { proxies, aps } = collect();
  if (!aps.length) throw new Error("keine Access Points mit Pset_Funk_AP im Modell");
  // The room bodies are prisms up to the highest point of the room; under a
  // sloped roof their upper corners stick out into the open. A point counts
  // only if something lies above it - roof, ceiling or slab.
  const up = new THREE.Raycaster();
  up.far = 30;
  const covered = (p) => {
    up.set(toScene(p), new THREE.Vector3(0, 1, 0));
    return up.intersectObjects(proxies, false).length > 0;
  };
  const ground = site();
  const work = BANDS.map((band) => ({
    band, points: [...samples(spacing, band.offset).filter(covered),
                   ...outdoorSamples(spacing, band.offset, ground)] }));
  const total = work.reduce((n, w) => n + w.points.length, 0) * aps.length;
  let done = 0, last = performance.now();
  const bands = {};
  for (const { band, points } of work) {
    const k = BANDS.indexOf(band);
    for (const p of points) {
      const target = toScene(p);
      // Every access point separately, not only the best one: switching one
      // off in the panel must not need a new computation.
      p.levels = aps.map((ap) => {
        done++;
        const eirp = Number(ap.pset[`EIRP_dBm_${band.key}`]);
        const ghz = Number(ap.pset[`Frequenz_GHz_${band.key}`]);
        if (!Number.isFinite(eirp) || !Number.isFinite(ghz)) return -Infinity;
        const cap = Number(ap.pset.Grenze_dB) || 40;
        const d = ap.pos.distanceTo(target);
        const soilPerM = Number(ap.pset[`Erdreich_dB_m_${band.key}`]) || 0;
        const soil = soilPerM ? Math.min(cap, soilPerM * soilPath(ap.pos, target, ground)) : 0;
        // What the phone loses even in plain sight (`empfang_abschlag_db`).
        const rx = Number(ap.pset[`Empfang_Abschlag_dB_${band.key}`]) || 0;
        // Cap for the whole ray (`grenze_gesamt_db`): some way round is
        // always there - staircase, doors, windows.
        const capAll = Number(ap.pset.Grenze_Gesamt_dB) || Infinity;
        const damping = Math.min(capAll, pathLoss(ap.pos, target, proxies, cap)[k] + soil);
        return eirp - rx - freeSpace(d, ghz) - damping;
      });
      if (performance.now() - last > 30) {
        statusEl.textContent = `rechnet … ${Math.round(100 * done / total)} %`;
        await new Promise((r) => setTimeout(r, 0));
        if (gen !== generation) return null;
        last = performance.now();
      }
    }
    bands[band.key] = points;
  }
  return { spacing, bands, aps, proxies: proxies.length };
}

// Best level per point among the access points that are switched on.
function pick() {
  if (!result) return;
  const on = result.aps.map((ap) => !disabledAps.has(ap.gid));
  for (const band of BANDS) {
    for (const p of result.bands[band.key]) {
      p.level = -Infinity;
      p.ap = null;
      p.levels.forEach((level, i) => {
        if (on[i] && level > p.level) { p.level = level; p.ap = result.aps[i].name; }
      });
    }
  }
}

// One switch per access point, straight from the metadata - available before
// the first computation, so one can start with an access point already off.
function renderAps() {
  apsEl.replaceChildren();
  const found = Object.entries(meta)
    .filter(([, m]) => m.psets?.Pset_Funk_AP)
    .sort(([, a], [, b]) => String(a.name).localeCompare(String(b.name)));
  for (const [gid, m] of found) {
    const service = String(m.psets.Pset_Funk_AP.Dienst ?? "wlan").toLowerCase();
    if (!seenAps.has(gid)) {
      seenAps.add(gid);
      if (service !== "wlan") disabledAps.add(gid);
    }
    const label = document.createElement("label");
    label.className = "row";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = !disabledAps.has(gid);
    cb.onchange = () => {
      if (cb.checked) disabledAps.delete(gid); else disabledAps.add(gid);
      refresh();
    };
    const pset = m.psets.Pset_Funk_AP;
    const text = document.createElement("span");
    text.textContent = `${m.name || gid}` + (service !== "wlan" ? ` [${service}]` : "");
    text.title = `EIRP ${pset.EIRP_dBm_ghz_2_4 ?? "—"} / ${pset.EIRP_dBm_ghz_5 ?? "—"} dBm`
      + " (2,4 / 5 GHz)";
    label.append(cb, text);
    apsEl.append(label);
  }
}

// Switches changed: new best values, new clouds, new table - no new rays.
function refresh() {
  if (!result) return;
  pick();
  clearClouds();
  renderRooms();
  show();
}

// ------------------------------------------------------------ Drawing
const VERTEX = /* glsl */ `
#include <common>
#include <clipping_planes_pars_vertex>
attribute float strength;
uniform float size;
uniform float scale;
varying float vStrength;
void main() {
  #include <begin_vertex>
  #include <project_vertex>
  #include <clipping_planes_vertex>
  vStrength = strength;
  gl_PointSize = size * (0.3 + 0.7 * strength) * scale / -mvPosition.z;
}`;
const FRAGMENT = /* glsl */ `
#include <clipping_planes_pars_fragment>
uniform vec3 color;
varying float vStrength;
void main() {
  #include <clipping_planes_fragment>
  vec2 c = gl_PointCoord - 0.5;
  if (dot(c, c) > 0.25) discard;
  gl_FragColor = vec4(color * (0.8 + 0.2 * vStrength), 0.35 + 0.6 * vStrength);
}`;

function buildCloud(band, points, spacing) {
  const group = new THREE.Group();
  group.name = `WLAN ${band.label}`;
  const byStorey = new Map();
  for (const p of points) {
    if (p.level < BOTTOM) continue;
    if (!byStorey.has(p.storey)) byStorey.set(p.storey, []);
    byStorey.get(p.storey).push(p);
  }
  for (const [storey, list] of byStorey) {
    // Outside the grid is coarser; the points grow with it.
    const step = storey === OUTDOOR ? spacing * OUTDOOR_SPACING : spacing;
    const material = new THREE.ShaderMaterial({
      uniforms: {
        color: { value: new THREE.Color(band.color) },
        size: { value: step * 0.3 },
        scale: { value: 1 },
      },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      clipping: true,
      clippingPlanes: [clipPlane],
    });
    const pos = new Float32Array(list.length * 3);
    const strength = new Float32Array(list.length);
    list.forEach((p, i) => {
      pos.set([p.x, p.z, -p.y], i * 3);
      strength[i] = THREE.MathUtils.clamp((p.level - BOTTOM) / (TOP - BOTTOM), 0, 1);
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geometry.setAttribute("strength", new THREE.BufferAttribute(strength, 1));
    const cloud = new THREE.Points(geometry, material);
    cloud.userData.storey = storey;
    cloud.renderOrder = 10;
    // Point size in pixels follows the perspective: half the drawing buffer
    // height over tan(fov/2) is the pixel count of one metre at distance 1.
    cloud.onBeforeRender = (r, s, camera) => {
      const h = r.getDrawingBufferSize(new THREE.Vector2()).y;
      material.uniforms.scale.value = camera.isPerspectiveCamera
        ? h / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) : h / 2;
    };
    group.add(cloud);
  }
  return group;
}

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function fmt(v) {
  return v == null || !Number.isFinite(v) ? "—" : `${Math.round(v)}`;
}

function renderRooms() {
  if (!result) { roomsEl.replaceChildren(); return; }
  const rows = new Map();
  for (const band of BANDS) {
    for (const p of result.bands[band.key]) {
      if (!rows.has(p.room)) rows.set(p.room, { [BANDS[0].key]: [], [BANDS[1].key]: [], aps: new Map() });
      const row = rows.get(p.room);
      if (Number.isFinite(p.level)) row[band.key].push(p.level);
      if (p.ap) row.aps.set(p.ap, (row.aps.get(p.ap) ?? 0) + 1);
    }
  }
  const order = { Kellergeschoss: 0, Erdgeschoss: 1, Dachgeschoss: 2, [OUTDOOR]: 3 };
  const outdoorMeta = { name: `Außen (${OUTDOOR_REACH} m)`, geschoss: "Grundstueck" };
  const info = (gid) => (gid === OUTDOOR_ROOM ? outdoorMeta : meta[gid]);
  const table = document.createElement("table");
  table.className = "wlan-rooms";
  table.innerHTML = "<thead><tr><th>Raum</th><th>2,4</th><th>5</th><th>AP</th></tr></thead>";
  const body = document.createElement("tbody");
  [...rows.entries()]
    .sort(([a], [b]) => (order[displayStorey(info(a))] ?? 9) - (order[displayStorey(info(b))] ?? 9)
      || String(info(a).name).localeCompare(String(info(b).name)))
    .forEach(([gid, row]) => {
      const tr = document.createElement("tr");
      const ap = [...row.aps.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "—";
      for (const text of [info(gid).name || gid, fmt(median(row[BANDS[0].key])),
                          fmt(median(row[BANDS[1].key])), ap.replace(/\s*\(.*\)$/, "")]) {
        const td = document.createElement("td");
        td.textContent = text;
        tr.append(td);
      }
      body.append(tr);
    });
  table.append(body);
  roomsEl.replaceChildren(table);
}

function clearClouds() {
  for (const group of clouds.values()) {
    scene.remove(group);
    group.traverse((o) => { if (o.isPoints) { o.geometry.dispose(); o.material.dispose(); } });
  }
  clouds.clear();
}

function applyStoreys() {
  for (const group of clouds.values()) {
    for (const c of group.children) {
      c.visible = !visibleStoreys || visibleStoreys.has(c.userData.storey);
    }
  }
}

function show() {
  for (const band of BANDS) {
    const on = document.getElementById(band.input).checked;
    if (on && result && !clouds.has(band.key)) {
      const group = buildCloud(band, result.bands[band.key], result.spacing);
      clouds.set(band.key, group);
      scene.add(group);
    }
    const group = clouds.get(band.key);
    if (group) group.visible = on;
  }
  applyStoreys();
}

async function update() {
  const wanted = BANDS.some((b) => document.getElementById(b.input).checked);
  const spacing = parseFloat(spacingSel.value);
  if (!wanted) { show(); return; }
  if (!model) return;
  if (result && result.spacing === spacing) { show(); return; }
  if (running) return;
  const gen = generation;
  const t0 = performance.now();
  running = compute(spacing, gen)
    .then((r) => {
      if (!r || gen !== generation) return;
      clearClouds();
      result = r;
      pick();
      const n = BANDS.reduce((s, b) => s + r.bands[b.key].length, 0);
      statusEl.textContent = `${r.aps.length} Access Points, ${r.proxies} dämpfende `
        + `Körper, ${n} Punkte · ${((performance.now() - t0) / 1000).toFixed(1)} s`;
      renderRooms();
    })
    .catch((err) => { statusEl.textContent = `Fehler: ${err.message}`; console.warn(err); })
    .finally(() => { running = null; update(); });
}

// ------------------------------------------------------------ Links
// One straight link between two points in model coordinates (x east,
// y north, z up), 2.4 GHz, with the same damping as the coverage: for the
// radio links of funk.js (Thread, BLE gateway, plant sensors). Components
// in `exclude` (GlobalIds: the devices at both ends) are left out; the end
// points may sit inside a body. Proxies and terrain are kept per model.
let linkWorld = null;
export function linkLoss(from, to, { exclude, ghz, cap = 40, capAll = Infinity,
                                     soilPerM = 0 } = {}) {
  linkWorld ??= { proxies: collect().proxies, ground: site() };
  const a = toScene(from), b = toScene(to);
  const parts = [];
  const d = a.distanceTo(b);
  const damping = pathLoss(a, b, linkWorld.proxies, cap,
                           { exclude, ends: true, parts })[0];
  const soil = soilPerM ? Math.min(cap, soilPerM * soilPath(a, b, linkWorld.ground)) : 0;
  if (soil) parts.push({ gid: "Erdreich", db: soil });
  parts.sort((p, q) => q.db - p.db);
  return { distance: d, free: freeSpace(d, ghz), damping: Math.min(capAll, damping + soil),
           capped: damping + soil > capAll, parts };
}

// A new model invalidates everything; a running computation notices through
// `generation` and stops at its next pause.
export function resetWlan() {
  generation++;
  result = null;
  linkWorld = null;
  clearClouds();
  renderRooms();
  renderAps();
  statusEl.textContent = "Aus – Häkchen setzen zum Rechnen";
  update();
}

// Storey filter from the component tree: a storey that is switched off
// takes its points along.
export function setWlanStoreys(storeys) {
  visibleStoreys = storeys;
  applyStoreys();
}

for (const band of BANDS) document.getElementById(band.input).addEventListener("change", update);
spacingSel.addEventListener("change", update);

// For tests and fault finding: the computed levels without the cloud.
window.houseWlan = () => result;
