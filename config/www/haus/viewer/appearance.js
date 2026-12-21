/*
 * Three ways of drawing the same model.
 *
 * "Plan" is the CAD look of the overview: one flat color per IFC class, even
 * light from everywhere, nothing that distracts from reading the building.
 *
 * "Realistic" is for walking through it: surface colors instead of layer
 * colors, a sun that casts shadows through the windows, a sky that lights the
 * rooms softly, screen-space ambient occlusion that darkens corners and edges,
 * and the modelled light fixtures actually glowing. That is what makes a game
 * engine feel "real" - not the polygon count, but light that comes from
 * somewhere and gets caught in corners.
 *
 * Every mesh carries both materials (userData.planMaterial / realMaterial);
 * switching is a pointer swap, no rebuilding. The surface colors are
 * assumptions, not survey data: the model knows "Aussenwand 30 cm", not the
 * paint. They are chosen to look like an ordinary plastered house with wooden
 * floors and are meant as a backdrop, not as a finish schedule. Where the
 * model does know the finish - floors from the block `bodenbelaege` - belag.js
 * draws it instead.
 *
 * "Neon" is the dark overview with glowing edges; its materials, stage and
 * bloom live in neon.js. Realistic wins over neon: walking from the neon view
 * shows the rooms in daylight and hands back to neon on leaving.
 */
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { byStorey, meta } from "haus/state.js";
import { mitRaster } from "haus/raster.js";
import { bodenMaterial, daemmMaterial, istBoden, istDaemmplatte, istPflaster, istWandfliese, wandfliesenMaterial } from "haus/belag.js";
import { drawNeon, ensureNeon, resetNeon, showNeonStage } from "haus/neon.js";
import {
  BEHIND_TYPES, camera, clipPlane, main, planLights, pushBack, renderer, scene,
} from "haus/scene.js";

export let realistic = false;
export let neon = false;

renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
// The sun does not move, so the shadow map only changes with what casts a
// shadow: the model, the visible components and the section height.
// `draw` notices that and renders the map anew only then.
renderer.shadowMap.autoUpdate = false;

