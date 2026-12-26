/*
 * Noise level in the scene: waves spreading from every sound sensor, and a
 * sign with the current value above it.
 *
 * The louder, the further the waves reach and the warmer their color. Range
 * and color are a picture of the reading, not a sound propagation model: the
 * sensor knows the level at its own place only.
 *
 * The waves are one flat disc with a shader, lying just above whatever the
 * sensor sits in (the raised bed around the Solarbank) - at the height of the
 * sensor itself they would be hidden inside the box. Walls close by cut the
 * disc off, otherwise it would reach through the wall into the living room.
 *
 * The viewer draws on demand (scene.js `invalidate`). The waves ask for a
 * moderate frame rate, and only while they are in view.
 */
import * as THREE from "three";
import { byGid, hiddenElements, meta, model, readings } from "haus/state.js";
import { camera, clipPlane, invalidate, scene } from "haus/scene.js";
import { entitiesOf, onReadings } from "haus/readings.js";

const ROLE = "Schallpegel";
const STALE_S = 600;          // the sensor reports every second
const FRAME_MS = 66;          // about 15 frames per second
const WALL_REACH = 1.5;       // m: walls this close cut the waves off
const CONTAINER_MAX = 2.0;    // m: anything larger is a room, not a box
const R_MIN = 0.9, R_MAX = 4.5;
const DB_MIN = 30, DB_MAX = 75;
const KEY = "housemodel.sound";

// Upper limit in dBA, color, wording. The legend in viewer.html repeats them.
const CLASSES = [
  [45, 0x14b8a6, "ruhig"],
  [55, 0xf2b705, "belebt"],
  [65, 0xf07818, "laut"],
  [Infinity, 0xe02d2d, "sehr laut"],
];
const classOf = (db) => CLASSES.find(([limit]) => db < limit);

const group = new THREE.Group();
const box = document.getElementById("soundOn");
const statusEl = document.getElementById("soundStatus");
const still = matchMedia("(prefers-reduced-motion: reduce)");
let sources = [];             // one per sensor
let builtFor = null;

const VERTEX = `
  #include <clipping_planes_pars_vertex>
  varying vec2 vPlace;
  void main() {
    vPlace = position.xy;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    #include <clipping_planes_vertex>
    gl_Position = projectionMatrix * mvPosition;
  }`;
const FRAGMENT = `
  #include <clipping_planes_pars_fragment>
  uniform float uTime, uRadius;
  uniform vec3 uColor;
  varying vec2 vPlace;
  void main() {
    #include <clipping_planes_fragment>
    float d = length(vPlace);
    if (d > uRadius) discard;
    // Crests 0.55 m apart moving outwards, steep in front and soft behind.
    float phase = fract(uTime * 0.9 - d / 0.55);
    float crest = smoothstep(0.0, 0.12, phase) * (1.0 - smoothstep(0.12, 0.75, phase));
    float fade = pow(1.0 - d / uRadius, 0.8);
    gl_FragColor = vec4(uColor, (0.10 + 0.75 * crest) * fade);
    #include <colorspace_fragment>
  }`;

function boundsOf(meshes) {
  const b = new THREE.Box3();
  meshes.forEach((m) => b.expandByObject(m));
  return b;
}

// Top of the smallest things the sensor sits in, e.g. the raised bed.
function topAround(gid, own) {
  const centre = own.getCenter(new THREE.Vector3());
  let top = own.max.y;
  const size = new THREE.Vector3();
  for (const [other, meshes] of byGid) {
    if (other === gid) continue;
    const b = boundsOf(meshes);
    b.getSize(size);
    if (Math.max(size.x, size.y, size.z) < CONTAINER_MAX && b.containsPoint(centre)) {
      top = Math.max(top, b.max.y);
    }
  }
  return top;
}

// Vertical planes along the faces of the walls next to the sensor.
function wallPlanes(origin) {
  const walls = [];
  for (const [gid, meshes] of byGid) {
    if (meta[gid]?.typ === "IfcWall") walls.push(...meshes);
  }
  const ray = new THREE.Raycaster();
  ray.far = WALL_REACH;
  const planes = [];
  for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const dir = new THREE.Vector3(x, 0, z);
    ray.set(origin, dir);
    const hit = ray.intersectObjects(walls, false)[0];
    if (hit) {
      planes.push(new THREE.Plane().setFromNormalAndCoplanarPoint(
        dir.clone().negate(), hit.point));
    }
  }
  return planes;
}

function drawSign(source, text, word, color) {
  const key = `${text}|${word}|${color}`;
  if (key === source.signKey) return;
  source.signKey = key;
  const c = source.canvas, g = c.getContext("2d");
  g.clearRect(0, 0, c.width, c.height);
  g.fillStyle = "rgba(20,26,28,0.9)";
  g.beginPath();
  g.roundRect(4, 4, c.width - 8, c.height - 8, 36);
  g.fill();
  g.fillStyle = `#${color.toString(16).padStart(6, "0")}`;
  g.beginPath();
  g.roundRect(32, 36, 20, c.height - 72, 10);
  g.fill();
  g.textBaseline = "middle";
  g.fillStyle = "#ffffff";
  g.font = '600 84px Archivo, system-ui, sans-serif';
  g.fillText(text, 80, 76);
  g.fillStyle = "#c3cccd";
  g.font = '500 46px Archivo, system-ui, sans-serif';
  g.fillText(word, 80, 146);
  source.sign.material.map.needsUpdate = true;
}

