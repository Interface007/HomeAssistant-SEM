/*
 * Guided tour: walks through the features of the viewer on its own, with a
 * caption for each chapter - meant for showing the model to someone, and for
 * recording that with OBS or any other screen recorder.
 *
 * Start:  `#tour` at the URL, `#tour:neon` to begin at a chapter, Shift+T in
 *         the viewer, or `houseModel.tour("neon")` from the console (also from
 *         the Home Assistant page: the card's iframe is same-origin).
 *         `houseModel.tour("", { tempo: 4 })` runs four times as fast - for
 *         checking a change to the script without sitting through it.
 * During: Space pauses, Esc stops, → skips to the next chapter, M mutes.
 *
 * Voice: werkzeuge/tour_ton.py speaks each chapter with Azure AI Speech into
 * modell/tour_ton/ (run by bauen.py, only for changed texts). A chapter waits
 * for its sentence to end; `speech` overrides what is said (pronunciation).
 *
 * The tour drives the viewer through the same controls a person would use -
 * buttons, checkboxes, pills, the walk keys - instead of calling into the
 * modules. A feature that is renamed or moved then breaks the tour visibly
 * (a missing element is skipped with a console warning) rather than silently
 * showing something the viewer can no longer do.
 *
 * To adapt it: CHAPTERS below is the whole script. Each chapter has an id (for
 * `#tour:<id>`), a title and a caption, and a `run(t)` that uses the helpers
 * of `t` (fly, orbit, wait, click, check, ...). Times are in seconds. A
 * chapter whose `when()` returns false is left out (e.g. the heat pump section
 * that Home Assistant does not get).
 */
import * as THREE from "three";
import { bbox, byGid, meta } from "haus/state.js";
import { camera, controls, invalidate, renderer } from "haus/scene.js";
import { applyClip, clipInput } from "haus/section.js";
import { keys, leave, walking } from "haus/walk.js";
import { select } from "haus/selection.js";

const $ = (id) => document.getElementById(id);
const narrow = matchMedia("(max-width: 760px)");    // as in viewer.css