// ------------------------------------------------------------ Surfaces
// Colors per IFC class and material text. Slabs and roofs are colored per
// face orientation (see `paintByNormal`): the top of a ceiling slab is the
// floor of the room above, its underside the white ceiling below.
const SURFACE = {
  wall:      { color: 0xeeeae2, roughness: 0.92 },   // plaster, painted
  cellar:    { color: 0xd6d2ca, roughness: 0.95 },   // masonry / concrete
  door:      { color: 0xf1efe9, roughness: 0.45 },   // white lacquer
  wood:      { color: 0xa7794a, roughness: 0.6 },
  beech:     { color: 0xd6a26a, roughness: 0.5 },    // stair treads, photo 20261112_065219
  softwood:  { color: 0xc49a66, roughness: 0.7 },
  concrete:  { color: 0xb9b5ad, roughness: 0.9 },
  stone:     { color: 0xb0a99c, roughness: 0.85 },
  chimney:   { color: 0xc4bcb0, roughness: 0.9 },
  eps:       { color: 0xf3f3ef, roughness: 0.95 },
  device:    { color: 0xf2f2ee, roughness: 0.4 },
  ceramic:   { color: 0xf7f7f5, roughness: 0.15 },
  metal:     { color: 0x9aa0a4, roughness: 0.4, metalness: 0.6 },
  steelTeal: { color: 0x2fb89a, roughness: 0.45, metalness: 0.3 },   // stair stringers, railing (photos 2026-11-22)
  steelPrimer: { color: 0x7a3328, roughness: 0.6, metalness: 0.3 },  // primed steel column in DG-IW-4a (photo 020)
  cable:     { color: 0x303235, roughness: 0.6 },
  solar:     { color: 0x1f2a3a, roughness: 0.25, metalness: 0.3 },
  other:     { color: 0xd9d6cf, roughness: 0.8 },
  marker:    { color: 0xe6007e, roughness: 0.5 },    // WLAN measuring points
  unplaced:  { color: 0xd62828, roughness: 0.5 },    // sensors not yet surveyed
  // Share of the lot (grundstueck.teilflaechen): translucent green, so the
  // ground stays visible. Same saturation and lightness as the red it
  // replaced (0xd62828, the red hatching of the Aufteilungsplan), hue 0 -> 120.
  lotShare:  { color: 0x28d628, roughness: 0.9, transparent: true, opacity: 0.35, depthWrite: false },
  // The neighbours' share (Nr. 21, material "Teilflaeche Nachbar"): same hue,
  // lighter, so both parts read as lot but the own one stands out.
  lotShareNeighbour: { color: 0x9cf09c, roughness: 0.9, transparent: true, opacity: 0.35, depthWrite: false },
  // Obstacles on the lot (grundstueck.hindernisse): hedge dark green (cherry
  // laurel, photo 20261128_garten_west_hecke), net a dark veil.
  hedge:     { color: 0x2f4a2a, roughness: 0.95 },
  // Cat climbing frame north of the house (photos 2026-12-01): grey
  // weathered boards, teal artificial turf, a light wicker basket, a dark
  // dead branch, an orange-painted steel bar.
  weathered: { color: 0x7a6e60, roughness: 0.9 },
  turf:      { color: 0x1f7f72, roughness: 1.0 },
  wicker:    { color: 0xc9c3b2, roughness: 0.9 },
  deadwood:  { color: 0x4e4339, roughness: 0.95 },
  steelOrange: { color: 0xc0583c, roughness: 0.5, metalness: 0.3 },
  // Paths and outdoor steps (grundstueck.wege), colours from the photos of
  // 2026-11-29: anthracite block steps, light paving, red-brown slabs.
  pavingDark:  { color: 0x55575a, roughness: 0.9 },
  pavingLight: { color: 0xc8bfae, roughness: 0.9 },
  gravel: { color: 0x8f8b84, roughness: 1.0 },
  pavingRed:   { color: 0x8a5a4a, roughness: 0.9 },
  net:       { color: 0x3a3d3a, roughness: 0.9, transparent: true, opacity: 0.25, depthWrite: false },
};

// Face colors for slabs: [top, underside, edge]. The top of the base slab is
// the cellar floor (concrete), every other slab carries a wooden floor.
const SLAB_FACES = {
  "Bodenplatte":              [0xa9a59d, 0xa9a59d, 0xa9a59d],
  "Decke ueber Keller":       [0xb68b5e, 0xe2dfd8, 0xe0ddd6],
  "Decke ueber Erdgeschoss":  [0xb68b5e, 0xf4f2ee, 0xe0ddd6],
  "Decke ueber Dachgeschoss": [0xc9b28c, 0xf4f2ee, 0xe0ddd6],
  "Terrasse":                 [0xb0a99c, 0xb0a99c, 0xb0a99c],
  _default:                   [0xb68b5e, 0xf4f2ee, 0xe0ddd6],
};
// Roof: tiles outside, plastered slope inside, edges in between.
const ROOF_FACES = [0x8e4a38, 0xf1eee8, 0xd8d2c6];

