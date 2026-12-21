/*
 * Stage: renderer, scene, camera, orbit control, light and the clipping plane.
 * Everything that exists exactly once and that the other aspects draw into.
 */
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { bbox } from "haus/state.js";

export const main = document.querySelector("main");
export const dropEl = document.getElementById("drop");
export const infoEl = document.getElementById("info");

// On laptops with two graphics chips the browser otherwise likes to pick the
// small one built into the processor - a fraction of the speed for the walk.
export const renderer = new THREE.WebGLRenderer({
  antialias: true, powerPreference: "high-performance",
});
renderer.localClippingEnabled = true;
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
main.appendChild(renderer.domElement);

export const scene = new THREE.Scene();
scene.background = new THREE.Color(0xe4e7e2);
export const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 2000);
export const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI * 0.495;   // do not look below the terrain

// Light of the plan view. The realistic view (appearance.js) brings its own
// and switches this group off.
export const planLights = new THREE.Group();
planLights.add(new THREE.HemisphereLight(0xffffff, 0x8d9a90, 2.2));
const sun = new THREE.DirectionalLight(0xfff4e6, 1.4);
sun.position.set(-30, 45, 20);
planLights.add(sun);
scene.add(planLights);

export const clipPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);

export const FOV_ORBIT = 45;

// ---------------------------------------------------------------- Depth ties
// Some components lie inside another body and share a face with it: the
// rafters sit in the solid roof (haus.yaml: "Die Sparren liegen im
// Dachkoerper"), and the outer ones end flush with the gable edge of the roof,
// the Ortgang. Same plane, same depth - the depth buffer decides anew in every
// frame which of the two is in front, and the roof edges flicker. Drawn a
// hair further back, the enclosing body wins every such tie; wherever the
// component is really in front, the offset is far too small to matter.
export const BEHIND_TYPES = new Set(["IfcBeam"]);
export const DEPTH_BEHIND = {
  polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
};
const pushedBack = new WeakMap();

/** The same material, pushed back in depth. Shared materials stay shared. */
export function pushBack(material) {
  if (material.polygonOffset) return material;
  let copy = pushedBack.get(material);
  if (!copy) {
    copy = material.clone();
    // clone() leaves out the shader hook (raster) and hands back new Plane
    // objects - the section cut moves the shared clip plane, so keep that.
    copy.onBeforeCompile = material.onBeforeCompile;
    copy.customProgramCacheKey = material.customProgramCacheKey;
    copy.clippingPlanes = material.clippingPlanes;
    copy.userData = { ...material.userData };
    Object.assign(copy, DEPTH_BEHIND);
    pushedBack.set(material, copy);
  }
  return copy;
}

// ---------------------------------------------------------------- Camera
export function fit() {
  if (!bbox) return;
  const size = bbox.getSize(new THREE.Vector3());
  const center = bbox.getCenter(new THREE.Vector3());
  // Distance from the bounding sphere and the NARROWER of the two view angles.
  // A fixed factor is not enough: in portrait orientation the horizontal angle
  // is much smaller than the vertical one, and the house ran out of frame
  // sideways - on a phone only one corner of the house was visible.
  const radius = size.length() / 2;
  const vFov = THREE.MathUtils.degToRad(camera.fov);
  const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect);
  const dist = radius / Math.sin(Math.min(vFov, hFov) / 2) * 1.08;
  camera.position.set(center.x + dist * 0.7, center.y + dist * 0.5, center.z + dist * 0.7);
  controls.target.copy(center);
  camera.near = dist / 500; camera.far = dist * 12;
  camera.updateProjectionMatrix();
  controls.update();
}

export function resize() {
  const w = main.clientWidth, h = main.clientHeight;
  // Opened hidden (background tab, collapsed pane), <main> measures 0 x 0:
  // aspect 0/0 = NaN would poison the camera and with it the clip plane
  // uniform - three.js then throws on every frame and the loop dies. Keep
  // the last size; the ResizeObserver calls again once there is room.
  if (!w || !h) return;
  renderer.setSize(w, h);
  camera.aspect = w / h; camera.updateProjectionMatrix();
}

document.getElementById("fit").onclick = fit;
document.getElementById("top").onclick = () => {
  if (!bbox) return;
  const c = bbox.getCenter(new THREE.Vector3());
  const s = bbox.getSize(new THREE.Vector3());
  camera.position.set(c.x, c.y + Math.max(s.x, s.z) * 1.6, c.z + 0.001);
  controls.target.copy(c); controls.update();
};

// ---------------------------------------------------------------- Redraw
// The viewer draws only when something has changed, not 60 times a second
// regardless: standing still, the realistic view would otherwise run
// shadows, occlusion and antialiasing over and over for the same picture.
// `invalidate` asks for the next frames; a few in a row, so that whatever a
// change starts (damping, a texture, a layout pass) still reaches the screen.
let pendingFrames = 2;
export function invalidate(frames = 3) {
  pendingFrames = Math.max(pendingFrames, frames);
}
export function takeFrame() {
  if (pendingFrames <= 0) return false;
  pendingFrames--;
  return true;
}
// Damping, flights and every other camera move report through `change`.
controls.addEventListener("change", () => invalidate());

// The first hit that is actually drawn: visible, and not cut away by the
// section plane (raycasting ignores clippingPlanes). Picking and measuring
// use it, as readings.js already did (QC V10).
export const firstDrawnHit = (hits) => hits.find((h) => h.object.visible
  && h.object.material.visible && h.point.y <= clipPlane.constant + 1e-6) ?? null;
