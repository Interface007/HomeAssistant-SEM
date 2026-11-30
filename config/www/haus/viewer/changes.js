/*
 * Which change of a reading is worth turning the model for, and in what order.
 *
 * Pure logic without DOM or three.js, so tests/test_viewer_changes.mjs can
 * run it under Node. focus.js feeds it and moves the camera.
 *
 * Three kinds, by priority:
 *   alarm    a leak sensor reads wet - also on the very first value, a leak
 *            that was already there when the page opened still counts
 *   state    a window opens, tilts or closes; a leak sensor is dry again
 *   reading  temperature, humidity, CO2, soil moisture moved by at least
 *            THRESHOLD since the last time it triggered
 *
 * The threshold is measured against the value of the last trigger, not the
 * previous value: a slow drift of 0.5 °C steps adds up and triggers once at
 * 2 °C instead of never. Battery, presence and sound level never trigger -
 * they change all the time and would only keep the camera hopping.
 */

export const PRIORITY = { alarm: 3, state: 2, reading: 1 };

// Role names are the contract with Pset_HomeAssistant (see readings.js).
export const THRESHOLD = { Temperatur: 2, Feuchte: 2, CO2: 200, Bodenfeuchte: 2 };

export class Watch {
  constructor() { this.last = new Map(); }

  // key: what is watched (an entity, or a window as a whole). role: "Wasser"
  // (value: wet as boolean), "Fenster" (closed|open|tilted) or a reading role
  // (value: number). null means unknown/unavailable and changes nothing.
  see(key, role, value) {
    if (value == null || (typeof value === "number" && !Number.isFinite(value))) return null;
    const had = this.last.has(key);
    const before = had ? this.last.get(key) : null;
    if (role === "Wasser") {
      this.last.set(key, value);
      if (value && before !== true) return { kind: "alarm", before, after: value };
      if (before === true && !value) return { kind: "state", before, after: value };
      return null;
    }
    if (role === "Fenster") {
      this.last.set(key, value);
      return had && before !== value ? { kind: "state", before, after: value } : null;
    }
    const step = THRESHOLD[role];
    if (step == null) return null;
    if (!had) { this.last.set(key, value); return null; }
    // A small epsilon: 21.3 - 21.1 is 0.19999... in floating point.
    if (Math.abs(value - before) + 1e-9 < step) return null;
    this.last.set(key, value);
    return { kind: "reading", before, after: value };
  }
}

// Waiting room for the camera. Times in seconds.
//   dwell   a view stays at least this long before the next one replaces it
//   idle    after the user touched the camera, only an alarm takes it over
//   maxAge  a reading nobody got to see in time is dropped, it is stale news
export class Queue {
  constructor({ dwell = 20, idle = 10, maxAge = 120 } = {}) {
    Object.assign(this, { dwell, idle, maxAge });
    this.items = new Map();
    this.lastAt = -Infinity;
    this.lastKind = null;
  }

  // Several changes of one component (temperature and humidity of the same
  // sensor, contact and tilt of the same window) merge into one entry; the
  // higher kind wins, the newest change is what the entry says.
  push(ev, now) {
    const old = this.items.get(ev.key);
    const kind = old && PRIORITY[old.kind] > PRIORITY[ev.kind] ? old.kind : ev.kind;
    this.items.set(ev.key, { ...ev, kind, at: old?.at ?? now });
  }

  clear() { this.items.clear(); }

  get size() { return this.items.size; }

  take(now, { userAt = -Infinity, busy = false } = {}) {
    for (const [k, ev] of this.items) {
      if (ev.kind === "reading" && now - ev.at > this.maxAge) this.items.delete(k);
    }
    if (busy || !this.items.size) return null;
    const top = [...this.items.values()].sort(
      (a, b) => PRIORITY[b.kind] - PRIORITY[a.kind] || a.at - b.at)[0];
    const since = now - this.lastAt;
    const ok = top.kind === "alarm"
      // An alarm goes first - unless another alarm is just being shown:
      // two leaks at once are shown one after the other, not flickering.
      ? this.lastKind !== "alarm" || since >= this.dwell
      : since >= this.dwell && now - userAt >= this.idle;
    if (!ok) return null;
    this.items.delete(top.key);
    this.lastAt = now;
    this.lastKind = top.kind;
    return top;
  }
}
