import * as Food from "./food.js";
import { parse } from "./parse.js";
import { createStore, mealForTime, localDate, requestPersistence } from "./store.js";
import { computeGoals, insights } from "./goals.js";
import { lookupCode, normalizeCode, searchBrands } from "./lookup.js";

// ---- timings, all in one place ----
const SOFT_MS = 2000;       // silence before what was said is saved
const SETTLE_MS = 6000;     // further silence before the talk panel closes
const DOUBLE_TAP_MS = 600;  // a second tap this fast on a one-tap log is ignored
const UNDO_MS = 8000;

const APP = document.title;   // the name lives in index.html and the manifest
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const MEALS = ["breakfast", "lunch", "dinner", "snack"];
const TITLE = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snacks" };
const MACROS = ["protein", "carbs", "fat"];
const NUTRIENTS = ["kcal", "protein", "carbs", "fat", "fiber", "sugar", "sodiumMg"];
const PALETTES = [["blue", "Blue"], ["mono", "Black and white"], ["clay", "Clay"], ["forest", "Forest"], ["plum", "Plum"]];
const UNSURE = 0.6;
const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent));
const INSTALLED = navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;

const isNum = (n) => typeof n === "number" && Number.isFinite(n);
const fmt = (n) => (isNum(n) ? Math.round(n).toLocaleString("en-US") : "–");
const fmtKcal = (n) => (isNum(n) ? `${fmt(n)} kcal` : "kcal unknown");
const fmtQty = (n) => {
  const whole = Math.floor(n), frac = { 0.25: "¼", 0.5: "½", 0.75: "¾" }[Math.round((n - whole) * 100) / 100];
  return frac ? (whole || "") + frac : String(Math.round(n * 100) / 100);
};
const num = (v) => {
  const s = String(v ?? "").trim().replace(",", ".");
  return s && Number.isFinite(+s) ? +s : null;
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const short = (name) => name.split(",")[0];   // "Rice, white, cooked" -> "Rice"

// ---- storage ----
const storage = (() => {
  try { localStorage.setItem("jug.t", "1"); localStorage.removeItem("jug.t"); return localStorage; } catch {
    const m = new Map();
    return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; }, clear: () => m.clear() };
  }
})();
const store = createStore(storage);
// UI-only state: the look used at launch, and which hints were dismissed.
const local = {
  get(k, d) { try { return JSON.parse(storage.getItem("jug." + k)) ?? d; } catch { return d; } },
  set(k, v) { try { storage.setItem("jug." + k, JSON.stringify(v)); } catch { /* storage full */ } },
};

// ---- state ----
let foods = [], foodsState = "loading";
let day = localDate(new Date()), today = day;
let mealChoice = null;      // null = follow the clock
let quickFor = null;        // learned food being corrected in the calories sheet
let picked = new Map();     // foodId -> entry added while the Pick sheet is open
let sess = null;            // open talk session
let edit = null;
let toastTimer = 0, lastTap = { at: 0, act: "" };

const shift = (date, n) => { const [y, m, d] = date.split("-").map(Number); return localDate(new Date(y, m - 1, d + n, 12)); };
const targetMeal = () => mealChoice || mealForTime(new Date());
const dayName = (date) => {
  if (date === today) return "Today";
  if (date === shift(today, -1)) return "Yesterday";
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d, 12).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
};
const where = (date, meal) => (date === today ? meal : date === shift(today, -1) ? `yesterday’s ${meal}` : `${meal}, ${dayName(date)}`);
function rollDay() {
  const now = localDate(new Date());
  if (now !== today) { if (day === today) day = now; today = now; mealChoice = null; }
}
const goalNow = () => { const g = computeGoals(store.getProfile()); return isNum(g?.kcal) ? g : null; };
// Messages from the store are written for people; anything else gets a plain fallback.
const explain = (err) => { if (err?.name === "StoreError") return err.message; console.error(err); return "That didn’t work. Try again."; };
const guard = (fn) => (...a) => { try { return fn(...a); } catch (err) { toast(explain(err)); } };

