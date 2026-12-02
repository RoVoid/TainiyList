"use strict";

const tg = window.Telegram && window.Telegram.WebApp;
if (tg) {
  tg.ready();
  tg.expand();
  try { tg.setHeaderColor("#0d0f13"); tg.setBackgroundColor("#0d0f13"); } catch (_) { /* старые клиенты */ }
}

const initData = (tg && tg.initData) || "";
// Открыто кнопкой из лобби (t.me/бот?startapp=...) — это всегда регистрация, даже у админа
const fromLobby = Boolean(tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param);
const view = document.getElementById("view");

let state = null;
let tab = null;           // "panel" (только админ) | "player" | "rules"
let busy = false;
let durationChoice = null;

// Черновик новой команды: переживает перерисовки
let draftName = "";
const picked = new Set();
let pickerSearch = "";

setupFullscreen();

// ---------- утилиты ----------

/** Безопасная сборка DOM: текст всегда через textContent, никакого innerHTML. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

/**
 * Разметка Telegram (b, i, u, s, code, pre, a, blockquote, tg-spoiler) → безопасный DOM.
 * Разрешённые теги пересобираются заново, всё остальное становится обычным текстом;
 * атрибуты не копируются (кроме проверенной http-ссылки).
 */
const TG_TAGS = { b: "b", strong: "b", i: "i", em: "i", u: "u", ins: "u", s: "s", strike: "s", del: "s",
  code: "code", pre: "pre", blockquote: "blockquote", "tg-spoiler": "span", a: "a" };

function tgHtml(html) {
  const doc = new DOMParser().parseFromString(`<body>${html || ""}</body>`, "text/html");
  const walk = (node) => {
    const out = [];
    for (const n of node.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) { out.push(document.createTextNode(n.textContent)); continue; }
      if (n.nodeType !== Node.ELEMENT_NODE) continue;
      const name = n.tagName.toLowerCase();
      if (name === "br") { out.push(document.createTextNode("\n")); continue; }
      const tag = TG_TAGS[name];
      if (!tag) { out.push(...walk(n)); continue; }
      const el = document.createElement(tag);
      if (name === "tg-spoiler") {
        el.className = "spoiler";
        el.addEventListener("click", () => el.classList.add("shown"));
      }
      if (tag === "a") {
        const href = n.getAttribute("href") || "";
        if (/^https?:\/\//i.test(href)) {
          el.href = href;
          el.addEventListener("click", (e) => {
            if (tg && tg.openLink) { e.preventDefault(); tg.openLink(href); }
          });
          el.target = "_blank";
          el.rel = "noopener noreferrer";
        }
      }
      el.append(...walk(n));
      out.push(el);
    }
    return out;
  };
  return h("div", { class: "tg-text" }, walk(doc.body));
}

/** Сервер присылает отчёты с HTML-разметкой для Telegram; здесь показываем только текст. */
function plain(html) {
  return new DOMParser().parseFromString(html || "", "text/html").body.textContent || "";
}

function fmtLeft(sec) {
  sec = Math.max(0, Math.floor(sec));
  const d = Math.floor(sec / 86400), hh = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
  return [d && `${d} д`, hh && `${hh} ч`, (m || !(d || hh)) && `${m} мин`].filter(Boolean).join(" ");
}

/** Коротко для плитки: «5ч 59м», «2д 3ч». */
function fmtShort(sec) {
  sec = Math.max(0, Math.floor(sec));
  const d = Math.floor(sec / 86400), hh = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
  return d ? `${d}д ${hh}ч` : hh ? `${hh}ч ${m}м` : `${m}м`;
}

function fmtTime(ts) {
  return new Date(ts * 1000).toLocaleString("ru-RU", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });
}

let toastTimer;
function toast(text, error = false) {
  const el = document.getElementById("toast");
  el.textContent = plain(text);
  el.classList.toggle("error", error);
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), error ? 5000 : 3500);
}

function haptic(type) {
  try { tg && tg.HapticFeedback.notificationOccurred(type); } catch (_) { /* нет поддержки */ }
}

/** На компьютере (Telegram Desktop, macOS, веб) — кнопка «во весь экран». */
function setupFullscreen() {
  const btn = document.getElementById("fullscreen");
  const desktop = tg && ["tdesktop", "macos", "weba", "webk", "web", "unigram"].includes(tg.platform);
  if (!desktop || !tg.requestFullscreen || !tg.isVersionAtLeast || !tg.isVersionAtLeast("8.0")) return;
  btn.hidden = false;
  btn.addEventListener("click", () => {
    try { tg.isFullscreen ? tg.exitFullscreen() : tg.requestFullscreen(); } catch (_) { /* не поддерживается */ }
  });
}

function confirmDialog(text) {
  return new Promise((resolve) => {
    if (tg && tg.showConfirm) {
      try { tg.showConfirm(text, resolve); return; } catch (_) { /* старый клиент */ }
    }
    resolve(window.confirm(text));
  });
}

// ---------- API ----------