function dispose() {
  for (const s of sources) {
    s.disc.geometry.dispose();
    s.disc.material.dispose();
    s.sign.material.map.dispose();
    s.sign.material.dispose();
  }
  group.clear();
  sources = [];
}

function build() {
  builtFor = model;
  dispose();
  if (!model) return;
  model.updateMatrixWorld(true);
  for (const [gid, meshes] of byGid) {
    const entity = Object.fromEntries(entitiesOf(gid))[ROLE];
    if (!entity) continue;
    const own = boundsOf(meshes);
    const origin = own.getCenter(new THREE.Vector3());
    origin.y = topAround(gid, own) + 0.05;

    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(R_MAX, 96),
      new THREE.ShaderMaterial({
        vertexShader: VERTEX, fragmentShader: FRAGMENT,
        uniforms: { uTime: { value: 0 }, uRadius: { value: R_MIN },
          uColor: { value: new THREE.Color() } },
        transparent: true, depthWrite: false, side: THREE.DoubleSide,
        clipping: true, clippingPlanes: [clipPlane, ...wallPlanes(origin)],
      }));
    disc.rotation.x = -Math.PI / 2;
    disc.position.copy(origin);
    disc.renderOrder = 5;

    const canvas = document.createElement("canvas");
    canvas.width = 440;
    canvas.height = 190;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const sign = new THREE.Sprite(new THREE.SpriteMaterial({
      map: texture, transparent: true, depthWrite: false }));
    sign.scale.set(0.93, 0.4, 1);
    sign.position.copy(origin).setY(origin.y + 0.75);
    sign.renderOrder = 6;

    group.add(disc, sign);
    sources.push({ gid, entity, disc, sign, canvas, signKey: "",
      target: null, shown: null, color: new THREE.Color() });
  }
  if (!group.parent) scene.add(group);
}

const german = (db) => db.toLocaleString("de-DE",
  { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Take over the current readings: value, color, sign. */
function refresh() {
  if (builtFor !== model) build();
  const lines = [];
  for (const s of sources) {
    const r = readings.get(s.entity);
    const db = r ? parseFloat(String(r.value).replace(",", ".")) : NaN;
    const valid = Number.isFinite(db) && !(r.age > STALE_S);
    s.target = valid ? db : null;
    if (valid) {
      const [, color, word] = classOf(db);
      s.color.setHex(color);
      if (s.shown === null) {
        s.shown = db;
        s.disc.material.uniforms.uColor.value.copy(s.color);
      }
      // Whole numbers on the sign: tenths would only flicker.
      drawSign(s, `${Math.round(db)} dBA`, word, color);
      lines.push(`${meta[s.gid]?.name ?? "Sensor"}: ${german(db)} dBA, ${word}`);
    } else {
      s.shown = null;
      lines.push(`${meta[s.gid]?.name ?? "Sensor"}: keine Daten`);
    }
  }
  statusEl.textContent = !box.checked ? "Aus"
    : lines.join(" · ") || "Kein Schallsensor im Modell";
  place();
  invalidate();
}

function place() {
  for (const s of sources) {
    const on = box.checked && s.shown !== null && !hiddenElements.has(s.gid);
    s.disc.visible = on;
    // Sprites ignore the section plane, so the sign follows it by hand.
    s.sign.visible = on && s.sign.position.y < clipPlane.constant;
    if (!on) continue;
    const share = THREE.MathUtils.clamp((s.shown - DB_MIN) / (DB_MAX - DB_MIN), 0, 1);
    s.disc.material.uniforms.uRadius.value = R_MIN + share * (R_MAX - R_MIN);
  }
}

const frustum = new THREE.Frustum(), projection = new THREE.Matrix4();
const reach = new THREE.Sphere();
function inView(s) {
  reach.set(s.disc.position, s.disc.material.uniforms.uRadius.value);
  return frustum.intersectsSphere(reach);
}

let before = performance.now();
setInterval(() => {
  const now = performance.now();
  const dt = Math.min((now - before) / 1000, 0.2);
  before = now;
  if (builtFor !== model) refresh();
  if (document.hidden || !box.checked || !sources.length) return;
  place();
  frustum.setFromProjectionMatrix(
    projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  let moving = false;
  for (const s of sources) {
    if (!s.disc.visible || !inView(s)) continue;
    const u = s.disc.material.uniforms;
    // Glide to a new value instead of jumping once a second.
    const ease = still.matches ? 1 : 1 - Math.exp(-dt * 4);
    const settled = Math.abs(s.target - s.shown) < 0.05 && u.uColor.value.equals(s.color);
    s.shown += (s.target - s.shown) * ease;
    u.uColor.value.lerp(s.color, ease);
    if (still.matches) {
      u.uTime.value = 0.35;     // a still picture of the waves
      moving ||= !settled;
    } else {
      u.uTime.value += dt;
      moving = true;
    }
  }
  if (moving) invalidate(1);
}, FRAME_MS);

try { box.checked = localStorage.getItem(KEY) !== "off"; } catch {}
box.addEventListener("change", () => {
  try { localStorage.setItem(KEY, box.checked ? "on" : "off"); } catch {}
  refresh();
});
onReadings((entities) => {
  if (builtFor !== model || sources.some((s) => entities.includes(s.entity))) refresh();
});