// ---- foods, including saved batches as food-like objects ----
const recipes = () => store.recipes();
const savedRecipe = (id) => recipes().find((r) => r.id === id);
function recipeFood(r) {
  const weighed = r.items.every((i) => i.grams > 0), grams = weighed ? r.items.reduce((s, i) => s + i.grams, 0) / r.servings : 100;
  const per100g = Object.fromEntries(NUTRIENTS.filter((k) => isNum(r.perServing[k])).map((k) => [k, (r.perServing[k] * 100) / grams]));
  return { id: `recipe:${r.id}`, name: r.name, aliases: [], category: "batch", perServing: true, per100g, units: [{ name: "serving", plural: "servings", grams }, { name: "bowl", plural: "bowls", grams }] };
}
const getFood = (id) => {
  if (!id) return null;
  if (id.startsWith("recipe:")) { const r = savedRecipe(id.slice(7)); return r ? recipeFood(r) : null; }
  if (id.startsWith("my:")) return store.learnedFoods().find((f) => f.id === id) || null;
  return Food.getFood(id);
};
const words = (s) => String(s).toLowerCase().replace(/['’]/g, "").match(/[\p{L}\p{N}]+/gu) || [];
const FILLER = new Set(["a", "an", "the", "my", "of", "some", "and", "with", "from", "serving", "servings", "bowl", "bowls", "batch", "leftover", "leftovers"]);
const nameWords = (s) => words(s).filter((w) => !FILLER.has(w));
// Foods that came from a package keep their barcode and brand among the learned food's aliases.
const brandOf = (food) => food.aliases?.find((a) => a.startsWith("brand:"))?.slice(6) || "";
const byCode = (code) => store.learnedFoods().find((f) => f.aliases.includes(code)) || null;
function keepProduct(p) {
  const old = store.learnedFoods().find((f) => (p.code && f.aliases.includes(p.code)) || words(f.name).join(" ") === words(p.name).join(" "));
  if (old && p.code && old.aliases.includes(p.code)) return { food: old, fresh: false };
  const food = store.learnFood({ name: p.name, qty: 1, unit: "serving", grams: p.grams, nutrients: p.nutrients, certainty: p.certainty,
    aliases: [...new Set([...(old?.aliases || []), ...(p.code ? [p.code] : []), ...(p.brand ? [`brand:${p.brand}`] : [])])] });
  return { food, fresh: !old };
}
// His own foods: saved batches and learned foods. An exact name beats everything in the library.
function matchOwn(phrase) {
  const q = nameWords(phrase);
  if (!q.length) return [];
  const own = [...recipes().filter((r) => r.id !== sess?.recipeId).map(recipeFood), ...store.learnedFoods()];
  return own.map((food) => {
    const n = nameWords(food.name), hit = q.filter((w) => n.some((x) => x.startsWith(w))).length;
    if (hit < q.length) return { food, score: 0 };
    // "nasoya tofu" means the Nasoya one he scanned, not tofu in general
    const brand = words(brandOf(food));
    if (brand.length && brand.some((w) => w.length > 2 && q.includes(w)) && q.length > 1) return { food, score: 0.92 + 0.07 * (hit / n.length) };
    return { food, score: q.length === n.length && q.every((w) => n.includes(w)) ? 1 : food.category === "batch" ? 0.7 + 0.25 * (hit / n.length) : 0.5 * (hit / n.length) };
  }).filter((x) => x.score).sort((a, b) => b.score - a.score);
}
const matchAll = (phrase) => [...matchOwn(phrase), ...Food.match(phrase)].sort((a, b) => b.score - a.score);

const defUnit = (food) => food.units?.[0]?.name ?? "g";
const defQty = (food) => (food.units?.length ? 1 : 100);
const unitLabel = (food, unit, qty) => {
  if (!unit) return "";
  const u = food?.units?.find((x) => x.name === unit);
  return qty > 1 ? u?.plural || (unit === "serving" ? "servings" : unit) : unit;
};
const amount = (e, food = getFood(e.foodId)) => (isNum(e.qty) ? `${e.approx ? "about " : ""}${fmtQty(e.qty)} ${unitLabel(food, e.unit, e.qty)}`.trim() : "");
// What an amount of a food weighs and contains, or null when the unit makes no sense for it.
// perServing foods only pretend to weigh something, so their weight is never kept or shown.
function measure(food, qty, unit) {
  const grams = Food.gramsFor(food, qty, unit);
  return isNum(grams) ? { qty, unit, grams: food.perServing ? null : grams, nutrients: Food.nutrientsFor(food, grams), approx: Boolean(food.units?.find((u) => u.name === unit)?.approx) } : null;
}
function toEntry(food, qty, unit, date, meal, via) {
  const m = measure(food, qty, unit);
  return { entry: { date, meal, foodId: food.id, name: food.name, via, ...(m || measure(food, qty, defUnit(food))) }, guessed: !m };
}
const NONE = Object.fromEntries(NUTRIENTS.map((k) => [k, null]));
// A food known only by name and calories. Macros are scaled from the closest food, or stay unknown.
function stated(kcal, name) {
  const n = Food.estimateMacros(name, kcal).nutrients;
  return { statedKcal: kcal, nutrients: { ...NONE, ...n, kcal }, estimated: MACROS.some((m) => isNum(n[m])), certainty: "macros" };
}
// `said` keeps the name used for anything outside the library, so it can be learned.
function fromItem(it, date, meal, via) {
  const food = getFood(it.foodId), base = { date, meal, via, name: it.name || it.raw, qty: it.qty ?? 1, unit: it.unit || "serving", grams: it.grams ?? null, approx: Boolean(it.approx) };
  if (it.certainty !== "known" && !it.unnamed) base.said = base.name;
  if (isNum(it.statedKcal)) return { ...base, foodId: null, ...stated(it.statedKcal, base.name) };
  if (!food || it.certainty === "unknown") return { ...base, foodId: null, nutrients: NONE, certainty: "unknown", alternatives: [...(food ? [food.id] : []), ...(it.alternatives || [])] };
  const { entry, guessed } = toEntry(food, base.qty, base.unit, date, meal, via), sure = it.certainty !== "guess";
  return { ...entry, name: sure ? food.name : base.name, approx: base.approx || entry.approx, certainty: it.certainty, ...(base.said && { said: base.said }),
    alternatives: it.alternatives || [], ...((guessed || (sure && it.confidence < UNSURE)) && { check: it.raw }) };
}
function learn(e) {
  if (!e.said) return null;
  const old = store.learnedFoods().find((f) => words(f.name).join(" ") === words(e.said).join(" ")) || null;
  const f = store.learnFood({ name: e.said, qty: e.qty, unit: e.unit, grams: e.grams, nutrients: e.nutrients, certainty: e.certainty, ...(isNum(e.statedKcal) && { statedKcal: e.statedKcal }) });
  return { id: f.id, old };
}
const unlearn = (list) => { for (const l of list) if (l) { store.removeLearned(l.id); if (l.old) store.learnFood(l.old); } };
const scale = (n, k) => Object.fromEntries(NUTRIENTS.map((x) => [x, isNum(n?.[x]) ? n[x] * k : null]));
const MARK = { macros: `<span data-testid="est-badge">macros est.</span>`, guess: "best guess", unknown: "needs calories" };
const mark = (e) => (MARK[e.certainty] ? ` <span class="mark" data-testid="certainty" data-level="${e.certainty}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5 15 14H1zM8 6v4M8 12v.2"/></svg>${MARK[e.certainty]}</span>` : "");
const nameHtml = (e) => `<span class="${MARK[e.certainty] ? "less-sure" : ""}">${esc(e.name)}</span>`;

// ---- rendering: home ----
function renderHeadline(totals, goals) {
  const t = totals.total, miss = totals.missing, left = Boolean(goals) && store.getSettings().headline === "left";
  const kcal = t.kcal || 0, d = goals ? Math.round(goals.kcal - kcal) : 0, el = $("#t-kcal"), more = totals.uncounted;
  el.dataset.value = t.kcal ?? 0;
  el.textContent = fmt(left ? Math.abs(d) : kcal);
  $("#left").textContent = (!goals ? "kcal eaten" : !left ? `kcal eaten of ${fmt(goals.kcal)}` : `kcal ${d < 0 ? "over" : "left of"} ${fmt(goals.kcal)}`) + (more ? `, +${more} item${more > 1 ? "s" : ""}` : "");
  const btn = $("#headline");
  btn.dataset.mode = left ? "left" : "eaten";
  btn.setAttribute("aria-label", `${el.textContent} ${$("#left").textContent}. ${goals ? `Show calories ${left ? "eaten" : "left"}` : "Set a goal"}`);
  $("#set-goal").hidden = Boolean(goals);

  const bar = $("#kcal-bar"), width = Math.max(goals?.kcal || 0, kcal);
  bar.hidden = !goals;
  if (goals) {
    bar.setAttribute("aria-label", `${fmt(kcal)} of ${fmt(goals.kcal)} kcal`);
    for (const m of MEALS) $(`[data-seg=${m}]`, bar).style.width = `${((totals.byMeal[m].kcal || 0) / width) * 100}%`;
    $("#goal-mark").hidden = d >= 0;
    $("#goal-mark").style.left = `${(goals.kcal / width) * 100}%`;
  }
  for (const m of MACROS) {
    const b = $(`[data-testid=total-${m}]`), of = $(`[data-of=${m}]`), track = $(`[data-bar=${m}]`), g = goals?.[m], v = t[m];
    const rest = isNum(g) ? Math.round(g - (v || 0)) : 0;
    b.dataset.value = v ?? "";
    b.textContent = v === null ? "–" : left && isNum(g) ? fmt(Math.abs(rest)) : fmt(v) + (miss[m] ? "+" : "");
    of.textContent = v === null ? " not known" : !isNum(g) ? " g" : !left ? ` of ${fmt(g)} g` : rest < 0 ? " g over" : " g left";
    track.hidden = !isNum(g);
    if (isNum(g)) $("u", track).style.width = `${Math.min(100, ((v || 0) / (g || 1)) * 100)}%`;
  }
}

function render() {
  const totals = store.totalsFor(day), goals = goalNow(), entries = store.entriesFor(day), meal = targetMeal();
  if (entries.length && !local.get("started")) { local.set("started", true); requestPersistence(); }
  $("#day").textContent = dayName(day);
  $("#day-next").disabled = day >= today;
  renderHeadline(totals, goals);
  renderNotice();
  // The headline already says how much is eaten, left and uncounted, so tips that repeat it are dropped.
  const tips = goals && day === today && entries.length ? insights(totals, goals).filter((i) => !["energy", "incomplete"].includes(i.kind)) : [];
  $("#insights").innerHTML = tips.map((i) => `<p class="insight">${esc(i.text)}</p>`).join("");
  $("#meals").innerHTML = MEALS.map((m) => {
    const rows = entries.filter((e) => e.meal === m);
    return `<section class="meal" data-testid="meal-${m}" aria-label="${TITLE[m]}"><header><i class="dot" style="background:var(--${m})"></i><h2>${TITLE[m]}</h2>
      ${rows.length ? `<span class="sum">${fmtKcal(totals.byMeal[m].kcal)}</span>` : ""}</header>
      <ul class="list">${rows.map((e) => {
        const partial = e.partial?.includes("kcal");
        return `<li data-testid="entry"><button type="button" class="row" data-act="edit" data-id="${esc(e.id)}" data-testid="entry-edit">
          <span class="n">${nameHtml(e)}${mark(e)}<small>${esc(amount(e))}${partial ? ", some ingredients not counted" : ""}${e.check ? `. Heard “${esc(e.check)}”, check this one` : ""}</small></span>
          <span class="k">${isNum(e.nutrients.kcal) ? fmt(e.nutrients.kcal) + (partial ? "+" : "") : "–"}</span></button></li>`;
      }).join("")}</ul></section>`;
  }).join("");
  renderDock(meal);
}

// Cards often share foods, so the food that sets a card apart comes first, and a short name shared by
// two different foods gets its next word back ("Rice, white" and "Rice, brown").
function cardNames(cards) {
  const full = new Map(), used = new Map(), key = (e) => e.foodId ?? e.name, into = (m, k, v) => { if (!m.has(k)) m.set(k, new Set()); m.get(k).add(v); };
  for (const c of cards) for (const e of c.entries) { into(full, short(e.name), key(e)); into(used, key(e), c); }
  const label = (e) => (full.get(short(e.name)).size > 1 ? e.name.split(",").slice(0, 2).join(",") : short(e.name));
  return cards.map((c) => [...c.entries].sort((a, b) => used.get(key(a)).size - used.get(key(b)).size || (b.nutrients.kcal || 0) - (a.nutrients.kcal || 0)).map(label).join(" + "));
}
function renderDock(meal) {
  const since = new Date(Date.now() - 10 * 864e5).toISOString(), recent = recipes().filter((r) => r.createdAt >= since).slice(0, 2);
  const usual = store.repeats(meal, new Date()).filter((r) => !recent.some((b) => r.key === `recipe:${b.id}`)), names = cardNames(usual);
  $("#meal-select").value = meal;
  $("#usual-label").textContent = usual.length || recent.length ? "Your usual" : "Logging";
  const card = (attrs, name, note, kcal) => `<button type="button" class="rep" ${attrs} aria-label="Log ${esc(name)}, ${esc(note + fmtKcal(kcal))}"><span>${esc(name)}</span><small>${esc(note + fmtKcal(kcal))}</small></button>`;
  $("#repeats").innerHTML = recent.map((r) => card(`data-act="serve" data-testid="recipe-log" data-id="${esc(r.id)}"`, r.name, "1 serving, ", r.perServing.kcal)).join("")
    + usual.map((r, i) => card(`data-act="repeat" data-testid="repeat" data-key="${esc(r.key)}"`, names[i], "", r.kcal)).join("")
    || `<p>What you log often shows up here, one tap to repeat.</p>`;
  measureDock();
}

const X = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`;
function renderNotice() {
  const el = $("#notice"), problem = store.problem();
  if (problem) { el.innerHTML = `<div class="strip"><p>${esc(problem.message)}</p></div>`; return; }
  if (foodsState === "failed") { el.innerHTML = `<div class="strip"><button type="button" data-act="reload">The food list didn’t load. Try again</button></div>`; return; }
  // Safari and the installed app keep separate data, so ask for the install before anything is logged.
  if (IOS && !INSTALLED && !local.get("installSkipped")) {
    el.innerHTML = `<div class="strip"><p>Install this first: tap Share, then Add to Home Screen. The installed app keeps its own log.</p><button type="button" class="icon-btn" data-act="install-skip" aria-label="Dismiss">${X}</button></div>`;
    return;
  }
  if (!local.get("started")) { el.innerHTML = `<div class="strip"><p>Say or type what you ate, or pick it from the list. The time of day decides the meal.</p></div>`; return; }
  const gap = day === today ? store.yesterdayGap(new Date()) : null;
  if (!gap || local.get("gapSkipped") === gap.date) { el.innerHTML = ""; return; }
  const miss = gap.missingMeals;
  el.innerHTML = `<div class="strip"><button type="button" data-act="yesterday" data-testid="yesterday">Log ${esc(miss.length === 1 ? `yesterday’s ${miss[0]}` : "yesterday")}?</button>
    <button type="button" class="icon-btn" data-act="gap-skip" data-date="${esc(gap.date)}" aria-label="Not now">${X}</button></div>`;
}

const root = document.documentElement;
function measureDock() { root.style.setProperty("--dock-h", `${$("#dock").offsetHeight}px`); }

// ---- toast and undo ----
const toastEl = $("#toast");
function toast(text, undo, { session = false, show = null } = {}) {
  const dlg = $$("dialog[open]").at(-1);
  (dlg || document.body).append(toastEl);   // a modal dialog covers the page, so the toast moves into it
  toastEl.innerHTML = `<span>${esc(text)}</span>`;
  if (undo) {
    const wrap = document.createElement("div"), b = document.createElement("button");
    if (session) wrap.dataset.testid = "session-undo";
    b.type = "button"; b.dataset.testid = "undo"; b.textContent = "Undo";
    b.onclick = guard(() => { hideToast(); undo(); render(); });
    wrap.append(b); toastEl.append(wrap);
  }
  toastEl.hidden = false;
  document.body.classList.add("toasting");
  if (show && !dlg) reveal(show);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, undo ? UNDO_MS : 5000);
}
function hideToast() { clearTimeout(toastTimer); toastEl.hidden = true; document.body.classList.remove("toasting"); }
// Bring what was just logged clear of the toast (scroll-padding in the CSS accounts for the toast and the buttons).
function reveal(ids) {
  render();
  const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  $$("#meals [data-id]").filter((b) => ids.includes(b.dataset.id)).at(-1)?.scrollIntoView({ block: "nearest", behavior });
}
const takeBack = (ids) => store.replaceEntries(ids, []);
const logged = (e, extra) => toast(`${short(e.name)}, ${fmtKcal(e.nutrients.kcal)}, added to ${where(e.date, e.meal)}`, () => { takeBack([e.id]); extra?.(); }, { show: [e.id] });

// ---- dialogs ----
function open(id) {
  hideToast();
  $(id).showModal();
  settleDialogs();
}
function settleDialogs() {
  document.body.classList.toggle("locked", Boolean($("dialog[open]")));
  document.body.classList.toggle("covered", Boolean($("dialog.full[open]")));
  const home = toastEl.closest("dialog");
  if (home && !home.open) document.body.append(toastEl);
}
function close(id) { const d = $(id); if (d.open) { d.close(); settleDialogs(); } }
// Runs after any close, including Escape.
function closed(d) {
  if (d.open) return;
  settleDialogs();
  if (d.id === "pick-dlg") picked.clear();
  if (d.id === "quick-dlg") { quickFor = null; if ($("#settings-dlg").open) renderMyFoods(); }
  if (d.id === "scan-dlg") endScan();
  if (d.id === "setup-dlg") store.setSettings({ setupDone: true });
  const id = d.id === "edit-dlg" && edit?.id;
  if (d.id === "edit-dlg") { edit = null; if (sess) { renderSession(); armSettle(); } }
  render();
  if (id && !sess) $(`#meals button[data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
}
for (const d of $$("dialog")) {
  d.addEventListener("close", guard(() => closed(d)));
  d.addEventListener("click", (e) => { if (e.target === d && d.classList.contains("sheet")) d.close(); });
}

// Keep sheets inside the area the iPhone keyboard leaves visible.
const vv = window.visualViewport;
function fit() {
  const h = vv ? vv.height : innerHeight, top = vv ? Math.max(0, vv.offsetTop) : 0, kb = Math.max(0, innerHeight - h - top);
  root.style.setProperty("--vv-h", `${h}px`);
  root.style.setProperty("--vv-top", `${top}px`);
  root.style.setProperty("--kb", `${kb}px`);
  root.classList.toggle("typing", kb > 80);
}
if (vv) { vv.addEventListener("resize", fit); vv.addEventListener("scroll", fit); }
addEventListener("resize", () => { fit(); measureDock(); });

// ---- talk session ----
// The words come in through the text field: typed, or from the iPhone keyboard's own microphone (docs/voice-ios.md).
// live: words arriving. soft: saved, still open; more words re-parse everything and replace what was saved.
// settled: closed (a batch stays on screen so a serving can be logged).
const talkDlg = $("#talk-dlg"), talkInput = $("#talk-input"), talkBtn = $("#talk-log");
let softTimer = 0, settleTimer = 0;

function openTalk({ batch = false, recipe = null } = {}) {
  rollDay();
  sess = {
    state: "live", date: day, typed: false, dirty: false, forceBatch: batch || Boolean(recipe), original: recipe,
    ids: new Map(),        // item key -> saved entry id
    overrides: new Map(),  // item key -> { removed } or { entry }: the user's own changes outrank the re-parse
    recipeId: recipe?.id ?? null, name: null, servings: null, saved: null, parsed: null, learned: [],
  };
  talkInput.value = "";
  talkInput.placeholder = recipe ? "Add an ingredient" : batch ? "a pot of chili, 8 servings, two cans of black beans, a handful of onion" : "two slices of toast with peanut butter";
  local.set("talks", local.get("talks", 0) + 1);
  open("#talk-dlg");
  setState("live");
  talkInput.focus();   // must stay inside the tap, or iOS won't raise the keyboard
  renderSession();
}

// Every item in the session, with the user's own changes applied. Keys survive re-parsing.
function readSession() {
  const s = sess, text = talkInput.value.trim(), seen = {};
  if (s.parsed?.text !== text) s.parsed = foodsState === "ready" ? { text, r: text ? parse(text, { match: matchAll, gramsFor: Food.gramsFor, getFood }) : null } : null;
  const r = s.parsed?.r || { items: [], meal: null, dayOffset: 0, recipe: null };
  const recipe = r.recipe || (s.forceBatch ? { name: null, servings: null } : null);
  const date = r.dayOffset ? shift(today, r.dayOffset) : s.date, meal = r.meal || targetMeal(), via = s.typed ? "text" : "voice";
  const items = (s.original?.items || []).map((e, i) => ({ key: `base${i}`, entry: e }));
  for (const it of r.items) {
    if (it.incomplete) continue;   // an amount whose food hasn't been said yet
    const id = isNum(it.statedKcal) || !it.foodId ? `said:${it.name || it.raw}` : it.foodId;
    items.push({ key: `${id}#${(seen[id] = (seen[id] || 0) + 1)}`, entry: fromItem(it, date, it.meal || meal, via) });
  }
  for (const i of items) { const o = s.overrides.get(i.key); if (o) { i.removed = o.removed; i.entry = o.entry || i.entry; } }
  return { date, meal, via, recipe, items: items.filter((i) => !i.removed) };
}
const uncounted = (e) => !isNum(e.nutrients?.kcal);
function batchOf(d) {
  const said = sess.servings ?? d.recipe.servings ?? sess.original?.servings ?? null, servings = said ?? 1, perServing = {};
  for (const k of NUTRIENTS) { const v = d.items.map((i) => i.entry.nutrients?.[k]).filter(isNum); perServing[k] = v.length ? v.reduce((a, b) => a + b, 0) / servings : null; }
  const largest = [...new Set(d.items.map((i) => i.entry).sort((a, b) => (b.grams || 0) - (a.grams || 0)).map((e) => short(e.name).toLowerCase()))].slice(0, 2);
  const items = d.items.map(({ entry: { date, meal, via, id, createdAt, check, ...rest } }) => rest);
  return { said, recipe: { name: sess.name || (d.recipe.name && cap(d.recipe.name)) || sess.original?.name || cap(largest.join(" and ")) || "Batch", servings, items }, perServing };
}

// Save what the session holds now, replacing whatever it saved before.
function commitSession() {
  const s = sess, d = readSession(), old = [...s.ids.values()], keyed = [];
  s.dirty = false;
  if (d.recipe && d.items.length) {
    const { recipe } = batchOf(d);
    if (s.recipeId) store.updateRecipe(s.recipeId, recipe); else s.recipeId = store.saveRecipe(recipe).id;
    if (d.recipe.ate > 0) keyed.push(["ate", toEntry(getFood(`recipe:${s.recipeId}`), d.recipe.ate, "serving", d.date, d.meal, d.via).entry]);
  } else {
    if (s.recipeId) { store.removeRecipe(s.recipeId); s.recipeId = null; }
    for (const i of d.items) keyed.push([i.key, i.entry]);
  }
  if (old.length || keyed.length) {
    const saved = store.replaceEntries(old, keyed.map(([, e]) => e));
    s.ids = new Map(saved.map((e, i) => [keyed[i][0], e.id]));
    saved.forEach((e, i) => { const o = s.overrides.get(keyed[i][0]); if (o?.entry) o.entry = e; });
  }
  s.saved = d;
  render();
}
function revert(s) {
  if (s.ids.size) takeBack([...s.ids.values()]);
  unlearn(s.learned);
  if (s.original) { if (!store.updateRecipe(s.original.id, s.original)) store.saveRecipe(s.original); } else if (s.recipeId) store.removeRecipe(s.recipeId);
}

const stopTimers = () => { clearTimeout(softTimer); clearTimeout(settleTimer); };
function setState(state) { sess.state = state; talkDlg.dataset.state = state; }
function changed() {
  if (!sess) return;
  stopTimers();
  sess.dirty = true;
  setState("live");
  renderSession();
  softTimer = setTimeout(guard(soft), SOFT_MS);
}
function soft() {
  clearTimeout(softTimer);
  if (!sess || foodsState !== "ready") return;
  commitSession();
  if (sess.saved.items.length) setState("soft");
  renderSession();
  armSettle();
}
function armSettle() {
  clearTimeout(settleTimer);
  if (sess?.state !== "soft") return;
  settleTimer = setTimeout(guard(() => {
    if (edit || !sess) return;
    if (sess.saved.recipe) { setState("settled"); renderSession(); } else finish();
  }), SETTLE_MS);
}
function finish() {
  if (!sess) return;
  stopTimers();
  const s = sess, text = talkInput.value.trim();
  if (s.dirty && foodsState === "ready") commitSession();
  else if (s.dirty && text) {   // the food list never loaded: keep the words, to be given calories later
    const [e] = store.addEntries([{ date: s.date, meal: targetMeal(), foodId: null, name: text, qty: 1, unit: "serving", grams: null, nutrients: NONE, via: "text" }]);
    s.ids.set("text", e.id);
  }
  const d = s.saved ? readSession() : null;
  if (d) s.learned = d.items.map((i) => learn(i.entry));   // only now: half-spoken names must not be learned
  sess = null;
  talkDlg.dataset.state = "settled";
  talkInput.blur();
  close("#talk-dlg");
  const ids = [...s.ids.values()], opts = { session: true, show: ids }, date = d?.date || s.date;
  // The view stays on the day it was on, even after "yesterday I had…", so the next thing said isn't filed under the wrong day.
  render();
  if (d?.recipe && s.recipeId) toast(`${savedRecipe(s.recipeId).name} saved${ids.length ? `, ${fmtQty(d.recipe.ate)} logged` : ""}`, () => revert(s), opts);
  else if (ids.length) {
    const list = store.entriesFor(date).filter((e) => ids.includes(e.id)), kcal = list.reduce((a, e) => a + (e.nutrients.kcal || 0), 0), open = list.filter(uncounted).length;
    toast(`${list.length === 1 ? short(list[0].name) : `${list.length} foods`}${kcal ? `, ${fmt(kcal)} kcal` : ""}, added to ${where(date, list[0].meal)}${open ? `. ${open} need${open > 1 ? "" : "s"} calories` : ""}`, () => revert(s), opts);
  }
}

function renderSession() {
  if (!sess) return;
  const s = sess, d = readSession(), n = d.items.length, saved = s.state !== "live", title = where(d.date, d.meal), text = talkInput.value.trim();
  const batch = d.recipe && n ? batchOf(d) : null;
  $("#talk-title").textContent = d.recipe ? (s.original ? "Edit batch" : "New batch") : `Adding to ${title}`;
  $("#sess-act").innerHTML = saved && n ? `<span data-testid="session-undo"><button type="button" class="text-btn" data-act="sess-undo" data-testid="undo">Undo</button></span>` : `<button type="button" class="text-btn" data-act="finish">${n ? "Done" : "Close"}</button>`;
  $("#sess-note").textContent = foodsState === "loading" && text ? "Loading the food list."
    : !text && !s.original ? (local.get("talks", 0) <= 5 ? "Tap the mic on your keyboard and say it, or type." : "")
    : !saved || !n ? ""
    : batch ? `Batch saved, ${s.ids.size ? `${fmtQty(d.recipe.ate)} added to ${title}` : "nothing logged yet"}. Keep going to add more.`
    : `Added to ${title}, keep talking to add more`;
  const focus = document.activeElement?.id;
  $("#preview").innerHTML = (batch ? batchHead(batch, d) : "") + `<ul class="list">${d.items.map(({ key, entry: e }) => `<li>
      <button type="button" class="row" data-act="sess-edit" data-key="${esc(key)}" data-testid="entry-edit"><span class="n">${nameHtml(e)}${mark(e)}<small>${esc(amount(e))}</small></span><span class="k">${uncounted(e) ? "–" : fmtKcal(e.nutrients.kcal)}</span></button>
      <button type="button" class="icon-btn" data-act="sess-remove" data-key="${esc(key)}" aria-label="Remove ${esc(e.name)}">${X}</button></li>`).join("")}</ul>${s.original ? `<button type="button" class="text-btn" data-act="batch-delete">Delete this batch</button>` : ""}`;
  if (focus === "batch-name" || focus === "batch-servings") $(`#${focus}`)?.focus({ preventScroll: true });
  const kcal = d.items.reduce((a, i) => a + (i.entry.nutrients?.kcal || 0), 0);
  talkBtn.disabled = !n && !(text && foodsState !== "ready");
  talkBtn.dataset.testid = batch ? "recipe-save" : "talk-log";
  $("span", talkBtn).textContent = batch ? "Save batch" : saved ? "Done" : kcal ? `Log ${fmt(kcal)} kcal` : "Log";
  $("#recipe-log").hidden = !batch;
}
function batchHead({ said, recipe, perServing: p }, d) {
  const lost = d.items.filter((i) => uncounted(i.entry)).length;
  return `<div class="per"><strong>${fmt(p.kcal)}${lost ? "+" : ""}</strong><span>kcal ${said ? "per serving" : "in the whole batch"}. Protein ${fmt(p.protein)} g, carbs ${fmt(p.carbs)} g, fat ${fmt(p.fat)} g</span>
    ${lost ? `<p class="warn">${lost === 1 ? "One ingredient isn’t" : `${lost} ingredients aren’t`} counted, so the real number is higher.</p>` : ""}${said ? "" : `<p class="warn">How many servings does it make?</p>`}</div>
    <div class="serv"><label for="batch-servings">Servings</label><button type="button" data-act="serv" data-d="-1" aria-label="Fewer servings">−</button><input id="batch-servings" data-testid="recipe-servings" type="text" inputmode="decimal" enterkeyhint="done" autocomplete="off" value="${esc(recipe.servings)}"><button type="button" data-act="serv" data-d="1" aria-label="More servings">+</button></div>
    <label class="field">Batch name <input id="batch-name" type="text" enterkeyhint="done" autocomplete="off" maxlength="80" value="${esc(recipe.name)}"></label>`;
}
const preview = $("#preview");
preview.addEventListener("change", guard((e) => {
  if (e.target.id === "batch-servings") { const v = num(e.target.value); if (v > 0) sess.servings = v; changed(); }
  if (e.target.id === "batch-name") { sess.name = e.target.value.trim() || null; changed(); }
}));
preview.addEventListener("focusin", (e) => { if (e.target.matches("input")) stopTimers(); });   // don't re-render under the keyboard
preview.addEventListener("focusout", (e) => { if (e.target.matches("input") && sess?.dirty) { clearTimeout(softTimer); softTimer = setTimeout(guard(soft), SOFT_MS); } });
preview.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("input")) { e.preventDefault(); e.target.blur(); } });
talkInput.addEventListener("keydown", guard((e) => {
  if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); if (talkInput.value.trim()) finish(); return; }
  if (sess) sess.typed = true;
}));
talkInput.addEventListener("input", guard(changed));
talkDlg.addEventListener("pointerdown", () => { if (sess?.state === "soft") armSettle(); });
talkDlg.addEventListener("cancel", (e) => { if (e.target === talkDlg) { e.preventDefault(); guard(finish)(); } });