function surfaceOf(m) {
  const type = m?.typ ?? "";
  const mat = m?.material ?? "";
  // Measuring points are no devices: a signal colour, so they are found.
  if (m?.psets?.Pset_Messpunkt) return "marker";
  // A sensor that only knows its room stays red in every view until measured.
  if (m?.psets?.Pset_Sensorlage?.Eingemessen === false) return "unplaced";
  if (m?.psets?.Pset_Grundstueck?.Art === "Teilflaechen") {
    return /Nachbar/i.test(mat) ? "lotShareNeighbour" : "lotShare";
  }
  if (m?.psets?.Pset_Grundstueck?.Art === "Wege") {
    return /anthrazit/i.test(mat) ? "pavingDark"
      : /rotbraun/i.test(mat) ? "pavingRed" : /Kies/i.test(mat) ? "gravel" : "pavingLight";
  }
  if (m?.psets?.Pset_Grundstueck?.Art === "Hindernisse") {
    if (/Bewuchs/i.test(mat)) return "hedge";
    if (/Netz/i.test(mat)) return "net";
    if (/Kunstrasen/i.test(mat)) return "turf";
    if (/Korb/i.test(mat)) return "wicker";
    if (/Totholz/i.test(mat)) return "deadwood";
    if (/orange/i.test(mat)) return "steelOrange";
    if (/verwittert/i.test(mat)) return "weathered";
    if (/Holz/i.test(mat)) return "softwood";
    if (/Alu|Stahl|Metall/i.test(mat)) return "metal";
  }
  switch (type) {
    case "IfcWall": return /Keller|Beton/i.test(mat) ? "cellar" : "wall";
    case "IfcDoor": return "door";
    case "IfcStairFlight":
      return /Buche/i.test(mat) ? "beech" : /Holz/i.test(mat) ? "wood" : "concrete";
    case "IfcBeam": case "IfcColumn": return /Stahl/i.test(mat) ? "steelPrimer" : "softwood";
    case "IfcMember": case "IfcRailing":
      return /tuerkis/i.test(mat) ? "steelTeal" : "metal";
    case "IfcChimney": return "chimney";
    case "IfcCovering": return "eps";
    // Sanitary parts are furniture in the model too (WC bowl, flush plate).
    case "IfcFurniture":
      return /Keramik/i.test(mat) ? "ceramic"
        : /Kunststoff weiss|Spuelkasten/i.test(mat) ? "device" : "wood";
    case "IfcSanitaryTerminal": return "ceramic";
    case "IfcSpaceHeater": case "IfcUnitaryControlElement": return "device";
    case "IfcSolarDevice": return "solar";
    case "IfcPipeSegment": case "IfcValve": case "IfcDiscreteAccessory": return "metal";
    case "IfcCableSegment": case "IfcCableCarrierSegment": return "cable";
    case "IfcOutlet": case "IfcSwitchingDevice": case "IfcSensor":
    case "IfcJunctionBox": case "IfcCommunicationsAppliance":
    case "IfcElectricFlowStorageDevice": return "device";
    case "IfcBuildingElementProxy":    // installation wall, pipe boxing, light well
      return /Fliese|gefliest/i.test(mat) ? "ceramic"
        : /verzinkt/i.test(mat) ? "metal"
        : /GFK/i.test(mat) ? "device"
        : /tapeziert|Putz|Gipskarton/i.test(mat) ? "wall" : "other";
    default: return /Stein/i.test(mat) ? "stone" : "other";
  }
}

const shared = new Map();
function standard(key, side = THREE.DoubleSide) {
  const id = `${key}:${side}`;
  if (!shared.has(id)) {
    shared.set(id, mitRaster(new THREE.MeshStandardMaterial({
      metalness: 0, ...SURFACE[key], clippingPlanes: [clipPlane], side,
    })));
    shared.get(id).userData.own = false;
  }
  return shared.get(id);
}

// ------------------------------------------------------------ Orientation
// Furniture and devices are drawn from the front only. Double sided, the
// underside of a table leg that stands exactly on the floor flickers up
// through the floor covering, and every inner face of overlapping parts
// shows through the outer one where the depth buffer is unsure - the
// furniture looked translucent. Single sided needs closed bodies whose faces
// all point outwards; build_ifc.py writes them so, but the glTF export turns
// the triangle sets around and leaves extruded bodies as they are. So the
// viewer settles it itself: per body (triangles connected by shared corner
// positions) the signed volume, and a body with negative volume is turned.
// Parts that only touch become one body; their windings agree (one helper,
// one export), so the sum of their volumes has the right sign.
// Open surfaces (a foil, a plane, an open pipe end) keep both sides. Walls, slabs and the like stay double sided anyway:
// the section plane cuts them open, and the cut has to look solid.
const STRUCTURE = new Set([
  "IfcWall", "IfcSlab", "IfcRoof", "IfcCovering", "IfcChimney", "IfcBeam",
  "IfcColumn", "IfcStairFlight", "IfcMember", "IfcRailing", "IfcWindow", "IfcDoor", "IfcCivilElement",
  "IfcGeographicElement", "IfcOpeningElement", "IfcSpace",
]);
const closedShell = new WeakMap();   // geometry -> true / false