/**
 * Адрес сервера бота. Страница может лежать на GitHub Pages, а сервер — за временным туннелем
 * https://<поддомен>.trycloudflare.com. Поддомен приходит в ссылке: из лобби — start_param
 * (t.me/бот?startapp=<поддомен>), из кнопки меню — ?api=<поддомен>. Принимаем только поддомен
 * trycloudflare.com, чтобы ссылка не могла увести данные Telegram на чужой сайт.
 * Без поддомена в ссылке (например, «Открыть» в профиле бота) — последний поддомен, который
 * страница видела на этом устройстве, иначе тот же адрес, с которого открыта страница.
 */
const KEY_RE = /^[a-z0-9]+(-[a-z0-9]+)+$/;
const validKey = (k) => typeof k === "string" && KEY_RE.test(k) && k.length <= 63;
const API_KEY = (() => {
  const linked = (tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param)
    || new URLSearchParams(location.search).get("api") || "";
  if (validKey(linked)) {
    try { localStorage.setItem("botKey", linked); } catch (_) { /* хранилище недоступно */ }
    return linked;
  }
  try {
    const saved = localStorage.getItem("botKey");
    if (validKey(saved) && !location.hostname.endsWith(".trycloudflare.com")) return saved;
  } catch (_) { /* хранилище недоступно */ }
  return "";
})();
const API = API_KEY ? `https://${API_KEY}.trycloudflare.com` : "";

const OFFLINE = "Бот сейчас выключен\nРегистрация и игра откроются, когда он запустится";
// Страница не с сервера бота и адреса бота нет: открыли не той кнопкой
const NO_ADDRESS = "Не знаю, где сейчас бот\nЕсли он запущен, открой приложение кнопкой «Игра» или «Панель» в личке с ботом";
let offlineDetail = "";   // что именно не получилось, мелким шрифтом

async function api(path, data) {
  let res;
  try {
    res = await fetch(API + path, {
      method: data ? "POST" : "GET",
      headers: { "X-Init-Data": initData, "Content-Type": "application/json" },
      body: data ? JSON.stringify(data) : undefined,
    });
  } catch (e) {
    offlineDetail = `${API_KEY || location.host}: нет связи`;
    throw new Error(API ? OFFLINE : NO_ADDRESS);   // туннель не отвечает: бот выключен
  }
  let json = null;
  try { json = await res.json(); } catch (_) { /* не JSON */ }
  // Не JSON: страница лежит на GitHub Pages, а бот не отвечает (или адрес бота неизвестен)
  if (!json) {
    offlineDetail = `${API_KEY || location.host}: ответ ${res.status}`;
    throw new Error(API ? OFFLINE : NO_ADDRESS);
  }
  if (!res.ok) throw new Error(json.error || `Ошибка ${res.status}`);
  return json;
}

let stateJson = "";

async function load() {
  try {
    state = await api("/api/state");
    stateJson = JSON.stringify(state);
    if (!tab || tab === "offline" || (tab === "panel" && !state.me.admin)) tab = state.me.admin && !fromLobby ? "panel" : "player";
    render();
  } catch (e) {
    if (state && !state.offline) { toast(e.message, true); return; }   // данные уже на экране
    if (await loadOffline(e.message)) return;
    view.classList.add("single");
    view.replaceChildren(h("div", { class: "card" }, h("p", { style: "white-space: pre-line" }, e.message),
      !initData && h("p", { class: "muted small" }, "Страница работает только внутри Telegram.")));
  }
}

/**
 * Бот выключен: правила берём из копии rules.json рядом со страницей (её пишет бот при запуске),
 * остальные вкладки недоступны. Опрос сервера продолжается, и, как только бот запустится,
 * страница сама переключится на обычный режим.
 */
async function loadOffline(reason) {
  try {
    const res = await fetch(`rules.json?v=${window.ASSET_V || ""}`);
    if (!res.ok) return false;
    const rules = await res.json();
    if (!rules || !Array.isArray(rules.sections)) return false;
    state = { offline: reason, me: { admin: false }, game: null, rules };
    stateJson = "";
    // Без бота полезны только правила; но если адрес бота неизвестен, сначала объясняем, как открыть
    if (!tab || tab === "panel" || tab === "player") tab = API ? "rules" : "offline";
    render();
    return true;
  } catch (_) {
    return false;
  }
}

/** Действие с сервером. onDone вызывается при успехе до перерисовки. */
async function act(path, data, confirmText, onDone) {
  if (busy) return;
  if (confirmText && !(await confirmDialog(confirmText))) return;
  busy = true;
  document.querySelectorAll(".btn").forEach((b) => (b.disabled = true));
  try {
    const r = await api(path, data || {});
    if (r.message) toast(r.message);
    haptic("success");
    if (onDone) onDone();
    await load();
  } catch (e) {
    toast(e.message, true);
    haptic("error");
  } finally {
    busy = false;
    document.querySelectorAll(".btn").forEach((b) => (b.disabled = false));
  }
}

// ---------- общая отрисовка ----------

