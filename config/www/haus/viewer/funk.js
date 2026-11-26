/*
 * Radio links: how well every device hears its best possible partner.
 *
 * Not who is talking to whom right now, but the quality of the link to the
 * nearest partner that can serve the device: for Zigbee the parent router
 * (end devices) or the best neighbouring router (routers), for WLAN the
 * access point, for BLE the best receiver. The values are a snapshot from
 * Home Assistant, written by werkzeuge/ha_funk.py into ha_funk.json next to
 * the viewer (or embedded by bundle.py). Nothing here talks to Home
 * Assistant.
 *
 * Positions: a device the model knows (`ha:` / `funk_ha:` in haus.yaml)
 * sits at the centre of its component. Otherwise it is placed in its room -
 * the Home Assistant area matched against `Pset_HomeAssistant.Area` of the
 * IfcSpace - and drawn paler, because only the room is known. Devices
 * without either show up in the list only.
 *
 * Computed links: for devices Home Assistant has no level for (Thread
 * thermostats to the tado bridge, Shelly BLU contacts to the BLU gateway,
 * FYTA sensors to their hub) both ends carry `Pset_Funk_Strecke` from the
 * block `funk.strecken` in haus.yaml: antenna point, EIRP, antenna gain,
 * sensitivity. The path loss comes from wlan.js (free space at 2.4 GHz plus
 * the damping of every component on the straight line, same caps):
 *   level   = EIRP sender + antenna gain receiver - path loss
 *   reserve = level - sensitivity receiver
 * `Richtung: beide` takes the weaker direction, `hoch` only device -> hub.
 * These links do not need ha_funk.json and are drawn dashed.
 *
 * The keys of ha_funk.json (geraete, partner, guete, ...) stay German: it is
 * the data format of the tool, not names this file chooses.
 */
import * as THREE from "three";
import { byGid, meta } from "haus/state.js";
import { scene } from "haus/scene.js";
import { makeLabel } from "haus/labels.js";
import { displayStorey } from "haus/tree.js";
import { linkLoss } from "haus/wlan.js";

const COLOR = { gut: 0x18b84a, maessig: 0xf0a500, schlecht: 0xd62828, unbekannt: 0x8a9499 };
const CSS = { gut: "#18b84a", maessig: "#f0a500", schlecht: "#d62828", unbekannt: "#8a9499" };
const QUALITY_TEXT = { gut: "gut", maessig: "mäßig", schlecht: "schlecht", unbekannt: "ohne Pegel" };
const PROTOCOLS = { zigbee: "Zigbee", wlan: "WLAN", ble: "BLE", thread: "Thread" };
const SWITCH = { zigbee: "funkZigbee", wlan: "funkWlan", ble: "funkBle" };
const INFRA = new Set(["koordinator", "ap", "empfaenger"]);
const TECH = { thread: "Thread", ble: "BLE" };
const HUB = 0x6a4c93;
const DASH = 0.12, GAP = 0.08;   // m
// Room placeholders: devices of one room in a ring around the room label,
// below it so the name stays readable.
const RING = 0.45, BELOW = 0.55;

const group = new THREE.Group();
group.name = "funk";
group.renderOrder = 20;
const statusEl = document.getElementById("funkStatus");
const listEl = document.getElementById("funkList");
const onEl = document.getElementById("funkOn");
const moreEl = document.getElementById("funkMore");
const calcEl = document.getElementById("funkRechnung");
let data = null;
let links = null;      // computed links, per model
let loading = null;
let visibleStoreys = null;

async function load() {
  const embedded = document.getElementById("embeddedFunk");
  if (embedded) return JSON.parse(embedded.textContent);
  const q = location.search.replace(/^\?/, "");
  const r = await fetch(`ha_funk.json${q ? `?${q}` : ""}`, { cache: "no-store" });
  if (!r.ok) throw new Error(`ha_funk.json fehlt (${r.status}) – werkzeuge/ha_funk.py --schreiben`);
  return r.json();
}

