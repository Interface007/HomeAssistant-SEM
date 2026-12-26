/*
 * Entry point: pulls the aspects together, wires up what belongs to no single
 * one of them - drag and drop, the sidebar, the render loop - and starts the
 * viewer.
 *
 * The aspects themselves live next to this file:
 *   state.js      shared state (model, metadata, lookup tables)
 *   scene.js      renderer, camera, orbit control, light, clipping plane
 *   loading.js    loading and installing the model
 *   section.js    horizontal section plane
 *   appearance.js plan colors, realistic light or neon: materials and shading
 *   neon.js       neon materials, glowing edges, room floors, bloom
 *   hud.js        neon controls: storeys, rooms, floating cards
 *   filter.js     storey and component lists, visibility
 *   labels.js     wall and room labels
 *   readings.js   readings and window states from Home Assistant
 *   sound.js      noise level as waves around the sound sensor
 *   funk.js       radio links: quality to the best partner (ha_funk.json)
 *   walk.js       walking through a storey
 *   selection.js  picking and the info panel
 *   changes.js    which reading change is worth a look, and in what order
 *   focus.js      turn to where a sensor reports a change; leak alarm blinks
 *   tour.js       guided tour through the features, with captions
 */
import * as THREE from "three";
import { meta, model, setMeta } from "haus/state.js";
import {
  camera, controls, dropEl, invalidate, main, renderer, resize, scene, takeFrame,
} from "haus/scene.js";
import {
  install, loadDefaultFiles, loadEmbedded, loadURL,
} from "haus/loading.js";
import { keys, walk, walking } from "haus/walk.js";
import { adaptResolution, draw, resolution } from "haus/appearance.js";
import { schichten } from "haus/leitungen.js";
import { placeHud, startHud, updateHud } from "haus/hud.js";
import { fadeLabels } from "haus/labels.js";
import "haus/selection.js";
import "haus/measurements.js";
import "haus/focus.js";
import "haus/sound.js";
import { applyValues, faceLabels } from "haus/readings.js";
import { startTour, stopTour, tourChapters } from "haus/tour.js";

// ---------------------------------------------------------------- Files
["dragenter", "dragover"].forEach((t) =>
  addEventListener(t, (e) => { e.preventDefault(); dropEl.classList.add("armed"); }));
addEventListener("dragleave", () => dropEl.classList.remove("armed"));
addEventListener("drop", async (e) => {
  e.preventDefault();
  dropEl.classList.remove("armed");
  const files = [...e.dataTransfer.files];
  const json = files.find((f) => f.name.endsWith(".json"));
  if (json) {
    // A broken file says so instead of failing silently, and the metadata
    // of the further models (Schulze) stays - it is not in haus.meta.json
    // (QC V13).
    let parsed;
    try {
      parsed = JSON.parse(await json.text());
    } catch (err) {
      document.getElementById("source").textContent =
        `${json.name}: kein gültiges JSON (${err.message})`;
      return;
    }
    const extras = Object.fromEntries(Object.entries(meta)
      .filter(([, e]) => e?.gebaeude_geschoss));
    setMeta({ ...extras, ...parsed });
  }
  const glb = files.find((f) => /\.(glb|gltf)$/i.test(f.name));
  if (glb) {
    const url = URL.createObjectURL(glb);
    await loadURL(url, glb.name);
    URL.revokeObjectURL(url);
  } else if (json && model) {
    // Metadata handed in later: apply the mapping to the loaded model
    install(model, document.getElementById("source").textContent);
  }
});

// ---------------------------------------------------------------- Start
addEventListener("resize", resize); resize();
// React to layout changes as well, not only to window sizes: the sidebar folds
// in and out, and in the dashboard the iframe changes its size without a
// resize event ever reaching the window.
new ResizeObserver(() => resize()).observe(main);

// ------------------------------------------------------- Sidebar on/off
// Collapsed by default: embedded in a dashboard every bit of screen width
// counts, and the component list is only needed occasionally. The choice is
// remembered so it does not have to be made again on every standalone visit.
const SIDEBAR_KEY = "housemodel.sidebar";
const sidebarBtn = document.getElementById("sidebar");
const sidebarText = document.getElementById("sidebarText");

function setSidebar(open) {
  document.body.classList.toggle("sidebar-closed", !open);
  sidebarBtn.setAttribute("aria-expanded", String(open));
  sidebarBtn.firstElementChild.innerHTML = open ? "&#10005;" : "&#9776;";
  sidebarText.textContent = "Bauteile";
  try { localStorage.setItem(SIDEBAR_KEY, open ? "open" : "closed"); } catch {}
  resize();
}

let stored = "closed";
try { stored = localStorage.getItem(SIDEBAR_KEY) ?? "closed"; } catch {}
setSidebar(stored === "open");
sidebarBtn.addEventListener("click", () =>
  setSidebar(document.body.classList.contains("sidebar-closed")));

// Draw on demand (scene.js `invalidate`). Every input on the page - pointer,
// wheel, key, form field, message from Home Assistant, size change - asks
// for frames, so the many controls need no call of their own. What changes
// without any input (a fetch coming back, a computation finishing, a label
// texture drawn later) is caught by the heartbeat: one frame every half
// second, cheap even in the realistic view.
for (const type of ["pointerdown", "pointermove", "pointerup", "wheel", "keydown",
                    "keyup", "input", "change", "click", "message", "resize"]) {
  addEventListener(type, () => invalidate(), { capture: true, passive: true });
}
new ResizeObserver(() => invalidate()).observe(main);
setInterval(() => invalidate(1), 500);

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  if (walking) {
    walk(dt);
    adaptResolution(dt);
    invalidate(1);
  } else {
    controls.update();
    updateHud(dt);
  }
  if (!takeFrame()) return;
  // Readings sit on top of the scene; whether one is seen is decided here -
  // also while walking, or it would shine through every wall.
  faceLabels(camera);
  if (!walking) {
    fadeLabels(camera);
    placeHud();
  }
  // Tiefe und Schein fuer "Leitungen durch den Putz" (nur wenn eingeschaltet).
  schichten();
  draw();
});

startHud();

// Small hook for measuring from the outside (tests, fault finding).
const gpuInfo = renderer.getContext().getExtension("WEBGL_debug_renderer_info");
window.houseModel = {
  camera,
  // Which graphics chip draws, and at what share of the screen resolution.
  gpu: gpuInfo && renderer.getContext().getParameter(gpuInfo.UNMASKED_RENDERER_WEBGL),
  resolution,
  walking: () => walking,
  keys,
  walk: (dt) => walk(dt),
  // Guided tour (tour.js): tour() from the start, tour("neon") from a chapter.
  tour: startTour,
  stopTour,
  tourChapters,
  // Values as the Home Assistant card sends them, for trying things out
  // without Home Assistant: messwerte({"binary_sensor.x": {wert: "on"}}).
  messwerte: applyValues,
};

// Fetch model and metadata on opening the page. The default is haus.glb +
// haus.meta.json next to this HTML file. The embedded data from bundle.py is
// only the fallback for double click / file://.
(async () => {
  try {
    await loadDefaultFiles();
  } catch {
    try {
      await loadEmbedded();
    } catch {
      document.querySelector("#drop div").innerHTML =
        "<strong>haus.glb</strong> und <strong>haus.meta.json</strong> "
        + "zusammen hierher ziehen";
    }
  }
})();
