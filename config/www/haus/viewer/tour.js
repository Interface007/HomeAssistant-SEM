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
 * During: Space pauses, Esc stops, → skips to the next chapter.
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
      + "Bauteil. Ganze Geschosse oder einzelne Gruppen lassen sich ausblenden – "
      + "„Ins EG blicken“ nimmt alles darüber weg.",
    async run(t) {
      t.klassisch();
      t.sidebar(true);
      t.fold("Bauteile", true);
      await t.wait(2);
      t.click("showEG");
      await t.fly({ az: 20, el: 55, dist: 1.2 }, 3);
      await t.orbit(50, 6);
      t.click("showAll");
      await t.wait(1.5);
    },
  },
  {
    id: "beschriftung",
    title: "Wände und Räume beschriften",
    text: "Jede Wand trägt ihre id aus der Quelle (z. B. EG-IW-2), jeder Raum "
      + "Name und Fläche. Mit denselben ids arbeiten Aufmaß, Fotos und Home Assistant.",
    async run(t) {
      t.klassisch();
      t.sidebar(true);
      t.fold("Begehen", true);
      t.click("showEG");
      t.check("labels", true);
      t.check("roomNames", true);
      await t.fly({ az: 0, el: 62, dist: 0.85 }, 3);
      await t.orbit(40, 7);
      t.check("labels", false);
      t.check("roomNames", false);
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
      + "Modellkoordinaten ablesen. Zwei Punkte ergeben einen Abstand – "
      + "so werden Plan und Aufmaß vor Ort gegeneinander geprüft.",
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
      await t.wait(6);
      t.click("clearMeasure");
      t.check("measureMode", false);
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
      await t.until(() => !/rechnet/.test($("wlanStatus")?.textContent ?? ""), 60);
      await t.orbit(120, 13);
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
      await t.orbit(80, 10);
      t.check("funkOn", false);
      t.click("showAll");
      t.fold("Funkverbindungen", false);
    },
  },
  {
    id: "waermepumpe",
    title: "Wärmepumpe",
    text: "Aus dem Block „bauphysik“ rechnet das Modell raumweise die Heizlast, "
      + "den nötigen Vorlauf und den Jahresbedarf – als Datenblatt für den "
      + "Anbieter der Wärmepumpe.",
    when: () => !$("wpSection")?.hidden,
    async run(t) {
      t.sidebar(true);
      t.fold("Wärmepumpe", true);
      await t.wait(8);
      t.fold("Wärmepumpe", false);
    },
  },
  {
    id: "neon",
    title: "Neon-Ansicht",
    text: "Die zweite Darstellung: dunkel, leuchtende Kanten, Karten mit "
      + "Raumdaten und Messwerten aus Home Assistant schweben an ihrem Ort.",
    async run(t) {
      t.sidebar(false);
      t.neon(true);
      await t.wait(1);
      await t.pill("hudStoreys", "Alle Etagen", 4);
      await t.orbit(50, 6);
      await t.pill("hudStoreys", "Dachgeschoss", 5);
      await t.pill("hudStoreys", "Erdgeschoss", 4);
      // The light layer glares close up; it is shown on the whole storey.
      await t.pill("hudLayers", "Licht", 4);
      await t.pill("hudLayers", "Licht", 0.5);
      await t.pill("hudRooms", "Wohn-/Esszimmer", 5);
      await t.pill("hudRooms", "Kueche", 5);
      await t.pill("hudStoreys", "Kellergeschoss", 5);
    },
  },
  {
    id: "begehen",
    title: "Begehen",
    text: "Mit WASD und Maus durchs Haus laufen, in Augenhöhe, mit Licht, "
      + "Schatten und Oberflächen. Wände halten auf, Treppen tragen.",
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
  + '<div class="tour-text"></div><div class="tour-bar"><i></i></div>';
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
  function resolve(v, base = center().add(new THREE.Vector3(0, -0.18 * bbox.getSize(new THREE.Vector3()).y, 0))) {
    return {
      az: v.az, el: v.el,
      r: v.metres ? v.dist : v.dist * diag(),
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

  return {
    wait,
    async until(cond, maxS) {
      let t = 0;
      while (!cond() && t < maxS) t += await frame(gen);
    },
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
    click(id) {
      const el = $(id);
      if (el) el.click(); else missing(`#${id}`);
    },
    check(id, on) {
      const el = $(id);
      if (!el) return missing(`#${id}`);
      if (el.checked !== on) el.click();
    },
    fold(title, open) {
      const d = [...document.querySelectorAll("details.fold")]
        .find((x) => x.querySelector("summary")?.textContent.trim() === title);
      if (!d) return missing(`Abschnitt „${title}“`);
      d.open = open;
      if (open) d.scrollIntoView({ block: "start", behavior: "smooth" });
    },
    sidebar(open) {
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
    reset() {
      if (walking) leave();
      keys.clear();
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
const KEPT = ["housemodel.neon", "housemodel.sidebar", "housemodel.neon.etagen"];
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
  const t = helpers(gen);
  t.reset();
  clock = performance.now();
  try {
    for (; i < list.length; i++) {
      caption(list[i], i, list.length);
      console.info(`Tour ${i + 1}/${list.length} ${list[i].id}`);
      try {
        await list[i].run(t);
      } catch (e) {
        if (!(e instanceof Stopped) || e.message !== "skip") throw e;
        if (walking) leave();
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
  else if (e.code === "Space") { paused = !paused; box.classList.toggle("paused", paused); e.preventDefault(); }
  else if (e.code === "ArrowRight" && !walking) { skip = true; e.preventDefault(); }
}, { capture: true });

function fromHash() {
  const m = /^#tour(?::([\w-]+))?$/.exec(location.hash);
  if (m) startTour(m[1] ?? "");
}
addEventListener("hashchange", fromHash);
fromHash();