function roomOf(area) {
  for (const [gid, m] of Object.entries(meta)) {
    if (m.typ === "IfcSpace" && m.psets?.Pset_HomeAssistant?.Area === area && m.psets?.Pset_Schild) {
      return { gid, m };
    }
  }
  return null;
}

// Position and storey of every device, or nothing.
function place(devices) {
  const out = new Map();
  const perRoom = new Map();
  for (const d of devices) {
    const meshes = d.gid ? byGid.get(d.gid) : null;
    if (meshes?.length) {
      const box = new THREE.Box3();
      meshes.forEach((o) => box.expandByObject(o));
      out.set(d.id, { pos: box.getCenter(new THREE.Vector3()), exact: true,
                      storey: displayStorey(meta[d.gid] ?? {}) });
      continue;
    }
    const room = d.area ? roomOf(d.area) : null;
    if (!room) continue;
    if (!perRoom.has(room.gid)) perRoom.set(room.gid, { room, ids: [] });
    perRoom.get(room.gid).ids.push(d.id);
  }
  for (const { room, ids } of perRoom.values()) {
    const s = room.m.psets.Pset_Schild;
    ids.forEach((id, i) => {
      const a = (i / ids.length) * Math.PI * 2;
      const r = ids.length > 1 ? RING : 0;
      out.set(id, {
        pos: new THREE.Vector3(Number(s.X) + r * Math.cos(a), Number(s.Z) - BELOW,
                               -(Number(s.Y) + r * Math.sin(a))),
        exact: false, storey: displayStorey(room.m),
      });
    });
  }
  return out;
}

// Depth-tested: walls, slabs and furniture hide links and markers behind
// them, as they would hide the device itself. Only see-through surfaces
// (glass, neon walls without depth write) let them show.
function material(color, opacity = 1) {
  return new THREE.MeshBasicMaterial({
    color, transparent: true, opacity, depthWrite: false,
  });
}

function rod(a, b, radius, color, opacity) {
  const len = a.distanceTo(b);
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, len, 8, 1, true),
                              material(color, opacity));
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0),
                                     b.clone().sub(a).normalize());
  mesh.renderOrder = 20;
  return mesh;
}

function marker(pos, color, infra, opacity) {
  const geo = infra ? new THREE.OctahedronGeometry(0.11) : new THREE.SphereGeometry(0.06, 16, 12);
  const mesh = new THREE.Mesh(geo, material(color, opacity));
  mesh.position.copy(pos);
  mesh.renderOrder = 21;
  return mesh;
}

function valueText(p) {
  return p.wert == null ? "ohne Pegel" : `${p.einheit} ${p.wert}`;
}

function shortName(id) {
  return id ? id.split(":").slice(1).join(":") : "?";
}

// ------------------------------------------------------------ Computed links
const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const antenna = (p) => ({ x: num(p.Antenne_X), y: num(p.Antenne_Y), z: num(p.Antenne_Z) });
const toScene = (p) => new THREE.Vector3(p.x, p.z, -p.y);

function deviceName(m, p) {
  return m.typ === "IfcUnitaryControlElement" ? `Thermostat ${p.Bauteil}` : (m.name || p.Bauteil);
}

