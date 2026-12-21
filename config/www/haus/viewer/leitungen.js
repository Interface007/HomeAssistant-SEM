/*
 * Leitungen durch den Putz: Strom rot, Trinkwasser blau, Heizung orange,
 * Abwasser gruen.
 *
 * Die Leitungen liegen unter Putz, also in der Wand und unsichtbar. Mit dem
 * Schalter unter "Ansicht" scheinen sie durch die Oberflaeche, vor der sie
 * liegen - als weicher Schein, wie ein Licht hinter einer duennen Schicht.
 *
 * NUR DURCH DIE NAECHSTE OBERFLAECHE. Vor jedem Bild wird das sichtbare
 * Modell ohne die Leitungen einmal als Tiefe gezeichnet. Eine Leitung
 * leuchtet nur, wo sie hoechstens TIEFE hinter der Flaeche liegt, die man an
 * diesem Bildpunkt sieht; zwischen VOLL und TIEFE blendet sie aus. Liegt sie
 * davor (offen verlegt), leuchtet sie ganz. Was die Flaeche ist, ist gleich:
 * Wand, Decke, Schrank, Bett. Ein Kabel 1.5 cm in der Wand des Schlafzimmers
 * scheint also im Schlafzimmer durch, nicht aber vom Nachbarraum aus (dort
 * liegt es rund 10 cm hinter der Wandflaeche) und nicht durch den Schrank,
 * der davor steht. Durchsichtiges (Glas) zaehlt nicht als Flaeche.
 *
 * Der Schein: die Leitungen in ein eigenes Bild (Kern), davon eine
 * verwischte Kopie in halber Aufloesung (zweimal Gauss, waagrecht und
 * senkrecht), beides zusammen ueber das fertige Bild gelegt. Das Ueberlegen
 * macht ein bildfuellendes Dreieck in der Szene mit hoher renderOrder, so
 * gilt es auch fuer die realistische und die Neon-Ansicht.
 *
 * Lage und Sichtbarkeit kommen vom Original: eine ausgeblendete Leitung oder
 * ein ausgeblendetes Geschoss leuchtet nicht. Der Schnitt gilt auch hier.
 *
 * Welche Art eine Leitung ist, steht in `Pset_Leitung.Art` (build_ifc.py,
 * aus `art: leitung_...` in haus.yaml). Elektro: Strom, Solar, Erdung.
 * Daten, Regenwasser, Drainage, Abgas und Luft leuchten nicht.
 */
import * as THREE from "three";
import { byGid, meta, model } from "haus/state.js";
import { camera, clipPlane, invalidate, renderer, scene } from "haus/scene.js";

const FARBE = {
  strom: 0xff2a2a, solar: 0xff2a2a, erde: 0xff2a2a,
  wasser: 0x2a8cff,
  heizung: 0xff8c1a,
  abwasser: 0x2ad65a,
};
// Unter-Putz-Kabel liegen 1.5 cm in der Wand (build_ifc.py, versatz); die
// duennste Innenwand ist 0.115 dick. Bis VOLL voller Schein, bei TIEFE
// keiner mehr - von der Gegenseite liegt das Kabel rund 0.10 tief.
const VOLL = 0.02, TIEFE = 0.07;   // m, entlang des Sichtstrahls
const KERN = 0.6, SCHEIN = 2.2;    // Gewicht von Kern und verwischtem Schein

const leitungen = new Set();       // Original-Meshes
const art = new Map();             // Mesh -> Farbe
let an = false;

// ------------------------------------------------------------ Bildpuffer
const opt = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
const tiefe = new THREE.WebGLRenderTarget(1, 1, {
  type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
});
const kern = new THREE.WebGLRenderTarget(1, 1, opt);
const blurA = new THREE.WebGLRenderTarget(1, 1, opt);
const blurB = new THREE.WebGLRenderTarget(1, 1, opt);
const uTiefe = { value: tiefe.texture };
const uRes = { value: new THREE.Vector2(1, 1) };
const uNah = { value: 0.05 }, uFern = { value: 2000 };

// Tiefe der naechsten Flaeche: r = gl_FragCoord.z, leer = 1.
const tiefStoff = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, clippingPlanes: [clipPlane] });
tiefStoff.onBeforeCompile = (sh) => {
  sh.fragmentShader = sh.fragmentShader.replace("#include <dithering_fragment>",
    "#include <dithering_fragment>\n  gl_FragColor = vec4(gl_FragCoord.z, 0.0, 0.0, 1.0);");
};