function render() {
  const g = state.game;
  const pill = document.getElementById("stage");
  pill.className = "pill";
  if (state.offline) pill.textContent = API ? "бот выключен" : "нет связи с ботом";
  else if (!g) pill.textContent = "нет игры";
  else if (g.stage === "registration" && g.open) { pill.textContent = "регистрация"; pill.classList.add("open"); }
  else if (g.stage === "registration") pill.textContent = "регистрация закрыта";
  else { pill.textContent = `игра №${g.number}`; pill.classList.add("play"); }

  // Вкладки: «Панель» есть только у админа; «Игра» — регистрация, админ тоже может играть
  const tabs = state.offline ? [["offline", "Игра"], ["rules", "Правила"]]
    : state.me.admin
    ? [["panel", "Панель"], ["player", "Игра"], ["rules", "Правила"]]
    : [["player", state.game && state.game.stage === "distribution" ? "Игра" : "Регистрация"], ["rules", "Правила"]];
  const nav = document.getElementById("tabs");
  nav.hidden = false;
  nav.replaceChildren(...tabs.map(([key, label]) => h("button", {
    class: `tab${key === tab ? " active" : ""}`,
    onclick: () => { tab = key; render(); window.scrollTo(0, 0); },
  }, label)));
  document.getElementById("mode").textContent = state.me.admin ? "админ" : "";

  const views = { panel: panelView, player: playerView, rules: rulesView, offline: offlineView };
  const cols = views[tab]().filter((c) => c.flat(Infinity).some(Boolean));
  // Две колонки: на широком экране стоят рядом, на телефоне — одна под другой
  view.classList.toggle("single", cols.length < 2 && tab !== "rules");
  view.dataset.tab = tab;
  view.replaceChildren(...cols.map((c) => h("div", { class: "col" }, c)));
}

/** «1 очко», «3 очка», «−5 очков» */
function fmtPoints(n, sign = false) {
  const a = Math.abs(n) % 100, b = a % 10;
  const word = b === 1 && a !== 11 ? "очко" : b >= 2 && b <= 4 && (a < 12 || a > 14) ? "очка" : "очков";
  const num = (sign && n > 0 ? "+" : "") + String(n).replace("-", "−");
  return `${num} ${word}`;
}

function teamCard(t, g, actions, extra) {
  const winner = g.winner === t.name && g.stage === "distribution";
  const scored = t.points != null;
  const inHead = actions && !Array.isArray(actions);   // одна кнопка — в строке названия
  return h("div", { class: `team${t.lost ? " lost" : ""}${t.members.some((m) => m.me) ? " mine" : ""}` },
    h("div", { class: "team-head" },
      h("div", { class: "team-name" },
        t.place && h("span", { class: `place p${t.place}` }, t.place),
        t.name,
        t.lost && h("span", { class: "tag" }, t.lost_reason === "stripe" ? "выбыла: полоска" : "выбыла"),
        winner && h("span", { class: "tag win" }, "последняя")),
      inHead ? actions : scored ? h("span", { class: "score" }, fmtPoints(t.points))
        : h("span", { class: "count" }, `${t.members.length}/${g.max_team}`)),
    h("div", { class: "members" }, t.members.map((m, i) => [
      i ? ", " : "",
      h("span", { class: m.me ? "me" : "" }, m.name, m.faculty ? ` · ${m.faculty}` : ""),
    ])),
    actions && !inHead && h("div", { class: "team-actions" }, actions),
    extra);
}

// ---------- панель админа ----------

function panelView() {
  const g = state.game;
  return g ? [[gameCard(g), teamsCard(g)], [messagesCard()]] : [[newGameCard()], [messagesCard()]];
}

function newGameCard() {
  if (!state.lobbies.length) {
    return h("div", { class: "card" }, h("h2", {}, "Новая игра"),
      h("p", {}, "Бот пока не знает ни одной группы для лобби"),
      h("p", { class: "muted small" }, "Добавьте бота в группу или напишите там любую команду боту, потом обновите панель"),
      h("div", { class: "row" }, h("button", { class: "btn", onclick: load }, "Обновить")));
  }
  durationChoice = durationChoice || state.default_duration;
  const presets = ["1h", "6h", "1d", "2d"];
  const custom = h("input", { "data-keep": true, placeholder: "своё: 1d 3h", value: presets.includes(durationChoice) ? "" : durationChoice,
    oninput: (e) => { durationChoice = e.target.value; chips.querySelectorAll(".chip").forEach((c) => c.classList.remove("active")); } });
  const chips = h("div", { class: "chips" }, presets.map((p) => h("button", {
    class: `chip${p === durationChoice ? " active" : ""}`,
    onclick: (e) => {
      durationChoice = p;
      custom.value = "";
      chips.querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === e.currentTarget));
    },
  }, p)));
  const lobby = h("select", {}, state.lobbies.map((l) => h("option", { value: l.id }, l.title)));
  maxChoice = maxChoice || state.default_max_team;
  const size = stepper(maxChoice, state.min_team, 30, (v) => { maxChoice = v; render(); });

  return h("div", { class: "card" }, h("h2", {}, "Новая игра"),
    h("label", {}, "Длительность регистрации"), chips, h("div", { style: "height:8px" }), custom,
    h("label", {}, "Человек в команде, максимум"), size,
    h("label", {}, "Лобби"), lobby,
    h("div", { class: "row" }, h("button", {
      class: "btn primary",
      onclick: () => act("/api/admin/begin", { duration: durationChoice, lobby: Number(lobby.value), max_team: maxChoice }),
    }, "Открыть регистрацию")));
}

let maxChoice = null;