function computeLinks() {
  const hubs = new Map();
  for (const [gid, m] of Object.entries(meta)) {
    const p = m.psets?.Pset_Funk_Strecke;
    if (p?.Rolle === "zentrale") hubs.set(gid, p);
  }
  const out = [];
  for (const [gid, m] of Object.entries(meta)) {
    const p = m.psets?.Pset_Funk_Strecke;
    if (p?.Rolle !== "geraet") continue;
    const z = hubs.get(p.Zentrale);
    if (!z) continue;
    const from = antenna(p), to = antenna(z);
    const loss = linkLoss(from, to, {
      exclude: new Set([gid, p.Zentrale]), ghz: num(p.Frequenz_GHz, 2.437),
      cap: num(p.Grenze_dB, 40), capAll: num(p.Grenze_Gesamt_dB, Infinity),
      soilPerM: num(p.Erdreich_dB_m) });
    const path = loss.free + loss.damping;
    const up = num(p.EIRP_dBm) + num(z.Antenne_dBi) - path;
    const down = num(z.EIRP_dBm) + num(p.Antenne_dBi) - path;
    const upReserve = up - num(z.Empfindlichkeit_dBm);
    const downReserve = down - num(p.Empfindlichkeit_dBm);
    const both = p.Richtung === "beide";
    const weakDown = both && downReserve < upReserve;
    const reserve = weakDown ? downReserve : upReserve;
    const quality = reserve >= num(p.Reserve_gut_dB, 20) ? "gut"
      : reserve >= num(p.Reserve_maessig_dB, 10) ? "maessig" : "schlecht";
    out.push({
      gid, hub: p.Zentrale, technik: p.Technik, strecke: p.Strecke,
      name: deviceName(m, p), hubName: meta[p.Zentrale]?.name ?? p.Zentrale,
      from, to, up, down, upReserve, downReserve, both, weakDown,
      level: weakDown ? down : up, reserve, quality, loss,
      storey: displayStorey(m), hubStorey: displayStorey(meta[p.Zentrale] ?? {}),
    });
  }
  return out;
}

function partName(gid) {
  if (gid === "Erdreich") return gid;
  const [g, kern] = String(gid).split("#");
  const name = meta[g]?.name || g;
  return kern ? `${name} (Kern)` : name;
}

function linkTitle(l) {
  const r = (v) => Math.round(v);
  const lines = [
    `${TECH[l.technik] ?? l.technik} → ${l.hubName}, ${l.loss.distance.toFixed(1)} m`,
    `Freiraum ${r(l.loss.free)} dB + Bauteile ${r(l.loss.damping)} dB`
      + (l.loss.capped ? " (Gesamtdeckel)" : ""),
    `hin ${r(l.up)} dBm, Reserve ${r(l.upReserve)} dB`
      + (l.both ? ` · zurück ${r(l.down)} dBm, Reserve ${r(l.downReserve)} dB` : " · nur hin"),
    ...l.loss.parts.slice(0, 5).map((p) => `  ${r(p.db)} dB ${partName(p.gid)}`),
  ];
  return lines.join("\n");
}

function dashed(a, b, radius, color, opacity) {
  const len = a.distanceTo(b);
  const out = [];
  for (let s = 0; s < len; s += DASH + GAP) {
    const p = a.clone().lerp(b, s / len);
    const q = a.clone().lerp(b, Math.min(len, s + DASH) / len);
    out.push(rod(p, q, radius, color, opacity));
  }
  return out;
}

function renderLinks(shown) {
  if (!calcEl.checked) return [];
  links ??= computeLinks();
  const seen = new Set();
  for (const l of links) {
    if (!shown(l.storey) && !shown(l.hubStorey)) continue;
    const a = toScene(l.from), b = toScene(l.to);
    for (const m of dashed(a, b, 0.012, COLOR[l.quality], 0.9)) group.add(m);
    if (shown(l.storey)) {
      group.add(marker(a, COLOR[l.quality], false, 1));
      const sprite = makeLabel([l.name,
        `≈ ${Math.round(l.level)} dBm · Reserve ${Math.round(l.reserve)} dB`]);
      sprite.renderOrder = 22;
      sprite.scale.multiplyScalar(0.75);
      sprite.position.copy(a).add(new THREE.Vector3(0, 0.16, 0));
      group.add(sprite);
    }
    if (!seen.has(l.hub) && shown(l.hubStorey)) {
      seen.add(l.hub);
      group.add(marker(b, HUB, true, 1));
      const sprite = makeLabel([`${TECH[l.technik] ?? l.technik}: ${l.hubName}`]);
      sprite.renderOrder = 22;
      sprite.position.copy(b).add(new THREE.Vector3(0, 0.24, 0));
      group.add(sprite);
    }
  }
  return links;
}

