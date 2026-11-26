/*
 * Floor finishes for the realistic view and for walking.
 *
 * The model carries the floor build-up as IfcCovering FLOORING (block
 * `bodenbelaege` in haus.yaml), and the look of its surface as Pset_Belag:
 * kind, wood, strip width, strip lengths, direction. Nothing here is a
 * free design choice - the parquet is drawn from those numbers, so whoever
 * corrects the strip width in the YAML corrects the picture as well.
 *
 * glTF from IfcOpenShell has no texture coordinates. They are laid out here in
 * world space, metre for metre, so the strips keep their real size and run in
 * the same direction in every room, across door openings as on site.
 */
import * as THREE from "three";
import { mitRaster } from "haus/raster.js";
import { clipPlane, renderer } from "haus/scene.js";

/** A floor finish (as opposed to insulation, the other IfcCovering). */
export function istBoden(m) {
  return m?.typ === "IfcCovering" && m?.art === "FLOORING";
}

// Wood tones from photo 20261112_065219 (flur DG): mostly dark walnut, some
// mid-brown strips, now and then a light one with sapwood. Picked by eye from
// the photo, then darkened a little - the filmic tone mapping lifts the mid
// tones of a lit floor.
const HOLZ = {
  nussbaum: {
    toene: [[0x40281a, 4], [0x482e1d, 6], [0x513421, 6], [0x5a3a25, 4],
            [0x65422a, 2], [0x744d31, 0.6]],
    maser: 0x24160d,
    fuge: "rgba(18, 10, 5, 0.55)",
  },
  // Photo 20261112_073414 (DG-03 seen from the flur): light reddish cherry,
  // some strips darker, a few almost honey-coloured.
  kirsche: {
    toene: [[0xa8653a, 3], [0xb57145, 5], [0xbf7a4b, 6], [0xc98653, 4],
            [0x9a5833, 2], [0xd39563, 1.2]],
    maser: 0x6e3a1e,
    fuge: "rgba(70, 35, 15, 0.45)",
  },
};