/** Число с кнопками − и + */
function stepper(value, min, max, onChange) {
  return h("div", { class: "stepper" },
    h("button", { class: "btn small", disabled: value <= min, onclick: () => onChange(value - 1) }, "−"),
    h("b", {}, value),
    h("button", { class: "btn small", disabled: value >= max, onclick: () => onChange(value + 1) }, "+"));
}

function gameCard(g) {
  const players = g.teams.reduce((n, t) => n + t.members.length, 0);
  const stat = (value, label) => h("div", { class: "stat" }, h("b", {}, value), h("span", {}, label));
  const dayLeft = g.next_day_at && !g.over && g.days_done < g.max_days ? fmtShort(g.next_day_at - Date.now() / 1000) : "—";
  const stats = g.stage === "distribution"
    ? [stat(g.active, "в игре"), stat(`${g.days_done}/${g.max_days}`, "сутки"), stat(dayLeft, "до конца суток")]
    : [stat(g.teams.length, "команд"), stat(players, "игроков"),
      stat(g.open ? fmtShort(g.ends_at - Date.now() / 1000) : "—", "до конца")];

  const finishText = `Завершить игру №${g.number} и подвести итоги по очкам?\nГруппы команд будут удалены`;

  return h("div", { class: "card" }, h("h2", {}, `Игра №${g.number}`, g.lobby && ` · ${g.lobby}`),
    h("div", { class: "stats" }, stats),
    g.stage === "distribution" && g.winner && h("p", {}, "Осталась одна команда: ", h("b", {}, g.winner)),
    g.stage === "registration" && h("div", { class: "size-row" }, h("span", { class: "muted small" }, "Человек в команде, максимум"),
      stepper(g.max_team, state.min_team, 30, (v) => act("/api/admin/max_team", { value: v }))),
    h("div", { class: "row" },
      g.stage === "registration" && h("button", {
        class: "btn primary",
        onclick: () => act("/api/admin/go", {}, g.imbalance
          ? `⚠️ ${g.imbalance}\nВсё равно закрыть регистрацию и создать группы команд?`
          : "Закрыть регистрацию и создать группы команд?"),
      }, "Начать игру"),
      g.stage === "distribution" && h("button", { class: "btn danger", onclick: () => act("/api/admin/finish", {}, finishText) }, "Завершить"),
      h("button", {
        class: "btn danger",
        onclick: () => act("/api/admin/cancel", {}, g.stage === "registration"
          ? `Отменить регистрацию на игру №${g.number}?\nКоманды будут удалены, игра не состоится`
          : `Отменить игру №${g.number}?\nИтогов не будет, группы команд будут удалены`),
      }, g.stage === "registration" ? "Отменить регистрацию" : "Отменить игру")));
}

let losing = null;   // индекс команды, для которой открыт выбор причины выбывания
let editing = null;  // правка состава: {kind: "move", team, member, name} или {kind: "merge", team}
let newTeamName = "";

/** Команды до /go: нажать на игрока — перенести его, «Объединить» — слить две команды. */
function teamsEditor(g) {
  const max = g.max_team;
  const close = () => { editing = null; newTeamName = ""; };
  return h("div", { class: "card" }, h("h2", {}, "Команды"),
    g.imbalance && h("p", { class: "warn small" }, "⚠️ ", g.imbalance),
    h("p", { class: "muted small hint" }, "Нажмите на игрока, чтобы перенести его в другую команду"),
    h("div", { class: "teams" }, g.teams.map((t) => {
      const mine = editing && editing.team === t.index;
      const chips = h("div", { class: "chips member-chips" }, t.members.map((m, mi) => {
        const on = mine && editing.kind === "move" && editing.member === mi;
        return h("button", {
          class: `chip${on ? " active" : ""}`,
          onclick: () => { editing = on ? null : { kind: "move", team: t.index, member: mi, name: m.name }; render(); },
        }, m.name, m.faculty ? ` · ${m.faculty}` : "");
      }));

      let picker = null;
      if (mine && editing.kind === "move") {
        const targets = g.teams.filter((o) => o.index !== t.index && o.members.length < max);
        const body = { team: t.index, member: editing.member, member_name: editing.name };
        picker = h("div", { class: "lose-pick" },
          h("div", { class: "muted small" }, `Куда перенести ${editing.name}?`),
          targets.length > 0 && h("div", { class: "chips" }, targets.map((o) => h("button", {
            class: "chip",
            onclick: () => act("/api/admin/move", { ...body, target: o.index }, null, close),
          }, `${o.name} · ${o.members.length}/${max}`))),
          h("div", { class: "new-team" },
            h("input", { "data-keep": true, placeholder: "Новая команда", maxlength: "40", value: newTeamName,
              oninput: (e) => { newTeamName = e.target.value; } }),
            h("button", { class: "btn small", onclick: () => act("/api/admin/move", { ...body, target: null, name: newTeamName }, null, close) },
              "Создать")));
      } else if (mine && editing.kind === "merge") {
        const targets = g.teams.filter((o) => o.index !== t.index && o.members.length + t.members.length <= max);
        picker = h("div", { class: "lose-pick" },
          h("div", { class: "muted small" }, `С какой командой объединить «${t.name}»?`),
          targets.length
            ? h("div", { class: "chips" }, targets.map((o) => h("button", {
              class: "chip",
              onclick: () => act("/api/admin/merge", { src: t.index, dst: o.index },
                `Перенести всех из «${t.name}» в «${o.name}»?\nКоманда «${t.name}» исчезнет`, close),
            }, `${o.name} · вместе ${o.members.length + t.members.length}`)))
            : h("div", { class: "muted small" }, "Ни с кем не помещается, сначала увеличьте размер команды"));
      }

      return h("div", { class: "team" },
        h("div", { class: "team-head" },
          h("div", { class: "team-name" }, t.name),
          h("div", { class: "team-tools" },
            h("span", { class: "count" }, `${t.members.length}/${max}`),
            g.teams.length > 1 && h("button", {
              class: `btn small${mine && editing.kind === "merge" ? " on" : ""}`,
              onclick: () => { editing = mine && editing.kind === "merge" ? null : { kind: "merge", team: t.index }; render(); },
            }, "Объединить"))),
        chips, picker);
    })));
}