const sessActions = {
  finish,
  "sess-undo": () => {
    const s = sess;
    stopTimers(); revert(s);
    if (s.original) { sess = null; close("#talk-dlg"); toast("Changes undone"); render(); return; }
    talkInput.value = "";
    Object.assign(s, { ids: new Map(), overrides: new Map(), recipeId: null, name: null, servings: null, saved: null, dirty: false });
    setState("live");
    talkInput.focus();
    renderSession(); render();
  },
  "sess-remove": (b) => { sess.overrides.set(b.dataset.key, { removed: true }); soft(); },
  "sess-edit": (b) => {
    const { key } = b.dataset;
    if (sess.state === "live") soft();
    const i = readSession().items.find((x) => x.key === key);
    if (i) openEdit({ ...i.entry, id: sess.ids.get(key) }, { key, ingredient: Boolean(sess.saved?.recipe) });
  },
  serv: (b) => { const v = batchOf(readSession()).recipe.servings + +b.dataset.d; if (v >= 1) { sess.servings = v; changed(); } },
  "batch-log": () => {
    if (sess.dirty) commitSession();
    const id = sess.recipeId, { date, meal } = sess.saved || readSession();
    finish();
    if (id) serve(id, date, meal);
  },
  "batch-delete": () => { const r = sess.original; stopTimers(); sess = null; close("#talk-dlg"); store.removeRecipe(r.id); toast(`${r.name} deleted. Meals you logged from it stay.`, () => store.saveRecipe(r)); render(); },
};
const serve = (id, date, meal) => { const e = store.logServings(id, 1, { date, meal }); if (e) logged(e); };

