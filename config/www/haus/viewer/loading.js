/*
 * Loading and installing the model: glb + meta.json from the neighbouring
 * files, from an embedded copy, or from files dropped onto the page.
 *
 * `install` is the one place that turns a loaded glTF scene into the lookup
 * tables in state.js and lets every other aspect rebuild itself.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { toCreasedNormals } from "three/addons/utils/BufferGeometryUtils.js";
import {
  bbox, byGid, byStorey, byType, collidables, groupColor, hiddenStoreys,
  hiddenTypes, hiddenElements, meta, model, outsideStoreys, PALETTE, push, setBbox,
  setMeta, setModel,
} from "haus/state.js";
import {
  BEHIND_TYPES, DEPTH_BEHIND, camera, clipPlane, controls, dropEl, fit, scene,
} from "haus/scene.js";
import { clipInput, setupClip } from "haus/section.js";
import { applyVisibility, renderLists } from "haus/filter.js";
import { labelRooms, labelWalls } from "haus/labels.js";
import { announceEntities, colorWindows, labelDevices } from "haus/readings.js";
import { leave, walkStoreySel } from "haus/walk.js";
import { prepare } from "haus/appearance.js";
import { refreshMeasurements } from "haus/measurements.js";
import { mitRaster, refreshRaster } from "haus/raster.js";
import { refreshLeitungen } from "haus/leitungen.js";
import { refreshHud } from "haus/hud.js";
import { resetWlan } from "haus/wlan.js";
import { resetFunk } from "haus/funk.js";

const loader = new GLTFLoader();
const SMOOTH_TYPES = new Set(["IfcPipeSegment", "IfcCableSegment", "IfcCableCarrierSegment"]);

// Further models beside haus.glb - the neighbour's house (schulze.yaml). Each
// is a glb + meta.json of its own; its meshes go into the same scene before
// `install`, so every other aspect sees one model. A missing one is skipped.
const EXTRA_MODELS = ["schulze"];

function addExtras(scene, extras) {
  for (const extra of extras) scene.add(...[...extra.children]);
}

export async function loadURL(url, label, extras = []) {
  const gltf = await loader.loadAsync(url);
  addExtras(gltf.scene, extras);
  install(gltf.scene, label);
}

async function fetchExtras(extra) {
  const scenes = [], metas = {}, names = [];
  for (const name of EXTRA_MODELS) {
    try {
      const r = await fetch(withVersion(`${name}.meta.json`, extra), { cache: "no-store" });
      if (!r.ok) continue;
      const m = await r.json();
      const gltf = await loader.loadAsync(withVersion(`${name}.glb`, extra));
      Object.assign(metas, m);
      scenes.push(gltf.scene);
      names.push(`${name}.glb`);
    } catch { /* not built - the house alone */ }
  }
  return { scenes, metas, names };
}

// A query suffix on the page URL is passed on to the neighbouring files. That
// way the whole set can be fetched fresh in one go: if the embedding page
// loads viewer.html?v=123, the same applies to haus.glb and haus.meta.json.
// Without it the browser can mix an old viewer with new metadata - then
// components and code no longer match, and errors look like magic.
const PAGE_VERSION = location.search.replace(/^\?/, "");

function withVersion(file, extra = "") {
  const parts = [PAGE_VERSION, extra].filter(Boolean).join("&");
  return parts ? `${file}?${parts}` : file;
}

export async function loadDefaultFiles({ bustCache = false } = {}) {
  const extra = bustCache ? `t=${Date.now()}` : "";
  let hasMeta = false;
  let stamp = "";
  try {
    const r = await fetch(withVersion("haus.meta.json", extra),
                          { cache: "no-store" });
    if (r.ok) {
      setMeta(await r.json());
      hasMeta = true;
      // Show the file timestamp as well: that way one can see at a glance
      // whether the browser really has the new state.
      const lm = r.headers.get("last-modified");
      if (lm) {
        const d = new Date(lm);
        if (!Number.isNaN(d.valueOf())) {
          stamp = ` · Stand ${d.toLocaleString("de-DE",
            { dateStyle: "short", timeStyle: "short" })}`;
        }
      }
    } else setMeta({});
  } catch { setMeta({}); }
  const extras = await fetchExtras(extra);
  if (extras.names.length) setMeta({ ...meta, ...extras.metas });
  // The label should name what was really loaded - otherwise it claims
  // metadata that is not there at all.
  await loadURL(withVersion("haus.glb", extra),
    (hasMeta ? "haus.glb + haus.meta.json" : "haus.glb (ohne Metadaten)")
    + extras.names.map((n) => ` + ${n}`).join("") + stamp, extras.scenes);
}

