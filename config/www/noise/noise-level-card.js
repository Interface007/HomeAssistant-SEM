/*
 * noise-level-card.js -- Lovelace card for the noise level over a day, a week
 * or a month.
 *
 *   Day:   course of the level in 5-minute steps, average and peaks
 *   Week:  heatmap, one row per day, one column per hour
 *   Month: the same heatmap with all days of the month
 *
 * Data source is Home Assistant's own statistics (recorder), so no extra
 * sensors are needed. Hourly statistics are kept forever; the 5-minute ones
 * only as long as the recorder keeps states (10 days by default). Older days
 * therefore fall back to hourly values.
 *
 * Averages are arithmetic means of the 1-minute LAeq values, because that is
 * what the recorder stores. They are NOT an energy-equivalent level over the
 * hour or day and must not be used as one in a noise report.
 *
 * Installation: add /local/noise/noise-level-card.js?v=1 as a JavaScript
 * module under Settings -> Dashboards -> Resources. Raise v= after every
 * change, otherwise browsers keep the old copy.
 *
 *   type: custom:noise-level-card
 *   title: Lautstärke Terrasse
 *   live: sensor.terrace_noise_level
 *   average: sensor.terrace_esp32_soundmeter_01_laeq_1min   # LAeq, 1 min
 *   peak: sensor.terrace_esp32_soundmeter_01_lafmax_1min    # LAFmax, 1 min
 */
