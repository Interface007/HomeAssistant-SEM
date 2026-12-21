/*
 * Horizontal section plane: the slider cuts the model open at a chosen height.
 */
import * as THREE from "three";
import { bbox } from "haus/state.js";
import { clipPlane } from "haus/scene.js";

export const clipInput = document.getElementById("clip");
const clipLabel = document.getElementById("clipLabel");

export function setupClip(fraction = 1) {
  clipInput.min = bbox.min.y.toFixed(3);
  clipInput.max = bbox.max.y.toFixed(3);
  const f = Number.isFinite(fraction) ? THREE.MathUtils.clamp(fraction, 0, 1) : 1;
  clipInput.value = bbox.min.y + (bbox.max.y - bbox.min.y) * f;
  applyClip();
}

export function applyClip() {
  const y = parseFloat(clipInput.value);
  // Normal (0,-1,0): what stays visible is the range with p.y <= constant
  clipPlane.constant = y;
  // glTF is Y-up and not shifted: scene Y = IFC Z, 0 = FFB EG (the "+-0.00"
  // of the plans). Before, the label counted from the lowest point of the
  // model (pump sump, -3.29) - 3.29 m off (QC V9).
  clipLabel.textContent = `OK ${y >= 0 ? "+" : ""}${y.toFixed(2)} m`;
}

clipInput.addEventListener("input", applyClip);