// ------------------------------------------------------------ Script
const CHAPTERS = [
  {
    id: "start",
    title: "Birkenweg 21",
    text: "Ein BIM-Modell des eigenen Hauses: eine YAML-Datei ist die einzige "
      + "Quelle, daraus entstehen IFC4, dieses 3D-Modell, Berichte und Grundrisse. "
      + "Jede Zahl führt mit, woher sie kommt – Aufmaß, Plan oder Schätzung.",
    async run(t) {
      t.klassisch();
      t.sidebar(false);
      t.view({ az: 85, el: 30, dist: 1.7 });
      await t.fly({ az: 50, el: 22, dist: 1.35 }, 3);
      await t.orbit(200, 14);
    },
  },
  {
    id: "umgebung",
    title: "Grundstück und Nachbarhaus",
    text: "Grenze, Stellplätze und das Dreifamilienhaus nebenan stammen aus "
      + "Lageplan und WEG-Plänen. Sie dienen der Orientierung und der "
      + "Verschattungsrechnung für Solarmodule.",
    async run(t) {
      t.sidebar(false);
      t.klassisch();
      await t.fly({ az: 210, el: 34, dist: 3.0 }, 4);
      await t.orbit(70, 7);
      await t.fly({ az: 300, el: 26, dist: 1.3 }, 3);
    },
  },
  {
    id: "schnitt",
    title: "Waagerechter Schnitt",
    text: "Die Schnittebene schneidet das Haus in beliebiger Höhe auf – vom Dach "
      + "hinunter bis ins Erdgeschoss, wo Wände, Türen und Einbauten sichtbar werden.",
    async run(t) {
      t.sidebar(false);
      t.klassisch();
      await t.fly({ az: 330, el: 48, dist: 1.25 }, 2.5);
      await t.clip(1, 0.36, 6);
      await t.orbit(60, 6);
      await t.clip(0.36, 0.2, 2.5);
      await t.wait(2);
      await t.clip(0.2, 1, 3);
    },
  },
  {
    id: "bauteile",
    title: "Bauteilbaum",
    text: "Jedes Bauteil hängt in einem Baum: Gebäude → Geschoss → Gruppe → "
      + "Bauteil. Jeder Zweig lässt sich ausblenden – erst das Dach, dann "
      + "„Ins EG blicken“, das alles über dem Erdgeschoss wegnimmt.",
    async run(t) {
      t.klassisch();
      t.sidebar(true);
      t.fold("Bauteile", true);
      await t.fly({ az: 140, el: 34, dist: 1.25 }, 3);
      t.tree(["Matzen", "Dachgeschoss", "Baukörper", "Dach"], false);
      await t.orbit(40, 5);
      t.click("showEG");
      await t.fly({ az: 20, el: 55, dist: 1.2 }, 3);
      await t.orbit(50, 6);
      t.click("showAll");
      await t.wait(1.5);
    },
  },
  {
    id: "haustechnik",
    title: "Haustechnik freigelegt",
    text: "Ohne Wände, Decken und Möbel bleibt stehen, was sonst verborgen ist: "
      + "Leitungen, Rohre, Heizkörper, Sicherungskästen, Netzwerk und Sensoren – "
      + "jedes an seinem gemessenen Ort.",
    async run(t) {
      t.klassisch();
      t.sidebar(true);
      t.fold("Bauteile", true);
      for (const g of ["Dachgeschoss", "Erdgeschoss", "Kellergeschoss"]) {
        t.tree(["Matzen", g, "Baukörper"], false);
        t.tree(["Matzen", g, "Einrichtung"], false);
        await t.wait(0.6);
      }
      await t.fly({ az: 60, el: 30, dist: 0.9 }, 3);
      await t.orbit(110, 12);
      t.click("showAll");
      await t.wait(1);
    },
  },
  {
    id: "beschriftung",
    title: "Grundriss und Beschriftung",
    text: "Von oben, in Brüstungshöhe geschnitten, wird das Modell zum Grundriss. "
      + "Jeder Raum trägt Name und Fläche, jede Wand ihre id aus der Quelle "
      + "(z. B. EG-IW-2) – mit denselben ids arbeiten Aufmaß, Fotos und Home Assistant.",
    async run(t) {
      t.klassisch();
      t.sidebar(true);
      t.fold("Begehen", true);
      t.click("showEG");                  // also the top view
      await t.clipTo(1.2, 3);
      t.check("roomNames", true);
      await t.wait(5);
      t.check("labels", true);
      await t.fly({ az: 0, el: 62, dist: 0.85 }, 3);
      await t.orbit(40, 7);
      t.check("labels", false);
      t.check("roomNames", false);
      await t.clipTo(Infinity, 1.5);
      t.click("showAll");
    },
  },
  {
    id: "auswahl",
    title: "Bauteil auswählen",
    text: "Ein Doppelklick wählt ein Bauteil und zeigt alles, was die Quelle "
      + "über es weiß: Typ, Geschoss, Material, GlobalId und die Eigenschaften "
      + "bis hin zur Herkunft jedes Maßes.",
    async run(t) {
      t.sidebar(false);
      t.klassisch();
      const door = t.mesh("Haustuer");
      if (door) {
        await t.flyTo(door, { az: 90, el: 16, dist: 9 }, 3);
        await t.pick(door);
      }
      await t.wait(7);
      t.unpick();
    },
  },
  {
    id: "messen",
    title: "Messen im Modell",
    text: "Ein Raster legt sich auf die Flächen, jeder Punkt lässt sich in "
      + "Modellkoordinaten oder bezogen auf ein Bauteil ablesen. Zwei Punkte "
      + "ergeben einen Abstand, gegen das Planmaß gestellt eine Abweichung.",
    async run(t) {
      t.klassisch();
      t.sidebar(true);
      t.fold("Begehen", false);
      t.fold("Koordinaten & Maß", true);
      t.click("showEG");
      await t.fly({ az: 10, el: 58, dist: 0.8 }, 3);
      t.check("surfaceGrid", true);
      t.check("measureMode", true);
      await t.wait(1);
      await t.measure([0.42, 0.55], [0.6, 0.45]);
      await t.wait(2);
      t.option("measureRef", /^EG-IW-2$/);
      await t.wait(3);
      // The viewer fills in the measured distance as the actual length; the
      // nearest 5 cm stands in for the plan, the way a plan dimensions a wall.
      const d = parseFloat($("measureActual")?.value);
      if (Number.isFinite(d)) {
        await t.type("measurePlan", (Math.round(d * 20) / 20).toFixed(2), 1.2);
      }
      await t.wait(4);
      t.click("clearMeasure");
      t.check("measureMode", false);
      // Close up, the grid labels itself where one stands - no edge in sight.
      await t.fly({ az: 30, el: 40, dist: 0.25 }, 3);
      await t.wait(3);
      t.check("surfaceGrid", false);
      t.fold("Koordinaten & Maß", false);
      t.click("showAll");
    },
  },
  {
    id: "wlan",
    title: "WLAN-Ausleuchtung",
    text: "Für jeden Punkt im Haus wird der Empfang der Access Points "
      + "gerechnet – aus Sendeleistung, Abstand und den Baustoffen auf dem "
      + "direkten Weg. Groß und kräftig heißt guter Empfang.",
    async run(t) {
      t.klassisch();
      t.sidebar(true);
      t.fold("WLAN-Ausleuchtung", true);
      t.check("wlan5", true);
      t.click("showEG");
      await t.fly({ az: 320, el: 52, dist: 1.1 }, 3);
      await t.until(() => !/rechnet/.test(t.text("wlanStatus")), 60);
      await t.orbit(60, 7);
      // 2,4 GHz reaches further through the walls.
      t.check("wlan5", false);
      t.check("wlan24", true);
      await t.orbit(40, 5);
      t.check("wlan24", false);
      t.check("wlan5", true);
      await t.wait(1);
    },
  },
  {
    id: "wlan-ap",
    title: "Ein Access Point weniger",
    text: "Jeder Access Point lässt sich abschalten: die Punkte, die er "
      + "versorgt hat, fallen an den nächstbesten oder bleiben leer. Die "
      + "Tabelle darunter zeigt den Empfang Raum für Raum.",
    async run(t) {
      t.klassisch();
      t.sidebar(true);
      t.fold("WLAN-Ausleuchtung", true);
      t.check("wlan5", true);
      t.click("showEG");
      await t.fly({ az: 320, el: 52, dist: 1.1 }, 2);
      await t.until(() => !/rechnet/.test(t.text("wlanStatus")), 60);
      const ap = [...document.querySelectorAll("#wlanAps input")].find((x) => x.checked);
      $("wlanAps")?.scrollIntoView({ block: "start", behavior: "smooth" });
      await t.wait(2);
      if (ap) t.set(ap, false); else console.warn("Tour: kein Access Point an");
      await t.orbit(50, 6);
      $("wlanRooms")?.scrollIntoView({ block: "start", behavior: "smooth" });
      await t.wait(4);
      t.restore();                        // the access point back on
      t.set("pointsMeasured", true);      // the points already measured on site
      await t.wait(4);
      t.check("wlan5", false);
      t.click("showAll");
      t.fold("WLAN-Ausleuchtung", false);
    },
  },
  {
    id: "funk",
    title: "Funkverbindungen",
    text: "Wie gut jedes Zigbee-, WLAN- und Bluetooth-Gerät seinen besten "
      + "Partner hört – aus Home Assistant gelesen und im Modell verortet. "
      + "Grün gut, orange mäßig, rot schlecht.",
    async run(t) {
      t.klassisch();
      t.sidebar(true);
      t.fold("Funkverbindungen", true);
      t.check("funkOn", true);
      t.click("showEG");
      await t.fly({ az: 40, el: 50, dist: 1.1 }, 3);
      await t.orbit(50, 6);
      // Only the Zigbee mesh, with every partner each device could use.
      t.set("funkWlan", false);
      t.set("funkBle", false);
      t.set("funkRechnung", false);
      t.set("funkMore", true);
      await t.orbit(40, 6);
      t.check("funkOn", false);
      t.click("showAll");
      t.fold("Funkverbindungen", false);
    },
  },
  {
    id: "live",
    title: "Live aus Home Assistant",
    text: "In Home Assistant eingebettet trägt jedes Gerät seinen Messwert, "
      + "Fenster färben sich nach Kontakt. Meldet ein Sensor eine Änderung, "
      + "dreht sich das Modell dorthin.",
    // Values only come from the embedding page (the Home Assistant card).
    // Not the window legend: it shows on the model's contacts alone, all
    // windows "closed" without a single value.
    when: () => window.parent !== window,
    async run(t) {
      t.klassisch();
      t.sidebar(true);
      t.set("readings", true);
      t.fold("Fensterzustand", true);
      t.fold("Hinsehen bei Änderung", true);
      await t.fly({ az: 200, el: 25, dist: 1.2 }, 3);
      t.set("focusOn", true);
      await t.wait(16);
      t.fold("Hinsehen bei Änderung", false);
    },
  },
  {
    id: "berichte",
    title: "Berichte",
    text: "Aus dem Modell fallen Berichte heraus: das Datenblatt für den "
      + "Anbieter der Wärmepumpe, Vorschläge zur Dämmung, die Verschattung "
      + "der Solarmodule und bessere Standorte für die Funkzentralen.",
    when: () => !$("berichteSection")?.hidden,
    async run(t) {
      t.sidebar(true);
      t.fold("Berichte", true);
      await t.orbit(30, 8);
      t.fold("Berichte", false);
    },
  },
  {
    id: "neon",
    title: "Neon-Ansicht",
    text: "Die zweite Darstellung: dunkel, leuchtende Kanten, Karten mit "
      + "Raumdaten und Messwerten schweben an ihrem Ort. Ebenen für Licht, "
      + "Haustechnik, Möbel und Dach lassen sich einzeln schalten.",
    async run(t) {
      t.sidebar(false);
      t.neon(true);
      await t.wait(1);
      await t.pill("hudStoreys", "Alle Etagen", 4);
      await t.layer("Dach", false, 2);
      await t.orbit(50, 6);
      await t.layer("Dach", true, 1);
      await t.pill("hudStoreys", "Dachgeschoss", 5);
      await t.pill("hudStoreys", "Erdgeschoss", 4);
      // The light layer glares close up; it is shown on the whole storey.
      await t.layer("Licht", true, 4);
      await t.layer("Licht", false, 0.5);
      await t.layer("Möbel", false, 3);
      await t.layer("Möbel", true, 0.5);
      await t.pill("hudRooms", "Wohn-/Esszimmer", 5);
      await t.pill("hudRooms", "Kueche", 5);
      await t.pill("hudStoreys", "Kellergeschoss", 3);
      await t.layer("Haustechnik", false, 3);
      await t.layer("Haustechnik", true, 2);
    },
  },
  {
    id: "begehen",
    title: "Begehen",
    text: "Mit WASD und Maus durchs Haus laufen, in Augenhöhe, mit Licht, "
      + "Schatten und dem Parkett, wie die Quelle es beschreibt. Wände halten "
      + "auf, Treppen tragen.",
    async run(t) {
      t.sidebar(false);
      t.neon(true);
      await t.pill("hudStoreys", "Erdgeschoss", 3);
      $("walkStorey").value = "Erdgeschoss";
      t.click("hudWalk");
      // Model coordinates (x east, y north) and a heading in plan terms
      // (0 = north, 90 = east). Start between the measuring points EG-WM-01
      // (3.40 / 6.60) and EG-WM-02 (2.11 / 4.58), clear of the coffee table
      // (y 6.20-6.85), looking east.
      t.stand(2.76, 5.59, 90);
      // Standing still first: the realistic view builds its shaders and
      // shadows in the first moments, moving then would stutter.
      await t.wait(3);
      $("info").classList.remove("on");   // the key help covers the room
      await t.turn(90, 2.5);              // right, towards the south
      // To the passage into the kitchen: the cat ladder above it spans
      // y 0.69-2.75 at x 3.19-3.44; x 2.85 keeps 0.8 m off the dining
      // table (x 1.25-2.05).
      await t.walkTo(2.85, 1.85, 5);
      await t.turn(-90, 2.5);             // back to the east, into the kitchen
      await t.wait(3);
      leave();
    },
  },
  {
    id: "ende",
    title: "Ein Modell, viele Werkzeuge",
    text: "Aus derselben Quelle entstehen außerdem Heizlast und Energiebilanz, "
      + "Verschattung für Solarmodule, Grundrisse für das WLAN-System und die "
      + "Namen der Geräte in Home Assistant.",
    async run(t) {
      await t.pill("hudStoreys", "Alle Etagen", 3);
      await t.orbit(120, 12);
      t.neon(false);
      t.view({ az: 50, el: 22, dist: 1.35 });
      await t.wait(4);
    },
  },
];