// ---- pick ----
const pickInput = $("#pick-search"), pickList = $("#pick-list");
let brands = null;          // the online brand search: { q, state, list }
let browseHtml = null;      // the category list is long and never changes, so it is built once
function openPick() {
  rollDay();
  picked.clear();
  brands = null;
  pickInput.value = "";
  open("#pick-dlg");
  $("#pick-title").textContent = `Adding to ${where(day, targetMeal())}`;
  pickInput.focus();
  renderPick();
  pickList.scrollTop = 0;
}
function often() {
  const seen = new Map();
  for (let i = 0; i < 21; i++) for (const e of store.entriesFor(shift(today, -i))) if (e.foodId && !e.foodId.startsWith("recipe:")) seen.set(e.foodId, (seen.get(e.foodId) || 0) + 1);
  return [...seen].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([id]) => getFood(id)).filter(Boolean);
}
function pickRow(f) {
  const added = picked.get(f.id), { entry } = toEntry(f, added?.qty ?? defQty(f), added?.unit ?? defUnit(f)), batch = f.category === "batch", id = esc(f.id), brand = f.brand && !f.name.toLowerCase().includes(f.brand.toLowerCase());
  return `<li><button type="button" class="row" data-act="pick-food" data-testid="pick-item" data-food="${id}">
    <span class="n">${nameHtml(f)}${mark(f)}<small>${added ? "Added, " : ""}${brand ? `${esc(f.brand)}, ` : ""}${esc(amount(entry, f))}${entry.unit !== "g" && isNum(entry.grams) ? `, ${fmt(entry.grams)} g` : ""}</small></span><span class="k">${esc(uncounted(entry) ? "–" : fmtKcal(entry.nutrients.kcal))}</span></button>
    ${added ? `<span class="step"><button type="button" data-act="pick-less" data-food="${id}" aria-label="Less ${esc(f.name)}">−</button><output>${esc(fmtQty(added.qty))}</output><button type="button" data-act="pick-more" data-food="${id}" aria-label="More ${esc(f.name)}">+</button></span>`
      : batch ? `<button type="button" class="text-btn" data-act="batch-edit" data-id="${esc(f.id.slice(7))}" aria-label="Edit ${esc(f.name)}">Edit</button>` : ""}</li>`;
}
// "falafel wrap 650" or "falafel wrap, 650 cal": a name and its calories in one go.
function readStated(q) {
  const m = q.match(/^(.*\D)\s*(\d{2,4})\s*(k?cals?|calories)?\s*$/i), name = m?.[1].replace(/[\s,:-]+$/, "").trim(), kcal = m && +m[2];
  return name && /[a-z]{3}/i.test(name) && kcal <= 5000 && (m[3] || kcal >= 50) ? { name, kcal } : null;
}
function renderPick() {
  const q = pickInput.value.trim();
  if (foodsState !== "ready") { pickList.innerHTML = `<li><p class="row">${foodsState === "loading" ? "Loading the food list." : "The food list didn’t load. Close this and try again."}</p></li>`; return; }
  const row = (act, text) => `<li><button type="button" class="row act" data-act="${act}"${act === "batch-new" ? ` data-testid="recipe-new"` : ""}><span class="n">${text}</span></button></li>`;
  const s = readStated(q), quick = row("quick", q ? `Enter calories for “${esc(s?.name || q)}”` : "Enter calories yourself");
  if (q) {
    const list = [...matchOwn(q).map((x) => x.food), ...Food.search(s?.name || q, 30)];
    pickList.innerHTML = (s ? row("stated", `Log “${esc(s.name)}”, ${fmt(s.kcal)} kcal`) : "") + brandRows(q) + (brands?.q === q ? `<li><h3>In your list</h3></li>` : "") + list.map(pickRow).join("") + quick;
    return;
  }
  const group = (name, fs) => (fs.length ? `<li><h3>${esc(name)}</h3></li>${fs.map(pickRow).join("")}` : "");
  const browse = () => {
    const groups = new Map();
    for (const f of foods) if (f.tier !== 2) { if (!groups.has(f.category)) groups.set(f.category, []); groups.get(f.category).push(f); }
    return [...groups].map(([c, fs]) => group(c ? cap(c).replace(/[-_]/g, " ") : "Other", fs)).join("");
  };
  pickList.innerHTML = group("Your batches", recipes().slice(0, 5).map(recipeFood)) + group("You log these often", often())
    + row("batch-new", "Make a batch of several servings") + quick + (picked.size ? browse() : (browseHtml ??= browse()));
}
function brandRows(q) {
  if (q.length < 3) return "";
  if (brands?.q !== q) return `<li><button type="button" class="row act" data-act="brands" data-testid="brands"><span class="n">Search grocery brands for “${esc(q)}”</span></button></li>`;
  const head = `<li><h3>Grocery brands, per serving</h3></li>`, say = (t) => `${head}<li><p class="row" role="status">${t}</p></li>`;
  if (brands.state === "loading") return say("Searching the USDA brand list.");
  if (brands.state === "busy") return say("The brand search is over its limit for now. Scan the barcode, or try again in an hour.");
  if (brands.state === "failed") return say("The brand search needs a connection. Try again when you’re online.");
  if (!brands.list.length) return say("No brand foods match. Try the brand plus one word, or scan it.");
  return head + brands.list.map((p, i) => (p.foodId && getFood(p.foodId) ? pickRow(getFood(p.foodId)) : `<li><button type="button" class="row" data-act="brand-food" data-testid="brand-item" data-i="${i}" data-food="b${i}">
    <span class="n">${esc(p.name)}<small>${esc(servingText(p))}</small></span><span class="k">${esc(fmtKcal(p.nutrients.kcal))}</span></button></li>`)).join("");
}
const servingText = (p) => (p.assumed ? "100 g, serving size not listed" : `${p.measure ? `${p.measure.toLowerCase()}, ` : ""}${fmt(p.grams)} g`);
async function findBrands() {
  const q = pickInput.value.trim(), mine = brands = { q, state: "loading", list: [] };
  pickInput.blur();
  renderPick();
  try { mine.list = await searchBrands(readStated(q)?.name || q); mine.state = "ready"; } catch (e) { mine.state = e.code === "busy" ? "busy" : "failed"; }
  if (brands === mine && $("#pick-dlg").open) renderPick();
}
function pickBrand(i) {
  const p = brands.list[i], { food, fresh } = keepProduct(p);
  p.foodId = food.id;
  pickFood(food.id, fresh ? () => { store.removeLearned(food.id); p.foodId = null; } : null);
}