function teamsCard(g) {
  if (!g.teams.length) return h("div", { class: "card" }, h("h2", {}, "Команды"), h("p", { class: "muted" }, "Пока никого"));
  if (g.stage !== "distribution") return teamsEditor(g);
  const P = g.points;
  const playing = g.teams.filter((t) => t.playing).sort((a, b) => a.place - b.place || a.index - b.index);
  const alive = playing.filter((t) => !t.lost);
  return h("div", { class: "card" }, h("h2", {}, "Команды и очки"),
    h("div", { class: "teams" }, playing.map((t) => {
      if (t.lost || g.over) return teamCard(t, g);
      const actions = [
        h("button", { class: `btn small danger${losing === t.index ? " on" : ""}`,
          onclick: () => { losing = losing === t.index ? null : t.index; render(); } }, "Выбыла"),
        h("button", { class: "btn small", onclick: () => act("/api/admin/penalty", { team: t.index, kind: "duty_change" },
          `«${t.name}»: ${fmtPoints(P.duty_change, true)} за смену дежурного?`) }, `${fmtPoints(P.duty_change, true)} дежурный`),
        h("button", { class: "btn small", onclick: () => act("/api/admin/penalty", { team: t.index, kind: "move" },
          `«${t.name}»: ${fmtPoints(P.move, true)} за смену позиции листочка?`) }, `${fmtPoints(P.move, true)} перестановка`),
      ];
      const reasons = losing === t.index && h("div", { class: "lose-pick" },
        h("div", { class: "muted small" }, `Почему выбывает? Команда получит ${fmtPoints(P.lose, true)}`),
        h("div", { class: "chips" },
          alive.filter((o) => o.index !== t.index).map((o) => h("button", {
            class: "chip",
            onclick: () => act("/api/admin/lose", { team: t.index, reason: "found", by: o.index },
              `Листочек «${t.name}» нашла «${o.name}»?\n«${o.name}» получит ${fmtPoints(P.found, true)}`, () => { losing = null; }),
          }, `Нашла «${o.name}»`)),
          h("button", {
            class: "chip",
            onclick: () => act("/api/admin/lose", { team: t.index, reason: "stripe" },
              `«${t.name}» не добавила полоску и выбывает?`, () => { losing = null; }),
          }, "Не добавлена полоска")));
      return teamCard(t, g, actions, reasons);
    })));
}

function messagesCard() {
  const anns = state.announcements || [];
  const annSelect = h("select", { onchange: () => { syncAnn(); updatePreview(); } },
    anns.map((a) => h("option", { value: a.key }, a.title)));
  const annInput = h("textarea", { placeholder: "Текст объявления", oninput: () => schedulePreview() });
  const annLabel = h("label", {});
  // Превью: так сообщение будет выглядеть в лобби (сервер подставляет переменные шаблона)
  const preview = h("div", { class: "preview" });
  let previewTimer, previewSeq = 0;
  function syncAnn() {
    const a = anns.find((x) => x.key === annSelect.value);
    const need = a && a.needs_input;
    annInput.hidden = annLabel.hidden = !need;
    annLabel.textContent = (a && a.ask) || "Текст";
  }
  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(updatePreview, 300);
  }
  async function updatePreview() {
    if (!annSelect.value) return;
    const seq = ++previewSeq;
    try {
      const r = await api("/api/admin/preview", { key: annSelect.value, input: annInput.value });
      if (seq === previewSeq) preview.replaceChildren(tgHtml(r.html));
    } catch (e) {
      if (seq === previewSeq) preview.replaceChildren(h("div", { class: "muted small" }, e.message));
    }
  }
  syncAnn();
  updatePreview();

  const when = h("input", { placeholder: "через 10m / 2h или 18:30" });
  const schedPreview = h("div", { class: "preview", hidden: true });
  const text = h("textarea", { placeholder: "Текст",
    oninput: () => {
      schedPreview.hidden = !text.value.trim();
      schedPreview.replaceChildren(tgHtml(text.value));
    } });
  const list = h("div", { class: "list" });
  loadScheduled(list);

  return h("div", { class: "card" }, h("h2", {}, "Сообщения в лобби"),
    state.game && h("div", { class: "row" },
      h("button", {
        class: "btn",
        onclick: () => act("/api/admin/app_button", {}, "Отправить в лобби сообщение с кнопкой приложения?"),
      }, "Кнопка приложения в лобби")),
    state.game && !state.app_button && h("p", { class: "muted small" }, "Кнопка для игроков не настроена (README)"),
    anns.length && [
      h("label", {}, "Шаблонное объявление"), annSelect, annLabel, annInput, preview,
      h("div", { class: "row" }, h("button", {
        class: "btn",
        onclick: () => act("/api/admin/announce", { key: annSelect.value, input: annInput.value }),
      }, "Отправить объявление")),
    ],
    h("label", {}, "Отложенное сообщение"), when, h("div", { style: "height:8px" }), text, schedPreview,
    h("div", { class: "row" }, h("button", {
      class: "btn",
      onclick: () => act("/api/admin/schedule", { when: when.value, text: text.value }),
    }, "Запланировать")),
    list);
}