// ------------------------------------------------------------ Caption
const box = document.createElement("div");
box.id = "tour";
box.hidden = true;
box.innerHTML = '<div class="tour-step"></div><div class="tour-title"></div>'
  + '<div class="tour-text"></div><div class="tour-bar"><i></i></div>'
  + '<div class="tour-hint">Tippen: Pause · nach links wischen: nächstes Kapitel</div>'
  + '<button class="tour-stop" type="button" aria-label="Tour beenden">×</button>'
  + '<button class="tour-sound" type="button" aria-label="Ton an/aus"></button>';
document.querySelector("main").appendChild(box);

function caption(chapter, index, total) {
  box.querySelector(".tour-step").textContent = `${index + 1} / ${total}`;
  box.querySelector(".tour-title").textContent = chapter.title;
  box.querySelector(".tour-text").textContent = chapter.text;
  box.querySelector(".tour-bar i").style.width = `${100 * (index + 1) / total}%`;
  box.classList.remove("in");
  void box.offsetWidth;            // restart the fade
  box.classList.add("in");
}

// ------------------------------------------------------------ Voice
// One MP3 per chapter from werkzeuge/tour_ton.py (Azure AI Speech), next to
// the viewer in tour_ton/ or embedded by bundle.py. A recording plays only if
// the text it was made from is exactly what the chapter says now: a changed
// caption stays silent until the build has spoken it again. Missing files,
// a blocked autoplay or `tempo` != 1 simply mean no voice.
// The same rule as sprechtext() in tour_ton.py - keep both in step.
const spoken = (c) => (c.speech ?? `${c.title}. ${c.text}`).replace(/\s*→\s*/g, ", ");