// ---- scan a barcode ----
let scan = null;            // { stop, code }
const scanNote = (t, enter = false) => { $("#scan-note").textContent = t; $("#scan-enter").hidden = !enter; };
async function openScan() {
  rollDay();
  const mine = scan = { stop: null, code: null };
  $("#scan-form").reset();
  open("#scan-dlg");
  $("#scan-title").focus();
  scanNote(`Hold the barcode in the box. One serving goes to ${where(day, targetMeal())}.`);
  try {
    const { startScan } = await import("./scan.js");
    if (scan !== mine) return;
    const stop = await startScan($("#scan-video"), guard((code) => { if (scan === mine) lookUp(code); }));
    if (scan === mine) mine.stop = stop; else stop();
  } catch (e) {
    console.error(e);
    if (scan === mine && !mine.code) scanNote(e.name === "NotAllowedError" ? "The camera is off for Plate. Allow it when asked, or type the number below." : "The camera didn’t start. Type the number below instead.");
  }
}
async function lookUp(code) {
  const mine = scan;
  mine.code = code;
  const own = byCode(code);
  if (own) { logScanned(own, false); return; }
  scanNote("Got it. Looking it up.");
  let p = null;
  try { p = await lookupCode(code); } catch (e) {
    if (scan === mine) scanNote(e.code === "busy" ? "The food databases are busy. Try again in a minute, or enter it from the label." : "Looking up a new food needs a connection. You can enter it from the label instead.", true);
    return;
  }
  if (scan !== mine) return;
  if (!p) { scanNote("That one isn’t in either database. Enter it once and Plate will know it next time.", true); return; }
  const { food, fresh } = keepProduct(p);
  logScanned(food, fresh, p.assumed);
}
function logScanned(food, fresh, assumed = false) {
  const { entry } = toEntry(food, 1, defUnit(food), day, targetMeal(), "pick");
  close("#scan-dlg");
  const [saved] = store.addEntries([{ ...entry, certainty: food.certainty, said: food.name, approx: assumed }]);
  render();
  logged(saved, fresh ? () => store.removeLearned(food.id) : null);
}
function endScan() { scan?.stop?.(); scan = null; }
$("#scan-form").addEventListener("submit", guard((e) => {
  e.preventDefault();
  const raw = e.target.elements.namedItem("code").value, code = normalizeCode(raw) || normalizeCode(raw, "UPC-E");
  if (!code) { scanNote("Check the number. A barcode has 8, 12 or 13 digits, with the small ones at each end."); return; }
  document.activeElement.blur();
  scan.stop?.();
  lookUp(code);
}));