// For the single-file edition: the model sits in the document as base64.
// loader.parse works directly on the buffer, entirely without fetch - that is
// the only way that also works under file://.
async function parseBase64(b64) {
  const raw = atob(b64);
  const buffer = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) buffer[i] = raw.charCodeAt(i);
  return new Promise((resolve, reject) =>
    loader.parse(buffer.buffer, "", resolve, reject));
}

export async function loadEmbedded() {
  const metaEl = document.getElementById("embeddedMeta");
  const glbEl = document.getElementById("embeddedGlb");
  if (!metaEl || !glbEl) throw new Error("no embedded data");
  // bundle.py: [{name, meta, glb}] for each further model, see EXTRA_MODELS
  const extraEl = document.getElementById("embeddedExtra");
  const extras = extraEl ? JSON.parse(extraEl.textContent) : [];
  setMeta(Object.assign(JSON.parse(metaEl.textContent),
                        ...extras.map((e) => e.meta)));
  const scenes = [];
  for (const e of extras) scenes.push((await parseBase64(e.glb)).scene);
  const gltf = await parseBase64(glbEl.textContent.trim());
  addExtras(gltf.scene, scenes);
  install(gltf.scene, "eingebettet");
}

async function reloadDefaultFiles() {
  const button = document.getElementById("reload");
  button.disabled = true;
  button.textContent = "lade...";
  try {
    await loadDefaultFiles({ bustCache: true });
  } catch (err) {
    try {
      await loadEmbedded();
    } catch {
      dropEl.classList.remove("hide");
      document.querySelector("#drop div").innerHTML =
        "<strong>haus.glb</strong> und <strong>haus.meta.json</strong> "
        + "zusammen hierher ziehen";
      throw err;
    }
  } finally {
    button.disabled = false;
    button.textContent = "Neu laden";
  }
}

function snapshotViewState() {
  const state = {
    hiddenTypes: new Set(hiddenTypes),
    hiddenElements: new Set(hiddenElements),
    hiddenStoreys: new Set(hiddenStoreys),
    walkStorey: walkStoreySel.value,
  };
  if (bbox) {
    const min = parseFloat(clipInput.min), max = parseFloat(clipInput.max);
    state.clip = (parseFloat(clipInput.value) - min) / Math.max(max - min, 1e-9);
    state.camera = camera.position.clone();
    state.target = controls.target.clone();
  }
  return state;
}