// Kern: Farbe mal Anteil nach der Tiefe hinter der Flaeche.
const kernStoffe = new Map();
function kernStoff(farbe) {
  if (!kernStoffe.has(farbe)) {
    const m = new THREE.MeshBasicMaterial({
      color: farbe, blending: THREE.AdditiveBlending, transparent: true,
      depthTest: false, depthWrite: false, clippingPlanes: [clipPlane],
    });
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, { uTiefe, uRes, uNah, uFern });
      sh.fragmentShader = "uniform sampler2D uTiefe;\nuniform vec2 uRes;\n"
        + "uniform float uNah, uFern;\n"
        + "float leitLin(float z) { return uNah * uFern / (uFern - z * (uFern - uNah)); }\n"
        + sh.fragmentShader.replace("#include <dithering_fragment>",
          "#include <dithering_fragment>\n"
          + "  float flaeche = texture2D(uTiefe, gl_FragCoord.xy / uRes).r;\n"
          + "  float hinter = flaeche >= 1.0 ? -1.0 : leitLin(gl_FragCoord.z) - leitLin(flaeche);\n"
          + `  float anteil = 1.0 - smoothstep(${VOLL.toFixed(3)}, ${TIEFE.toFixed(3)}, hinter);\n`
          + "  if (anteil <= 0.0) discard;\n"
          + "  gl_FragColor = vec4(gl_FragColor.rgb * anteil, 1.0);");
    };
    kernStoffe.set(farbe, m);
  }
  return kernStoffe.get(farbe);
}

// Bildfuellendes Dreieck fuer Verwischen und Ueberlegen.
const dreieck = new THREE.BufferGeometry();
dreieck.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
const VOLLBILD = "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }";

const uQuelle = { value: null }, uSchritt = { value: new THREE.Vector2() };
const verwischStoff = new THREE.ShaderMaterial({
  uniforms: { uQuelle, uSchritt, uRes2: { value: new THREE.Vector2(1, 1) } },
  vertexShader: VOLLBILD,
  fragmentShader: `
    uniform sampler2D uQuelle; uniform vec2 uSchritt, uRes2;
    void main() {
      vec2 uv = gl_FragCoord.xy / uRes2;
      vec3 s = texture2D(uQuelle, uv).rgb * 0.1964825501511404;
      s += (texture2D(uQuelle, uv + uSchritt * 1.411764705882353).rgb
          + texture2D(uQuelle, uv - uSchritt * 1.411764705882353).rgb) * 0.2969069646728344;
      s += (texture2D(uQuelle, uv + uSchritt * 3.2941176470588234).rgb
          + texture2D(uQuelle, uv - uSchritt * 3.2941176470588234).rgb) * 0.09447039785044732;
      s += (texture2D(uQuelle, uv + uSchritt * 5.176470588235294).rgb
          + texture2D(uQuelle, uv - uSchritt * 5.176470588235294).rgb) * 0.010381362401148057;
      gl_FragColor = vec4(s, 1.0);
    }`,
  depthTest: false, depthWrite: false,
});
const verwischSzene = new THREE.Mesh(dreieck, verwischStoff);
verwischSzene.frustumCulled = false;
const kamera0 = new THREE.Camera();

const ueberStoff = new THREE.ShaderMaterial({
  uniforms: { uKern: { value: kern.texture }, uSchein: { value: blurB.texture }, uZiel: { value: new THREE.Vector2(1, 1) } },
  vertexShader: VOLLBILD,
  fragmentShader: `
    uniform sampler2D uKern, uSchein; uniform vec2 uZiel;
    void main() {
      vec2 uv = gl_FragCoord.xy / uZiel;
      vec3 c = texture2D(uKern, uv).rgb * ${KERN.toFixed(2)} + texture2D(uSchein, uv).rgb * ${SCHEIN.toFixed(2)};
      gl_FragColor = vec4(c, 1.0);
    }`,
  blending: THREE.AdditiveBlending, transparent: true, depthTest: false, depthWrite: false,
});
const ueber = new THREE.Mesh(dreieck, ueberStoff);
ueber.frustumCulled = false;
ueber.renderOrder = 1000;
ueber.raycast = () => {};
ueber.visible = false;
// Realistische und Neon-Ansicht zeichnen in eigene, evtl. kleinere Puffer.
ueber.onBeforeRender = (r) => {
  const t = r.getRenderTarget();
  if (t) ueberStoff.uniforms.uZiel.value.set(t.width, t.height);
  else r.getDrawingBufferSize(ueberStoff.uniforms.uZiel.value);
};
scene.add(ueber);