async function loadScheduled(list) {
  try {
    const { items } = await api("/api/admin/scheduled");
    list.replaceChildren(...(items.length ? items.map((it) => h("div", { class: "item" },
      h("time", {}, fmtTime(it.at)), h("span", { class: "text" }, it.text),
      h("button", { class: "btn small danger", onclick: () => act("/api/admin/unschedule", { id: it.id }, "Отменить это сообщение?") }, "×")))
      : []));
  } catch (e) {
    list.replaceChildren(h("div", { class: "muted small" }, e.message));
  }
}

// ---------- игра (для игрока, после старта) ----------

/** День игры, очки своей команды и какие команды ещё в игре. Очки чужих команд игрокам не приходят. */
function gameView(g) {
  const mine = g.teams.find((t) => t.members.some((m) => m.me));
  const playing = g.teams.filter((t) => t.playing);
  const alive = playing.filter((t) => !t.lost);
  const ended = g.over || g.days_done >= g.max_days;
  const day = Math.min(g.days_done + 1, g.max_days);
  const stat = (value, label) => h("div", { class: "stat" }, h("b", {}, value), h("span", {}, label));

  const head = h("div", { class: "card" }, h("h2", {}, `Игра №${g.number}`),
    h("div", { class: "stats" },
      stat(ended ? "—" : `${day}/${g.max_days}`, "день"),
      stat(!ended && g.next_day_at ? fmtShort(g.next_day_at - Date.now() / 1000) : "—", "до конца суток"),
      stat(alive.length, "команд в игре")),
    mine
      ? h("div", { class: `my-score${mine.lost ? " lost" : ""}` },
        h("span", {}, mine.name, mine.lost && h("span", { class: "tag" }, "выбыла")),
        h("b", {}, fmtPoints(mine.points ?? 0)))
      : h("p", { class: "muted small" }, "Ты не в команде этой игры"),
    ended && h("p", { class: "muted small" }, "Игра закончилась, ждём итогов от администратора"));

  const list = h("div", { class: "card" }, h("h2", {}, "Команды"),
    h("div", { class: "teams" }, [...alive, ...playing.filter((t) => t.lost)].map((t) => h("div", {
      class: `team-row${t.lost ? " lost" : ""}${t === mine ? " mine" : ""}`,
    }, h("span", { class: "team-name" }, t.name), h("span", { class: "muted small" }, t.lost ? "выбыла" : "в игре")))));
  return [[head], [list]];
}

// ---------- регистрация игрока ----------

function playerView() {
  const g = state.game;
  if (g && g.stage === "distribution") return gameView(g);
  if (!g || !g.open) {
    const text = !g ? "Регистрация ещё не началась" : "Регистрация закрыта";
    const mine = g && g.teams.find((t) => t.members.some((m) => m.me));
    return [[h("div", { class: "card" }, h("h2", {}, "Регистрация"), h("p", {}, text))],
      [mine && h("div", { class: "card" }, h("h2", {}, "Твоя команда"), teamCard(mine, g))]];
  }

  const mine = g.teams.find((t) => t.members.some((m) => m.me));
  const left = h("p", { class: "muted small" }, `До конца регистрации: ${fmtLeft(g.ends_at - Date.now() / 1000)}`);

  if (mine) {
    const me = mine.members.find((m) => m.me);
    return [
      [h("div", { class: "card" }, h("h2", {}, "Твоя команда"), teamCard(mine, g), h("div", { style: "height:10px" }), left)],
      [h("div", { class: "card" }, h("h2", {}, "Факультет"),
        h("div", { class: "chips" }, state.faculties.map((f, i) => h("button", {
          class: `chip${me.faculty === f ? " active" : ""}`,
          onclick: () => act("/api/player/faculty", { faculty: i }),
        }, f))))],
    ];
  }

  const name = h("input", { "data-keep": true, placeholder: "Название команды", maxlength: "40", value: draftName,
    oninput: (e) => { draftName = e.target.value; } });
  const openTeams = g.teams.filter((t) => t.members.length < g.max_team);
  const limit = g.max_team - 1;

  return [
    [h("div", { class: "card" }, h("h2", {}, "Создать команду"),
      name,
      limit > 0 && h("label", {}, `Участники (до ${limit})`),
      limit > 0 && memberPicker(limit),
      h("div", { class: "row" }, h("button", {
        class: "btn primary",
        onclick: () => act("/api/player/create", { name: draftName, member_ids: [...picked] }, null,
          () => { draftName = ""; picked.clear(); pickerSearch = ""; }),
      }, "Создать")), left)],
    [h("div", { class: "card" }, h("h2", {}, "Вступить в команду"),
      openTeams.length
        ? h("div", { class: "teams" }, openTeams.map((t) => teamCard(t, g, h("button", {
          class: "btn small",
          onclick: () => act("/api/player/join", { team: t.index }, `Вступить в «${t.name}»?`),
        }, "Вступить"))))
        : h("p", { class: "muted" }, g.teams.length ? "Все команды заполнены" : "Команд пока нет"))],
  ];
}