function pickFood(id, extra) {
  if (picked.has(id)) { pickStep(id, 1); return; }
  const f = getFood(id), { entry } = toEntry(f, defQty(f), defUnit(f), day, targetMeal(), "pick");
  const [saved] = store.addEntries([f.certainty ? { ...entry, certainty: f.certainty, said: f.name } : entry]);
  picked.set(id, saved);
  renderPickKeep();
  logged(saved, () => { picked.delete(id); extra?.(); renderPickKeep(); });
}
function pickStep(id, dir) {
  const e = picked.get(id), step = e.unit === "g" ? 10 : dir < 0 && e.qty <= 1 ? 0.5 : 1, qty = e.qty + dir * step;
  if (qty > 0) picked.set(id, store.updateEntry(e.id, measure(getFood(id), qty, e.unit)));
  else { store.removeEntry(e.id); picked.delete(id); hideToast(); }
  renderPickKeep();
}
function renderPickKeep() {
  const top = pickList.scrollTop, a = document.activeElement, key = a?.dataset?.food && [a.dataset.act, a.dataset.food];
  render();
  renderPick();
  pickList.scrollTop = top;
  if (key) $(`[data-act="${key[0]}"][data-food="${CSS.escape(key[1])}"]`, pickList)?.focus({ preventScroll: true });
}
pickInput.addEventListener("input", () => { renderPick(); pickList.scrollTop = 0; });
pickInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); pickInput.blur(); } });
pickList.addEventListener("touchmove", () => { if (document.activeElement === pickInput) pickInput.blur(); }, { passive: true });

// ---- enter calories yourself, or correct a learned food ----
const quickForm = $("#quick-form");
let quickCode = null;       // the barcode waiting for numbers from its label
function openQuick(text, food = null, code = null) {
  quickCode = code;
  const s = readStated(text || ""), field = (n) => quickForm.elements.namedItem(n), n = food?.serving.nutrients;
  quickForm.reset();
  $("#quick-err").textContent = "";
  open("#quick-dlg");
  quickFor = food;
  $("#quick-title").textContent = food ? "Fix this food" : code ? "From the label, per serving" : "Enter calories yourself";
  $("#quick-form [type=submit] span").textContent = food ? "Save" : "Log";
  $("#quick-remove").hidden = !food;
  field("name").value = food?.name || s?.name || text || "";
  field("kcal").value = n ? (isNum(n.kcal) ? Math.round(n.kcal) : "") : s?.kcal ?? "";
  if (n && food.certainty === "known") for (const m of MACROS) field(m).value = isNum(n[m]) ? Math.round(n[m] * 10) / 10 : "";
  field(field("name").value ? "kcal" : "name").focus();
}
function logStated(name, kcal, macros = []) {
  const said = name || "Quick entry", entry = { date: day, meal: targetMeal(), foodId: null, name: said, qty: 1, unit: "serving", grams: null, via: "quick", ...(name && { said }), ...stated(kcal, said) };
  if (macros.some(isNum)) { MACROS.forEach((m, i) => { entry.nutrients[m] = macros[i]; }); entry.estimated = false; if (macros.every(isNum)) entry.certainty = "known"; }
  close("#quick-dlg"); close("#pick-dlg");
  const [saved] = store.addEntries([entry]), learned = learn(entry);
  if (quickCode && learned) { const f = getFood(learned.id); store.updateLearned(f.id, { aliases: [...new Set([...f.aliases, quickCode])] }); quickCode = null; }
  logged(saved, () => unlearn([learned]));
}
quickForm.addEventListener("submit", guard((e) => {
  e.preventDefault();
  const v = Object.fromEntries(new FormData(quickForm)), kcal = num(v.kcal), macros = MACROS.map((m) => num(v[m])), name = v.name.trim();
  if (kcal === null || kcal < 0 || kcal > 10000) { $("#quick-err").textContent = "Enter the calories as a number."; quickForm.elements.namedItem("kcal").focus(); return; }
  if (macros.some((x, i) => (x === null && v[MACROS[i]].trim()) || x < 0)) { $("#quick-err").textContent = "Protein, carbs and fat need to be numbers, or blank."; return; }
  if (!quickFor && quickCode && !name) { $("#quick-err").textContent = "Give it a name, so you can find it again."; quickForm.elements.namedItem("name").focus(); return; }
  if (!quickFor) { logStated(name, kcal, macros); return; }
  store.updateLearned(quickFor.id, macros.some(isNum) ? { name, statedKcal: kcal, nutrients: { kcal, protein: macros[0], carbs: macros[1], fat: macros[2] } } : { name, statedKcal: kcal, nutrients: stated(kcal, name).nutrients, certainty: "macros" });
  close("#quick-dlg");
  toast("Saved. Meals you already logged stay as they were.");
}));

// ---- edit one item: a saved entry, or an ingredient of the open batch ----
function openEdit(entry, { key = null, ingredient = false } = {}) {
  edit = { id: entry.id, key, ingredient, now: structuredClone(entry) };
  renderEdit();
  open("#edit-dlg");
  $("#edit-title").focus();
}
const editTotals = (e) => esc(`${fmtKcal(e.nutrients.kcal)}. Protein ${fmt(e.nutrients.protein)} g, carbs ${fmt(e.nutrients.carbs)} g, fat ${fmt(e.nutrients.fat)} g`);
function renderEdit() {
  const e = edit.now, f = getFood(e.foodId), loose = MARK[e.certainty];
  const units = f ? [...new Set([...(f.units || []).map((u) => u.name), ...(f.perServing ? [] : ["g", "oz"]), e.unit].filter(Boolean))] : [e.unit || "serving"];
  const quick = e.unit === "g" ? [50, 100, 150, 200, 300] : [0.5, 1, 1.5, 2, 3];
  const alts = loose || e.check ? (e.alternatives || []).filter((x) => x !== e.foodId).slice(0, 4).map(getFood).filter(Boolean) : [];
  $("#edit-body").innerHTML = `<div class="dlg-head"><h2 id="edit-title" tabindex="-1">${esc(e.name)}</h2><button type="button" class="text-btn" data-act="close">Done</button></div>
    <p class="edit-k"><span id="edit-k" aria-live="polite">${editTotals(e)}</span>${mark(e)}</p>
    <div class="qty"><button type="button" data-act="edit-step" data-d="-1" aria-label="Less">−</button>
      <input id="edit-qty" type="text" inputmode="decimal" enterkeyhint="done" aria-label="Amount" autocomplete="off" value="${esc(Math.round(e.qty * 100) / 100)}">
      <button type="button" data-act="edit-step" data-d="1" aria-label="More">+</button>
      <select id="edit-unit" aria-label="Unit">${units.map((u) => `<option value="${esc(u)}"${u === e.unit ? " selected" : ""}>${esc(u === "g" ? "grams" : u === "oz" ? "ounces" : unitLabel(f, u, e.qty))}</option>`).join("")}</select></div>
    <div class="chips">${quick.map((q) => `<button type="button" class="chip" data-act="edit-qty" data-q="${q}" aria-pressed="${q === e.qty}">${fmtQty(q)}</button>`).join("")}</div>
    ${loose ? `<label class="field">Calories, if you know them <input id="edit-kcal" type="text" inputmode="decimal" enterkeyhint="done" autocomplete="off" value="${isNum(e.statedKcal) ? Math.round(e.statedKcal) : ""}"></label>` : ""}
    ${alts.length ? `<p>${e.check ? `Heard “${esc(e.check)}”. ` : ""}Is it one of these?</p><div class="chips">${alts.map((a) => `<button type="button" class="chip" data-act="edit-food" data-food="${esc(a.id)}">${esc(a.name)}</button>`).join("")}</div>` : ""}
    ${edit.ingredient ? "" : `<fieldset class="seg"><legend>Meal</legend>${MEALS.map((m) => `<label><input type="radio" name="edit-meal" value="${m}"${m === e.meal ? " checked" : ""}><span>${cap(m)}</span></label>`).join("")}</fieldset>`}
    <button type="button" class="text-btn" data-act="edit-remove">Remove</button>`;
}
function applyEdit(patch, redraw = true) {
  const o = edit.now, e = { ...o, ...patch }, f = getFood(e.foodId);
  if ("qty" in patch || "unit" in patch || patch.foodId) {
    if (!(e.qty > 0)) return;
    const k = e.qty / (o.qty || 1), m = f ? measure(f, e.qty, e.unit) : { grams: isNum(o.grams) ? o.grams * k : null, nutrients: scale(o.nutrients, k), ...(isNum(o.statedKcal) && { statedKcal: o.statedKcal * k }) };
    if (!m) return;
    Object.assign(patch, m);
  }
  patch.check = null;
  edit.now = { ...o, ...patch };
  if (edit.id) edit.now = store.updateEntry(edit.id, { ...patch, certainty: edit.now.certainty }) || edit.now;
  if (sess && edit.key) sess.overrides.set(edit.key, { entry: structuredClone(edit.now) });
  if (sess && edit.ingredient) commitSession(); else render();
  if (!redraw) { $("#edit-k").innerHTML = editTotals(edit.now); return; }
  const a = document.activeElement, data = a?.dataset || {};
  const sel = data.act ? `[data-act="${data.act}"]${data.q ? `[data-q="${data.q}"]` : ""}${data.d ? `[data-d="${data.d}"]` : ""}` : a?.id ? `#${a.id}` : a?.name ? `[name="${a.name}"]:checked` : null;
  renderEdit();
  if (sel) $(sel, $("#edit-body"))?.focus({ preventScroll: true });
}
// New knowledge about the food itself, not just the amount: remember it for next time (an open session learns when it settles).
function correct(patch) { applyEdit(patch); if (!sess) learn(edit.now); }
const editBody = $("#edit-body");
editBody.addEventListener("input", guard((e) => { if (e.target.id === "edit-qty") { const q = num(e.target.value); if (q > 0) applyEdit({ qty: q }, false); } }));
editBody.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("input[type=text]")) { e.preventDefault(); e.target.blur(); close("#edit-dlg"); } });
editBody.addEventListener("change", guard((e) => {
  if (!edit) return;
  const { id, name, value } = e.target;
  // Switching to grams keeps the same amount of food; switching from grams to a unit starts at one.
  if (id === "edit-unit") applyEdit(value === "g" && isNum(edit.now.grams) ? { unit: "g", qty: Math.round(edit.now.grams) } : { unit: value, qty: edit.now.unit === "g" ? 1 : edit.now.qty });
  if (id === "edit-kcal") { const k = num(value); if (k !== null && k >= 0 && k <= 10000) correct({ foodId: null, ...stated(k, edit.now.name) }); }
  if (name === "edit-meal") applyEdit({ meal: value });
}));
function removeEdited() {
  const { id, key } = edit, s = sess;
  close("#edit-dlg");
  if (s && key) {
    s.overrides.set(key, { removed: true });
    soft();
    toast("Removed", () => { if (sess === s) { s.overrides.delete(key); soft(); } });
    return;
  }
  const gone = store.removeEntry(id);
  if (gone) toast(`${short(gone.name)} removed`, () => store.restoreEntry(gone));
  render();
}