function clear() {
  group.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) { o.material.map?.dispose(); o.material.dispose(); }
  });
  group.clear();
}

function render() {
  clear();
  if (!onEl.checked) { group.visible = false; return; }
  const computed = renderLinks((s) => !visibleStoreys || visibleStoreys.has(s));
  group.visible = true;
  if (!group.parent) scene.add(group);
  if (!data) { renderList(new Map(), computed); return; }
  const devices = data.geraete;
  const pos = place(devices);
  const byId = new Map(devices.map((d) => [d.id, d]));
  const wanted = (d) => SWITCH[d.protokoll] && document.getElementById(SWITCH[d.protokoll]).checked;
  const shown = (id) => {
    const p = pos.get(id);
    return p && (!visibleStoreys || visibleStoreys.has(p.storey));
  };

  for (const d of devices) {
    if (!wanted(d) || !shown(d.id)) continue;
    const here = pos.get(d.id);
    const best = d.partner?.[0];
    const quality = !d.erreichbar ? "unbekannt" : best?.guete ?? "unbekannt";
    const opacity = here.exact ? 1 : 0.55;
    if (INFRA.has(d.rolle)) {
      group.add(marker(here.pos, 0x0d5c63, true, opacity));
    } else {
      group.add(marker(here.pos, COLOR[quality], false, opacity));
    }
    // Further candidate partners, thin - only routers have more than one.
    const partners = moreEl.checked ? d.partner ?? [] : best ? [best] : [];
    partners.forEach((p, i) => {
      const there = p.id && pos.get(p.id);
      if (!there || !d.erreichbar) return;
      const first = i === 0;
      group.add(rod(here.pos, there.pos, first ? 0.018 : 0.006, COLOR[p.guete],
                    (here.exact && there.exact ? 1 : 0.55) * (first ? 1 : 0.6)));
    });
    if (INFRA.has(d.rolle)) continue;
    const lines = [d.name,
      !d.erreichbar ? "nicht erreichbar"
        : best ? `${valueText(best)} → ${shortName(best.id)}` : "keine Daten"];
    const sprite = makeLabel(lines, quality === "unbekannt");
    sprite.renderOrder = 22;
    sprite.scale.multiplyScalar(0.75);
    sprite.position.copy(here.pos).add(new THREE.Vector3(0, 0.16, 0));
    group.add(sprite);
  }
  // Infrastructure names once, bigger.
  for (const d of devices) {
    if (!INFRA.has(d.rolle) || !wanted(d) || !shown(d.id)) continue;
    const sprite = makeLabel([`${PROTOCOLS[d.protokoll]}: ${d.name}`]);
    sprite.renderOrder = 22;
    sprite.position.copy(pos.get(d.id).pos).add(new THREE.Vector3(0, 0.24, 0));
    group.add(sprite);
  }
  renderList(pos, computed);
}

// Weakest first: unreachable, bad, fair, without level, good.
const RANK = { aus: 0, schlecht: 1, maessig: 2, unbekannt: 3, gut: 4 };