// ---------- правила ----------

/**
 * Строки раздела → слайды. Строка с отступом продолжает предыдущий пункт (список)
 * и показывается на той же странице. Пустые строки и нумерация «1.» убираются.
 */
function slidesOf(section) {
  const items = [];
  for (const line of section.text.split("\n")) {
    if (!plain(line).trim()) continue;
    if (/^\s/.test(line) && items.length) items[items.length - 1].push(line.replace(/\s+$/, ""));
    else items.push([line.trim().replace(/^\d+\.\s+/, "")]);
  }
  return items.map((lines, i) => ({
    text: (lines.length > 1 ? lines : [lines[0].replace(/:\s*$/, "")]).join("\n"),
    scene: (section.scenes || [])[i],
  }));
}


function offlineView() {
  return [[h("div", { class: "card" },
    h("p", { style: "white-space: pre-line" }, state.offline),
    h("p", { class: "muted small" }, "Пока можно почитать правила"),
    h("button", { class: "btn", onclick: () => { tab = "rules"; render(); } }, "Правила"),
    offlineDetail && h("p", { class: "muted small" }, offlineDetail))]];
}

function rulesView() {
  return [[h("div", { class: "rule-grid" }, state.rules.sections.map((sec, i) => {
    const m = sec.title.match(/^(\d+)\.\s*(.*)$/);
    return h("button", { class: "rule-btn", onclick: () => openStory(i) },
      h("span", { class: "rule-num" }, m ? m[1] : String(i + 1)),
      h("span", { class: "rule-title" }, m ? m[2] : sec.title),
      h("span", { class: "rule-go" }, "›"));
  }))]];
}

/** Полноэкранный просмотр раздела: анимация + одно предложение на страницу. */
function openStory(index, at = 0) {
  const sections = state.rules.sections;
  const sec = sections[index];
  const slides = slidesOf(sec);
  let i = Math.max(0, Math.min(at, slides.length - 1));

  const bars = h("div", { class: "story-bars" }, slides.map(() => h("span", {})));
  const stage = h("div", { class: "story-stage" });
  const text = h("div", { class: "story-text" });
  const prev = h("button", { class: "btn", onclick: () => go(-1) }, "Назад");
  const next = h("button", { class: "btn primary", onclick: () => go(1) });
  const el = h("div", { class: "story", role: "dialog" },
    h("div", { class: "story-inner" },
      h("div", { class: "story-top" }, bars,
        h("div", { class: "story-head" }, h("span", {}, sec.title),
          h("button", { class: "icon-btn", "aria-label": "Закрыть", onclick: () => close() }, "×"))),
      stage, text, h("div", { class: "story-nav" }, prev, next)));

  function draw(dir) {
    Scenes.setPoints(state.rules.points);
    stage.replaceChildren(Scenes.render(slides[i].scene));
    const t = tgHtml(slides[i].text);
    t.classList.add(dir < 0 ? "from-left" : "from-right");
    text.replaceChildren(t);
    [...bars.children].forEach((b, k) => { b.className = k < i ? "done" : k === i ? "now" : ""; });
    prev.disabled = i === 0 && index === 0;
    const last = i === slides.length - 1;
    next.textContent = !last ? "Далее" : index < sections.length - 1 ? "Следующий раздел" : "Готово";
  }
  function go(d) {
    if (i + d >= 0 && i + d < slides.length) { i += d; haptic0(); draw(d); return; }
    const to = index + d;
    if (to < 0) return;
    close(to < sections.length);
    if (to < sections.length) openStory(to, d < 0 ? Infinity : 0);
  }
  function close(keepBack) {
    el.remove();
    document.removeEventListener("keydown", onKey);
    document.body.classList.remove("story-open");
    try { tg.BackButton.offClick(onBack); if (!keepBack) tg.BackButton.hide(); } catch (_) { /* нет кнопки */ }
    if (!keepBack && tab === "rules") render();
  }
  function onBack() { close(); }
  function onKey(e) {
    if (e.key === "ArrowRight" || e.key === " ") { e.preventDefault(); go(1); }
    else if (e.key === "ArrowLeft") go(-1);
    else if (e.key === "Escape") close();
  }
  // Нажатие на левую треть анимации — назад, на остальное — вперёд; свайп тоже листает
  stage.addEventListener("click", (e) => {
    const r = stage.getBoundingClientRect();
    go(e.clientX - r.left < r.width / 3 ? -1 : 1);
  });
  let sx = null;
  el.addEventListener("touchstart", (e) => { sx = e.touches[0].clientX; }, { passive: true });
  el.addEventListener("touchend", (e) => {
    if (sx == null) return;
    const dx = e.changedTouches[0].clientX - sx;
    sx = null;
    if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
  });

  document.addEventListener("keydown", onKey);
  document.body.classList.add("story-open");
  try { tg.BackButton.onClick(onBack); tg.BackButton.show(); } catch (_) { /* нет кнопки */ }
  document.body.append(el);
  draw(1);
}

