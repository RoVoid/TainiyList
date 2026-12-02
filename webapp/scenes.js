"use strict";
/*
 * Анимации к правилам: фигурки-пиктограммы на SVG, анимация через SMIL (работает в WebView
 * Telegram на Android, iOS и Desktop). У фигурки двигаются плечи, локти и ноги;
 * позы задаются углами суставов и плавно сменяют друг друга.
 * Над головой фигурки можно показать значок (звезда дежурного, «?», лупа).
 * Каждая сцена рисует кадр 320×180 и возвращает длину цикла; цикл начинается заново при показе.
 * Имена сцен указываются в config.yaml (rules → scenes).
 */
const Scenes = (() => {
  const NS = "http://www.w3.org/2000/svg";
  const C = { us: "#6c8cff", them: "#ff6464", green: "#3ecf8e", grey: "#59606c", admin: "#3ecf8e", note: "#ffd84d",
    text: "#e8eaed", muted: "#8a919e", line: "#2c323d", wall: "#3a414e", ok: "#3ecf8e", bad: "#ff6464",
    sun: "#f5b84b", bg: "#15181e", panel: "#1c2028" };
  const GROUND = 150;
  const FONT = "system-ui, sans-serif";

  function s(tag, attrs = {}, ...kids) {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
    for (const k of kids.flat()) if (k) el.append(typeof k === "string" ? document.createTextNode(k) : k);
    return el;
  }

  // ---------- анимация ----------
  /** Кадры [[время, значение], ...] внутри цикла длиной T секунд. */
  function frames(list, T) {
    const f = list.slice();
    if (f[0][0] > 0) f.unshift([0, f[0][1]]);
    if (f[f.length - 1][0] < T) f.push([T, f[f.length - 1][1]]);
    return { keyTimes: f.map(([t]) => Math.min(1, t / T).toFixed(4)).join(";"), values: f.map(([, v]) => v).join(";") };
  }
  function seq(el, attr, list, T, discrete) {
    el.append(s("animate", { attributeName: attr, dur: `${T}s`, repeatCount: "indefinite",
      calcMode: discrete ? "discrete" : "linear", ...frames(list, T) }));
    return el;
  }
  /** transform по кадрам; по умолчанию добавляется к статическому transform элемента. */
  function seqT(el, type, list, T, { discrete = false, replace = false } = {}) {
    el.append(s("animateTransform", { attributeName: "transform", type, additive: replace ? "replace" : "sum",
      dur: `${T}s`, repeatCount: "indefinite", calcMode: discrete ? "discrete" : "linear", ...frames(list, T) }));
    return el;
  }
  /** Показать элемент с from до to. */
  function show(el, from, to, T) {
    const pts = [[0, 0]];
    if (from > 0) pts.push([from, 0]);
    pts.push([from + 0.15, 1], [Math.max(from + 0.15, to - 0.15), 1], [to, 0]);
    if (to < T) pts.push([T, 0]);
    return seq(el, "opacity", pts, T);
  }
  function move(el, list, T) { return seqT(el, "translate", list.map(([t, x, y = 0]) => [t, `${x} ${y}`]), T); }
  function hop(el, times, T, h = 12) {
    const f = [[0, "0 0"]];
    for (const t of times) f.push([t, "0 0"], [t + 0.18, `0 ${-h}`], [t + 0.36, "0 0"]);
    return seqT(el, "translate", f, T);
  }
  /** Появление с «прыжком» масштаба (элемент должен быть нарисован вокруг своей точки 0,0). */
  function popIn(el, at, until, T) {
    show(el, at, until, T);
    return seqT(el, "scale", [[at, "0.3"], [at + 0.2, "1.25"], [at + 0.35, "1"]], T);
  }
  /** Всплывающая надпись («+10», «−5»). */
  function pop(svg, x, y, text, color, at, T, size = 22) {
    const g = s("g", { opacity: 0 }, s("text", { x, y, fill: color, "font-size": size, "font-weight": 800,
      "text-anchor": "middle", "font-family": FONT }, text));
    show(g, at, Math.min(T, at + 1.5), T);
    seqT(g, "translate", [[at, "0 6"], [at + 0.3, "0 0"], [at + 1.5, "0 -14"]], T);
    svg.append(g);
    return g;
  }
  /** Галочка или крестик. */
  function mark(svg, x, y, good, at, until, T, r = 13) {
    const color = good ? C.ok : C.bad;
    const g = s("g", { transform: `translate(${x} ${y})`, opacity: 0 },
      s("circle", { r, fill: color, opacity: 0.18 }),
      s("circle", { r, fill: "none", stroke: color, "stroke-width": 2.5 }),
      good
        ? s("path", { d: `M${-r * 0.45} 0 L${-r * 0.1} ${r * 0.38} L${r * 0.5} ${-r * 0.35}`, fill: "none", stroke: color, "stroke-width": 3, "stroke-linecap": "round", "stroke-linejoin": "round" })
        : s("path", { d: `M${-r * 0.4} ${-r * 0.4} L${r * 0.4} ${r * 0.4} M${r * 0.4} ${-r * 0.4} L${-r * 0.4} ${r * 0.4}`, stroke: color, "stroke-width": 3, "stroke-linecap": "round" }));
    svg.append(g);
    popIn(g, at, until, T);
    return g;
  }

  // ---------- фигурка ----------
  // Углы в градусах от «рука/нога висит вниз». Руки: плечо и локоть, положительный угол — наружу
  // (левая рука к −x, правая к +x). Ноги прямые, угол — вперёд (+x).
  const ARMS = { lS: 8, lE: 4, rS: 8, rE: 4 };
  const POSES = {
    stand: {},
    down: { lS: 3, lE: 0, rS: 3, rE: 0 },
    up: { lS: 165, lE: 0, rS: 165, rE: 0 },
    lup: { lS: 160, lE: 5 },
    out: { lS: 88, lE: 0, rS: 88, rE: 0 },
    point: { rS: 80, rE: 10 },
    hold: { rS: 55, rE: 45 },
    reach: { rS: 135, rE: 15 },
    draw: { rS: 128, rE: 0 },
    chest: { rS: 15, rE: -140 },
    hips: { lS: 40, lE: -95, rS: 40, rE: -95 },
    lhip: { lS: 40, lE: -95 },
    stop: { rS: 80, rE: 80 },
    shrug: { lS: 35, lE: 95, rS: 35, rE: 95 },
    think: { rS: 45, rE: -195 },
    search: { rS: 120, rE: 102 },   // ладонь козырьком у лба
    scratch: { lS: 150, lE: 64 },
    push: { lS: -75, lE: -5, rS: 75, rE: 5 },
    phone: { rS: 70, rE: 60 },
    flag: { lS: 25, lE: 65 },
    welcome: { rS: 75, rE: 30 },
  };
  const SIGN = { lS: 1, lE: 1, rS: -1, rE: -1, lH: -1, rH: -1 };
  const deg = (k, v) => SIGN[k] * v;
  /** «hold+scratch» → объединённая поза рук. */
  const pose = (p) => (typeof p === "string" ? Object.assign({}, ...p.split("+").map((n) => POSES[n] || {})) : p);

  function man(svg, x, color, { pose: p = "stand", scale = 1, flip = false, y = GROUND, tie = false } = {}) {
    const P = { ...ARMS, lH: 0, rH: 0, ...pose(p) };
    const rot = {};
    const rg = (key, ...kids) => {
      const g = s("g", { transform: `rotate(${deg(key, P[key])})` }, ...kids);
      (rot[key] = rot[key] || []).push(g);
      return g;
    };
    const line = (y1, y2, w, stroke = "currentColor") => s("line", { x1: 0, y1, x2: 0, y2, stroke, "stroke-width": w, "stroke-linecap": "round" });
    const hands = {};
    const arm = (side) => {
      const hand = s("g", { transform: "translate(0 14)" });
      hands[side] = hand;
      // Контур предплечья цвета фона отделяет руку от тела, как на пиктограммах
      return s("g", { transform: `translate(${side === "l" ? -6 : 6} -56)` }, rg(side + "S",
        s("g", { transform: "translate(0 15)" }, rg(side + "E", line(4, 14, 11, C.bg))),
        line(0, 15, 7.5),
        s("g", { transform: "translate(0 15)" }, rg(side + "E", line(0, 14, 7.5), hand))));
    };
    // Ноги — прямые столбики, как на знаках; при ходьбе качаются от бедра
    const leg = (side) => s("g", { transform: `translate(${side === "l" ? -5 : 5} -34)` }, rg(side + "H", line(0, 30, 8.5)));
    const head = s("circle", { cx: 0, cy: -73, r: 9, fill: "currentColor" });
    // upper — всё выше пояса: наклоняется вокруг бёдер (0, −34), ноги остаются на месте
    const upper = s("g", {},
      s("rect", { x: -9.5, y: -61, width: 19, height: 32, rx: 7, fill: "currentColor" }),
      // галстук: узел и длинный клин до пояса
      tie && s("path", { d: "M-2 -59.5 L2 -59.5 L1.3 -56 L-1.3 -56 Z", fill: "#0d0f13" }),
      tie && s("path", { d: "M-1.3 -56 L1.3 -56 L2.6 -42 L0 -38 L-2.6 -42 Z", fill: "#0d0f13" }),
      head, arm("l"), arm("r"));
    const body = s("g", {}, leg("l"), leg("r"), upper);
    const inner = s("g", { transform: flip ? "scale(-1 1)" : null }, body);
    const top = s("g", { transform: "translate(0 -100)" });   // над головой: значки не отражаются
    const g = s("g", { transform: `translate(${x} ${y}) scale(${scale})`, color }, inner, top);
    svg.append(g);
    return { g, inner, body, upper, head, top, hands, rot, pose: P };
  }

  function rotate(m, k, list, T) {
    for (const g of m.rot[k]) seqT(g, "rotate", list.map(([t, v]) => [t, String(deg(k, v))]), T, { replace: true });
  }
  /** Смена поз рук: [[t, поза], ...]; между соседними кадрами — плавно. */
  function act(m, list, T) {
    const res = list.map(([t, p]) => [t, { ...ARMS, ...pose(p) }]);
    for (const k of Object.keys(ARMS)) {
      let cur = m.pose[k];
      const f = [[0, cur]];
      for (const [t, p] of res) { cur = p[k]; f.push([t, cur]); }
      rotate(m, k, f, T);
    }
  }
  /** Шаги в отрезках времени [[from, to], ...]: ноги качаются навстречу друг другу. */
  function walk(m, ranges, T, step = 0.24) {
    const f = { lH: [[0, 0]], rH: [[0, 0]] };
    for (const [a, b] of ranges) {
      f.lH.push([a, 0]); f.rH.push([a, 0]);
      let sg = 1;
      for (let t = a + step / 2; t < b - step / 3; t += step, sg = -sg) { f.lH.push([t, 15 * sg]); f.rH.push([t, -15 * sg]); }
      f.lH.push([b, 0]); f.rH.push([b, 0]);
    }
    rotate(m, "lH", f.lH, T);
    rotate(m, "rH", f.rH, T);
  }
  /** Поворот: [[t, смотрит влево?], ...]. Фигурку для этого создавать без flip. */
  function turn(m, list, T) {
    seqT(m.inner, "scale", list.map(([t, left]) => [t, left ? "-1 1" : "1 1"]), T, { discrete: true });
  }
  function recolor(m, list, T) { seq(m.g, "color", list, T); }
  /** Предмет в руке; поворот компенсирован для позы p, чтобы предмет стоял ровно. */
  function held(m, side, el, p) {
    const P = { ...ARMS, ...pose(p) };
    const g = s("g", { transform: `rotate(${-(deg(side + "S", P[side + "S"]) + deg(side + "E", P[side + "E"]))})` }, el);
    m.hands[side].append(g);
    return g;
  }
  /** Значок над головой. */
  function above(m, el, at = 0, until = null, T = null) {
    m.top.append(el);
    if (T != null) popIn(el, at, until ?? T, T);
    return el;
  }

  // ---------- предметы ----------
  function note(parent, x, y, { size = 16, stripes = 0, team = null } = {}) {
    const f = size * 0.3;
    const g = s("g", { transform: `translate(${x} ${y})` },
      s("path", { d: `M0 0 H${size} V${size - f} L${size - f} ${size} H0 Z`, fill: C.note }),
      s("path", { d: `M${size} ${size - f} L${size - f} ${size - f} L${size - f} ${size} Z`, fill: "#c9a92e" }),
      team && s("rect", { width: size, height: Math.max(2.5, size * 0.14), fill: team }));
    for (let i = 0; i < stripes; i++) g.append(stripe(size, i));
    parent.append(g);
    return g;
  }
  function stripe(size, i) {
    const y = size * (0.32 + i * 0.18);
    return s("line", { x1: size * 0.15, y1: y, x2: size * 0.78, y2: y, stroke: "#8a6d00", "stroke-width": Math.max(1.5, size / 14), "stroke-linecap": "round" });
  }
  function ground(svg) { svg.append(s("line", { x1: 8, y1: GROUND + 1.5, x2: 312, y2: GROUND + 1.5, stroke: C.line, "stroke-width": 2 })); }
  function wall(svg, x, top = 40, w = 10) { svg.append(s("rect", { x, y: top, width: w, height: GROUND - top, fill: C.wall, rx: 2 })); }
  function star(r = 7.5) {
    const p = [];
    for (let i = 0; i < 10; i++) {
      const rr = i % 2 ? r * 0.43 : r, a = Math.PI / 5 * i - Math.PI / 2;
      p.push(`${(rr * Math.cos(a)).toFixed(2)},${(rr * Math.sin(a)).toFixed(2)}`);
    }
    return s("g", {}, s("polygon", { points: p.join(" "), fill: C.note }));
  }
  /** Кружок со знаком: «?», «!» или лупа. */
  function badge(kind, color = C.text) {
    const g = s("g", {}, s("circle", { r: 11, fill: C.panel, stroke: C.wall, "stroke-width": 1.5 }));
    if (kind === "mag") {
      g.append(s("g", { stroke: color, "stroke-width": 2.2, fill: "none", "stroke-linecap": "round" },
        s("circle", { cx: -1.5, cy: -1.5, r: 4.5 }), s("line", { x1: 2, y1: 2, x2: 6, y2: 6 })));
    } else {
      g.append(s("text", { y: 5, fill: color, "font-size": 15, "font-weight": 800, "text-anchor": "middle", "font-family": FONT }, kind));
    }
    return g;
  }
  function banSign(r = 16) {
    return s("g", {}, s("circle", { r, fill: "none", stroke: C.bad, "stroke-width": 3 }),
      s("line", { x1: -r * 0.7, y1: -r * 0.7, x2: r * 0.7, y2: r * 0.7, stroke: C.bad, "stroke-width": 3 }));
  }
  function phone(color = C.muted) {
    return s("g", {}, s("rect", { x: -6, y: -20, width: 12, height: 20, rx: 2.5, fill: color }),
      s("rect", { x: -4, y: -18, width: 8, height: 14, rx: 1, fill: "#0d0f13" }));
  }
  function flash(svg, at, T) {
    const r = s("rect", { x: 0, y: 0, width: 320, height: 180, fill: "#fff", opacity: 0 });
    seq(r, "opacity", [[at, 0], [at + 0.06, 0.5], [at + 0.4, 0]], T);
    svg.append(r);
  }
  /** Часы: стрелки идут с from (часов) на hours часов вперёд за время [start, end]. */
  /** byHour: стрелки прыгают по целым часам (минутная всегда на 12) — совпадает с подписью «N:00». */
  function clock(svg, x, y, r, { from = 9, hours = 8, start = 0, end, T, byHour = false }) {
    const g = s("g", { transform: `translate(${x} ${y})` },
      s("circle", { r, fill: C.panel, stroke: C.text, "stroke-width": 2 }));
    for (let i = 0; i < 12; i++) {
      const a = Math.PI / 6 * i, r1 = i % 3 ? r * 0.82 : r * 0.72;
      g.append(s("line", { x1: r1 * Math.cos(a), y1: r1 * Math.sin(a), x2: r * 0.9 * Math.cos(a), y2: r * 0.9 * Math.sin(a), stroke: C.muted, "stroke-width": i % 3 ? 1 : 2 }));
    }
    const hh = s("line", { x1: 0, y1: 0, x2: 0, y2: -r * 0.5, stroke: C.text, "stroke-width": 3, "stroke-linecap": "round" });
    const mm = s("line", { x1: 0, y1: 0, x2: 0, y2: -r * 0.78, stroke: C.sun, "stroke-width": 2, "stroke-linecap": "round" });
    if (byHour) {
      const dt = (end - start) / hours;
      seqT(hh, "rotate", Array.from({ length: hours + 1 }, (_, i) => [start + i * dt, `${(from + i) * 30}`]), T, { discrete: true });
    } else {
      seqT(hh, "rotate", [[start, `${from * 30}`], [end, `${(from + hours) * 30}`]], T);
      seqT(mm, "rotate", [[start, "0"], [end, `${hours * 360}`]], T);
    }
    g.append(hh, mm, s("circle", { r: 2.5, fill: C.text }));
    svg.append(g);
    return g;
  }
  /**
   * Дни листками календаря: прошедшие зачёркиваются, последний обводится.
   * Возвращает моменты, когда отмечен каждый день.
   */
  function days(svg, x0, y0, n, T, { cols = n, w = 26, gap = 6, start = 0.4, step = 0.5 } = {}) {
    const h = w * 1.05, times = [];
    for (let i = 0; i < n; i++) {
      const x = x0 + (i % cols) * (w + gap), y = y0 + Math.floor(i / cols) * (h + gap);
      const g = s("g", { transform: `translate(${x} ${y})` },
        s("rect", { width: w, height: h, rx: 3, fill: C.panel, stroke: C.wall, "stroke-width": 1.5 }),
        s("rect", { width: w, height: w * 0.26, rx: 3, fill: C.bad }),
        s("text", { x: w / 2, y: h * 0.84, fill: C.text, "font-size": w * 0.44, "font-weight": 700, "text-anchor": "middle", "font-family": FONT }, String(i + 1)));
      const at = start + i * step;
      times.push(at);
      const markEl = i < n - 1
        ? s("path", { d: `M2 3 L${w - 2} ${h - 2} M${w - 2} 3 L2 ${h - 2}`, stroke: C.bad, "stroke-width": 2.5, "stroke-linecap": "round" })
        : s("ellipse", { cx: w / 2, cy: h / 2, rx: w * 0.62, ry: h * 0.6, fill: "none", stroke: C.bad, "stroke-width": 2.5 });
      show(markEl, at, T, T);
      g.append(markEl);
      svg.append(g);
    }
    return times;
  }
  function label(svg, x, y, text, color = C.muted, size = 12, weight = 600) {
    const t = s("text", { x, y, fill: color, "font-size": size, "font-weight": weight, "text-anchor": "middle", "font-family": FONT }, text);
    svg.append(t);
    return t;
  }
  function doorway(svg, x) {
    svg.append(s("rect", { x: x - 3, y: 62, width: 6, height: GROUND - 62, fill: C.wall }));
    svg.append(s("rect", { x: x - 3, y: 34, width: 6, height: 10, fill: C.wall }));
  }
  function trophy(color = C.sun) {
    return s("g", { fill: color },
      s("path", { d: "M-11 -12 H11 V-4 A11 11 0 0 1 -11 -4 Z" }),
      s("path", { d: "M-11 -9 H-16 A5 5 0 0 0 -11 1 M11 -9 H16 A5 5 0 0 1 11 1", fill: "none", stroke: color, "stroke-width": 2.5 }),
      s("rect", { x: -2.5, y: 6, width: 5, height: 6 }),
      s("rect", { x: -8, y: 12, width: 16, height: 4, rx: 1.5 }));
  }
  function place(svg, el, x, y) {
    const g = s("g", { transform: `translate(${x} ${y})` }, el);
    svg.append(g);
    return g;
  }

  // ---------- сцены ----------
  const PTS = { day: 1, found: 5, last_team: 10, lose: -10, duty_change: -1, move: -3 };
  /** «+5», «−10» */
  const P = (key) => (PTS[key] > 0 ? "+" : "") + String(PTS[key]).replace("-", "−");
  const S = {};

  // Игроки делятся на команды, каждая получает листочек
  S.teams_note = (svg) => {
    const T = 5.4;
    ground(svg);
    [92, 118, 144, 176, 202, 228].forEach((x, i) => {
      const left = i < 3, team = left ? C.us : C.them;
      const m = man(svg, x, C.grey, { flip: !left });
      move(m.g, [[0.4, 0], [1.4, left ? -48 : 48]], T);
      walk(m, [[0.4, 1.4]], T);
      recolor(m, [[0.7, C.grey], [1.2, team]], T);
      if (i === 2 || i === 3) {
        act(m, [[2, "stand"], [2.3, "reach"]], T);
        const n = note(svg, left ? x - 48 + 17 : x + 48 - 31, 62, { size: 14, team });
        move(n, [[2.3, 0, -90], [2.9, 0, 0]], T);
        show(n, 2.3, T, T);
      }
    });
    return T;
  };

  // Прячут свой листочек и ищут чужие
  S.hide_seek = (svg) => {
    const T = 5.8;
    ground(svg);
    wall(svg, 28);
    show(note(svg, 32, 90, { team: C.us }), 1.5, T, T);
    const a = man(svg, 120, C.us, { flip: true });
    move(a.g, [[0.2, 0], [1.1, -48]], T);
    walk(a, [[0.2, 1.1]], T);
    act(a, [[1.1, "stand"], [1.4, "point"], [1.9, "point"], [2.2, "stand"], [2.5, "hips"]], T);
    show(held(a, "r", note(svg, -8, -2, { team: C.us }), "point"), 0, 1.5, T);

    const b = man(svg, 292, C.them, { flip: true, pose: "search" });
    above(b, badge("mag"));
    move(b.g, [[0.3, 0], [2.6, -84]], T);
    walk(b, [[0.3, 2.6]], T);
    act(b, [[2.7, "search"], [3.0, "search+scratch"], [4.6, "search+scratch"], [4.9, "search"]], T);
    return T;
  };

  // Дежурный — создатель команды
  S.duty = (svg) => {
    const T = 5.8;
    ground(svg);
    const a = man(svg, 160, C.us, { pose: "flag" });
    held(a, "l", s("g", {}, s("line", { x1: 0, y1: 12, x2: 0, y2: -38, stroke: C.muted, "stroke-width": 2.5, "stroke-linecap": "round" }),
      s("path", { d: "M0 -38 L-20 -32 L0 -26 Z", fill: C.us })), "flag");
    const l = man(svg, 40, C.us), r = man(svg, 280, C.us, { flip: true });
    for (const [m, dx] of [[l, 50], [r, -50]]) {
      move(m.g, [[0.8, 0], [1.9, dx]], T);
      walk(m, [[0.8, 1.9]], T);
      act(m, [[2.1, "stand"], [2.4, "point"]], T);
    }
    above(a, star(9), 2.6, T, T);
    act(a, [[3.1, "flag"], [3.4, "flag+chest"]], T);
    return T;
  };

  // Каждые 2 дня — полоска
  S.stripe = (svg) => {
    const T = 5.4;
    ground(svg);
    const n = note(svg, 84, 40, { size: 64, stripes: 1, team: C.us });
    const st2 = stripe(64, 1);
    st2.setAttribute("stroke-dasharray", "60");
    seq(st2, "stroke-dashoffset", [[2.2, 60], [3.0, 0]], T);
    n.append(st2);
    days(svg, 232, 12, 2, T, { w: 28, start: 0.6, step: 0.7 });
    const m = man(svg, 170, C.us, { flip: true });
    above(m, star(8));
    const pen = held(m, "r", s("line", { x1: 0, y1: 0, x2: 0, y2: -9, stroke: C.text, "stroke-width": 3, "stroke-linecap": "round" }), "draw");
    show(pen, 1.8, 3.4, T);
    act(m, [[1.5, "stand"], [1.9, "draw"], [2.2, "draw"], [2.6, { rS: 124, rE: 12 }], [3.0, "draw"], [3.3, "draw"], [3.6, "hips"]], T);
    return T;
  };

  // Не на этаже, где учится большая часть группы
  S.floor = (svg) => {
    const T = 5.6;
    const fl = [112, 74, 36];  // верх этажей 1, 2, 3
    for (const y of fl) svg.append(s("rect", { x: 70, y, width: 170, height: 38, fill: "#171b22", stroke: C.wall, "stroke-width": 2 }));
    ["1", "2", "3"].forEach((t, i) => label(svg, 58, fl[i] + 24, t, C.muted, 12));
    // доска и группа на втором этаже
    svg.append(s("rect", { x: 78, y: 80, width: 24, height: 15, rx: 1.5, fill: "#2f5d46", stroke: "#6b5338", "stroke-width": 1.5 }));
    svg.append(s("path", { d: "M82 85 H96 M82 89 H92", stroke: "#cfe3d6", "stroke-width": 1, "stroke-linecap": "round" }));
    for (const x of [112, 128, 144, 160, 176]) man(svg, x, C.us, { scale: 0.4, y: fl[1] + 37, flip: true });
    man(svg, 210, C.us, { scale: 0.4, y: fl[0] + 37 });
    ground(svg);
    const n = note(svg, 0, 0, { size: 12, team: C.us });
    seqT(n, "translate", [[0, "268 60"], [0.4, "268 60"], [1.2, "216 90"], [2.4, "216 90"], [3, "268 60"], [3.6, "216 52"]], T);
    mark(svg, 200, 93, false, 1.3, 2.6, T, 10);
    mark(svg, 200, 55, true, 3.8, T, T, 10);
    const m = man(svg, 292, C.us, { flip: true, pose: "point" });
    act(m, [[2.5, "point"], [3, { rS: 110, rE: 10 }]], T);
    return T;
  };

  // Двигать ничего нельзя, кроме дверей
  S.no_move = (svg) => {
    const T = 7;
    ground(svg);
    // листочек целиком за шкафом: его видно, только когда шкаф отодвинут
    note(svg, 222, 100, { team: C.us });
    const box = s("g", {}, s("rect", { x: 220, y: 70, width: 54, height: 80, rx: 3, fill: "#5a4632" }),
      s("line", { x1: 247, y1: 74, x2: 247, y2: 146, stroke: "#3e2f21", "stroke-width": 2 }));
    move(box, [[1.5, 0], [2.2, 20]], T);
    svg.append(box);
    // за дверью — можно: дверь открывается
    note(svg, 52, 104, { team: C.us });
    svg.append(s("rect", { x: 40, y: 66, width: 6, height: 84, fill: C.wall }));
    const door = s("rect", { x: 46, y: 66, width: 34, height: 84, fill: "#3b4a63" });
    seq(door, "width", [[5.0, 34], [5.5, 6]], T);
    svg.append(door);
    const m = man(svg, 170, C.them);
    move(m.g, [[0.3, 0], [1.0, 16], [3.4, 16], [4.7, -70]], T);   // толкнул — шкаф отъехал, сам остался на месте
    walk(m, [[0.3, 1.0], [3.4, 4.7]], T);
    turn(m, [[0, false], [3.3, true]], T);
    act(m, [[1.0, "stand"], [1.3, "push"], [1.9, "push"], [2.7, "shrug"], [3.2, "shrug"], [3.4, "stand"],
      [4.7, "stand"], [5.0, "point"], [5.5, { rS: 62, rE: -25 }]], T);
    mark(svg, 238, 54, false, 2.4, 3.8, T);
    mark(svg, 62, 48, true, 5.5, T, T);
    return T;
  };

  // Узкое место: в щель между шкафом и стеной рука не пролезает — нельзя; на открытом месте — можно
  S.narrow = (svg) => {
    const T = 6;
    ground(svg);
    svg.append(s("rect", { x: 100, y: 60, width: 12, height: 90, fill: "#0b0d11" }));   // щель
    svg.append(s("rect", { x: 104, y: 110, width: 4, height: 14, fill: C.note }));      // листочек в глубине
    svg.append(s("rect", { x: 40, y: 60, width: 60, height: 90, rx: 3, fill: "#5a4632" }));
    svg.append(s("line", { x1: 70, y1: 64, x2: 70, y2: 146, stroke: "#3e2f21", "stroke-width": 2 }));
    wall(svg, 112, 40);
    const a = man(svg, 160, C.us, { flip: true });
    act(a, [[0.4, "stand"], [0.8, "point"], [1.1, { rS: 74, rE: 20 }], [1.4, "point"], [1.7, { rS: 74, rE: 20 }],
      [2.0, "point"], [2.4, "shrug"], [3.0, "shrug"], [3.3, "stand"]], T);
    mark(svg, 106, 38, false, 2.2, 3.4, T);
    // на открытом месте достать легко
    wall(svg, 292);
    note(svg, 276, 96, { team: C.us });
    const b = man(svg, 236, C.us);
    act(b, [[3.4, "stand"], [3.8, "point"]], T);
    mark(svg, 262, 46, true, 4.0, T, T);
    return T;
  };

  // Перепрятать — в тот же день (часы идут, пока несут листочек)
  S.same_day = (svg) => {
    const T = 6.6;
    ground(svg);
    clock(svg, 160, 36, 22, { from: 10, hours: 6, start: 0.2, end: 4.4, T });
    wall(svg, 18);
    wall(svg, 292);
    svg.append(s("rect", { x: 22, y: 92, width: 16, height: 16, fill: "none", stroke: C.muted, "stroke-dasharray": "3 3" }));
    show(note(svg, 22, 92, { team: C.us }), 0, 1.6, T);
    show(note(svg, 284, 92, { team: C.us }), 4.2, T, T);
    const m = man(svg, 72, C.us);
    above(m, badge("!", C.note), 0.6, 1.4, T);
    turn(m, [[0, true], [2.0, false]], T);
    move(m.g, [[2.1, 0], [3.8, 180]], T);
    walk(m, [[2.1, 3.8]], T);
    act(m, [[0.2, "stand"], [0.5, "think"], [1.2, "think"], [1.4, "point"], [1.8, "point"], [2.0, "hold"],
      [3.9, "hold"], [4.1, "point"], [4.5, "point"], [4.8, "hips"]], T);
    show(held(m, "r", note(svg, -8, -8, { team: C.us }), "hold"), 1.6, 4.2, T);
    mark(svg, 205, 36, true, 4.4, T, T);
    return T;
  };

  // Нельзя не пускать, если их больше
  S.let_in = (svg) => {
    const T = 6.4;
    ground(svg);
    doorway(svg, 165);
    const reds = [50, 78, 106].map((x) => man(svg, x, C.them));
    const b = man(svg, 196, C.us, { flip: true });
    act(b, [[0.3, "stand"], [0.6, "out"], [2.2, "out"], [2.5, "stand"], [3.1, "stand"], [3.4, "welcome"]], T);
    move(b.g, [[2.5, 0], [3.1, 52]], T);
    walk(b, [[2.5, 3.1]], T);
    mark(svg, 165, 50, false, 0.8, 2.4, T, 12);
    reds.forEach((r) => { move(r.g, [[3.5, 0], [4.7, 80]], T); walk(r, [[3.5, 4.7]], T); });
    mark(svg, 165, 50, true, 4.8, T, T, 12);
    return T;
  };

  // Нельзя врываться, если вас столько же или меньше
  S.no_burst = (svg) => {
    const T = 5.4;
    ground(svg);
    doorway(svg, 160);
    const r1 = man(svg, 206, C.them, { flip: true });
    man(svg, 238, C.them, { flip: true, pose: "hips" });
    act(r1, [[0.6, "stand"], [0.9, "stop"], [3.2, "stop"], [3.5, "stand"]], T);
    for (const x of [78, 106]) {
      const m = man(svg, x, C.us);
      move(m.g, [[0.4, 0], [1.0, 26], [2.8, 26], [3.4, 0]], T);
      walk(m, [[0.4, 1.0], [2.8, 3.4]], T);
    }
    mark(svg, 160, 52, false, 1.1, 3.4, T, 12);
    return T;
  };

  // +1 за каждый день, когда листочек не найден
  S.day_plus = (svg) => {
    const T = 6;
    ground(svg);
    wall(svg, 18);
    note(svg, 22, 92, { team: C.us });
    // часы идут по часу, подпись показывает время; прошли сутки, листочек цел — +1
    const from = 8, hours = 24, start = 0.4, end = 4.0, dt = (end - start) / hours;
    clock(svg, 196, 52, 32, { from, hours, start, end, T, byHour: true });
    for (let i = 0; i <= hours; i++) {
      const t = label(svg, 196, 106, `${(from + i) % 24}:00`, C.text, 14, 700);
      const on = start + i * dt;
      seq(t, "opacity", i === hours ? [[0, 0], [on, 1]] : i === 0 ? [[0, 1], [on + dt, 0]] : [[0, 0], [on, 1], [on + dt, 0]], T, true);
    }
    const times = [end];
    times.forEach((t) => pop(svg, 30, 80, P("day"), C.ok, t, T));
    const a = man(svg, 84, C.us, { pose: "hips" });
    act(a, times.flatMap((t) => [[t, "hips"], [t + 0.2, "up"], [t + 0.9, "up"], [t + 1.1, "hips"]]), T);
    return T;
  };

  // Очки за найденный чужой листочек
  S.found = (svg) => {
    const T = 5;
    ground(svg);
    wall(svg, 294);
    const n = note(svg, 286, 92, { team: C.them });
    seq(n, "opacity", [[2.3, 1], [2.45, 0.3], [2.6, 1], [2.75, 0.3], [2.9, 1]], T);
    const b = man(svg, 60, C.us, { pose: "search" });
    above(b, badge("?"), 0, 2.3, T);
    above(b, badge("!", C.note), 2.3, T, T);
    move(b.g, [[0.2, 0], [2.1, 196]], T);
    walk(b, [[0.2, 2.1]], T);
    act(b, [[2.3, "search"], [2.6, "up"]], T);
    hop(b.g, [2.7, 3.1], T, 10);
    pop(svg, 206, 64, P("found"), C.ok, 2.6, T, 24);
    return T;
  };

  // −1 за смену дежурного
  S.swap_duty = (svg) => {
    const T = 4.4;
    ground(svg);
    const m1 = man(svg, 116, C.us), m2 = man(svg, 204, C.us, { flip: true });
    const st = place(svg, star(9), 0, 0);
    seqT(st, "translate", [[0.8, "116 50"], [1.3, "160 30"], [1.8, "204 50"]], T);
    act(m1, [[0.5, "stand"], [0.8, "hold"], [1.6, "hold"], [1.9, "stand"]], T);
    act(m2, [[1.6, "stand"], [1.9, "chest"]], T);
    pop(svg, 240, 52, P("duty_change"), C.bad, 1.9, T, 24);
    return T;
  };

  // Штраф за смену позиции листочка
  S.move_note = (svg) => {
    const T = 5;
    ground(svg);
    wall(svg, 40);
    wall(svg, 276);
    svg.append(s("rect", { x: 50, y: 92, width: 16, height: 16, fill: "none", stroke: C.muted, "stroke-dasharray": "3 3" }));
    show(note(svg, 50, 92, { team: C.us }), 0, 1.0, T);
    show(note(svg, 266, 92, { team: C.us }), 3.0, T, T);
    const c = man(svg, 90, C.us);
    turn(c, [[0, true], [1.3, false]], T);
    move(c.g, [[1.4, 0], [2.6, 142]], T);
    walk(c, [[1.4, 2.6]], T);
    act(c, [[0.4, "stand"], [0.7, "point"], [1.1, "hold"], [2.6, "hold"], [2.8, "point"], [3.2, "point"], [3.5, "stand"]], T);
    show(held(c, "r", note(svg, -8, -8, { team: C.us }), "hold"), 1.0, 3.0, T);
    pop(svg, 232, 50, P("move"), C.bad, 3.1, T, 24);
    return T;
  };

  // Фото каждого действия — администратору
  S.photo_actions = (svg) => {
    const T = 6.8;
    ground(svg);
    const p = man(svg, 40, C.us, { pose: "phone" });
    held(p, "r", phone(), "phone");
    const a = man(svg, 288, C.admin, { flip: true, pose: "hold", tie: true });
    held(a, "r", phone(C.text), "hold");
    const icons = [
      (g) => { note(g, -10, -11, { size: 20, stripes: 2, team: C.us }); },
      (g) => {
        note(g, 0, -9, { size: 16, team: C.us });
        g.append(s("path", { d: "M-15 6 Q-10 -12 -2 -6", fill: "none", stroke: C.text, "stroke-width": 2, "stroke-dasharray": "3 2" }));
      },
      (g) => {
        note(g, -14, -10, { size: 18, team: C.them });
        g.append(s("text", { x: 11, y: 8, fill: C.note, "font-size": 18, "font-weight": 800, "text-anchor": "middle", "font-family": FONT }, "!"));
      },
    ];
    [100, 158, 216].forEach((cx, i) => {
      const at = 0.6 + i * 1.3;
      const frame = s("g", { transform: `translate(${cx} 64)` },
        s("rect", { x: -24, y: -20, width: 48, height: 40, rx: 4, fill: "#e8eaed" }),
        s("rect", { x: -20, y: -16, width: 40, height: 32, fill: "#2a3140" }));
      icons[i](frame);
      const fly = 4.3 + i * 0.12;   // по очереди, быстро
      move(frame, [[fly, 0], [fly + 0.35, 255 - cx, 36]], T);
      seqT(frame, "scale", [[fly, "1"], [fly + 0.35, "0.15"]], T);
      show(frame, at, fly + 0.4, T);
      svg.append(frame);
      flash(svg, at, T);
    });
    above(a, s("g", {}, mark(svg, 0, 0, true, 5.1, T, T, 11)));
    return T;
  };

  // Фото — доказательство
  S.proof = (svg) => {
    const T = 5;
    ground(svg);
    const card = s("g", { transform: "translate(112 30) rotate(-5 48 38)" },
      s("rect", { width: 96, height: 76, rx: 4, fill: "#e8eaed" }),
      s("rect", { x: 8, y: 8, width: 80, height: 52, fill: "#2a3140" }));
    note(card, 36, 20, { size: 24, stripes: 2, team: C.us });
    svg.append(card);
    const p = man(svg, 56, C.us);
    act(p, [[0.3, "stand"], [0.6, "point"]], T);
    const a = man(svg, 262, C.admin, { flip: true, pose: "lhip", tie: true });
    act(a, [[0.9, "lhip"], [1.2, "lhip+point"]], T);
    seqT(a.head, "translate", [[1.8, "0 0"], [2.0, "0 3"], [2.2, "0 0"], [2.4, "0 3"], [2.6, "0 0"]], T);
    mark(svg, 196, 100, true, 1.9, T, T, 15);
    return T;
  };

  // Полоска не добавлена вовремя — команда выбывает
  S.stripe_miss = (svg) => {
    // команда стоит справа; дни идут, а полоски нет; только на третий день дежурный идёт к листочку — поздно
    const T = 6.6;
    ground(svg);
    wall(svg, 28);
    note(svg, 38, 66, { size: 34, stripes: 1, team: C.us });
    days(svg, 120, 12, 3, T, { w: 30, gap: 8, start: 0.5, step: 0.8 });
    const duty = man(svg, 236, C.us, { pose: "hips", flip: true });
    above(duty, star(8));
    const mate = man(svg, 272, C.us, { pose: "hips" });
    move(duty.g, [[2.3, 0], [3.5, -150]], T);
    walk(duty, [[2.3, 3.5]], T);
    act(duty, [[3.5, "hips"], [3.8, "draw"], [4.1, "draw"], [4.4, "shrug"]], T);
    mark(svg, 55, 52, false, 4.0, T, T, 12);
    for (const m of [duty, mate]) recolor(m, [[4.3, C.us], [4.7, C.grey]], T);
    act(mate, [[4.3, "hips"], [4.6, "down"]], T);
    pop(svg, 160, 74, P("lose"), C.bad, 4.6, T, 24);
    return T;
  };

  // Выбывшая команда больше не ищет
  S.out = (svg) => {
    const T = 4.6;
    ground(svg);
    wall(svg, 294);
    note(svg, 286, 92, { team: C.them });
    const m = man(svg, 120, C.grey, { pose: "search" });
    move(m.g, [[0.2, 0], [1.3, 60]], T);
    walk(m, [[0.2, 1.3]], T);
    const icon = above(m, s("g", {}, badge("mag", C.muted)));
    const no = icon.appendChild(banSign(13));
    popIn(no, 1.4, T, T);
    act(m, [[1.6, "search"], [1.9, "down"]], T);
    man(svg, 60, C.grey, { pose: "down" });
    return T;
  };

  // Нашли листочек — команда выбывает; в варианте с очками всплывает штраф за выбывание
  const loseScene = (withPoints) => (svg) => {
    const T = 6.8;
    ground(svg);
    wall(svg, 28);
    show(note(svg, 32, 92, { team: C.us }), 0, 1.95, T);
    const us = [140, 172].map((x) => man(svg, x, C.us, { pose: "hips" }));
    const r = man(svg, 300, C.them);
    move(r.g, [[0, 0], [1.6, -230], [2.7, -230], [4.2, 0]], T);
    walk(r, [[0, 1.6], [2.7, 4.2]], T);
    turn(r, [[0, true], [2.6, false]], T);
    act(r, [[1.6, "stand"], [1.8, "point"], [2.0, "point"], [2.3, "reach"]], T);
    show(held(r, "r", note(svg, -8, -16, { team: C.us }), "reach"), 1.95, T, T);
    us.forEach((m, i) => {
      recolor(m, [[2.2, C.us], [2.6, C.grey]], T);
      seqT(m.head, "translate", [[2.3, "0 0"], [2.6, "0 3"]], T);
      act(m, [[2.2, "hips"], [2.5, "down"]], T);
    });
    if (withPoints) pop(svg, 156, 44, P("lose"), C.bad, 2.6, T, 26);
    return T;
  };
  S.lose = loseScene(false);
  S.lose_points = loseScene(true);

  // Осталась одна команда; в варианте с очками всплывает её бонус
  const lastScene = (withPoints) => (svg) => {
    const T = 6;
    ground(svg);
    const teams = [[C.us, [58, 86]], [C.them, [146, 174]], [C.green, [234, 262]]]
      .map(([c, xs]) => xs.map((x) => [man(svg, x, c), c]));
    teams[1].forEach(([m, c]) => { recolor(m, [[0.9, c], [1.3, C.grey]], T); act(m, [[0.9, "stand"], [1.3, "down"]], T); });
    teams[2].forEach(([m, c]) => { recolor(m, [[1.9, c], [2.3, C.grey]], T); act(m, [[1.9, "stand"], [2.3, "down"]], T); });
    teams[0].forEach(([m]) => { act(m, [[3.0, "stand"], [3.3, "up"]], T); hop(m.g, [3.4, 3.9], T, 10); });
    if (withPoints) pop(svg, 72, 46, P("last_team"), C.ok, 3.3, T, 24);
    return T;
  };
  S.last_points = lastScene(true);

  // Игра заканчивается, когда остаётся одна команда: по одному на команду, выбывшие по-разному
  // расстраиваются, последний оглядывается, понимает, что остался один, и радуется,
  // а выбывшие поворачиваются к нему и поздравляют
  S.last_one = (svg) => {
    const T = 6.6;
    ground(svg);
    const bend = (m, list) => seqT(m.upper, "rotate", list.map(([t, a]) => [t, `${a} 0 -34`]), T);
    const red = man(svg, 64, C.them);
    const blue = man(svg, 128, C.us);
    const green = man(svg, 192, C.green);
    const yellow = man(svg, 256, C.sun);
    // зелёные: хватаются за голову
    recolor(green, [[0.7, C.green], [1.0, C.grey]], T);
    act(green, [[0.7, "stand"], [1.0, "scratch"], [2.0, "scratch"], [2.3, "down"], [4.7, "down"], [5.0, "welcome"]], T);
    // жёлтые: разводят руками
    recolor(yellow, [[1.6, C.sun], [1.9, C.grey]], T);
    act(yellow, [[1.6, "stand"], [1.9, "shrug"], [2.8, "shrug"], [3.1, "down"], [4.7, "down"], [5.0, "welcome"]], T);
    // красные: опускают руки и сникают
    recolor(red, [[2.5, C.them], [2.8, C.grey]], T);
    act(red, [[2.5, "stand"], [2.8, "down"], [4.7, "down"], [5.0, "welcome"]], T);
    bend(red, [[2.8, 0], [3.1, 16], [4.4, 16], [4.7, 0]]);
    // синие оглядываются и понимают, что остались одни
    turn(blue, [[0, false], [3.5, true], [3.9, false]], T);
    above(blue, badge("!", C.note), 4.1, 4.8, T);
    act(blue, [[3.1, "stand"], [3.4, "search"], [4.0, "search"], [4.2, "stand"], [4.4, "lup"]], T);
    hop(blue.g, [4.4, 4.8], T, 8);
    // выбывшие поворачиваются к ним и поздравляют
    for (const m of [green, yellow]) turn(m, [[0, false], [4.6, true]], T);
    return T;
  };

  // Не более 15 дней
  S.days15 = (svg) => {
    const T = 7;
    ground(svg);
    days(svg, 93, 6, 15, T, { cols: 5, w: 22, gap: 6, start: 0.3, step: 0.2 });
    const flag = s("g", { transform: "translate(152 100)" },
      s("line", { x1: 0, y1: 0, x2: 0, y2: 50, stroke: C.muted, "stroke-width": 2.5 }),
      s("rect", { x: 0, y: 0, width: 22, height: 14, fill: C.text }),
      s("rect", { x: 0, y: 0, width: 5.5, height: 7, fill: "#15181e" }), s("rect", { x: 11, y: 0, width: 5.5, height: 7, fill: "#15181e" }),
      s("rect", { x: 5.5, y: 7, width: 5.5, height: 7, fill: "#15181e" }), s("rect", { x: 16.5, y: 7, width: 5.5, height: 7, fill: "#15181e" }));
    show(flag, 3.6, T, T);
    svg.append(flag);
    for (const [c, xs] of [[C.us, [34, 72]], [C.them, [248, 286]]]) {
      for (const x of xs) {
        const m = man(svg, x, c);
        act(m, [[3.9, "stand"], [4.2, "shrug"]], T);
        above(m, badge("?", C.muted), 4.3, T, T);
      }
    }
    return T;
  };

  // Места по очкам: строчная таблица. Очки набираются (полоска заполняется, счётчик растёт),
  // строки сразу переставляются по текущим очкам. В конце — места 1, 1, 3, 4: значки первого
  // места загораются, у обоих победителей звёзды над головой
  S.score = (svg) => {
    const T = 6.4;
    ground(svg);
    const ROW = 26, TOP = 22, X = 16, W = 160, BAR = 64;
    const START = 0.3, END = 2.6, STEPS = 23;
    const MAX = 32;
    const medal = { 1: "#f5b84b", 3: "#d08a52", 4: C.muted };
    // цвет, итоговые очки, место, как набирает (доля от итога в момент u ∈ [0, 1])
    const teams = [
      [C.green, 20, 3, (u) => Math.min(1, u * 2)],          // быстро в начале, потом стоит
      [C.us, 32, 1, (u) => u],                              // ровно
      [C.sun, 14, 4, (u) => Math.min(1, u * 3.2)],          // рывок в самом начале
      [C.them, 32, 1, (u) => u * u],                        // догоняет к концу
    ];
    const times = Array.from({ length: STEPS + 1 }, (_, k) => START + (END - START) * k / STEPS);
    const value = (team, k) => Math.round(team[1] * team[3](k / STEPS));
    // место строки в каждый момент: по текущим очкам, при равенстве — по исходному порядку
    const order = times.map((_, k) => teams.map((t, i) => i)
      .sort((a, b) => value(teams[b], k) - value(teams[a], k) || a - b));
    const pos = (i, k) => order[k].indexOf(i);

    teams.forEach((team, i) => {
      const [color, final, rank] = team;
      const row = s("g", { transform: `translate(${X} ${TOP})` },
        s("rect", { width: W, height: ROW - 4, rx: 5, fill: C.panel }));
      seqT(row, "translate", times.map((t, k) => [t, `0 ${pos(i, k) * ROW}`]), T);

      // место: в конце номер, у первых мест значок загорается
      const placeEl = s("g", { transform: "translate(14 11)" },
        s("circle", { r: 8, fill: rank === 1 ? medal[1] : "none", "fill-opacity": rank === 1 ? 0.25 : 0,
          stroke: medal[rank], "stroke-width": 2 }),
        s("text", { y: 4, fill: medal[rank], "font-size": 11, "font-weight": 800, "text-anchor": "middle", "font-family": FONT }, String(rank)));
      popIn(placeEl, END + 0.2, T, T);
      if (rank === 1) {
        const glow = s("circle", { r: 12, fill: medal[1], opacity: 0 });
        seq(glow, "opacity", [[END + 0.5, 0], [END + 0.8, 0.45], [END + 1.3, 0.15], [END + 1.8, 0.45], [END + 2.3, 0.15]], T);
        placeEl.prepend(glow);
      }
      row.append(placeEl);

      row.append(s("circle", { cx: 36, cy: 11, r: 6, fill: color }));     // кружок команды
      row.append(s("rect", { x: 50, y: 7, width: BAR, height: 8, rx: 4, fill: C.line }));
      const bar = s("rect", { x: 50, y: 7, width: 0, height: 8, rx: 4, fill: color });
      seq(bar, "width", times.map((t, k) => [t, (BAR * value(team, k) / MAX).toFixed(1)]), T);
      row.append(bar);

      // счётчик очков: по цифре на шаг, видна одна
      times.forEach((t, k) => {
        if (k > 0 && value(team, k) === value(team, k - 1)) return;
        let next = k + 1;
        while (next <= STEPS && value(team, next) === value(team, k)) next += 1;
        const txt = s("text", { x: W - 10, y: 15, fill: C.text, "font-size": 12, "font-weight": 800, "text-anchor": "end",
          "font-family": FONT }, String(value(team, k)));
        const off = next <= STEPS ? times[next] : null;
        seq(txt, "opacity", off == null ? [[0, k === 0 ? 1 : 0], [t, 1]] : [[0, k === 0 ? 1 : 0], [t, 1], [off, 0]], T, true);
        row.append(txt);
      });
      svg.append(row);
    });

    // команды справа: победители (оба первых места) радуются, над головой звезда
    [[C.us, 1], [C.them, 1], [C.green, 3], [C.sun, 4]].forEach(([color, rank], i) => {
      const m = man(svg, 210 + i * 32, color);
      if (rank === 1) {
        act(m, [[END + 0.3, "stand"], [END + 0.6, "up"]], T);
        hop(m.g, [END + 0.7, END + 1.1], T, 8);
        above(m, star(8), END + 0.5, T, T);
      } else {
        act(m, [[END + 0.3, "stand"], [END + 0.6, rank === 3 ? "hips" : "shrug"]], T);
      }
    });
    return T;
  };

  S.idea = (svg) => {
    const T = 3;
    ground(svg);
    const m = man(svg, 160, C.us);
    act(m, [[0.3, "stand"], [0.6, "think"]], T);
    above(m, badge("!", C.note), 0.7, T, T);
    return T;
  };

  /** Новый SVG со сценой; неизвестное имя — сцена idea. */
  function render(name) {
    const svg = s("svg", { viewBox: "0 0 320 180", class: "scene", role: "img", "aria-hidden": "true" });
    const root = s("g");
    svg.append(root);
    const T = (S[name] || S.idea)(root);
    show(root, 0, T, T);  // мягкий переход между циклами
    try {
      if (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches) {
        svg.pauseAnimations();
        svg.setCurrentTime(T * 0.7);
      }
    } catch (_) { /* старый движок */ }
    return svg;
  }

  /** Значения очков из config.yaml, чтобы всплывающие числа совпадали с правилами. */
  function setPoints(points) {
    for (const [k, v] of Object.entries(points || {})) if (Number.isFinite(v)) PTS[k] = v;
  }

  return { render, setPoints, names: Object.keys(S) };
})();