function renderList(pos, computed = []) {
  const rows = (data?.geraete ?? [])
    .filter((d) => SWITCH[d.protokoll] && !INFRA.has(d.rolle))
    .map((d) => {
      const best = d.partner?.[0];
      const q = !d.erreichbar ? "aus" : best?.guete ?? "unbekannt";
      return { d, best, q, value: best?.wert ?? 0 };
    })
    .concat(computed.map((l) => ({ l, q: l.quality, value: l.reserve })))
    .sort((a, b) => RANK[a.q] - RANK[b.q]
      || a.value - b.value || (a.d ?? a.l).name.localeCompare((b.d ?? b.l).name));
  const table = document.createElement("table");
  table.className = "wlan-rooms funk-list";
  table.innerHTML = "<thead><tr><th>Gerät</th><th>Wert</th><th>Partner</th></tr></thead>";
  const body = document.createElement("tbody");
  for (const { d, best, q, l } of rows) {
    if (l) { body.append(linkRow(l)); continue; }
    const tr = document.createElement("tr");
    const p = pos.get(d.id);
    const where = !p ? " (ohne Lage)" : p.exact ? "" : " (im Raum)";
    const name = document.createElement("td");
    const dot = document.createElement("i");
    dot.className = "wlan-dot";
    dot.style.background = q === "aus" ? "#22282a" : CSS[q];
    name.append(dot, `${d.name}${where}`);
    name.title = [PROTOCOLS[d.protokoll], d.modell, best?.art, d.hinweis].filter(Boolean).join(" · ");
    const value = document.createElement("td");
    value.textContent = q === "aus" ? "aus" : best ? (best.wert ?? "—") : "—";
    const partner = document.createElement("td");
    partner.textContent = best && q !== "aus" ? shortName(best.id) : "";
    tr.append(name, value, partner);
    body.append(tr);
  }
  table.append(body);
  const thread = (data?.geraete ?? []).filter((d) => d.protokoll === "thread");
  const note = document.createElement("div");
  note.className = "measure-output";
  note.textContent = [
    thread.length
      ? `Thread (${thread.length}: ${thread.map((d) => d.name).join(", ")}): `
        + "Home Assistant liefert keine Nachbardaten."
      : "",
    computed.length
      ? `„ber.“: aus dem Modell gerechnet (${computed.length} Strecken), Wert = `
        + "Reserve über der Empfindlichkeit in dB, die schwächere Richtung. "
        + "Datenblatt-Höchstwerte und Annahmen, s. funk.strecken in haus.yaml."
      : "",
  ].filter(Boolean).join(" ");
  listEl.replaceChildren(table, note);
}

function linkRow(l) {
  const tr = document.createElement("tr");
  const name = document.createElement("td");
  const dot = document.createElement("i");
  dot.className = "wlan-dot";
  dot.style.background = CSS[l.quality];
  name.append(dot, `${l.name} (ber.)`);
  name.title = linkTitle(l);
  const value = document.createElement("td");
  value.textContent = `${Math.round(l.reserve)} dB`;
  value.title = `≈ ${Math.round(l.level)} dBm`;
  const partner = document.createElement("td");
  partner.textContent = l.hubName;
  tr.append(name, value, partner);
  return tr;
}

async function update() {
  if (!onEl.checked) { render(); return; }
  if (!data) {
    loading ??= load()
      .then((d) => {
        data = d;
        const when = new Date(d.stand).toLocaleString("de-DE",
          { dateStyle: "short", timeStyle: "short" });
        statusEl.textContent = `Stand ${when} · ${d.quellen?.zigbee ?? ""}`;
      })
      .catch((err) => {
        statusEl.textContent = `Fehler: ${err.message}`
          + (calcEl.checked ? " – berechnete Strecken trotzdem" : "");
        console.warn(err);
      })
      .finally(() => { loading = null; });
    await loading;
  }
  render();
}

// A new model: positions are stale, the data is not.
export function resetFunk() {
  links = null;
  render();
}

// Storey filter from the component tree, as for the WLAN coverage.
export function setFunkStoreys(storeys) {
  visibleStoreys = storeys;
  if (onEl.checked && data) render();
}

for (const id of ["funkOn", "funkMore", "funkRechnung", ...Object.values(SWITCH)]) {
  document.getElementById(id).addEventListener("change", update);
}

// For tests and fault finding.
window.houseFunk = () => ({ data, links, objects: group.children.length });