function orientOutward(g) {
  if (closedShell.has(g)) return closedShell.get(g);
  const pos = g.attributes.position, idx = g.index;
  if (!pos || !idx) { closedShell.set(g, false); return false; }
  // Corner identity by position: the export writes separate vertices per face.
  const ids = new Map(), vid = new Int32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const k = `${Math.round(pos.getX(i) * 1e5)},${Math.round(pos.getY(i) * 1e5)},`
      + `${Math.round(pos.getZ(i) * 1e5)}`;
    if (!ids.has(k)) ids.set(k, ids.size);
    vid[i] = ids.get(k);
  }
  const parent = Int32Array.from({ length: ids.size }, (_, i) => i);
  const root = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const n = idx.count / 3;
  for (let t = 0; t < n; t++) {
    const a = root(vid[idx.getX(3 * t)]);
    for (const j of [1, 2]) {
      const b = root(vid[idx.getX(3 * t + j)]);
      if (a !== b) parent[b] = a;
    }
  }
  const bodies = new Map();
  for (let t = 0; t < n; t++) {
    const r = root(vid[idx.getX(3 * t)]);
    if (!bodies.has(r)) bodies.set(r, []);
    bodies.get(r).push(t);
  }
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  let closed = true, changed = false;
  for (const tris of bodies.values()) {
    // Closed: the area vectors of a closed surface add up to zero, however
    // its parts touch (T-joints between a leg and a frame included). An open
    // surface leaves its own area as remainder. Tolerance 0.1 % of the area.
    const sum = new THREE.Vector3(), cross = new THREE.Vector3();
    let volume = 0, area = 0;
    for (const t of tris) {
      a.fromBufferAttribute(pos, idx.getX(3 * t));
      b.fromBufferAttribute(pos, idx.getX(3 * t + 1));
      c.fromBufferAttribute(pos, idx.getX(3 * t + 2));
      volume += a.dot(cross.crossVectors(b, c)) / 6;
      cross.crossVectors(b.sub(a), c.sub(a));
      sum.add(cross);
      area += cross.length();
    }
    if (!(area > 0) || sum.length() > 1e-3 * area) { closed = false; continue; }
    if (volume >= 0) continue;
    const nrm = g.attributes.normal, flipped = new Set();
    for (const t of tris) {
      const i1 = idx.getX(3 * t + 1), i2 = idx.getX(3 * t + 2);
      idx.setX(3 * t + 1, i2);
      idx.setX(3 * t + 2, i1);
      for (let j = 0; j < 3; j++) flipped.add(idx.getX(3 * t + j));
    }
    if (nrm) for (const i of flipped) nrm.setXYZ(i, -nrm.getX(i), -nrm.getY(i), -nrm.getZ(i));
    changed = true;
  }
  if (changed) {
    idx.needsUpdate = true;
    if (g.attributes.normal) g.attributes.normal.needsUpdate = true;
  }
  closedShell.set(g, closed);
  return closed;
}

const vertexColored = mitRaster(new THREE.MeshStandardMaterial({
  vertexColors: true, roughness: 0.8, metalness: 0,
  clippingPlanes: [clipPlane], side: THREE.DoubleSide,
}));

const glass = () => mitRaster(new THREE.MeshStandardMaterial({
  color: 0xcfe3ec, roughness: 0.05, metalness: 0, transparent: true,
  opacity: 0.18, depthWrite: false, clippingPlanes: [clipPlane],
  side: THREE.DoubleSide,
}));