// Deterministic noise: the floor must look the same on every load.
function zufall(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gewichtet(rnd, liste) {
  const summe = liste.reduce((s, [, w]) => s + w, 0);
  let r = rnd() * summe;
  for (const [wert, w] of liste) { if ((r -= w) <= 0) return wert; }
  return liste[liste.length - 1][0];
}

// One tile of staggered strips, seamless in both directions. Rows run along
// the canvas x axis (the strip length), one row per strip width.
function parkettTextur(b) {
  const holz = HOLZ[b.holz] ?? HOLZ.nussbaum;
  const breite = b.stabbreite;
  const reihen = Math.max(8, Math.round(2.1 / breite));
  const kachel = reihen * breite;                 // m, square tile
  const PX = 2048;
  const pxm = PX / kachel;
  const c = document.createElement("canvas");
  c.width = c.height = PX;
  const g = c.getContext("2d");
  const rnd = zufall(Math.round(breite * 1e4) * 7919 + Math.round(b.lmax * 1e3));
  const col = new THREE.Color();

  for (let r = 0; r < reihen; r++) {
    const y0 = r * breite * pxm, h = breite * pxm;
    // Lengths of this row, summing up to exactly one tile; a remainder too
    // short for a strip goes to the previous one.
    const laengen = [];
    let rest = kachel;
    while (rest > 0) {
      let l = b.lmin + rnd() * (b.lmax - b.lmin);
      if (rest - l < b.lmin * 0.6) l = rest;
      laengen.push(l);
      rest -= l;
    }
    let x = rnd() * kachel;                       // random start: no seam line
    for (const l of laengen) {
      const x0 = x * pxm, w = l * pxm;
      col.setHex(gewichtet(rnd, holz.toene));
      col.offsetHSL(0, (rnd() - 0.5) * 0.03, (rnd() - 0.5) * 0.025);
      // A strip is not one flat colour: lighter and darker along its length.
      const hell = col.clone().offsetHSL(0, 0, 0.03 + rnd() * 0.03);
      const verlauf = rnd() < 0.5;
      for (const dx of [0, -PX]) {               // twice: wraps over the edge
        const sx = x0 + dx;
        if (sx > PX || sx + w < 0) continue;
        const lg = g.createLinearGradient(sx, 0, sx + w, 0);
        lg.addColorStop(0, `#${(verlauf ? hell : col).getHexString()}`);
        lg.addColorStop(1, `#${(verlauf ? col : hell).getHexString()}`);
        g.fillStyle = lg;
        g.fillRect(sx, y0, w, h);
        // Grain: fine streaks along the strip, some gently waving.
        g.save();
        g.beginPath(); g.rect(sx, y0, w, h); g.clip();
        const streifen = 10 + Math.floor(rnd() * 10);
        for (let k = 0; k < streifen; k++) {
          const yy = y0 + rnd() * h;
          const amp = rnd() < 0.3 ? rnd() * h * 0.35 : rnd() * 2;
          const per = (0.15 + rnd() * 0.5) * pxm;
          const ph = rnd() * Math.PI * 2;
          g.strokeStyle = rnd() < 0.75
            ? `rgba(36, 22, 13, ${0.12 + rnd() * 0.25})`
            : `rgba(150, 105, 65, ${0.08 + rnd() * 0.15})`;
          g.lineWidth = 0.6 + rnd() * 1.8;
          g.beginPath();
          for (let t = 0; t <= w; t += 6) {
            const yy2 = yy + amp * Math.sin(ph + (t / per) * Math.PI * 2);
            t === 0 ? g.moveTo(sx + t, yy2) : g.lineTo(sx + t, yy2);
          }
          g.stroke();
        }
        g.restore();
        // Joints: end joint and long edge of each strip.
        g.fillStyle = holz.fuge;
        g.fillRect(sx, y0, 1.5, h);
        g.fillRect(sx, y0, w, 1.2);
      }
      x = (x + l) % kachel;
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return { tex, kachel };
}

// Glazed floor tiles in a chequerboard: one tile is two by two tiles, the
// diagonal laying comes from rotating the texture coordinates (`winkel`).
// Each tile gets a clouded surface like the ones in photo 20261112_073348.
function fliesenTextur(b) {
  const a = b.format;
  const PX = 1024;
  const pxm = PX / (2 * a);
  const c = document.createElement("canvas");
  c.width = c.height = PX;
  const g = c.getContext("2d");
  const rnd = zufall(Math.round(a * 1e4) * 104729 + b.farben.length);
  const farben = b.farben.length ? b.farben : ["#2b3a86", "#3f8f80"];
  const col = new THREE.Color();
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 2; j++) {
      const x0 = i * a * pxm, y0 = j * a * pxm, s = a * pxm;
      col.set(farben[(i + j) % farben.length]);
      g.fillStyle = `#${col.getHexString()}`;
      g.fillRect(x0, y0, s, s);
      g.save();
      g.beginPath(); g.rect(x0, y0, s, s); g.clip();
      // Clouds: soft blots, darker and lighter than the base colour.
      for (let k = 0; k < 110; k++) {
        const dunkel = rnd() < 0.55;
        const t = col.clone().offsetHSL(0, 0, dunkel ? -0.03 - rnd() * 0.04
                                                     : 0.03 + rnd() * 0.04);
        const r = (0.015 + rnd() * 0.045) * pxm;
        const x = x0 + rnd() * s, y = y0 + rnd() * s;
        const rg = g.createRadialGradient(x, y, 0, x, y, r);
        rg.addColorStop(0, `rgba(${Math.round(t.r * 255)}, ${Math.round(t.g * 255)}, ${Math.round(t.b * 255)}, ${0.2 + rnd() * 0.25})`);
        rg.addColorStop(1, `rgba(${Math.round(t.r * 255)}, ${Math.round(t.g * 255)}, ${Math.round(t.b * 255)}, 0)`);
        g.fillStyle = rg;
        g.beginPath();
        g.ellipse(x, y, r * (1 + rnd()), r, rnd() * Math.PI, 0, Math.PI * 2);
        g.fill();
      }
      g.restore();
    }
  }
  // Grout: light grey, on every tile edge; half width at the canvas border,
  // the other half comes from the neighbouring repeat.
  const f = Math.max(2, b.fuge * pxm);
  g.fillStyle = "#b9b8b0";
  for (const p of [0, a * pxm, PX]) {
    g.fillRect(p - f / 2, 0, f, PX);
    g.fillRect(0, p - f / 2, PX, f);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return { tex, kachel: 2 * a };
}

// Fitted velour carpet: one base colour (`farben[0]`), fine pile noise and a
// few soft shading clouds - the "shading" of a pile carpet that was walked
// on in different directions. Tile 1 m, the clouds are larger than the pile.
function teppichTextur(b) {
  const kachel = 1.0;
  const PX = 1024;
  const pxm = PX / kachel;
  const c = document.createElement("canvas");
  c.width = c.height = PX;
  const g = c.getContext("2d");
  const basis = new THREE.Color(b.farben[0] ?? "#2e5f5b");
  const rnd = zufall(basis.getHex());
  g.fillStyle = `#${basis.getHexString()}`;
  g.fillRect(0, 0, PX, PX);
  const fleck = (x, y, r, t, a) => {
    for (const dx of [-PX, 0, PX]) for (const dy of [-PX, 0, PX]) {
      const rg = g.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, r);
      const rgb = `${Math.round(t.r * 255)}, ${Math.round(t.g * 255)}, ${Math.round(t.b * 255)}`;
      rg.addColorStop(0, `rgba(${rgb}, ${a})`);
      rg.addColorStop(1, `rgba(${rgb}, 0)`);
      g.fillStyle = rg;
      g.fillRect(x + dx - r, y + dy - r, 2 * r, 2 * r);
    }
  };
  // Shading clouds, 10-30 cm.
  for (let k = 0; k < 40; k++) {
    const t = basis.clone().offsetHSL(0, 0, (rnd() - 0.5) * 0.08);
    fleck(rnd() * PX, rnd() * PX, (0.10 + rnd() * 0.20) * pxm, t, 0.35);
  }
  // Pile: single pixels a little lighter or darker.
  const img = g.getImageData(0, 0, PX, PX);
  for (let i = 0; i < img.data.length; i += 4) {
    const s = (rnd() - 0.5) * 22;
    img.data[i] = Math.max(0, Math.min(255, img.data[i] + s));
    img.data[i + 1] = Math.max(0, Math.min(255, img.data[i + 1] + s));
    img.data[i + 2] = Math.max(0, Math.min(255, img.data[i + 2] + s));
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return { tex, kachel };
}

// Click vinyl in slate look ("Schiefer hell"): mottled grey with soft
// streaks along one direction and fine speckle, as in the product sample.
// `format` (plank/tile edge in m, optional) draws faint joints; without it
// the surface stays joint-free - the format is not known for every floor.
function vinylTextur(b) {
  const kachel = b.format > 0 ? b.format * Math.max(1, Math.round(1.2 / b.format)) : 1.2;
  const PX = 1024;
  const pxm = PX / kachel;
  const c = document.createElement("canvas");
  c.width = c.height = PX;
  const g = c.getContext("2d");
  const basis = new THREE.Color(b.farben[0] ?? "#74736b");
  const rnd = zufall(basis.getHex() ^ 0x5a5a);
  g.fillStyle = `#${basis.getHexString()}`;
  g.fillRect(0, 0, PX, PX);
  const rgba = (col, a) =>
    `rgba(${Math.round(col.r * 255)}, ${Math.round(col.g * 255)}, ${Math.round(col.b * 255)}, ${a})`;
  // Streaks: long soft ellipses, lighter and darker, mostly along y.
  for (let k = 0; k < 160; k++) {
    const t = basis.clone().offsetHSL(0, -0.005, (rnd() - 0.45) * 0.07);
    const x = rnd() * PX, y = rnd() * PX;
    const rx = (0.01 + rnd() * 0.04) * pxm, ry = (0.06 + rnd() * 0.25) * pxm;
    for (const dx of [-PX, 0, PX]) for (const dy of [-PX, 0, PX]) {
      const rg = g.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, ry);
      rg.addColorStop(0, rgba(t, 0.12 + rnd() * 0.12));
      rg.addColorStop(1, rgba(t, 0));
      g.fillStyle = rg;
      g.beginPath();
      g.ellipse(x + dx, y + dy, rx, ry, (rnd() - 0.5) * 0.2, 0, Math.PI * 2);
      g.fill();
    }
  }
  // Speckle.
  const img = g.getImageData(0, 0, PX, PX);
  for (let i = 0; i < img.data.length; i += 4) {
    const s = (rnd() - 0.5) * 14;
    for (let j = 0; j < 3; j++) img.data[i + j] = Math.max(0, Math.min(255, img.data[i + j] + s));
  }
  g.putImageData(img, 0, 0);
  if (b.format > 0) {
    g.fillStyle = "rgba(40, 40, 36, 0.45)";
    for (let p = 0; p < PX; p += b.format * pxm) {
      g.fillRect(p, 0, 1.5, PX); g.fillRect(0, p, PX, 1.5);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return { tex, kachel };
}

// Concrete pavers in several formats, random bond on a common grid
// (`raster`, e.g. 10 cm): each format in both orientations, picked by
// `anteile`. The tile is a torus of grid cells, filled row by row with the
// first format that still fits, so it repeats without a seam. Whatever no
// format fits any more becomes a single grid stone - rare, and on a terrace
// of random bond it does not stand out. Joints wide `fuge`, mossy green-grey
// as in photo 20261122_140304.
function pflasterTextur(b) {
  const r = b.raster;
  const N = Math.max(4, Math.round(2.0 / r));          // tile about 2 m
  const PX = 2048;
  const pxc = PX / N;                                   // px per grid cell
  const formate = [];
  b.formate.forEach(([a, l], k) => {
    const w = Math.max(1, Math.round(a / r)), h = Math.max(1, Math.round(l / r));
    const anteil = b.anteile[k] ?? 1;
    if (w === h) formate.push([[w, h], anteil]);
    else formate.push([[w, h], anteil / 2], [[h, w], anteil / 2]);
  });
  const rnd = zufall(N * 7919 + formate.length * 31 + Math.round(b.fuge * 1e4));
  const belegt = new Uint8Array(N * N);
  const frei = (i, j, w, h) => {
    for (let dy = 0; dy < h; dy++)
      for (let dx = 0; dx < w; dx++)
        if (belegt[((j + dy) % N) * N + (i + dx) % N]) return false;
    return true;
  };
  const steine = [];
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      if (belegt[j * N + i]) continue;
      let offen = formate.slice(), wahl = [1, 1];
      while (offen.length) {
        const f = gewichtet(rnd, offen);
        if (frei(i, j, f[0], f[1])) { wahl = f; break; }
        offen = offen.filter(([g]) => g !== f);
      }
      const [w, h] = wahl;
      for (let dy = 0; dy < h; dy++)
        for (let dx = 0; dx < w; dx++)
          belegt[((j + dy) % N) * N + (i + dx) % N] = 1;
      steine.push([i, j, w, h]);
    }
  }
  const c = document.createElement("canvas");
  c.width = c.height = PX;
  const g = c.getContext("2d");
  g.fillStyle = "#4e5638";                              // joint, mossy
  g.fillRect(0, 0, PX, PX);
  const farben = (b.farben.length ? b.farben : ["#b8a796", "#a99786", "#9d8d7e"])
    .map((f) => [f, 1]);
  const f = Math.max(2, (b.fuge / r) * pxc);
  const col = new THREE.Color();
  for (const [i, j, w, h] of steine) {
    col.set(gewichtet(rnd, farben)).offsetHSL(0, (rnd() - 0.5) * 0.03, (rnd() - 0.5) * 0.06);
    const basis = `#${col.getHexString()}`;
    const hell = `#${col.clone().offsetHSL(0, 0, 0.05).getHexString()}`;
    const dunkel = `#${col.clone().offsetHSL(0, 0, -0.07).getHexString()}`;
    const flecken = Array.from({ length: Math.round(w * h * 6) },
      () => [rnd(), rnd(), rnd() < 0.6, 1 + rnd() * 3]);
    // Stones over the tile edge are drawn again on the far side.
    for (const ox of [0, -N]) {
      for (const oy of [0, -N]) {
        if ((ox && i + w <= N) || (oy && j + h <= N)) continue;
        const x0 = (i + ox) * pxc + f / 2, y0 = (j + oy) * pxc + f / 2;
        const sw = w * pxc - f, sh = h * pxc - f;
        g.fillStyle = basis;
        g.fillRect(x0, y0, sw, sh);
        // Bevel: light top/left edge, dark bottom/right edge.
        const k = Math.max(1.5, f * 0.6);
        g.fillStyle = hell;
        g.fillRect(x0, y0, sw, k); g.fillRect(x0, y0, k, sh);
        g.fillStyle = dunkel;
        g.fillRect(x0, y0 + sh - k, sw, k); g.fillRect(x0 + sw - k, y0, k, sh);
        // Weathering: dark and light specks of the aggregate.
        for (const [u, v, d, s] of flecken) {
          g.fillStyle = d ? "rgba(40, 35, 30, 0.35)" : "rgba(235, 230, 220, 0.45)";
          g.fillRect(x0 + k + u * (sw - 2 * k - s), y0 + k + v * (sh - 2 * k - s), s, s);
        }
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return { tex, kachel: N * r };
}

/** Paved outdoor slab (terrace): an IfcSlab carrying Pset_Belag. */
export function istPflaster(m) {
  return m?.typ === "IfcSlab" && m?.psets?.Pset_Belag?.Art === "pflaster";
}

function belagVon(m) {
  const p = m?.psets?.Pset_Belag ?? {};
  return {
    raster: Number(p.Raster) || 0.10,
    formate: p.Formate
      ? String(p.Formate).split(",").map((s) => s.split("x").map(Number))
      : [[0.20, 0.10]],
    anteile: p.Anteile ? String(p.Anteile).split(",").map(Number) : [],
    art: p.Art ?? "parkett",
    holz: p.Holz ?? "nussbaum",
    stabbreite: Number(p.Stabbreite) || 0.07,
    lmin: Number(p.StablaengeMin) || 0.30,
    lmax: Number(p.StablaengeMax) || 0.60,
    richtung: p.Richtung ?? "x",
    format: Number(p.Format) || (p.Art === "vinyl" ? 0 : 0.30),
    winkel: Number(p.Winkel) || 0,
    fuge: Number(p.Fuge) || 0.004,
    farben: p.Farben ? String(p.Farben).split(",") : [],
    ox: Number(p.UrsprungX) || 0,
    oy: Number(p.UrsprungY) || 0,
  };
}

// Texture coordinates in metres of world space, divided by the tile size.
// Top faces: plan coordinates; strips along model X (glTF x) or model Y
// (glTF -z). Edges: along the edge and upwards, so they show wood too.
function weltUV(mesh, kachel, richtung, winkel = 0, ox = 0, oz = 0) {
  const w = THREE.MathUtils.degToRad(winkel);
  const cw = Math.cos(w), sw = Math.sin(w);
  const g = mesh.geometry = mesh.geometry.clone();
  const pos = g.attributes.position, nrm = g.attributes.normal;
  const uv = new Float32Array(pos.count * 2);
  const p = new THREE.Vector3(), n = new THREE.Vector3();
  const nm = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    p.x -= ox; p.z -= oz;
    if (nrm) n.fromBufferAttribute(nrm, i).applyMatrix3(nm).normalize();
    else n.set(0, 1, 0);
    let u, v;
    if (Math.abs(n.y) > 0.5) {
      [u, v] = richtung === "y" ? [-p.z, p.x] : [p.x, p.z];
      [u, v] = [u * cw - v * sw, u * sw + v * cw];
    } else {
      u = Math.abs(n.x) > Math.abs(n.z) ? p.z : p.x;
      v = p.y;
    }
    uv[i * 2] = u / kachel;
    uv[i * 2 + 1] = v / kachel;
  }
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
}

const materialien = new Map();

/** Realistic material for a floor finish; also lays out its UVs. */
export function bodenMaterial(mesh, m) {
  const b = belagVon(m);
  const fliesen = b.art === "fliesen";
  const teppich = b.art === "teppich";
  const vinyl = b.art === "vinyl";
  const pflaster = b.art === "pflaster";
  const key = pflaster
    ? `pflaster|${b.raster}|${b.formate.join(";")}|${b.anteile.join(",")}|${b.fuge}|${b.farben.join(",")}`
    : fliesen
    ? `fliesen|${b.format}|${b.fuge}|${b.farben.join(",")}`
    : teppich ? `teppich|${b.farben.join(",")}`
    : vinyl ? `vinyl|${b.format}|${b.farben.join(",")}`
    : `${b.art}|${b.holz}|${b.stabbreite}|${b.lmin}|${b.lmax}`;
  if (!materialien.has(key)) {
    const { tex, kachel } = pflaster ? pflasterTextur(b) : fliesen ? fliesenTextur(b)
      : teppich ? teppichTextur(b) : vinyl ? vinylTextur(b) : parkettTextur(b);
    const mat = mitRaster(new THREE.MeshStandardMaterial({
      map: tex, roughness: pflaster ? 0.9 : fliesen ? 0.22 : teppich ? 0.95 : vinyl ? 0.55 : 0.42, metalness: 0,
      clippingPlanes: [clipPlane], side: THREE.DoubleSide,
    }));
    mat.userData.own = false;
    mat.userData.kachel = kachel;
    materialien.set(key, mat);
  }
  const mat = materialien.get(key);
  // glTF z = -model Y: der Ursprung verschiebt das Raster auf eine Fuge.
  weltUV(mesh, mat.userData.kachel, b.richtung, b.winkel, b.ox, -b.oy);
  return mat;
}

// ------------------------------------------------------------ Insulation
// EPS ceiling boards under the basement ceiling (Pset_Daemmplatte): white
// bead texture, every board edge chamfered (raster - cover face) / 2 wide,
// so the joints read as shallow V grooves. One texture tile = one board.

/** Ceiling insulation with a board format. */
export function istDaemmplatte(m) {
  return m?.typ === "IfcCovering" && !!m?.psets?.Pset_Daemmplatte;
}

function daemmTextur(raster, deck) {
  const PX = 512;
  const pxm = PX / raster;
  const c = document.createElement("canvas");
  c.width = c.height = PX;
  const g = c.getContext("2d");
  const rnd = zufall(Math.round(raster * 1e4) + Math.round(deck * 1e5));
  g.fillStyle = "#f1f1ee";
  g.fillRect(0, 0, PX, PX);
  // Beads: small light and grey dots, the pressed EPS surface.
  for (let k = 0; k < 9000; k++) {
    const v = 225 + Math.floor(rnd() * 30) - (rnd() < 0.15 ? 25 : 0);
    g.fillStyle = `rgba(${v}, ${v}, ${v - 3}, 0.55)`;
    const r = 0.8 + rnd() * 1.6;
    g.beginPath(); g.arc(rnd() * PX, rnd() * PX, r, 0, Math.PI * 2); g.fill();
  }
  // Chamfers: a shaded strip along each edge, darker toward the joint.
  const f = Math.max(4, ((raster - deck) / 2) * pxm);
  const kante = (x0, y0, x1, y1, w, h) => {
    const lg = g.createLinearGradient(x0, y0, x1, y1);
    lg.addColorStop(0, "rgba(105, 105, 100, 0.8)");
    lg.addColorStop(1, "rgba(180, 180, 175, 0.05)");
    g.fillStyle = lg;
    g.fillRect(Math.min(x0, x1), Math.min(y0, y1), w, h);
  };
  kante(0, 0, f, 0, f, PX);
  kante(PX, 0, PX - f, 0, f, PX);
  kante(0, 0, 0, f, PX, f);
  kante(0, PX, 0, PX - f, PX, f);
  g.fillStyle = "rgba(80, 80, 75, 0.8)";
  g.fillRect(0, 0, 2, PX); g.fillRect(0, 0, PX, 2);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return tex;
}

/** Realistic material for EPS boards; UVs start at the board origin. */
export function daemmMaterial(mesh, m) {
  const p = m.psets.Pset_Daemmplatte;
  const raster = Number(p.Raster) || 0.5;
  const deck = Number(p.Deckflaeche) || raster;
  const key = `daemm|${raster}|${deck}`;
  if (!materialien.has(key)) {
    const mat = mitRaster(new THREE.MeshStandardMaterial({
      map: daemmTextur(raster, deck), roughness: 0.9, metalness: 0,
      clippingPlanes: [clipPlane], side: THREE.DoubleSide,
    }));
    mat.userData.own = false;
    materialien.set(key, mat);
  }
  // glTF x = model X, glTF z = -model Y.
  weltUV(mesh, raster, "x", 0, Number(p.UrsprungX) || 0, -(Number(p.UrsprungY) || 0));
  return materialien.get(key);
}

// ------------------------------------------------------------ Wall tiles
// Glazed wall tiles (Pset_Wandfliese): one texture tile = one wall tile,
// grout on its edges. Upright faces get u along the face (tangent from the
// face normal, so a diagonal wall is not stretched) and v up from the
// finished floor (`UrsprungZ`): the first row starts at the floor.

/** Wall tiling with a tile format. */
export function istWandfliese(m) {
  return m?.typ === "IfcCovering" && !!m?.psets?.Pset_Wandfliese;
}

function wandfliesenTextur(farbe, fbreite, fhoehe, fuge) {
  const PXB = 256, PXH = Math.round(256 * fhoehe / fbreite);
  const c = document.createElement("canvas");
  c.width = PXB; c.height = PXH;
  const g = c.getContext("2d");
  const rnd = zufall(Math.round(fbreite * 1e4) * 31 + Math.round(fhoehe * 1e4));
  g.fillStyle = farbe;
  g.fillRect(0, 0, PXB, PXH);
  // a faint glaze: very soft lighter streaks
  for (let k = 0; k < 30; k++) {
    g.fillStyle = `rgba(255, 255, 255, ${0.05 + rnd() * 0.08})`;
    g.fillRect(rnd() * PXB, rnd() * PXH, 10 + rnd() * 60, 2 + rnd() * 6);
  }
  const f = Math.max(2, fuge * PXB / fbreite);
  g.fillStyle = "#c9c8c2";
  g.fillRect(0, 0, f / 2, PXH); g.fillRect(PXB - f / 2, 0, f / 2, PXH);
  g.fillRect(0, 0, PXB, f / 2); g.fillRect(0, PXH - f / 2, PXB, f / 2);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return tex;
}

export function wandfliesenMaterial(mesh, m) {
  const p = m.psets.Pset_Wandfliese;
  const fb = Number(p.Breite) || 0.2, fh = Number(p.FliesenHoehe) || 0.25;
  const fuge = Number(p.Fuge) || 0.003, farbe = p.Farbe || "#f3f3f0";
  const z0 = Number(p.UrsprungZ) || 0;
  const key = `wandfliese|${fb}|${fh}|${fuge}|${farbe}`;
  if (!materialien.has(key)) {
    const mat = mitRaster(new THREE.MeshStandardMaterial({
      map: wandfliesenTextur(farbe, fb, fh, fuge), roughness: 0.25, metalness: 0,
      clippingPlanes: [clipPlane], side: THREE.DoubleSide,
    }));
    mat.userData.own = false;
    materialien.set(key, mat);
  }
  const g = mesh.geometry = mesh.geometry.clone();
  const pos = g.attributes.position, nrm = g.attributes.normal;
  const uv = new Float32Array(pos.count * 2);
  const q = new THREE.Vector3(), n = new THREE.Vector3();
  const nm = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  for (let i = 0; i < pos.count; i++) {
    q.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    if (nrm) n.fromBufferAttribute(nrm, i).applyMatrix3(nm).normalize(); else n.set(1, 0, 0);
    const h = Math.hypot(n.x, n.z);
    // tangent along the face: (-n.z, n.x) in the horizontal plane
    const along = h > 0.3 ? (q.x * -n.z + q.z * n.x) / h : q.x;
    uv[i * 2] = along / fb;
    uv[i * 2 + 1] = (q.y - z0) / fh;
  }
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return materialien.get(key);
}