export function install(root, label, state = snapshotViewState()) {
  leave();
  if (model) scene.remove(model);
  setModel(root);
  byType.clear(); byStorey.clear(); groupColor.clear(); byGid.clear();
  collidables.length = 0;
  hiddenTypes.clear();
  hiddenStoreys.clear();
  hiddenElements.clear();
  state.hiddenElements?.forEach(k => hiddenElements.add(k));
  state.hiddenTypes?.forEach((k) => hiddenTypes.add(k));
  state.hiddenStoreys?.forEach((k) => hiddenStoreys.add(k));

  model.traverse((o) => {
    if (!o.isMesh) return;
    // Node name = IFC GlobalId (serializer option use-element-guids)
    let node = o, gid = null;
    while (node && !gid) { if (meta[node.name]) gid = node.name; node = node.parent; }
    const m = gid ? meta[gid] : null;
    const type = m?.typ ?? "_default";
    // Draw glazed components transparent - windows anyway, doors only if their
    // material is glass (the terrace door for instance).
    // A window built from profile, sash and glass (build_ifc.py,
    // _fenster_rep) arrives as several meshes with IFC surface styles: the
    // glass one blended, frame and handle opaque. Only the glass is glazed;
    // frame and handle keep their own colour.
    const styled = /^IfcSurfaceStyleShading/.test(o.material?.name ?? "");
    const profil = styled && !o.userData.installed && !o.material.transparent
      && (type === "IfcWindow" || /glas/i.test(m?.material ?? ""));
    if (profil) o.userData.fensterProfil = true;
    const glazed = !o.userData.fensterProfil
      && (type === "IfcWindow" || /glas/i.test(m?.material ?? ""));
    // Group = switching group in the component list. The default is the IFC
    // class, ceilings are named individually by the converter (base slab,
    // ceiling above ...).
    const group = m?.gruppe ?? type;
    const storey = m?.geschoss ?? "ohne Zuordnung";
    const typeColor = PALETTE[type] ?? PALETTE._default;
    // WLAN measuring points in a signal colour, in every view mode.
    // Sensors whose position is not surveyed yet: red until measured.
    const color = m?.psets?.Pset_Messpunkt ? 0xe6007e
      : m?.psets?.Pset_Sensorlage?.Eingemessen === false ? 0xd62828
      : glazed ? PALETTE.IfcWindow : typeColor;
    // Rohre und Kabel weich schattieren: der Export liefert getrennte
    // Normalen je Flaeche, ein Rundprofil wirkte so facettiert. Unter 50 Grad
    // wird geglaettet (Mantel ab 8 Ecken = 45 Grad), Stirnflaechen und
    // eckige Kanaele (90 Grad) behalten ihre Kante.
    // install() runs again on the same model when metadata is dropped in
    // later; the original glTF colour and the smoothing belong to the first
    // pass only (QC V12) - afterwards o.material is our Lambert material.
    const first = !o.userData.installed;
    o.userData.installed = true;
    if (first) o.userData.origColor = o.material?.color?.clone() ?? null;
    if (first && SMOOTH_TYPES.has(type) && o.geometry) {
      o.geometry = toCreasedNormals(o.geometry, THREE.MathUtils.degToRad(50));
    }
    o.userData.gid = gid;
    o.userData.gruppe = group;
    o.userData.geschoss = storey;
    if (m?.gebaeude_geschoss) outsideStoreys.add(storey);
    // Eigene Farben aus dem IFC behalten: Schreibtisch, Sicherungskasten,
    // Ausstattung mit farbigen Teilen (Katzenwand).
    // Allgemein: jedes Pset mit `Eigenfarben: true` (Fotoeinrichtung,
    // Thermostat, Sockelleiste).
    const eigen = Object.values(m?.psets ?? {}).some((p) => p?.Eigenfarben === true);
    if ((m?.psets?.Pset_Schreibtisch || m?.psets?.Pset_Verteiler || eigen
         || o.userData.fensterProfil) && o.userData.origColor) {
      // Die RGB-Werte im IFC sind als Bildschirmfarben (sRGB) gemeint. Der
      // Export schreibt sie unveraendert als baseColorFactor, den glTF als
      // linear liest - ohne Umdeutung kaemen sie deutlich heller an
      // (#7c7b76 -> #b9b9b5).
      const c = o.userData.origColor;
      o.userData.surfaceColor = new THREE.Color().setRGB(c.r, c.g, c.b, THREE.SRGBColorSpace);
    }
    o.material = mitRaster(new THREE.MeshLambertMaterial({
      color,
      clippingPlanes: [clipPlane],
      transparent: glazed,
      opacity: glazed ? 0.45 : 1,
      side: THREE.DoubleSide,
      // Rafters inside the roof: see DEPTH_BEHIND in scene.js.
      ...(BEHIND_TYPES.has(type) ? DEPTH_BEHIND : {}),
    }));
    // Legend always in the type color, otherwise a glass door dyes the whole
    // "Door" group blue.
    if (!groupColor.has(group)) groupColor.set(group, typeColor);
    push(byType, group, o);
    if (gid) push(byGid, gid, o);
    // Doors are closed fillings in the model. When walking one has to get
    // through them, so they do not count as an obstacle. Neither do the
    // WLAN measuring points: they float in the middle of the rooms.
    if (type !== "IfcDoor" && !meta[gid]?.psets?.Pset_Messpunkt) collidables.push(o);
    push(byStorey, storey, o);
  });

  // The frame for camera, section and light is the house alone: the lot
  // (boundary, neighbouring house, parking) reaches 30 m further and would
  // shrink the house to a corner of the view.
  const houseBox = new THREE.Box3();
  for (const [storey, meshes] of byStorey) {
    if (!outsideStoreys.has(storey)) meshes.forEach((o) => houseBox.expandByObject(o));
  }
  const whole = new THREE.Box3().setFromObject(model);
  // ... except in height: the section slider must reach above the
  // neighbour's ridge, or its roof would be cut off at the top position.
  if (!houseBox.isEmpty()) houseBox.max.y = Math.max(houseBox.max.y, whole.max.y);
  setBbox(houseBox.isEmpty() ? whole : houseBox);
  prepare(model, bbox);
  scene.add(model);
  labelWalls();
  labelRooms();
  labelDevices();
  colorWindows();
  announceEntities();
  fit();
  if (state.camera && state.target) {
    camera.position.copy(state.camera);
    controls.target.copy(state.target);
    controls.update();
  }
  setupClip(state.clip);
  refreshMeasurements();
  refreshRaster();
  refreshLeitungen();
  renderLists(state.walkStorey);
  applyVisibility();
  refreshHud();
  resetWlan();
  resetFunk();
  dropEl.classList.add("hide");
  document.getElementById("source").textContent = label;
  // Without metadata every component falls into "ohne Zuordnung" - that is the
  // most common stumbling block and must not happen silently.
  document.getElementById("metaWarn").hidden = Object.keys(meta).length > 0;
}

document.getElementById("reload").onclick = () => reloadDefaultFiles()
  .catch((err) => console.warn("reload failed", err));