const SOUND_KEY = "housemodel.tour.ton";
let sound = true;
try { sound = localStorage.getItem(SOUND_KEY) !== "aus"; } catch {}
const voice = new Audio();
voice.preload = "auto";
let voices = null;                  // promise of { id: { text, src } }

function loadVoices() {
  voices ??= (async () => {
    const embedded = document.getElementById("embeddedTourTon");
    if (embedded) {
      const data = JSON.parse(embedded.textContent);
      return Object.fromEntries(Object.entries(data.kapitel).map(([id, e]) =>
        [id, { text: e.text, src: `data:audio/mpeg;base64,${e.mp3}` }]));
    }
    try {
      const r = await fetch("tour_ton/index.json", { cache: "no-cache" });
      if (!r.ok) return {};
      const data = await r.json();
      return Object.fromEntries(Object.entries(data.kapitel ?? {}).map(([id, e]) =>
        [id, { text: e.text, src: `tour_ton/${e.datei}` }]));
    } catch { return {}; }
  })();
  return voices;
}

let voiceOn = false;                // the current chapter has a voice still to finish
let voiceFor = null;                // chapter the voice belongs to (skip races the fetch)
voice.addEventListener("ended", () => { voiceOn = false; });
voice.addEventListener("error", () => { voiceOn = false; });

function hush() {
  voiceFor = null;
  voiceOn = false;
  voice.pause();
}