const lamp = mitRaster(new THREE.MeshStandardMaterial({
  color: 0xfff3dc, emissive: 0xffe2b8, emissiveIntensity: 2.5,
  clippingPlanes: [clipPlane],
}));

const hidden = new THREE.MeshBasicMaterial({ visible: false });

// Shared materials are marked, so that selection.js does not light up every
// wall when one is picked.
for (const m of [vertexColored, lamp, hidden]) m.userData.own = false;

// Per-vertex color from the face orientation in world space. The geometry is
// cloned first: glTF may share one buffer between several nodes.
function paintByNormal(mesh, [top, bottom, edge]) {
  const g = mesh.geometry = mesh.geometry.clone();
  const nrm = g.attributes.normal;
  if (!nrm) return;
  const nm = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  const cTop = new THREE.Color(top), cBottom = new THREE.Color(bottom),
        cEdge = new THREE.Color(edge);
  const colors = new Float32Array(nrm.count * 3);
  const n = new THREE.Vector3();
  for (let i = 0; i < nrm.count; i++) {
    n.fromBufferAttribute(nrm, i).applyMatrix3(nm).normalize();
    const c = n.y > 0.2 ? cTop : n.y < -0.2 ? cBottom : cEdge;
    c.toArray(colors, i * 3);
  }
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
}

function realMaterialFor(mesh, m) {
  const type = m?.typ ?? "";
  // Mirrored nodes would turn front and back; the export writes none, so a
  // mirrored mesh simply stays double sided.
  const side = !STRUCTURE.has(type) && mesh.matrixWorld.determinant() > 0
    && orientOutward(mesh.geometry) ? THREE.FrontSide : THREE.DoubleSide;
  if (mesh.userData.surfaceColor) {
    return new THREE.MeshStandardMaterial({
      color: mesh.userData.surfaceColor, roughness: 0.7,
      clippingPlanes: [clipPlane], side,
    });
  }
  const glazed = type === "IfcWindow" || /glas/i.test(m?.material ?? "");
  if (type === "IfcOpeningElement" || type === "IfcSpace") return hidden;
  if (glazed) return glass();
  if (type === "IfcLightFixture") return lamp;
  if (istBoden(m) || istPflaster(m)) return bodenMaterial(mesh, m);
  if (istDaemmplatte(m)) return daemmMaterial(mesh, m);
  if (istWandfliese(m)) return wandfliesenMaterial(mesh, m);
  if (type === "IfcSlab") {
    paintByNormal(mesh, SLAB_FACES[m?.gruppe] ?? SLAB_FACES._default);
    return vertexColored;
  }
  if (type === "IfcRoof") { paintByNormal(mesh, ROOF_FACES); return vertexColored; }
  // Doors get a material of their own: walk.js fades each one separately.
  if (type === "IfcDoor") {
    const door = standard("door").clone();
    door.userData = {};
    return door;
  }
  return standard(surfaceOf(m), side);
}

// ------------------------------------------------------------ Light
export const realLights = new THREE.Group();

// Sun from the south-west in the afternoon, about 40 degrees high - in true
// compass directions. glTF axes follow the model: X = model X ("east" of the
// plans), Y = up, Z = -model Y. Model Y lies `north` degrees east of true
// north (Pset_Geolage, travelling on the lot boundary), so the sun vector is
// turned by that angle before it is used.
const SUN_AZIMUTH = 225, SUN_ELEVATION = 40;
const SUN_DIRECTION = new THREE.Vector3(-0.55, 0.64, 0.54).normalize();
export function sunDirection(azimuth, elevation, north = 0) {
  const rad = Math.PI / 180, flat = Math.cos(elevation * rad);
  const e = flat * Math.sin(azimuth * rad), n = flat * Math.cos(azimuth * rad);
  const s = Math.sin(north * rad), c = Math.cos(north * rad);
  return new THREE.Vector3(e * c - n * s, Math.sin(elevation * rad), -(e * s + n * c));
}
export function trueNorth() {
  for (const m of Object.values(meta)) {
    const north = m.psets?.Pset_Geolage?.Nordrichtung_grad;
    if (Number.isFinite(north)) return north;
  }
  return 0;
}
const sun = new THREE.DirectionalLight(0xfff1dc, 3.2);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
realLights.add(sun, sun.target);
// Stand-in for the light bouncing around a room: from above a pale sky, from
// below the warm grey of floors and walls. Without it every ceiling takes on
// the color of the ground outside, since nothing else lights it from below.
realLights.add(new THREE.HemisphereLight(0xdfe8ff, 0xe0d8cc, 0.9));
const fixtureLights = new THREE.Group();
realLights.add(fixtureLights);