function haptic0() {
  try { tg && tg.HapticFeedback.selectionChanged(); } catch (_) { /* нет поддержки */ }
}

// ---------- выбор участников лобби ----------

const avatarCache = new Map();   // id -> Promise<objectURL | null>
const AVATAR_COLORS = ["#6c8cff", "#3ecf8e", "#f5b84b", "#ff6464", "#b07cff", "#4cc9f0", "#f78fb3"];

function getAvatar(id) {
  if (!avatarCache.has(id)) {
    avatarCache.set(id, fetch(`${API}/api/lobby/avatar/${id}`, { headers: { "X-Init-Data": initData } })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => (b ? URL.createObjectURL(b) : null))
      .catch(() => null));
  }
  return avatarCache.get(id);
}

function avatar(p) {
  const initials = p.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
  const el = h("span", { class: "avatar", style: `background:${AVATAR_COLORS[p.id % AVATAR_COLORS.length]}` }, initials);
  if (p.photo) {
    getAvatar(p.id).then((url) => {
      if (!url) return;
      // Если картинка не откроется — вернуть инициалы
      el.replaceChildren(h("img", { src: url, alt: "", onerror: () => { el.textContent = initials; } }));
    });
  }
  return el;
}

/** Сетка участников лобби, которые ещё не в командах: нажатие выбирает/снимает. */
function memberPicker(limit) {
  const grid = h("div", { class: "people" }, h("div", { class: "muted small" }, "Загрузка…"));
  const counter = h("span", { class: "muted small" });
  const search = h("input", { "data-keep": true, class: "search", placeholder: "Поиск по имени или @username", value: pickerSearch, hidden: true,
    oninput: (e) => { pickerSearch = e.target.value; draw(); } });
  let people = [];

  function draw() {
    const q = pickerSearch.trim().toLowerCase().replace(/^@/, "");
    const shown = people.filter((p) => !q || p.name.toLowerCase().includes(q) || (p.username || "").toLowerCase().includes(q));
    counter.textContent = picked.size ? `Выбрано: ${picked.size} из ${limit}` : "";
    if (!people.length) {
      grid.replaceChildren(h("div", { class: "muted small" }, "Свободных участников нет"));
      return;
    }
    grid.replaceChildren(...(shown.length ? shown.map((p) => {
      const sel = picked.has(p.id);
      return h("button", {
        class: `person${sel ? " selected" : ""}`,
        disabled: !sel && picked.size >= limit,
        onclick: () => {
          if (picked.has(p.id)) picked.delete(p.id);
          else if (picked.size < limit) picked.add(p.id);
          haptic("success");
          draw();
        },
      }, avatar(p),
      h("span", { class: "person-text" },
        h("span", { class: "person-name" }, p.name),
        p.username && h("span", { class: "person-user" }, "@" + p.username)),
      h("span", { class: "check" }, sel ? "✓" : ""));
    }) : [h("div", { class: "muted small" }, "Никого не нашлось")]));
  }

  api("/api/lobby/members").then((r) => {
    people = r.items || [];
    // Кто уже ушёл в другую команду — снимаем выбор
    const ids = new Set(people.map((p) => p.id));
    [...picked].forEach((id) => { if (!ids.has(id)) picked.delete(id); });
    search.hidden = people.length <= 8;
    if (r.error && !people.length) {
      grid.replaceChildren(h("div", { class: "muted small" }, r.error));
      return;
    }
    draw();
  }).catch((e) => grid.replaceChildren(h("div", { class: "muted small" }, e.message)));

  return [search, grid, h("div", { class: "picker-foot" }, counter)];
}

// Обновляем данные, когда приложение снова на экране
document.addEventListener("visibilitychange", () => { if (!document.hidden && state) load(); });

/**
 * Веб-сокета нет, поэтому раз в 10 секунд спрашиваем состояние. Перерисовываем только если оно
 * изменилось и человек сейчас ничего не вводит (иначе сбросился бы набранный текст).
 */
const POLL_MS = 10000;
setInterval(async () => {
  if (document.hidden || busy || !state || document.body.classList.contains("story-open")) return;
  const el = document.activeElement;
  if (el && ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return;
  // Недописанный текст объявления или отложенного сообщения не храним — не перерисовываем поверх него
  if ([...view.querySelectorAll("input, textarea")].some((f) => f.value && !f.hasAttribute("data-keep"))) return;
  try {
    const fresh = await api("/api/state");
    const json = JSON.stringify(fresh);
    if (json === stateJson) return;
    const wasOffline = Boolean(state.offline);
    state = fresh;
    stateJson = json;
    if (wasOffline && tab !== "rules") tab = state.me.admin && !fromLobby ? "panel" : "player";
    if (tab === "panel" && !state.me.admin) tab = "player";
    render();
  } catch (_) { /* сеть пропала — попробуем в следующий раз */ }
}, POLL_MS);
load();