async function speak(chapter) {
  hush();
  voiceFor = chapter;
  if (tempo !== 1) return;
  const entry = (await loadVoices())[chapter.id];
  if (voiceFor !== chapter || !entry) return;
  if (entry.text !== spoken(chapter)) {
    console.info(`Tour: Ton für „${chapter.id}“ veraltet – werkzeuge/tour_ton.py laufen lassen`);
    return;
  }
  voice.src = entry.src;
  voiceOn = true;
  if (sound && !paused) play();
}

function play() {
  voice.play().catch((e) => {        // autoplay blocked (tour from #tour): go on silently
    console.info("Tour: Ton nicht abgespielt:", e.message);
    voiceOn = false;
  });
}

function toggleSound() {
  sound = !sound;
  try { localStorage.setItem(SOUND_KEY, sound ? "an" : "aus"); } catch {}
  box.classList.toggle("muted", !sound);
  if (!sound) voice.pause();
  else if (voiceOn && !paused) play();
}

// ------------------------------------------------------------ Control
class Stopped extends Error {}
let run = 0;                        // generation; a new start or stop bumps it
let paused = false;
let skip = false;
let active = 0;                     // generation that owns caption and state
let tempo = 1;                      // > 1 runs faster, for trying out changes

function check(gen) {
  if (gen !== run) throw new Stopped();
  if (skip) { skip = false; throw new Stopped("skip"); }
}

// One frame at a time, honouring pause/stop. Resolves with the time since the
// previous frame the tour saw - wall-clock time, so a chapter lasts as long on
// a slow machine as on a fast one; capped, so a stall does not swallow a whole
// camera move.
let clock = 0;
function frame(gen) {
  return new Promise((resolve, reject) => {
    const tick = (now) => {
      try { check(gen); } catch (e) { reject(e); return; }
      if (paused) { clock = now; requestAnimationFrame(tick); return; }
      const dt = Math.min((now - clock) / 1000, 0.25) * tempo;
      clock = now;
      resolve(dt);
    };
    requestAnimationFrame(tick);
  });
}

const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);