// Sky as environment: a gradient from zenith blue to a pale horizon, and a
// neutral warm grey below it. It lights every surface a little, gives glass
// something to reflect and is what one sees through the windows. The ground
// half is deliberately a color at infinity and not a plane: the terrain is
// not modelled, and a plane at a guessed height would pretend it were.
const pmrem = new THREE.PMREMGenerator(renderer);
const skyTexture = (() => {
  const s = new THREE.Scene();
  s.add(new THREE.Mesh(
    new THREE.SphereGeometry(10, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        zenith: { value: new THREE.Color(0x5d8fcf) },
        horizon: { value: new THREE.Color(0xe3ecf2) },
        groundNear: { value: new THREE.Color(0xc2beb2) },
        ground: { value: new THREE.Color(0x96927f) },
      },
      vertexShader: `varying vec3 vDir;
        void main() { vDir = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `varying vec3 vDir;
        uniform vec3 zenith, horizon, groundNear, ground;
        void main() { float h = normalize(vDir).y;
          vec3 c = h > 0.0 ? mix(horizon, zenith, pow(h, 0.55))
                           : mix(groundNear, ground, pow(-h, 0.35));
          gl_FragColor = vec4(c, 1.0); }`,
    })));
  return pmrem.fromScene(s, 0.01).texture;
})();

// ------------------------------------------------------------ Model
// Lowest point of a storey: once the section lies below it, nothing of the
// storey is left to see and its lamps go dark.
const floors = new Map();
function storeyFloor(storey) {
  if (!floors.has(storey)) {
    const box = new THREE.Box3();
    for (const mesh of byStorey.get(storey) ?? []) box.expandByObject(mesh);
    floors.set(storey, box.isEmpty() ? -Infinity : box.min.y);
  }
  return floors.get(storey);
}

export function prepare(root, bbox) {
  root.updateMatrixWorld(true);
  fixtureLights.clear();
  floors.clear();
  shadowKey = null;
  root.traverse((o) => {
    if (!o.isMesh) return;
    const m = o.userData.gid ? meta[o.userData.gid] : null;
    o.userData.planMaterial = o.material;
    o.userData.realMaterial = realMaterialFor(o, m);
    // Rafters inside the roof: see pushBack in scene.js.
    if (BEHIND_TYPES.has(m?.typ)) o.userData.realMaterial = pushBack(o.userData.realMaterial);
    // The glb gives a lot share or an obstacle (hedge, net, posts) no colour
    // of its own; plan view takes the real one too (a grey slab for a hedge
    // says nothing). Paths too: grey steps on a grey ground hide the route.
    const art = m?.psets?.Pset_Grundstueck?.Art;
    if (/^lotShare/.test(surfaceOf(m)) || art === "Hindernisse" || art === "Wege") {
      o.userData.planMaterial = o.userData.realMaterial;
    }
    const transparent = o.userData.realMaterial.transparent;
    o.castShadow = !transparent;
    // Pset_Viewer.Deckkraft (haus.yaml `viewer_deckkraft`): see-through in
    // both views, nothing else changes. It still casts its shadow - the
    // body is there, it is only drawn lighter.
    const deckkraft = m?.psets?.Pset_Viewer?.Deckkraft;
    if (deckkraft != null && deckkraft < 1) {
      for (const key of ["realMaterial", "planMaterial"]) {
        // clone() copies the clipping planes as new Plane objects; the
        // section cut moves the shared one, so hand that back - otherwise
        // the copy stays at height 0 and cuts away everything above.
        const src = o.userData[key];
        const mat = src.clone();
        Object.assign(mat, { transparent: true, opacity: deckkraft, depthWrite: false,
                             clippingPlanes: src.clippingPlanes });
        o.userData[key] = mat;
      }
    }
    o.receiveShadow = true;
    if (m?.typ === "IfcLightFixture") {
      // A warm bulb just below the fixture. No shadow of its own - four
      // cube shadow maps would cost more than the whole rest of the scene,
      // so `distance` keeps the light from reaching far through walls.
      const p = new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3());
      const bulb = new THREE.PointLight(0xffe0b8, 4, 5, 2);
      bulb.position.copy(p).y -= 0.25;
      bulb.userData.fixture = o;
      bulb.userData.floor = storeyFloor(o.userData.geschoss);
      fixtureLights.add(bulb);
    }
  });

  // Shadow frustum around the whole house: bounding sphere, seen from the sun.
  const sphere = bbox.getBoundingSphere(new THREE.Sphere());
  sun.target.position.copy(sphere.center);
  // The sun stands far enough back that the neighbouring house (7.5 m to the
  // south, outside the frame) lies between it and the house and casts its
  // shadow too.
  SUN_DIRECTION.copy(sunDirection(SUN_AZIMUTH, SUN_ELEVATION, trueNorth()));
  sun.position.copy(sphere.center).addScaledVector(SUN_DIRECTION, sphere.radius * 6);
  const cam = sun.shadow.camera;
  cam.left = cam.bottom = -sphere.radius;
  cam.right = cam.top = sphere.radius;
  cam.near = sphere.radius * 0.5;
  cam.far = sphere.radius * 7.5;
  cam.updateProjectionMatrix();

  resetNeon(root, bbox);
  apply(root);
}

const PLAN_BACKGROUND = scene.background;
scene.add(realLights);
realLights.visible = false;

let current = null;
function apply(root = current) {
  current = root;
  if (!root) return;
  const glowing = neon && !realistic;
  if (glowing) ensureNeon();
  root.traverse((o) => {
    if (!o.isMesh || !o.userData.planMaterial) return;
    o.material = realistic ? o.userData.realMaterial
      : glowing ? o.userData.neonMaterial : o.userData.planMaterial;
  });
  const neonBackground = showNeonStage(glowing);
  scene.background = realistic ? skyTexture
    : glowing ? neonBackground : PLAN_BACKGROUND;
  scene.environment = realistic ? skyTexture : null;
  scene.environmentIntensity = 0.55;
  planLights.visible = !realistic && !glowing;
  realLights.visible = realistic;
  renderer.toneMapping = realistic ? THREE.ACESFilmicToneMapping
                                   : THREE.NoToneMapping;
  renderer.toneMappingExposure = 1.05;
  // Translate every shader of the new look at once, not object by object
  // as it first comes into view: otherwise each turn of the head in the
  // walk could stall for a few hundred milliseconds on a fresh shader.
  if (realistic) {
    updateFixtureLights();
    renderer.compile(scene, camera);
  } else if (glowing) {
    renderer.compile(scene, camera);
  }
}

export function setRealistic(on) {
  if (on === realistic) return;
  realistic = on;
  apply();
}

export function setNeon(on) {
  if (on === neon) return;
  neon = on;
  apply();
}

// ------------------------------------------------------------ Drawing
// MSAA on the composer target, otherwise the post-processing chain throws away
// the antialiasing the plain renderer had.
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, {
  type: THREE.HalfFloatType, samples: 4,
}));
composer.addPass(new RenderPass(scene, camera));
const ao = new GTAOPass(scene, camera, 1, 1);
ao.updateGtaoMaterial({ radius: 0.5, distanceExponent: 1.5, thickness: 1,
                        scale: 1.3, samples: 16 });
ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6,
                      rings: 2, samples: 16 });
// Labels and glass stay out of the occlusion buffer: a sprite would cast a
// dark rectangle, and glass would darken the view out of the window. So do
// window profiles (loading.js, `fensterProfil`): a few centimetres of frame
// between deep reveals came out as grain over their whole face, and the
// frames looked hollow. Left out, a frame pixel takes the occlusion of what
// lies behind it - the view outside, hardly any.
const baseOverride = ao.overrideVisibility.bind(ao);
ao.overrideVisibility = () => {
  baseOverride();
  scene.traverse((o) => {
    if (o.isSprite || (o.isMesh && (o.material.transparent
                                    || o.userData.fensterProfil))) {
      o.visible = false;
    }
  });
};
// The occlusion is soft shading over a few decimetres, it does not need every
// pixel: at half resolution it looks the same and costs about a third of the
// frame less. The scene itself stays at full resolution.
const aoSetSize = ao.setSize.bind(ao);
ao.setSize = (w, h) => aoSetSize(Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(h / 2)));
composer.addPass(ao);
composer.addPass(new OutputPass());
// For measuring from the outside (tests, fault finding), like window.houseModel.
export const realisticPasses = { composer, ao };

// Resolution of the realistic view, as a share of the screen's. Lowered only
// when a machine cannot keep up (`adaptResolution`), raised again when it can.
let resolutionScale = 1;
function resizeComposer() {
  composer.setPixelRatio(renderer.getPixelRatio() * resolutionScale);
  composer.setSize(main.clientWidth, main.clientHeight);
}
new ResizeObserver(resizeComposer).observe(main);
resizeComposer();

// Lamps light only the storeys that can be seen: a point light costs on every
// lit surface of the scene, also in a storey hidden in the tree or cut away
// by the section. Off are the lamps whose fixture is hidden and those whose
// storey lies wholly above the section. (A changed number of lamps compiles
// the shaders anew once; three.js keeps them for the next time.)
function updateFixtureLights() {
  const cut = clipPlane.constant;
  let changed = false;
  for (const bulb of fixtureLights.children) {
    const on = bulb.userData.fixture.visible && bulb.userData.floor < cut;
    if (bulb.visible !== on) { bulb.visible = on; changed = true; }
  }
  return changed;
}

// Frame times of the walk, measured in the render loop. A second at under
// ~30 frames per second lowers the resolution a step (to 3/4 of the screen's
// at the lowest); a second at over ~60 raises it again. A fast machine never
// leaves full resolution; a slow one walks smoothly instead of stuttering.
let frameTimes = [];
export function adaptResolution(dt) {
  if (!realistic) return;
  frameTimes.push(dt);
  if (frameTimes.reduce((a, b) => a + b, 0) < 1) return;
  const sorted = frameTimes.sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  frameTimes = [];
  const scale = median > 1 / 30 ? Math.max(0.75, resolutionScale - 0.125)
    : median < 1 / 60 ? Math.min(1, resolutionScale + 0.125) : resolutionScale;
  if (scale === resolutionScale) return;
  resolutionScale = scale;
  resizeComposer();
}
export const resolution = () => resolutionScale;

// Fingerprint of everything that shapes the shadow map: section height and
// which meshes are shown. Cheap next to a frame - one pass over the meshes.
let shadowKey = null;
function updateShadows() {
  let key = clipPlane.constant;
  current?.traverse((o) => {
    if (o.isMesh) key = (key * 31 + (o.visible ? 1 : 2)) % 1e12;
  });
  if (key === shadowKey) return;
  shadowKey = key;
  renderer.shadowMap.needsUpdate = true;
}

export function draw() {
  if (realistic) {
    // More or fewer lamps: every lit shader anew, again all at once.
    if (updateFixtureLights()) renderer.compile(scene, camera);
    updateShadows();
    composer.render();
  }
  else if (neon) drawNeon();
  else renderer.render(scene, camera);
}