(() => {
  const HOUR = 3600e3;
  // Fixed class limits in dBA: the same color always means the same level, no
  // matter which period is shown.
  const LIMITS = [35, 40, 45, 50, 55, 60];
  const MODES = { day: "Tag", week: "Woche", month: "Monat" };
  const REFRESH_MS = 5 * 60e3;

  const num = (v) => v.toLocaleString("de-DE",
    { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const fmt = (d, o) => d.toLocaleString("de-DE", o);
  const time = (d) => fmt(d, { hour: "2-digit", minute: "2-digit" });
  const dayShort = (d) => fmt(d, { weekday: "short", day: "2-digit", month: "2-digit" });
  const hours = (h) => `${h}–${h + 1} Uhr`;
  const level = (v) => LIMITS.filter((l) => v >= l).length;
  const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

  function el(tag, attrs = {}, text) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function svg(tag, attrs = {}, text) {
    const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text !== undefined) e.textContent = text;
    return e;
  }

  const CSS = `
    :host { display:block; --s0:#cce3fd; --s1:#9dc8f7; --s2:#6aabf1; --s3:#338ced;
      --s4:#2370cd; --s5:#1757ac; --s6:#0e3d7e; --avg:#257de0; --peak:#f47230; }
    :host([dark]) { --s0:#0e3d7e; --s1:#1757ac; --s2:#2370cd; --s3:#338ced;
      --s4:#6aabf1; --s5:#9dc8f7; --s6:#cce3fd; --avg:#338ced; --peak:#e76624; }
    ha-card { display:block; padding:20px; color:var(--primary-text-color); }
    .head { display:flex; flex-wrap:wrap; justify-content:space-between; gap:12px 24px; }
    .title { font-size:1.15rem; font-weight:500; }
    .sub, .label, .note { color:var(--secondary-text-color); font-size:.85rem; }
    .hero { font-size:3rem; line-height:1.1; font-weight:600; }
    .hero small { font-size:1rem; font-weight:400; color:var(--secondary-text-color); }
    .bar { display:flex; flex-wrap:wrap; align-items:center; gap:10px 16px; margin:18px 0; }
    .tabs { display:flex; border-radius:12px; padding:3px;
      background:var(--secondary-background-color); }
    button { font:inherit; color:inherit; border:0; background:none; cursor:pointer;
      border-radius:9px; min-height:38px; padding:0 16px; }
    button:focus-visible, svg:focus-visible { outline:2px solid var(--avg); outline-offset:2px; }
    .tabs button[aria-pressed=true] { background:var(--card-background-color,#fff);
      font-weight:500; box-shadow:0 1px 3px rgba(0,0,0,.2); }
    .nav { display:flex; align-items:center; }
    .nav button { font-size:1.4rem; padding:0 12px; }
    .nav button:disabled { opacity:.25; cursor:default; }
    .period { min-width:11.5em; text-align:center; font-weight:500; }
    .tiles { display:grid; grid-template-columns:repeat(auto-fit,minmax(150px,1fr));
      gap:10px; margin-bottom:18px; }
    .tile { border-radius:12px; padding:12px 14px; background:var(--secondary-background-color); }
    .value { font-size:1.45rem; font-weight:600; margin:2px 0; }
    .value small { font-size:.85rem; font-weight:400; }
    .plot { position:relative; min-height:200px; transition:opacity .2s; }
    .plot.loading { opacity:.45; }
    .plot svg { display:block; width:100%; border-radius:4px; }
    svg text { fill:var(--secondary-text-color); font-size:12px; font-family:inherit; }
    .grid { stroke:var(--divider-color); stroke-width:1; }
    .night { fill:var(--secondary-text-color); opacity:.07; }
    .none { fill:var(--secondary-text-color); opacity:.1; }
    .cell { cursor:pointer; }
    .cursor { stroke:var(--primary-text-color); fill:none; pointer-events:none; }
    .daylink { cursor:pointer; }
    .daylink:hover { text-decoration:underline; }
    .legend { display:flex; flex-wrap:wrap; align-items:center; gap:6px 16px; margin-top:14px;
      font-size:.85rem; color:var(--secondary-text-color); }
    .key { display:inline-flex; align-items:center; gap:6px; }
    .key i { width:18px; height:3px; border-radius:2px; }
    .steps { display:grid; grid-template-columns:repeat(7,minmax(34px,52px)); gap:2px; }
    .steps i { display:block; height:10px; border-radius:2px; margin-bottom:3px; }
    .steps span { font-size:.72rem; text-align:center; white-space:nowrap; }
    .tip { position:absolute; z-index:2; pointer-events:none; padding:8px 12px;
      border-radius:10px; font-size:.85rem; white-space:nowrap; line-height:1.5;
      background:var(--card-background-color,#fff); color:var(--primary-text-color);
      box-shadow:0 2px 12px rgba(0,0,0,.35); }
    .empty { display:grid; place-items:center; min-height:200px; text-align:center;
      color:var(--secondary-text-color); }
    details { margin-top:14px; font-size:.85rem; }
    summary { cursor:pointer; color:var(--secondary-text-color); }
    .scroll { max-height:320px; overflow:auto; margin-top:8px; }
    table { border-collapse:collapse; font-variant-numeric:tabular-nums; }
    td, th { padding:4px 16px 4px 0; text-align:right; font-weight:400; }
    td:first-child, th:first-child { text-align:left; }
    th { color:var(--secondary-text-color); }
    @media (max-width:500px) { ha-card { padding:14px; } .hero { font-size:2.5rem; } }
    @media (prefers-reduced-motion:reduce) { .plot { transition:none; } }`;

  class NoiseLevelCard extends HTMLElement {
    setConfig(config) {
      if (!config?.average || !config?.peak) {
        throw new Error("average und peak fehlen (Sensoren für LAeq und LAFmax)");
      }
      this._config = config;
      this._mode = MODES[config.mode] ? config.mode : "day";
      this._offset = 0;       // 0 = current period, -1 = the one before, ...
      this._request = 0;
      this._build();
      if (this._hass) this._load();
    }

    set hass(hass) {
      const first = !this._hass;
      this._hass = hass;
      this.toggleAttribute("dark", Boolean(hass.themes?.darkMode));
      this._showLive();
      if (first && this._config) this._load();
    }

    connectedCallback() {
      this._timer = setInterval(() => {
        if (this._offset === 0 && !document.hidden) this._load();
      }, REFRESH_MS);
      this._resize = new ResizeObserver(() => {
        const width = this._plot?.clientWidth;
        if (width && width !== this._width) this._draw();
      });
      if (this._plot) this._resize.observe(this._plot);
    }

    disconnectedCallback() {
      clearInterval(this._timer);
      this._resize?.disconnect();
    }

    getCardSize() { return 10; }

    _build() {
      const root = this.shadowRoot || this.attachShadow({ mode: "open" });
      const card = el("ha-card");

      const head = el("div", { class: "head" });
      const left = el("div");
      left.append(el("div", { class: "title" }, this._config.title || "Lautstärke"),
        el("div", { class: "sub" }, "A-bewerteter Schallpegel in dBA"));
      const right = el("div");
      this._live = el("div", { class: "hero" });
      right.append(el("div", { class: "label" }, "Jetzt"), this._live);
      head.append(left, right);
      if (!this._config.live) right.remove();

      const bar = el("div", { class: "bar" });
      const tabs = el("div", { class: "tabs", role: "group", "aria-label": "Zeitraum" });
      this._tabs = {};
      for (const [mode, name] of Object.entries(MODES)) {
        const b = el("button", { type: "button" }, name);
        b.onclick = () => this._go(mode, 0);
        this._tabs[mode] = b;
        tabs.append(b);
      }
      const nav = el("div", { class: "nav" });
      const prev = el("button", { type: "button", "aria-label": "Zurück" }, "‹");
      this._next = el("button", { type: "button", "aria-label": "Weiter" }, "›");
      prev.onclick = () => this._go(this._mode, this._offset - 1);
      this._next.onclick = () => this._go(this._mode, this._offset + 1);
      this._period = el("div", { class: "period", "aria-live": "polite" });
      nav.append(prev, this._period, this._next);
      bar.append(tabs, nav);

      this._tiles = el("div", { class: "tiles" });
      this._plot = el("div", { class: "plot" });
      this._legend = el("div", { class: "legend" });
      this._details = el("details");
      this._details.append(el("summary", {}, "Werte als Tabelle"));
      this._table = el("div", { class: "scroll" });
      this._details.append(this._table);

      card.append(head, bar, this._tiles, this._plot, this._legend, this._details);
      root.replaceChildren(el("style", {}, CSS), card);
      this._resize?.disconnect();
      this._resize?.observe(this._plot);
      this._showLive();
    }

    _showLive() {
      if (!this._live || !this._config.live) return;
      const v = parseFloat(this._hass?.states[this._config.live]?.state);
      const text = Number.isFinite(v) ? num(v) : "–";
      if (text === this._liveText && this._live.childNodes.length) return;
      this._liveText = text;
      this._live.replaceChildren(text, el("small", {}, " dBA"));
    }

    _range() {
      const today = midnight(new Date());
      if (this._mode === "day") {
        const start = addDays(today, this._offset);
        return [start, addDays(start, 1)];
      }
      if (this._mode === "week") {
        const start = addDays(today, -((today.getDay() + 6) % 7) + 7 * this._offset);
        return [start, addDays(start, 7)];
      }
      const start = new Date(today.getFullYear(), today.getMonth() + this._offset, 1);
      return [start, new Date(start.getFullYear(), start.getMonth() + 1, 1)];
    }

    _go(mode, offset) {
      this._mode = mode;
      this._offset = Math.min(0, offset);
      this._load();
    }

    _openDay(date) {
      const days = Math.round((midnight(date) - midnight(new Date())) / (24 * HOUR));
      this._go("day", days);
    }

    async _load() {
      const request = ++this._request;
      const [start, end] = this._range();
      for (const [m, b] of Object.entries(this._tabs)) {
        b.setAttribute("aria-pressed", String(m === this._mode));
      }
      this._next.disabled = this._offset === 0;
      const last = addDays(end, -1);
      this._period.textContent = this._mode === "day"
        ? (this._offset === 0 ? "Heute" : this._offset === -1 ? "Gestern"
          : fmt(start, { weekday: "short", day: "numeric", month: "long" }))
        : this._mode === "week"
          ? `${fmt(start, { day: "numeric", month: "short" })} – ${fmt(last, { day: "numeric", month: "short" })}`
          : fmt(start, { month: "long", year: "numeric" });
      this._plot.classList.add("loading");

      try {
        const jobs = [this._fetch(start, end, "hour")];
        if (this._mode === "day") jobs.push(this._fetch(start, end, "5minute"));
        const [hourly, fine = []] = await Promise.all(jobs);
        if (request !== this._request) return;    // a newer request is on its way
        this._data = { mode: this._mode, start, end, hourly,
          points: fine.length ? fine : hourly, step: fine.length ? HOUR / 12 : HOUR };
        this._draw();
      } catch (err) {
        if (request !== this._request) return;
        this._data = null;
        this._tiles.replaceChildren();
        this._legend.replaceChildren();
        this._table.replaceChildren();
        this._plot.replaceChildren(el("div", { class: "empty" },
          `Die Statistik konnte nicht geladen werden (${err?.message || "unbekannter Fehler"}).`));
      }
      this._plot.classList.remove("loading");
    }

    async _fetch(start, end, period) {
      const { average, peak } = this._config;
      const r = await this._hass.callWS({
        type: "recorder/statistics_during_period",
        start_time: start.toISOString(), end_time: end.toISOString(),
        statistic_ids: [average, peak], period, types: ["mean", "max"],
      });
      const peaks = new Map((r[peak] || []).map((x) => [x.start, x.max]));
      return (r[average] || []).filter((x) => x.mean != null).map((x) => (
        { t: new Date(x.start), avg: x.mean, peak: peaks.get(x.start) ?? null }));
    }

    _draw() {
      const data = this._data;
      this._width = this._plot.clientWidth;
      if (!data || !this._width) return;
      this._tip = el("div", { class: "tip", hidden: "" });
      this._drawTiles(data);
      this._drawTable(data);
      this._legend.replaceChildren();
      if (!data.hourly.length && !data.points.length) {
        this._plot.replaceChildren(el("div", { class: "empty" },
          "Für diesen Zeitraum gibt es keine Messwerte."));
        return;
      }
      this._plot.replaceChildren(
        data.mode === "day" ? this._drawDay(data) : this._drawHeatmap(data), this._tip);
    }

    _drawTiles({ mode, hourly, points }) {
      const tile = (label, value, sub) => {
        const t = el("div", { class: "tile" });
        const v = el("div", { class: "value" }, value === null ? "–" : num(value));
        if (value !== null) v.append(el("small", {}, " dBA"));
        t.append(el("div", { class: "label" }, label), v, el("div", { class: "label" }, sub));
        return t;
      };
      const rows = hourly.length ? hourly : points;
      this._tiles.replaceChildren();
      if (!rows.length) return;
      const when = (d) => (mode === "day" ? "" : `${dayShort(d)}, `) + hours(d.getHours());
      const by = (list, key, sign) => list.reduce((a, b) => (sign * b[key] > sign * a[key] ? b : a));
      const loud = by(rows, "avg", 1);
      const quiet = by(rows, "avg", -1);
      const withPeak = (mode === "day" ? points : rows).filter((r) => r.peak !== null);
      const top = withPeak.length ? by(withPeak, "peak", 1) : null;
      this._tiles.append(
        tile("Durchschnitt", mean(rows.map((r) => r.avg)), "Mittel der Minutenwerte"),
        tile("Lautester Moment", top?.peak ?? null,
          !top ? "" : mode === "day" ? `gegen ${time(top.t)} Uhr` : when(top.t)),
        tile("Lauteste Stunde", loud.avg, when(loud.t)),
        tile("Ruhigste Stunde", quiet.avg, when(quiet.t)));
    }

    _drawTable({ mode, hourly, points }) {
      const table = el("table");
      const add = (cells, tag) => {
        const tr = el("tr");
        cells.forEach((c) => tr.append(el(tag, {}, c)));
        table.append(tr);
      };
      add([mode === "day" ? "Stunde" : "Tag und Stunde", "Durchschnitt", "Spitze"], "th");
      for (const r of hourly.length ? hourly : points) {
        add([(mode === "day" ? "" : `${dayShort(r.t)}, `) + hours(r.t.getHours()),
          `${num(r.avg)} dBA`, r.peak === null ? "–" : `${num(r.peak)} dBA`], "td");
      }
      this._table.replaceChildren(table);
    }

    _drawDay({ start, end, points, step }) {
      const W = this._width, H = 300, L = 34, R = 10, T = 12, B = 26;
      const tops = points.map((p) => Math.max(p.avg, p.peak ?? 0));
      const lo = Math.min(30, Math.floor(Math.min(...points.map((p) => p.avg)) / 10) * 10);
      const hi = Math.max(70, Math.ceil(Math.max(...tops) / 10) * 10);
      const x = (t) => L + ((t - start) / (end - start)) * (W - L - R);
      const y = (v) => H - B - ((v - lo) / (hi - lo)) * (H - T - B);
      const mid = (p) => x(+p.t + step / 2);
      const at = (h) => x(new Date(start.getFullYear(), start.getMonth(), start.getDate(), h));
      const s = svg("svg", { viewBox: `0 0 ${W} ${H}`, height: H, tabindex: 0, role: "img",
        "aria-label": "Verlauf des Schallpegels über den Tag. Pfeiltasten zeigen Einzelwerte." });

      for (const [a, b] of [[0, 6], [22, 24]]) {
        s.append(svg("rect", { class: "night", x: at(a), y: T, width: at(b) - at(a), height: H - T - B }));
      }
      s.append(svg("text", { x: at(0) + 8, y: T + 16 }, "Nacht"));
      for (let v = lo; v <= hi; v += 10) {
        s.append(svg("line", { class: "grid", x1: L, x2: W - R, y1: y(v), y2: y(v) }),
          svg("text", { x: L - 8, y: y(v) + 4, "text-anchor": "end" }, v));
      }
      for (let h = 0; h <= 24; h += W < 500 ? 6 : 3) {
        s.append(svg("text", { x: at(h), y: H - 6,
          "text-anchor": h === 0 ? "start" : h === 24 ? "end" : "middle" }, h));
      }

      // Split at gaps: a missing measurement must not look like a straight line.
      const runs = [];
      points.forEach((p, i) => {
        if (!i || p.t - points[i - 1].t > 1.5 * step) runs.push([]);
        runs[runs.length - 1].push(p);
      });
      const path = (run, key) => run.map((p, i) => `${i ? "L" : "M"}${mid(p)} ${y(p[key])}`).join("");
      const line = (run, key, color, width) => (run.length === 1
        ? svg("circle", { cx: mid(run[0]), cy: y(run[0][key]), r: 4, fill: color })
        : svg("path", { d: path(run, key), fill: "none", stroke: color, "stroke-width": width,
          "stroke-linejoin": "round", "stroke-linecap": "round" }));
      for (const run of runs) {
        const peaks = run.filter((p) => p.peak !== null);
        if (peaks.length) s.append(line(peaks, "peak", "var(--peak)", 1.5));
      }
      for (const run of runs) {
        if (run.length > 1) {
          s.append(svg("path", { fill: "var(--avg)", opacity: 0.14,
            d: `${path(run, "avg")}L${mid(run[run.length - 1])} ${y(lo)}L${mid(run[0])} ${y(lo)}Z` }));
        }
        s.append(line(run, "avg", "var(--avg)", 2));
      }

      const cursor = svg("line", { class: "cursor", y1: T, y2: H - B, visibility: "hidden" });
      s.append(cursor);
      this._interact(s, points, 1, (e) => {
        const px = e.clientX - s.getBoundingClientRect().left;
        return points.reduce((best, p, i) => (
          Math.abs(mid(p) - px) < Math.abs(mid(points[best]) - px) ? i : best), 0);
      }, (p) => {
        cursor.setAttribute("visibility", p ? "visible" : "hidden");
        if (!p) return null;
        cursor.setAttribute("x1", mid(p));
        cursor.setAttribute("x2", mid(p));
        return { x: mid(p), y: y(p.peak ?? p.avg),
          title: `${time(p.t)}–${time(new Date(+p.t + step))} Uhr` };
      });

      const key = (color, name) => {
        const k = el("span", { class: "key" });
        k.append(el("i", { style: `background:${color}` }), name);
        return k;
      };
      this._legend.append(key("var(--avg)", "Durchschnitt (LAeq)"),
        key("var(--peak)", "Spitze (LAFmax)"));
      if (step === HOUR) this._legend.append(el("span", {}, "Stundenwerte"));
      return s;
    }

    _drawHeatmap({ mode, start, end, hourly }) {
      const W = this._width, narrow = W < 500;
      const L = narrow ? 58 : 76, R = narrow ? 0 : 48, T = 20, gap = 2;
      const row = mode === "week" ? 38 : 20;
      const days = Math.round((end - start) / (24 * HOUR));
      const H = T + days * row;
      const cw = (W - L - R) / 24;
      const s = svg("svg", { viewBox: `0 0 ${W} ${H}`, height: H, tabindex: 0, role: "img",
        "aria-label": "Schallpegel nach Tag und Stunde. Pfeiltasten zeigen Einzelwerte." });

      const cells = new Map();
      for (const p of hourly) {
        const k = Math.round((midnight(p.t) - start) / (24 * HOUR)) * 24 + p.t.getHours();
        // The repeated hour when daylight saving time ends: keep the louder one.
        if (!cells.has(k) || cells.get(k).avg < p.avg) cells.set(k, p);
      }
      for (let h = 0; h < 24; h += narrow ? 6 : 3) {
        s.append(svg("text", { x: L + h * cw, y: 12 }, h));
      }
      if (R) s.append(svg("text", { x: W, y: 12, "text-anchor": "end" }, "Ø Tag"));

      const now = new Date();
      const slots = [];
      for (let d = 0; d < days; d++) {
        const date = addDays(start, d);
        const yy = T + d * row;
        const future = date > now;
        const label = svg("text", { x: 0, y: yy + row / 2 + 3, opacity: future ? 0.45 : 1 },
          narrow ? fmt(date, { weekday: "short", day: "2-digit" }) : dayShort(date));
        if (!future) {
          label.setAttribute("class", "daylink");
          label.append(svg("title", {}, "Tag öffnen"));
          label.addEventListener("click", () => this._openDay(date));
        }
        s.append(label);
        const values = [];
        for (let h = 0; h < 24; h++) {
          const slot = new Date(date.getFullYear(), date.getMonth(), date.getDate(), h);
          if (slot > now) break;
          const p = cells.get(d * 24 + h) || { t: slot, avg: null, peak: null };
          if (p.avg !== null) values.push(p.avg);
          const box = { x: L + h * cw, y: yy, width: Math.max(1, cw - gap), height: row - gap, rx: 3 };
          const rect = svg("rect", { ...box, class: p.avg === null ? "none" : "cell",
            ...(p.avg === null ? {} : { fill: `var(--s${level(p.avg)})` }) });
          rect.addEventListener("click", () => this._openDay(date));
          s.append(rect);
          slots.push({ ...p, box });
        }
        if (R && values.length) {
          s.append(svg("text", { x: W, y: yy + row / 2 + 3, "text-anchor": "end" }, num(mean(values))));
        }
      }
      const cursor = svg("rect", { class: "cursor", rx: 3, "stroke-width": 2, visibility: "hidden" });
      s.append(cursor);
      this._interact(s, slots, 24, (e) => {
        const r = s.getBoundingClientRect();
        const h = Math.floor((e.clientX - r.left - L) / cw);
        const d = Math.floor((e.clientY - r.top - T) / row);
        const i = d * 24 + h;
        return h < 0 || h > 23 || d < 0 || i >= slots.length ? -1 : i;
      }, (p) => {
        cursor.setAttribute("visibility", p ? "visible" : "hidden");
        if (!p) return null;
        for (const [k, v] of Object.entries(p.box)) cursor.setAttribute(k, v);
        return { x: p.box.x + p.box.width / 2, y: p.box.y,
          title: `${dayShort(p.t)}, ${hours(p.t.getHours())}` };
      });

      const steps = el("div", { class: "steps", role: "img",
        "aria-label": "Farbskala von unter 35 bis über 60 dBA, je kräftiger, desto lauter" });
      for (let i = 0; i <= LIMITS.length; i++) {
        const c = el("span", {}, i === 0 ? `< ${LIMITS[0]}`
          : i === LIMITS.length ? `≥ ${LIMITS[i - 1]}` : `${LIMITS[i - 1]}–${LIMITS[i]}`);
        c.prepend(el("i", { style: `background:var(--s${i})` }));
        steps.append(c);
      }
      this._legend.append(steps, el("span", {}, "Stundenmittel in dBA · Tag antippen für Details"));
      return s;
    }

    // Shared by both charts: pointer and arrow keys select an entry, `mark`
    // highlights it and returns where the tooltip belongs.
    _interact(s, items, rowLength, find, mark) {
      let index = -1;
      const show = (i) => {
        index = i;
        const p = items[i];
        const pos = mark(p);
        this._tip.hidden = !pos;
        if (!pos) return;
        const add = (color, name, v) => {
          const line = el("div", { class: "key", style: "display:flex" });
          line.append(el("i", { style: `background:${color}` }),
            el("strong", {}, v === null ? "–" : `${num(v)} dBA`), el("span", { class: "label" }, name));
          return line;
        };
        this._tip.replaceChildren(el("div", { class: "label" }, pos.title));
        if (p.avg === null) this._tip.append("Keine Messwerte");
        else this._tip.append(add("var(--avg)", "Durchschnitt", p.avg), add("var(--peak)", "Spitze", p.peak));
        const w = this._tip.offsetWidth, h = this._tip.offsetHeight;
        this._tip.style.left = `${Math.max(0, Math.min(this._width - w, pos.x - w / 2))}px`;
        this._tip.style.top = `${pos.y - h - 10 < -40 ? pos.y + 44 : pos.y - h - 10}px`;
      };
      s.addEventListener("pointermove", (e) => show(find(e)));
      s.addEventListener("pointerleave", () => show(-1));
      s.addEventListener("blur", () => show(-1));
      s.addEventListener("keydown", (e) => {
        const move = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -rowLength, ArrowDown: rowLength }[e.key];
        if (e.key === "Enter" && rowLength > 1 && items[index]) this._openDay(items[index].t);
        if (!move || !items.length) return;
        e.preventDefault();
        show(index < 0 ? items.length - 1 : Math.max(0, Math.min(items.length - 1, index + move)));
      });
    }
  }

  if (!customElements.get("noise-level-card")) {
    customElements.define("noise-level-card", NoiseLevelCard);
  }
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "noise-level-card",
    name: "Lautstärke",
    description: "Schallpegel als Tagesverlauf, Wochen- und Monats-Heatmap",
  });
})();