// ------------------------------------------------------------ Helpers
// Camera positions are given around a target: `az` is the compass angle in
// the terms of the plans (0 = seen from the south, 90 = from the east), `el`
// the elevation in degrees, `dist` a multiple of the house's diagonal - or
// in metres when `metres` is set.
function helpers(gen) {
  const center = () => bbox.getCenter(new THREE.Vector3());
  const diag = () => bbox.getSize(new THREE.Vector3()).length();

  function current() {
    const d = camera.position.clone().sub(controls.target);
    const r = d.length();
    return {
      az: THREE.MathUtils.radToDeg(Math.atan2(d.x, d.z)),
      el: THREE.MathUtils.radToDeg(Math.asin(d.y / r)),
      r, target: controls.target.clone(),
    };
  }
  // Aim a little below the middle: the caption covers the lower part of the
  // picture, the house should sit above it.
  // The distances are meant for a landscape picture. The field of view is
  // fixed vertically, so a portrait picture (a phone held upright) sees far
  // less to the sides - the camera steps back by as much as it is narrower
  // than square.
  const portrait = () => Math.max(1, 1 / camera.aspect);
  function resolve(v, base = center().add(new THREE.Vector3(0, -0.18 * bbox.getSize(new THREE.Vector3()).y, 0))) {
    return {
      az: v.az, el: v.el,
      r: (v.metres ? v.dist : v.dist * diag()) * portrait(),
      target: v.target ?? base,
    };
  }
  function place({ az, el, r, target }) {
    const a = THREE.MathUtils.degToRad(az), e = THREE.MathUtils.degToRad(el);
    camera.position.set(
      target.x + r * Math.sin(a) * Math.cos(e),
      target.y + r * Math.sin(e),
      target.z + r * Math.cos(a) * Math.cos(e));
    controls.target.copy(target);
    camera.near = r / 500; camera.far = Math.max(r * 12, 200);
    camera.updateProjectionMatrix();
    controls.update();
    invalidate();
  }
  async function wait(s) {
    let left = s;
    while (left > 0) left -= await frame(gen);
  }
  async function tween(from, to, s) {
    let d = to.az - from.az;
    d = ((d % 360) + 540) % 360 - 180;          // the short way round
    let t = 0;
    while (t < s) {
      t += await frame(gen);
      const k = ease(Math.min(t / s, 1));
      place({
        az: from.az + d * k, el: from.el + (to.el - from.el) * k,
        r: from.r + (to.r - from.r) * k,
        target: from.target.clone().lerp(to.target, k),
      });
    }
  }
  function screenOf(mesh) {
    const p = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3())
      .project(camera);
    const r = renderer.domElement.getBoundingClientRect();
    return { x: r.left + (p.x + 1) / 2 * r.width, y: r.top + (1 - p.y) / 2 * r.height };
  }
  // Synthetic pointer events for picking and measuring. The orbit control
  // must not see them: it would try to capture a pointer that does not exist
  // and then believe a drag was under way.
  function press(x, y, id, move = false) {
    const c = renderer.domElement;
    const o = { clientX: x, clientY: y, pointerId: id, isPrimary: true,
                bubbles: true, button: 0, pointerType: "mouse" };
    const was = controls.enabled;
    controls.enabled = false;
    try {
      if (move) c.dispatchEvent(new PointerEvent("pointermove", o));
      else {
        c.dispatchEvent(new PointerEvent("pointerdown", o));
        c.dispatchEvent(new PointerEvent("pointerup", o));
      }
    } finally { controls.enabled = was; }
  }
  const tap = (x, y) => press(x, y, 91);
  const missing = (what) => console.warn(`Tour: ${what} nicht gefunden`);
  // What a chapter changes only for a moment (an access point off, a branch
  // of the tree open, a reference picked) puts its way back here; reset()
  // takes it, last first - also when the chapter is skipped half way.
  const undos = [];
  const later = (fn) => undos.push(fn);
  const el = (x) => (typeof x === "string" ? $(x) : x);
  function setChecked(box, on) {
    if (box.checked === on && !box.indeterminate) return;
    box.checked = on;
    box.indeterminate = false;
    box.dispatchEvent(new Event("change", { bubbles: true }));
  }
  // A node of the component tree by the end of its label path, e.g.
  // ["Matzen", "Dachgeschoss", "Baukörper", "Dach"].
  function treeNode(path) {
    const chain = (n) => {
      const out = [];
      for (let x = n; x; x = x.parentElement?.closest(".tree-node")) {
        out.unshift(x.querySelector(":scope > .tree-row .tree-label span")?.title);
      }
      return out;
    };
    return [...document.querySelectorAll("#types .tree-node")].find((n) => {
      const c = chain(n);
      return c.length >= path.length && path.every((p, i) => c[c.length - path.length + i] === p);
    });
  }

  return {
    wait,
    async until(cond, maxS) {
      let t = 0;
      while (!cond() && t < maxS) t += await frame(gen);
    },
    // A chapter whose pictures are done waits for its sentence to end.
    untilSpoken() { return this.until(() => !(voiceOn && sound), 60); },
    view(v) { place(resolve(v)); },
    fly(v, s) { return tween(current(), resolve(v), s); },
    async flyTo(mesh, v, s) {
      const target = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
      return tween(current(), resolve({ ...v, metres: true, target }), s);
    },
    async orbit(deg, s) {
      const from = current();
      let t = 0;
      while (t < s) {
        t += await frame(gen);
        place({ ...from, az: from.az + deg * Math.min(t / s, 1) });
      }
    },
    async clip(from, to, s) {
      const min = parseFloat(clipInput.min), max = parseFloat(clipInput.max);
      let t = 0;
      while (t < s) {
        t += await frame(gen);
        const k = ease(Math.min(t / s, 1));
        clipInput.value = min + (max - min) * (from + (to - from) * k);
        clipInput.dispatchEvent(new Event("input", { bubbles: true }));
        applyClip();
      }
    },
    // Section plane to a height in metres over OK FFB EG (the glTF y).
    async clipTo(y, s) {
      const from = parseFloat(clipInput.value);
      const to = THREE.MathUtils.clamp(y, parseFloat(clipInput.min), parseFloat(clipInput.max));
      let t = 0;
      while (t < s) {
        t += await frame(gen);
        clipInput.value = from + (to - from) * ease(Math.min(t / s, 1));
        clipInput.dispatchEvent(new Event("input", { bubbles: true }));
        applyClip();
      }
    },
    click(id) {
      const e = $(id);
      if (e) e.click(); else missing(`#${id}`);
    },
    check(id, on) {
      const e = $(id);
      if (!e) return missing(`#${id}`);
      if (e.checked !== on) e.click();
    },
    // Like check, but for a switch the visitor may have set otherwise: it
    // goes back to how it was at the end of the chapter's tour.
    set(id, on) {
      const box = el(id);
      if (!box) return missing(`#${id}`);
      const was = box.checked;
      if (box.checked !== on) box.click();
      later(() => { if (box.checked !== was) box.click(); });
    },
    // Show or hide a branch of the component tree, opening the way to it.
    tree(path, visible) {
      const n = treeNode(path);
      if (!n) return missing(`Baumzweig „${path.join(" › ")}“`);
      for (let x = n.parentElement?.closest(".tree-node"); x; x = x.parentElement?.closest(".tree-node")) {
        const kids = x.querySelector(":scope > .tree-children");
        if (kids?.hidden) {
          const toggle = x.querySelector(":scope > .tree-row .tree-toggle");
          toggle.click();
          later(() => { if (!kids.hidden) toggle.click(); });
        }
      }
      const row = n.querySelector(":scope > .tree-row");
      row.scrollIntoView({ block: "center", behavior: "smooth" });
      setChecked(row.querySelector("input"), visible);
    },
    // Pick the first option of a <select> whose text matches.
    option(id, pattern) {
      const sel = $(id);
      const o = sel && [...sel.options].find((x) => pattern.test(x.textContent));
      if (!o) return missing(`Eintrag ${pattern} in #${id}`);
      const was = sel.value;
      sel.value = o.value;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
      later(() => { sel.value = was; sel.dispatchEvent(new Event("change", { bubbles: true })); });
    },
    // Fill in a field. All at once: a number field drops an unfinished
    // value such as "3." and would end up with only the last digits.
    async type(id, text, s = 1) {
      const input = $(id);
      if (!input) return missing(`#${id}`);
      const was = input.value;
      later(() => { input.value = was; input.dispatchEvent(new Event("input", { bubbles: true })); });
      input.focus();
      await wait(s / 2);
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.blur();
      await wait(s / 2);
    },
    // A layer pill of the neon view, on or off; back as it was afterwards.
    async layer(label, on, s) {
      const find = () => [...document.querySelectorAll("#hudLayers button")]
        .find((x) => x.textContent.trim() === label);
      const b = find();
      if (!b) { missing(`Ebene „${label}“`); return wait(s); }
      const was = b.getAttribute("aria-pressed") === "true";
      if (was !== on) b.click();
      later(() => {
        const x = find();
        if (x && (x.getAttribute("aria-pressed") === "true") !== was) x.click();
      });
      await wait(s);
    },
    text(id) { return $(id)?.textContent ?? ""; },
    fold(title, open) {
      const d = [...document.querySelectorAll("details.fold")]
        .find((x) => x.querySelector("summary")?.textContent.trim() === title);
      if (!d) return missing(`Abschnitt „${title}“`);
      d.open = open;
      if (open) d.scrollIntoView({ block: "start", behavior: "smooth" });
    },
    // On a narrow screen the sidebar lies over the model (viewer.css) - it
    // stays shut there, the chapter then shows only the model.
    sidebar(open) {
      if (narrow.matches) open = false;
      if (document.body.classList.contains("sidebar-closed") === open) $("sidebar").click();
    },
    klassisch() { if (document.body.classList.contains("neon")) $("neonToggle").click(); },
    neon(on) {
      if (document.body.classList.contains("neon") !== on) $("neonToggle").click();
    },
    async pill(nav, label, s) {
      const b = [...document.querySelectorAll(`#${nav} button`)]
        .find((x) => x.textContent.trim() === label);
      if (b) b.click(); else missing(`Pille „${label}“`);
      await wait(s);
    },
    mesh(name) {
      for (const [gid, m] of Object.entries(meta)) {
        if (m.name === name && byGid.has(gid)) return byGid.get(gid)[0];
      }
      missing(`Bauteil „${name}“`);
      return null;
    },
    async pick(mesh) {
      const { x, y } = screenOf(mesh);
      tap(x, y);
      await wait(0.08);
      tap(x, y);
    },
    unpick() { select(null); },
    // Two measuring points at fractions of the picture (x, y from top left).
    async measure(...points) {
      const r = renderer.domElement.getBoundingClientRect();
      for (const [fx, fy] of points) {
        const x = r.left + fx * r.width, y = r.top + fy * r.height;
        press(x, y, 92, true);
        await wait(0.6);
        press(x, y, 92);
        await wait(1.2);
      }
    },
    // Everything the chapters switch on, off again: a tour started at a
    // chapter, or stopped half way, leaves no grid or cloud behind.
    // Take back what the chapter changed for a moment (see `later`). Runs
    // after every chapter, a chapter may call it earlier.
    restore() {
      while (undos.length) {
        try { undos.pop()(); } catch (e) { console.warn("Tour:", e); }
      }
    },
    reset() {
      if (walking) leave();
      keys.clear();
      this.restore();
      for (const id of ["surfaceGrid", "measureMode", "wlan24", "wlan5", "funkOn",
                        "labels", "roomNames"]) {
        const el = $(id);
        if (el?.checked) el.click();
      }
      $("clearMeasure")?.click();
      select(null);
      $("showAll")?.click();
      clipInput.value = clipInput.max;
      clipInput.dispatchEvent(new Event("input", { bubbles: true }));
      applyClip();
    },
    // While walking: hold a key (KeyW, KeyA, ...) for s seconds.
    async walk(code, s) {
      keys.add(code);
      try { await wait(s); } finally { keys.delete(code); }
    },
    // While walking: stand at model point (x east, y north), facing heading
    // degrees (0 = north of the plans, 90 = east). The eye height stays.
    stand(x, y, heading) {
      camera.position.x = x;
      camera.position.z = -y;
      camera.quaternion.setFromEuler(
        new THREE.Euler(0, -THREE.MathUtils.degToRad(heading), 0, "YXZ"));
    },
    // While walking: walk to model point (x east, y north), steering
    // towards it, through the same collision as a person on the keys. Gives
    // up after maxS seconds (a wall in the way).
    async walkTo(x, y, maxS) {
      const look = new THREE.Euler(0, 0, 0, "YXZ");
      let t = 0, dt = 0;
      keys.add("KeyW");
      try {
        while (t < maxS) {
          const dx = x - camera.position.x, dy = y + camera.position.z;
          if (Math.hypot(dx, dy) < 0.25) break;
          look.setFromQuaternion(camera.quaternion);
          const want = -Math.atan2(dx, dy);
          let d = want - look.y;
          d = Math.atan2(Math.sin(d), Math.cos(d));
          look.y += d * Math.min(1, 6 * dt);
          look.x = 0;
          camera.quaternion.setFromEuler(look);
          dt = await frame(gen);
          t += dt;
        }
      } finally { keys.delete("KeyW"); }
      await wait(0.6);                    // let the step run out
    },
    // While walking: turn by deg (positive = right, like a heading) over s seconds.
    async turn(deg, s) {
      const look = new THREE.Euler(0, 0, 0, "YXZ");
      let t = 0, done = 0;
      while (t < s) {
        t += await frame(gen);
        const k = ease(Math.min(t / s, 1)) * deg;
        look.setFromQuaternion(camera.quaternion);
        look.y -= THREE.MathUtils.degToRad(k - done);
        done = k;
        camera.quaternion.setFromEuler(look);
      }
    },
  };
}