function sichtbar(o) {
  for (let n = o; n; n = n.parent) if (!n.visible) return false;
  return true;
}

const groesse = new THREE.Vector2();
const versteckt = [], stoffVorher = [];
const klarFarbe = new THREE.Color();

function groessen() {
  renderer.getDrawingBufferSize(groesse);
  const w = groesse.x, h = groesse.y, w2 = Math.max(1, w >> 1), h2 = Math.max(1, h >> 1);
  if (tiefe.width !== w || tiefe.height !== h) { tiefe.setSize(w, h); kern.setSize(w, h); }
  if (blurA.width !== w2 || blurA.height !== h2) { blurA.setSize(w2, h2); blurB.setSize(w2, h2); }
  uRes.value.set(w, h);
  verwischStoff.uniforms.uRes2.value.set(w2, h2);
}

// Vor dem Bild aufrufen (viewer.js), nur wenn die Leitungen leuchten.
export function schichten() {
  ueber.visible = an && !!model?.parent;
  if (!ueber.visible) return;
  groessen();
  uNah.value = camera.near; uFern.value = camera.far;
  const ziel = renderer.getRenderTarget();
  const schatten = renderer.shadowMap.autoUpdate;
  renderer.getClearColor(klarFarbe);
  const klarAlpha = renderer.getClearAlpha();
  renderer.shadowMap.autoUpdate = false;
  versteckt.length = stoffVorher.length = 0;
  try {
    // 1. Tiefe: alles Sichtbare und Undurchsichtige ausser den Leitungen.
    model.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      if (leitungen.has(o) || o.material?.transparent) { versteckt.push(o); o.visible = false; }
      else { stoffVorher.push([o, o.material]); o.material = tiefStoff; }
    });
    renderer.setClearColor(0xff0000, 1);
    renderer.setRenderTarget(tiefe);
    renderer.clear();
    renderer.render(model, camera);
    for (const [o, m] of stoffVorher) o.material = m;
    for (const o of versteckt) o.visible = true;
    stoffVorher.length = versteckt.length = 0;

    // 2. Kern: nur die sichtbaren Leitungen, Farbe nach Tiefe hinter der Flaeche.
    model.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      if (leitungen.has(o) && sichtbar(o)) { stoffVorher.push([o, o.material]); o.material = kernStoff(art.get(o)); }
      else { versteckt.push(o); o.visible = false; }
    });
    renderer.setClearColor(0x000000, 1);
    renderer.setRenderTarget(kern);
    renderer.clear();
    renderer.render(model, camera);
  } finally {
    for (const [o, m] of stoffVorher) o.material = m;
    for (const o of versteckt) o.visible = true;
    renderer.shadowMap.autoUpdate = schatten;
  }
  // 3. Verwischen in halber Aufloesung: waagrecht nach A, senkrecht nach B,
  // zweimal (breiterer Schein).
  try {
    const w2 = blurA.width, h2 = blurA.height;
    let quelle = kern.texture;
    for (let i = 0; i < 2; i++) {
      uQuelle.value = quelle; uSchritt.value.set(1.5 / w2, 0);
      renderer.setRenderTarget(blurA); renderer.render(verwischSzene, kamera0);
      uQuelle.value = blurA.texture; uSchritt.value.set(0, 1.5 / h2);
      renderer.setRenderTarget(blurB); renderer.render(verwischSzene, kamera0);
      quelle = blurB.texture;
    }
  } finally {
    renderer.setRenderTarget(ziel);
    renderer.setClearColor(klarFarbe, klarAlpha);
  }
}

// Nach jedem Laden des Modells (loading.js `install`) neu aufbauen.
export function refreshLeitungen() {
  leitungen.clear();
  art.clear();
  for (const [gid, meshes] of byGid) {
    const farbe = FARBE[meta[gid]?.psets?.Pset_Leitung?.Art];
    if (farbe === undefined) continue;
    for (const o of meshes) { leitungen.add(o); art.set(o, farbe); }
  }
  invalidate();
}

const schalter = document.getElementById("leitungenGlow");
schalter.onchange = () => {
  an = schalter.checked;
  invalidate();
};