// ---- questions, worded once and used in both setup and Settings ----
const radios = (cls, name, legend, options, value) => `<fieldset class="${cls}"><legend>${legend}</legend>${options.map(([v, label, note]) => `<label><input type="radio" name="${name}" value="${v}"${String(value) === v ? " checked" : ""}><span>${label}${note ? `<small>${note}</small>` : ""}</span></label>`).join("")}</fieldset>`;
const Q = {
  goalType: { title: "What do you want?", html: (p) => radios("opts", "goalType", "What do you want?", [["lose", "Lose weight"], ["maintain", "Maintain my weight"], ["track", "Just track what I eat"]], p.goalType) },
  about: { title: "About you", html: (p) => {
    const text = (label, name, value, mode = "decimal") => `<label class="field">${label} <input name="${name}" type="text" inputmode="${mode}" autocomplete="off" value="${esc(value ?? "")}"></label>`;
    const ft = p.heightIn ? Math.floor(p.heightIn / 12) : "", inch = p.heightIn ? Math.round((p.heightIn % 12) * 10) / 10 : "";
    return `${radios("seg", "sex", "Sex, used by the calorie formula", [["male", "Male"], ["female", "Female"]], p.sex)}
      <div class="cols">${text("Age", "age", p.age, "numeric")}
      <div class="field">Height <span class="pair"><input name="ft" type="text" inputmode="numeric" aria-label="Height, feet" autocomplete="off" value="${esc(ft)}"><span>ft</span><input name="inch" type="text" inputmode="decimal" aria-label="Height, inches" autocomplete="off" value="${esc(inch)}"><span>in</span></span></div>
      ${text("Weight today, lb", "weightLb", p.weightLb)}<div data-lose>${text("Target weight, lb", "targetLb", p.targetLb)}</div></div>
      <div data-lose>${radios("seg", "lbPerWeek", "Pace, lb per week", [["0.5", "½"], ["1", "1"], ["1.5", "1½"], ["2", "2"]], p.lbPerWeek ?? 1)}</div>`;
  } },
  activity: { title: "How active is your day?", html: (p) => radios("opts", "activity", "How active is your day?", [["sedentary", "Mostly sitting", "Desk work, driving"], ["light", "Light", "On your feet some of the day, short walks"], ["moderate", "Moderate", "On your feet most of the day, or exercise most days"], ["active", "Active", "Physical work, or hard exercise most days"]], p.activity ?? "light") },
  lifts: { title: "Do you lift weights regularly?", html: (p) => radios("opts", "lifts", "Do you lift weights regularly?", [["true", "Yes", "Sets a higher protein goal"], ["false", "No"]], p.lifts ?? false) },
  headline: { title: "Show calories eaten or calories left?", html: () => radios("opts", "headline", "Show calories eaten or calories left?", [["eaten", "Calories eaten"], ["left", "Calories left"]], store.getSettings().headline) },
};
function readAnswers(form) {
  const v = Object.fromEntries(new FormData(form)), out = {};
  for (const k of ["goalType", "sex", "activity"]) if (k in v) out[k] = v[k];
  for (const k of ["age", "weightLb", "targetLb", "lbPerWeek"]) if (k in v) out[k] = num(v[k]);
  if ("ft" in v) { const ft = num(v.ft); out.heightIn = ft === null ? null : ft > 8 ? ft : ft * 12 + (num(v.inch) ?? 0); }   // "70" in the feet box means inches
  if ("lifts" in v) out.lifts = v.lifts === "true";
  return out;
}
const complete = (p) => ({ lifts: false, activity: "light", lbPerWeek: 1, ...p, ...(p.goalType === "maintain" && { targetLb: p.weightLb ?? null }) });
function goalHtml(p) {
  if (p.goalType === "track") return `<p>No daily goal. ${esc(APP)} adds up what you eat.</p>`;
  const missing = [["age", "age"], ["heightIn", "height"], ["weightLb", "weight"], ["targetLb", "target weight"]].filter(([k]) => !(p[k] > 0)).map(([, n]) => n);
  if (!p.sex) missing.unshift("sex");
  if (missing.length) return `<p>${missing.length >= 4 ? "Fill this in to see a daily goal. Logging works without it." : `Still needed for a goal: ${esc(missing.join(", "))}.`}</p>`;
  const g = computeGoals(p), warn = g.warnings.map((w) => `<p class="warn">${esc(w)}</p>`).join("");
  if (!isNum(g.kcal)) return warn;
  const diff = g.tdee - g.kcal, rate = Math.round((Math.abs(diff) / 500) * 10) / 10;
  const how = `Your body and day use about ${fmt(g.tdee)} kcal${Math.abs(diff) < 25 ? ", and this matches it." : `. Eating ${fmt(Math.abs(diff))} ${diff > 0 ? "less loses" : "more gains"} about ${rate} lb a week.`}`;
  return `<p><strong>${fmt(g.kcal)} kcal a day</strong></p><p>Protein ${fmt(g.protein)} g, carbs ${fmt(g.carbs)} g, fat ${fmt(g.fat)} g</p><p>${how}</p>
    ${g.etaWeeks > 0 ? `<p>About ${g.etaWeeks} weeks to ${esc(p.targetLb)} lb. This is an estimate.</p>` : ""}${warn}`;
}
const showLose = (form, p) => { for (const el of $$("[data-lose]", form)) el.hidden = p.goalType === "maintain" || p.goalType === "track"; };
function saveProfile(p) {
  store.setProfile(p);
  if (p.weightLb > 0) store.logWeight(today, p.weightLb);
}

// ---- settings ----
const goalsForm = $("#goals-form"), prefs = $("#prefs");
function openSettings() {
  const p = store.getProfile() || {}, s = store.getSettings();
  goalsForm.innerHTML = [Q.goalType, Q.about, Q.activity, Q.lifts].map((q) => q.html(p)).join("") + `<div id="goal-result" class="result" aria-live="polite"></div><button type="submit" class="plate solid wide" data-testid="goals-save"><span>Save goal</span></button>`;
  prefs.innerHTML = Q.headline.html() + radios("seg", "theme", "Light or dark", [["auto", "Match phone"], ["light", "Light"], ["dark", "Dark"]], s.theme)
    + `<fieldset class="swatches"><legend>Colors</legend>${PALETTES.map(([id, name]) => `<label data-testid="palette-${id}" data-palette="${id}"><input type="radio" name="palette" value="${id}"${id === s.palette ? " checked" : ""}><span><i class="sw">${MEALS.map((m) => `<i style="background:var(--${m})"></i>`).join("")}</i>${name}</span></label>`).join("")}</fieldset>`;
  renderMyFoods();
  showGoal();
  open("#settings-dlg");
  $("#settings-title").focus();
}
function renderMyFoods() {
  $("#my-foods").innerHTML = store.learnedFoods().map((f) => `<li><button type="button" class="row" data-act="my-food" data-food="${esc(f.id)}"><span class="n">${nameHtml(f)}${mark(f)}<small>${esc(amount(f.serving, f))}</small></span><span class="k">${uncounted(f.serving) ? "–" : fmtKcal(f.serving.nutrients.kcal)}</span></button></li>`).join("")
    || `<li><p>Foods you name that aren’t in the list are remembered here.</p></li>`;
}
function showGoal() {
  const p = complete(readAnswers(goalsForm));
  showLose(goalsForm, p);
  $("#goal-result").innerHTML = goalHtml(p) + weightLine();
}
function weightLine() {
  const w = store.weights(), a = w[0], b = w.at(-1);
  if (w.length < 2) return "";
  const d = Math.round((b.lb - a.lb) * 10) / 10;
  return `<p>${d ? `${Math.abs(d)} lb ${d < 0 ? "down" : "up"}` : "No change"} since ${esc(dayName(a.date))}.</p>`;
}
goalsForm.addEventListener("input", showGoal);
goalsForm.addEventListener("submit", guard((e) => {
  e.preventDefault();
  const p = complete(readAnswers(goalsForm));
  if (!p.goalType && p.targetLb && p.weightLb) p.goalType = p.targetLb === p.weightLb ? "maintain" : "lose";
  saveProfile(p);
  close("#settings-dlg");
  toast(goalNow() || p.goalType === "track" ? "Goal saved" : "Answers saved. A goal needs all of them.");
  render();
}));
prefs.addEventListener("submit", (e) => e.preventDefault());
prefs.addEventListener("change", guard((e) => { store.setSettings({ [e.target.name]: e.target.value }); applyLook(); render(); }));
// index.html applies the saved look before first paint; "look" is the copy it reads.
const darkQuery = matchMedia("(prefers-color-scheme: dark)");
function applyLook() {
  const { theme, palette } = store.getSettings();
  root.dataset.palette = palette;
  root.dataset.mode = theme === "auto" ? (darkQuery.matches ? "dark" : "light") : theme;
  local.set("look", { theme, palette });
  $("meta[name=theme-color]").content = getComputedStyle(root).getPropertyValue("--ground").trim();
}
darkQuery.addEventListener("change", applyLook);