// ------------------------------------------------------------ Run
// The tour switches views and remembers nothing of it: what the visitor had
// chosen comes back afterwards. Taken when no tour runs - a tour replacing
// another (new hash, Shift+T) must not keep the first one's neon view.
const KEPT = ["housemodel.neon", "housemodel.sidebar", "housemodel.neon.etagen",
              "housemodel.focus"];
let kept = null;

export async function startTour(from = "", options = {}) {
  if (!active) {
    kept = {};
    for (const k of KEPT) {
      try { kept[k] = localStorage.getItem(k); } catch {}
    }
  }
  const gen = ++run;
  active = gen;
  tempo = options.tempo ?? 1;
  paused = false;
  skip = false;
  while (!bbox) {                    // the model is still loading
    await new Promise((r) => setTimeout(r, 200));
    if (gen !== run) return;
  }
  const list = CHAPTERS.filter((c) => !c.when || c.when());
  let i = Math.max(0, list.findIndex((c) => c.id === from));
  document.body.classList.add("touring");
  box.hidden = false;
  box.classList.remove("paused");
  box.classList.toggle("muted", !sound);
  loadVoices();
  const t = helpers(gen);
  t.reset();
  clock = performance.now();
  try {
    for (; i < list.length; i++) {
      caption(list[i], i, list.length);
      speak(list[i]);
      console.info(`Tour ${i + 1}/${list.length} ${list[i].id}`);
      try {
        await list[i].run(t);
        await t.untilSpoken();
      } catch (e) {
        if (!(e instanceof Stopped) || e.message !== "skip") throw e;
        if (walking) leave();
      } finally {
        hush();
        t.restore();
      }
    }
  } catch (e) {
    if (!(e instanceof Stopped)) console.error("Tour:", e);
  }
  if (gen === run) run++;
  if (active !== gen) return;        // a newer tour owns the stage now
  active = 0;
  t.reset();
  box.hidden = true;
  document.body.classList.remove("touring");
  for (const [k, v] of Object.entries(kept ?? {})) {
    try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {}
  }
}