// ---- first-run setup ----
let setup = null;
const setupForm = $("#setup-form");
const setupSteps = () => (setup.p.goalType === "track" ? ["goalType"] : ["goalType", "about", "activity", "lifts", "headline", "result"]);
function openSetup() { setup = { at: 0, p: { goalType: "track" } }; open("#setup-dlg"); renderSetup(); }
function renderSetup() {
  const step = setupSteps()[setup.at], q = Q[step];
  $("#setup-title").textContent = q ? q.title : "Your daily goal";
  $("#setup-body").innerHTML = q ? q.html(setup.p) : `<div class="result">${goalHtml(complete(setup.p))}</div>`;
  showLose(setupForm, setup.p);
  $("#setup-step").textContent = q ? `${setup.at + 1} of 5` : "";
  $("#setup-back").style.visibility = setup.at ? "" : "hidden";
  $("[data-act=setup-skip]").style.visibility = q ? "" : "hidden";
  $("[data-act=setup-next] span").textContent = q ? "Next" : "Start logging";
  setupForm.scrollTop = 0;
  $("#setup-title").focus();
}
function keepSetup() {
  const { headline } = Object.fromEntries(new FormData(setupForm));
  Object.assign(setup.p, readAnswers(setupForm));
  if (headline) store.setSettings({ headline });
}
function endSetup(save) {
  if (save) saveProfile(complete(setup.p));
  store.setSettings({ setupDone: true });
  close("#setup-dlg");
  render();
}
setupForm.addEventListener("submit", (e) => e.preventDefault());
setupForm.addEventListener("keydown", guard((e) => { if (e.key === "Enter") { e.preventDefault(); actions["setup-next"](); } }));

// ---- backup ----
async function exportBackup() {
  const name = `${APP.toLowerCase()}-backup-${today}.json`, file = new File([store.exportJSON()], name, { type: "application/json" });
  // An installed iPhone app has no download list, so the share sheet (Save to Files) comes first there.
  if (IOS && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); toast("Copy saved"); return; } catch (err) { if (err.name === "AbortError") return; }
  }
  const a = document.createElement("a"), url = URL.createObjectURL(file);
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  toast("Copy saved");
}
$("#import-file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text(), before = store.exportJSON();
    e.target.value = "";
    store.importJSON(text);
    store.setSettings({ setupDone: true });
    for (const d of $$("dialog[open]")) close(`#${d.id}`);
    applyLook();
    render();
    toast("Log restored from your copy", () => { store.importJSON(before); applyLook(); });
  } catch (err) { toast(explain(err)); }
});

// ---- actions ----
const goDay = (d) => { day = d > today ? today : d; mealChoice = null; render(); scrollTo(0, 0); };
const actions = {
  ...sessActions,
  talk: () => openTalk(), pick: openPick, scan: openScan, brands: findBrands, "brand-food": (b) => pickBrand(+b.dataset.i),
  "scan-enter": () => { const { code } = scan; close("#scan-dlg"); openQuick("", null, code); }, settings: openSettings, export: () => exportBackup().catch((err) => toast(explain(err))),
  import: () => $("#import-file").click(),
  close: (b) => close(`#${b.closest("dialog").id}`),
  reload: () => { foodsState = "loading"; render(); loadFoodList(); },
  flip: () => { if (!goalNow()) { openSettings(); return; } store.setSettings({ headline: store.getSettings().headline === "left" ? "eaten" : "left" }); render(); },
  "day-prev": () => goDay(shift(day, -1)), "day-next": () => goDay(shift(day, 1)),
  yesterday: () => { const g = store.yesterdayGap(new Date()); if (g) { goDay(g.date); [mealChoice] = g.missingMeals; } render(); },
  "gap-skip": (b) => { local.set("gapSkipped", b.dataset.date); render(); },
  "install-skip": () => { local.set("installSkipped", true); render(); },
  repeat: (b) => {
    rollDay();
    const meal = targetMeal(), r = store.repeats(meal, new Date()).find((x) => x.key === b.dataset.key);
    if (!r) return;
    const ids = store.addEntries(r.entries.map((e) => ({ ...e, date: day, meal, via: "repeat" }))).map((e) => e.id);
    toast(`${r.entries.length === 1 ? short(r.label) : `${r.entries.length} foods`}, ${fmtKcal(r.kcal)}, added to ${where(day, meal)}`, () => takeBack(ids), { show: ids });
  },
  serve: (b) => { rollDay(); serve(b.dataset.id, day, targetMeal()); },
  edit: (b) => { const e = store.entriesFor(day).find((x) => x.id === b.dataset.id); if (e) openEdit(e); },
  "edit-step": (b) => { const e = edit.now, d = +b.dataset.d, s = e.unit === "g" ? 10 : d < 0 && e.qty <= 1 ? 0.5 : 1; applyEdit({ qty: e.qty + d * s }); },
  "edit-qty": (b) => applyEdit({ qty: +b.dataset.q }),
  "edit-food": (b) => { const f = getFood(b.dataset.food); correct({ foodId: f.id, name: f.name, certainty: f.certainty || "known", statedKcal: null, estimated: false, unit: measure(f, edit.now.qty, edit.now.unit) ? edit.now.unit : defUnit(f) }); },
  "edit-remove": removeEdited,
  "pick-food": (b) => pickFood(b.dataset.food), "pick-more": (b) => pickStep(b.dataset.food, 1), "pick-less": (b) => pickStep(b.dataset.food, -1),
  quick: () => openQuick(pickInput.value.trim()),
  stated: () => { const s = readStated(pickInput.value.trim()); if (s) logStated(s.name, s.kcal); },
  "my-food": (b) => openQuick("", getFood(b.dataset.food)),
  "my-remove": () => { const gone = store.removeLearned(quickFor.id); close("#quick-dlg"); renderMyFoods(); toast(`${gone.name} forgotten`, () => { store.learnFood(gone); renderMyFoods(); }); },
  "batch-new": () => { close("#pick-dlg"); openTalk({ batch: true }); },
  "batch-edit": (b) => { close("#pick-dlg"); openTalk({ recipe: savedRecipe(b.dataset.id) }); },
  "setup-next": () => { keepSetup(); if (++setup.at >= setupSteps().length) endSetup(true); else renderSetup(); },
  "setup-back": () => { keepSetup(); setup.at--; renderSetup(); },
  "setup-skip": () => { const asked = setup.at > 0; if (asked) keepSetup(); endSetup(asked); },
};
const ONE_TAP = new Set(["repeat", "serve", "pick-food", "brand-food", "stated", "batch-log"]);
document.addEventListener("click", guard((e) => {
  const b = e.target.closest("[data-act]");
  if (!b || b.disabled) return;
  if (ONE_TAP.has(b.dataset.act)) {
    const now = Date.now(), what = b.dataset.act + (b.dataset.food || ""), again = now - lastTap.at < DOUBLE_TAP_MS && lastTap.act === what;
    lastTap = { at: now, act: what };
    if (again) return;
  }
  actions[b.dataset.act](b);
}));
$("#meal-select").addEventListener("change", (e) => { mealChoice = e.target.value; render(); });

// ---- start, return to the app, updates ----
async function loadFoodList() {
  try {
    const r = await fetch("data/foods.json");
    if (!r.ok) throw new Error(r.status);
    const json = await r.json();
    Food.loadFoods(json); foods = json.foods; browseHtml = null; foodsState = "ready";
  } catch { foodsState = "failed"; }
  render();
  if (sess) { if (talkInput.value.trim()) changed(); else renderSession(); }
  if ($("#pick-dlg").open) renderPick();
}
let hiddenAt = 0, updateReady = false;
// Leaving the app mid-sentence must not lose words that haven't been saved yet.
const saveNow = guard(() => { if (sess?.dirty) soft(); });
addEventListener("pagehide", saveNow);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { hiddenAt = Date.now(); saveNow(); if ($("#scan-dlg").open) close("#scan-dlg"); return; }
  if ($("dialog[open]")) return;
  if (updateReady) { location.reload(); return; }
  rollDay();
  if (Date.now() - hiddenAt > 10 * 60000) { day = today; mealChoice = null; }
  render();
  askForUpdate();
});
setInterval(() => { if (!document.hidden && !$("dialog[open]")) { rollDay(); render(); } }, 60000);

const askForUpdate = () => navigator.serviceWorker?.controller?.postMessage("refresh");
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (e) => { if (e.data === "updated") updateReady = true; });
  addEventListener("load", () => navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(askForUpdate, () => {}));
}

applyLook();
fit();
render();
if (!store.getSettings().setupDone && !store.problem()) openSetup();
requestAnimationFrame(() => setTimeout(loadFoodList));   // paint first; the food list is a few megabytes