export function stopTour() { run++; }

export const tourChapters = () => CHAPTERS.map((c) => c.id);

const touring = () => document.body.classList.contains("touring");

addEventListener("keydown", (e) => {
  const typing = /INPUT|SELECT|TEXTAREA/.test(e.target.tagName);
  if (!touring()) {
    if (e.code === "KeyT" && e.shiftKey && !walking && !typing) startTour();
    return;
  }
  if (e.code === "Escape") { stopTour(); e.preventDefault(); }
  else if (e.code === "Space") { togglePause(); e.preventDefault(); }
  else if (e.code === "ArrowRight" && !walking) { skip = true; e.preventDefault(); }
  else if (e.code === "KeyM" && !walking) { toggleSound(); e.preventDefault(); }
}, { capture: true });

function togglePause() {
  paused = !paused;
  box.classList.toggle("paused", paused);
  if (paused) voice.pause();
  else if (voiceOn && sound) play();
}

// Phones have no keys: the caption takes them over (body.touch, see
// viewer.css). Tap pauses and resumes, a swipe to the left skips to the next
// chapter, the cross stops. The events end here - a swipe over the caption
// must not also turn the view while walking.
let down = null;
for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"]) {
  box.addEventListener(type, (e) => {
    e.stopPropagation();
    if (type === "pointerdown") down = { x: e.clientX, y: e.clientY, id: e.pointerId };
    if (type === "pointercancel") down = null;
    if (type !== "pointerup" || !down || down.id !== e.pointerId) return;
    const dx = e.clientX - down.x, dy = e.clientY - down.y;
    down = null;
    if (e.target.closest(".tour-stop")) stopTour();
    else if (e.target.closest(".tour-sound")) toggleSound();
    else if (dx < -50 && Math.abs(dx) > 1.5 * Math.abs(dy)) skip = true;
    else if (Math.hypot(dx, dy) < 12) togglePause();
  });
}

document.getElementById("tourStart")?.addEventListener("click", () => startTour());

function fromHash() {
  const m = /^#tour(?::([\w-]+))?$/.exec(location.hash);
  if (m) startTour(m[1] ?? "");
}
addEventListener("hashchange", fromHash);
fromHash();
