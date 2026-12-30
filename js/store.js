// Persistence for the calorie tracker: synchronous, localStorage-backed, no DOM at import time.
//
// Storage durability on iOS (checked 2026-12-29):
// - Safari deletes script-writable storage (incl. localStorage) after 7 days of Safari use without
//   interaction with the site. A Home Screen web app has its own day-of-use counter, and WebKit says it
//   does not expect its data to be deleted. https://webkit.org/blog/10218/
// - It is still "best-effort": WebKit can evict a whole origin under storage pressure unless the origin is
//   in persistent mode. navigator.storage.persist() is granted by heuristics, one being that the site runs
//   as a Home Screen web app, so it is worth calling: see requestPersistence(). https://webkit.org/blog/14403/
// - Neither protects against deleting the app or clearing website data, so JSON export is the real backup.
//
// Every failed write throws StoreError (code: "quota" | "unavailable" | "newer-version" |
// "invalid-entry" | "invalid-import") and leaves the previously saved data untouched.

export const SCHEMA_VERSION = 3;
const KEY = 'calorie-app:data';
const PRE_IMPORT_KEY = 'calorie-app:pre-import';
const CORRUPT_PREFIX = 'calorie-app:corrupt:';

// Migration hook: MIGRATIONS[n] turns version-n data into version n+1. Add one when SCHEMA_VERSION rises.
const MIGRATIONS = {
  0: d => ({ ...d, version: 1 }),
  // Batch meals, and first-run setup. A profile saved before goalType existed keeps having a goal, and its owner
  // is not sent back through setup.
  1: d => {
    const next = { ...d, version: 2, recipes: [] };
    if (isObject(d.profile)) {
      next.profile = {
        lifts: false,
        goalType: d.profile.targetLb < d.profile.weightLb ? 'lose' : 'maintain',
        ...d.profile,
      };
      next.settings = { setupDone: true, ...d.settings };
    }
    return next;
  },
  // Foods he taught the app, and how sure we are of each entry.
  2: d => ({
    ...d,
    version: 3,
    learned: [],
    entries: d.entries.map(e => (isObject(e) ? { ...e, certainty: certaintyOf(e) } : e)),
  }),
};

const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];
const MAIN_MEALS = ['breakfast', 'lunch', 'dinner'];
const NUTRIENTS = ['kcal', 'protein', 'carbs', 'fat', 'fiber', 'sugar', 'sodiumMg'];
const BATCH_GAP_MS = 15 * 60 * 1000;   // items logged this close together form one meal combo
const HALF_LIFE_DAYS = 14;             // a combo's weight halves every two weeks

export class StoreError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.name = 'StoreError';
    this.code = code;
    if (cause) this.cause = cause;
  }
}

// ---------- dates (always LOCAL, never toISOString) ----------

const pad = n => String(n).padStart(2, '0');

export function localDate(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function mealForTime(date) {
  const m = date.getHours() * 60 + date.getMinutes();
  if (m < 10 * 60 + 30) return 'breakfast';
  if (m < 15 * 60) return 'lunch';
  if (m < 17 * 60) return 'snack';
  if (m < 21 * 60 + 30) return 'dinner';
  return 'snack';
}

// Calendar arithmetic is done in UTC on the Y-M-D parts, so DST days (23 or 25 h) cannot skew it.
const dayNumber = s => {
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86400000;
};
const fromDayNumber = n => new Date(n * 86400000).toISOString().slice(0, 10);
const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && fromDayNumber(dayNumber(s)) === s;

/** Ask the browser not to evict our data. Resolves true if persistent. Safe to call anywhere. */
export async function requestPersistence() {
  try {
    const s = globalThis.navigator?.storage;
    if (!s?.persist) return false;
    return (await s.persisted?.()) || (await s.persist());
  } catch {
    return false;
  }
}

// ---------- shapes ----------

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const num = v => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);   // unknown stays null
const cleanNutrients = n => Object.fromEntries(NUTRIENTS.map(k => [k, num(n?.[k])]));

// Settings: the first value listed is the default. Stored settings hold only what the user has chosen.
const SETTINGS = { headline: ['eaten', 'left'], theme: ['auto', 'light', 'dark'], setupDone: [false, true],
  palette: ['blue', 'mono', 'clay', 'forest', 'plum'] };
const PROFILE_DEFAULTS = { lifts: false, goalType: 'track' };
const GOAL_TYPES = ['lose', 'maintain', 'track'];
const DEFAULT_SETTINGS = Object.fromEntries(Object.entries(SETTINGS).map(([k, v]) => [k, v[0]]));
const cleanSettings = s => Object.fromEntries(Object.entries(SETTINGS)
  .filter(([k, allowed]) => allowed.includes(s?.[k])).map(([k]) => [k, s[k]]));

const emptyData = () => ({ version: SCHEMA_VERSION, entries: [], profile: null, weights: [], settings: {}, recipes: [], learned: [] });

const isStoredEntry = e => isObject(e) && typeof e.id === 'string' && e.id !== '' && isDate(e.date)
  && MEALS.includes(e.meal) && typeof e.name === 'string' && (e.nutrients == null || isObject(e.nutrients));
const isWeight = w => isObject(w) && isDate(w.date) && num(w.lb) > 0;

function migrate(data) {
  let d = data;
  for (let v = d.version; v < SCHEMA_VERSION; v++) d = MIGRATIONS[v](d);
  return d;
}

let idCounter = 0;
const newId = () => globalThis.crypto?.randomUUID?.()
  ?? `${Date.now().toString(36)}-${(idCounter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const nutrientKeys = list => (Array.isArray(list) ? NUTRIENTS.filter(k => list.includes(k)) : []);

// How sure we are: "known" (library, label or confirmed), "macros" (calories stated, macros estimated or missing),
// "guess" (closest library match), "unknown" (no calories at all). Ordered from least to most certain.
const CERTAINTY = ['unknown', 'guess', 'macros', 'known'];
function certaintyOf(x, kcal = num(x.statedKcal) ?? num(x.nutrients?.kcal)) {
  if (kcal === null) return 'unknown';
  if (CERTAINTY.includes(x.certainty) && x.certainty !== 'unknown') return x.certainty;
  return num(x.statedKcal) !== null ? 'macros' : 'known';
}

function makeEntry(input, now) {
  if (!isObject(input)) throw new StoreError('invalid-entry', 'Entry must be an object.');
  const createdAt = typeof input.createdAt === 'string' && !Number.isNaN(Date.parse(input.createdAt))
    ? input.createdAt : now.toISOString();
  const date = input.date ?? localDate(new Date(createdAt));
  const meal = input.meal ?? mealForTime(now);
  if (!isDate(date)) throw new StoreError('invalid-entry', `Bad date: ${date}`);
  if (!MEALS.includes(meal)) throw new StoreError('invalid-entry', `Bad meal: ${meal}`);
  const statedKcal = num(input.statedKcal);
  const nutrients = cleanNutrients(input.nutrients);
  if (statedKcal !== null) nutrients.kcal = statedKcal;      // a stated number always wins
  const partial = nutrientKeys(input.partial).filter(k => k !== 'kcal' || statedKcal === null);
  const entry = {
    ...clone(input),
    id: typeof input.id === 'string' && input.id ? input.id : newId(),
    date, meal,
    foodId: input.foodId ?? null,
    name: String(input.name ?? input.raw ?? 'Unnamed item'),
    qty: num(input.qty),
    unit: input.unit ?? null,
    grams: num(input.grams),
    nutrients,
    estimated: input.estimated === true,
    approx: input.approx === true,
    statedKcal,
    certainty: certaintyOf(input, nutrients.kcal),
    via: input.via ?? 'text',
    createdAt,
  };
  // partial: nutrients whose value is only a lower bound (a batch with an unknown ingredient).
  if (partial.length) entry.partial = partial;
  else delete entry.partial;
  return entry;
}

// ---------- batch meals ----------

const RECIPE_PREFIX = 'recipe:';

const isStoredRecipe = r => isObject(r) && typeof r.id === 'string' && r.id !== '' && num(r.servings) > 0
  && Array.isArray(r.items) && r.items.length > 0 && r.items.every(isObject);

function nameFor(items) {
  const top = [...items].sort((a, b) => (num(b.grams) ?? 0) - (num(a.grams) ?? 0))
    .map(i => i.name).filter((n, i, all) => n && all.indexOf(n) === i).slice(0, 2);
  const name = top.join(' & ') || 'Batch meal';
  return name[0].toUpperCase() + name.slice(1);
}

// Derives everything that depends on the ingredients. missing[k] counts ingredients with no value for k, so
// perServing[k] is a lower bound whenever it is above 0; unrecognised names the ingredients to fix.
function makeRecipe(input, now) {
  const servings = num(input?.servings);
  if (!(servings > 0)) throw new StoreError('invalid-entry', 'A batch needs a number of servings above 0.');
  if (!Array.isArray(input.items) || !input.items.length || !input.items.every(isObject)) {
    throw new StoreError('invalid-entry', 'A batch needs at least one ingredient.');
  }
  const items = input.items.map(i => {
    const nutrients = cleanNutrients(i.nutrients);
    if (num(i.statedKcal) !== null) nutrients.kcal = i.statedKcal;
    return { ...clone(i), foodId: i.foodId ?? null, name: String(i.name ?? i.raw ?? 'Unnamed item'), nutrients };
  });
  const { total, missing } = sum(items);
  const perServing = Object.fromEntries(NUTRIENTS.map(k =>
    [k, total[k] === null ? null : Math.round(total[k] / servings * 100) / 100]));
  return {
    id: typeof input.id === 'string' && input.id ? input.id : newId(),
    name: String(input.name ?? '').trim() || nameFor(items),
    servings,
    items,
    perServing,
    missing,
    unrecognised: items.filter(i => i.foodId === null && num(i.statedKcal) === null).map(i => i.name),
    createdAt: typeof input.createdAt === 'string' && !Number.isNaN(Date.parse(input.createdAt))
      ? input.createdAt : now.toISOString(),
  };
}

function batchCertainty(recipe) {
  const all = recipe.items.map(i => certaintyOf(i));
  if (all.includes('unknown') || all.includes('guess')) return 'guess';   // no kcal at all gives "unknown" later
  return all.includes('macros') ? 'macros' : 'known';
}

// The entry fields for qty servings of a batch, as it is now. Logged entries are snapshots.
function servingsOf(recipe, qty) {
  const weighed = recipe.items.every(i => num(i.grams) !== null);
  return {
    foodId: RECIPE_PREFIX + recipe.id,
    name: recipe.name,
    qty,
    unit: 'serving',
    grams: weighed ? recipe.items.reduce((a, i) => a + i.grams, 0) / recipe.servings * qty : null,
    nutrients: Object.fromEntries(NUTRIENTS.map(k =>
      [k, recipe.perServing[k] === null ? null : Math.round(recipe.perServing[k] * qty * 100) / 100])),
    partial: NUTRIENTS.filter(k => recipe.missing[k] > 0),
    estimated: recipe.items.some(i => i.estimated === true),
    approx: recipe.items.some(i => i.approx === true),
    certainty: batchCertainty(recipe),
  };
}

// An entry built elsewhere for a saved batch still has to carry the batch's incompleteness.
function withBatchFlags(input, recipes) {
  if (input?.partial !== undefined || !String(input?.foodId).startsWith(RECIPE_PREFIX)) return input;
  const recipe = recipes.find(r => RECIPE_PREFIX + r.id === input.foodId);
  return recipe ? { ...input, partial: NUTRIENTS.filter(k => recipe.missing[k] > 0) } : input;
}

// ---------- learned foods ("My foods") ----------

const LEARNED_PREFIX = 'my:';
const slug = name => String(name ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');

const isStoredLearned = f => isObject(f) && typeof f.id === 'string' && f.id.startsWith(LEARNED_PREFIX)
  && typeof f.name === 'string' && slug(f.name) !== '' && isObject(f.serving);

const scale = (nutrients, factor) => Object.fromEntries(NUTRIENTS.map(k =>
  [k, num(nutrients?.[k]) === null ? null : Math.round(nutrients[k] * factor * 100) / 100]));

// A Food that food.js can match and measure. `serving` is what he described; per100g and units derive from it.
// Without a weight it follows the library's perServing convention: "100 g" stands for one serving.
function makeLearned({ id, name, aliases, serving, createdAt, updatedAt }, now) {
  const qty = num(serving.qty) || 1;
  const grams = num(serving.grams) || null;
  const unit = serving.unit && !['g', 'gram', 'grams'].includes(serving.unit) ? serving.unit : 'serving';
  const perUnit = unit === 'serving' && ['g', 'gram', 'grams'].includes(serving.unit) ? 1 : qty;
  const nutrients = cleanNutrients(serving.nutrients);
  const stated = num(serving.statedKcal);
  if (stated !== null) nutrients.kcal = stated;
  return {
    id, name,
    aliases: Array.isArray(aliases) ? aliases.filter(a => typeof a === 'string') : [],
    category: 'my',
    brand: null,
    certainty: certaintyOf(serving, nutrients.kcal),
    per100g: scale(nutrients, grams ? 100 / grams : 1 / perUnit),
    units: [{ name: unit, grams: grams ? grams / perUnit : 100 }],
    ...(grams ? {} : { perServing: true }),
    serving: { qty, unit: serving.unit ?? 'serving', grams, nutrients, statedKcal: stated, certainty: serving.certainty },
    createdAt: createdAt ?? now.toISOString(),
    updatedAt: updatedAt ?? now.toISOString(),
  };
}

const findLearned = (list, name) => list.find(f => [f.name, ...f.aliases].some(n => slug(n) === slug(name)));

// Entries still waiting for this food's calories get them, scaled to their own amount. No other entry changes.
function fillWaiting(entries, food) {
  const { serving } = food;
  if (serving.nutrients.kcal === null) return entries;
  return entries.map(e => {
    if (e.certainty !== 'unknown' || (e.foodId !== food.id && !(e.foodId === null && findLearned([food], e.name)))) {
      return e;
    }
    const factor = e.grams && serving.grams ? e.grams / serving.grams : (e.qty ?? 1) / serving.qty;
    return { ...e, foodId: food.id, nutrients: scale(serving.nutrients, factor), certainty: food.certainty };
  });
}

// Sum of the known values. A nutrient is null when there are entries but none of them knows it.
// `missing` counts the entries lacking each nutrient, so a partial sum is never mistaken for a full one.
function sum(entries) {
  const total = {}, missing = {};
  for (const k of NUTRIENTS) {
    let s = 0, known = 0;
    for (const e of entries) {
      const v = num(e.nutrients?.[k]);
      if (v !== null) { s += v; known++; }
      if (v === null || e.partial?.includes(k)) missing[k] = (missing[k] ?? 0) + 1;
    }
    missing[k] ??= 0;
    total[k] = entries.length && !known ? null : Math.round(s * 100) / 100;
  }
  return { total, missing };
}

const byCreated = (a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0);

// ---------- store ----------

export function createStore(storage) {
  if (!storage) {
    try { storage = globalThis.localStorage; } catch { storage = null; }
  }
  const listeners = new Set();
  let cacheRaw;            // raw string the cache was parsed from
  let cache = emptyData();
  let locked = null;       // StoreError: set when writing would destroy data we could not read
  let recovered = null;    // { backupKey, reason } after corrupt data was set aside

  function setItem(key, value) {
    if (!storage) throw new StoreError('unavailable', 'This browser is not allowing the app to save data.');
    try {
      storage.setItem(key, value);
    } catch (err) {
      const quota = err?.name === 'QuotaExceededError' || err?.name === 'NS_ERROR_DOM_QUOTA_REACHED'
        || err?.code === 22 || err?.code === 1014;
      throw new StoreError(quota ? 'quota' : 'unavailable',
        quota ? 'Storage is full, so this was not saved. Export a backup.' : 'Saving failed.', err);
    }
  }

  function backUp(raw, reason) {
    // Reuse an identical backup so repeated launches do not fill storage with copies.
    for (let i = 0; i < (storage.length ?? 0); i++) {
      const k = storage.key(i);
      if (k?.startsWith(CORRUPT_PREFIX) && storage.getItem(k) === raw) return { backupKey: k, reason };
    }
    const backupKey = CORRUPT_PREFIX + new Date().toISOString();
    setItem(backupKey, raw);
    return { backupKey, reason };
  }

  function load() {
    let raw = null;
    try {
      raw = storage ? storage.getItem(KEY) : null;
    } catch (err) {
      locked = new StoreError('unavailable', 'Saved data cannot be read.', err);
      return cache;
    }
    if (raw === cacheRaw) return cache;
    locked = null;
    if (raw === null) { cacheRaw = raw; return (cache = emptyData()); }

    let data, reason = null, newer = false;
    try {
      data = JSON.parse(raw);
      if (!isObject(data) || !Array.isArray(data.entries) || !Number.isInteger(data.version) || data.version < 0) {
        throw new Error('unexpected shape');
      }
      newer = data.version > SCHEMA_VERSION;
      if (!newer) data = migrate(data);
    } catch (err) {
      data = emptyData();
      reason = `unreadable data (${err.message})`;
    }
    if (newer) {   // written by a newer app version (stale cached page): show nothing, overwrite nothing
      locked = new StoreError('newer-version', 'Your data was saved by a newer version. Reload the app.');
      cacheRaw = raw;
      return (cache = emptyData());
    }

    const entries = data.entries.filter(isStoredEntry).map(e => {
      const nutrients = cleanNutrients(e.nutrients);
      return { ...e, nutrients, certainty: certaintyOf(e, nutrients.kcal) };
    });
    const weights = Array.isArray(data.weights) ? data.weights.filter(isWeight) : [];
    const recipes = Array.isArray(data.recipes)
      ? data.recipes.filter(isStoredRecipe).map(r => makeRecipe(r, new Date())) : [];
    if (!reason && (entries.length !== data.entries.length || weights.length !== (data.weights?.length ?? 0)
      || recipes.length !== (data.recipes?.length ?? 0))) {
      reason = 'some records were damaged';
    }
    const learned = Array.isArray(data.learned)
      ? data.learned.filter(isStoredLearned).map(f => makeLearned(f, new Date())) : [];
    if (!reason && learned.length !== (data.learned?.length ?? 0)) reason = 'some records were damaged';
    const profile = isObject(data.profile) ? data.profile : null;
    cache = { version: SCHEMA_VERSION, entries, weights, profile, recipes, learned,
      settings: cleanSettings(data.settings) };
    cacheRaw = raw;

    if (reason) {
      try {
        recovered = backUp(raw, reason);      // the copy must exist before the original is replaced
        const clean = JSON.stringify(cache);
        setItem(KEY, clean);
        cacheRaw = clean;
      } catch (err) {
        locked = err;
      }
    }
    return cache;
  }

  function commit(next) {
    if (locked) throw locked;
    const raw = JSON.stringify(next);
    try {
      setItem(KEY, raw);
    } catch (err) {
      // The pre-import safety copy is expendable; drop it and try once more before giving up.
      if (err.code !== 'quota' || storage.getItem(PRE_IMPORT_KEY) === null) throw err;
      storage.removeItem(PRE_IMPORT_KEY);
      setItem(KEY, raw);
    }
    cache = next;
    cacheRaw = raw;
    for (const fn of [...listeners]) {
      try { fn(); } catch (err) { console.error(err); }
    }
  }

  const entriesOn = date => load().entries.filter(e => e.date === date).sort(byCreated);

  return {
    addEntries(list) {
      const data = load(), now = new Date();
      const ids = new Set(data.entries.map(e => e.id));
      const added = [].concat(list).map(input => {
        const e = makeEntry(withBatchFlags(input, data.recipes), now);
        if (ids.has(e.id)) e.id = newId();
        ids.add(e.id);
        return e;
      });
      if (added.length) commit({ ...data, entries: [...data.entries, ...added] });
      return clone(added);
    },

    // Swap one set of entries for another in a single write (talk sessions re-parse and replace repeatedly), so a
    // failure cannot leave the meal half removed. New entries take over the id of a removed entry for the same
    // food and the session's original time, which keeps their place in the list and keeps them one combo in
    // repeats(). Unknown ids are ignored; an empty list just removes (session undo).
    replaceEntries(removeIds, list) {
      const data = load(), now = new Date();
      const drop = new Set(removeIds);
      const removed = data.entries.filter(e => drop.has(e.id));
      const kept = data.entries.filter(e => !drop.has(e.id));
      const startedAt = removed.map(e => e.createdAt).sort()[0];
      const ids = new Set(kept.map(e => e.id));
      const spare = [...removed];
      const added = [].concat(list).map(input => {
        const e = makeEntry(withBatchFlags({ ...input, createdAt: input?.createdAt ?? startedAt }, data.recipes), now);
        const i = spare.findIndex(old => (old.foodId ?? old.name) === (e.foodId ?? e.name));
        if (i >= 0) {
          const [old] = spare.splice(i, 1);
          if (!input.id) e.id = old.id;
        }
        if (ids.has(e.id)) e.id = newId();
        ids.add(e.id);
        return e;
      });
      if (removed.length || added.length) commit({ ...data, entries: [...kept, ...added] });
      return clone(added);
    },

    // Returns the updated entry, or null if the id is unknown. If the amount changes and no nutrients are
    // supplied, grams and nutrients are scaled in proportion.
    updateEntry(id, patch) {
      const data = load();
      const old = data.entries.find(e => e.id === id);
      if (!old) return null;
      const merged = { ...old, ...patch, id, createdAt: old.createdAt };
      let ratio = null;
      const sameUnit = !('unit' in patch) || patch.unit === old.unit;
      if ('grams' in patch) {
        if (old.grams > 0 && num(patch.grams) !== null) ratio = patch.grams / old.grams;
      } else if ('qty' in patch && sameUnit && old.qty > 0 && num(patch.qty) !== null) {
        ratio = patch.qty / old.qty;
        if (old.grams !== null) merged.grams = old.grams * ratio;
      }
      if (ratio !== null && !('nutrients' in patch)) {
        merged.nutrients = Object.fromEntries(NUTRIENTS.map(k =>
          [k, num(old.nutrients[k]) === null ? null : old.nutrients[k] * ratio]));
      }
      const otherFood = ('foodId' in patch && patch.foodId !== old.foodId) || ('name' in patch && patch.name !== old.name);
      if (otherFood) {
        for (const k of ['statedKcal', 'estimated', 'partial']) if (!(k in patch)) delete merged[k];
      } else if (old.statedKcal != null && !('statedKcal' in patch)) {
        if (ratio !== null) merged.statedKcal = old.statedKcal * ratio;
        else if ('nutrients' in patch) merged.statedKcal = num(patch.nutrients?.kcal);
      }
      if (!('certainty' in patch)) {
        const swapped = 'foodId' in patch && patch.foodId !== old.foodId;      // he picked the right food
        const newKcal = 'statedKcal' in patch
          || (ratio === null && 'nutrients' in patch && patch.nutrients?.kcal !== old.nutrients.kcal);
        if (swapped) merged.certainty = 'known';
        else if (newKcal) merged.certainty = 'macros';
      }
      const next = makeEntry(merged, new Date());
      commit({ ...data, entries: data.entries.map(e => (e.id === id ? next : e)) });
      return clone(next);
    },

    removeEntry(id) {
      const data = load();
      const gone = data.entries.find(e => e.id === id);
      if (!gone) return null;
      commit({ ...data, entries: data.entries.filter(e => e.id !== id) });
      return clone(gone);
    },

    restoreEntry(entry) {
      const data = load();
      if (!entry || data.entries.some(e => e.id === entry.id)) return null;
      const back = makeEntry(entry, new Date());
      commit({ ...data, entries: [...data.entries, back] });
      return clone(back);
    },

    entriesFor: date => clone(entriesOn(date)),

    // total[k] / byMeal[meal][k] keep the contract shape; missing[k] and missingByMeal[meal][k] say how many
    // entries had no value for k (so the sum is a lower bound).
    totalsFor(date) {
      const entries = entriesOn(date);
      const all = sum(entries), byMeal = {}, missingByMeal = {}, uncountedByMeal = {};
      const noKcal = list => list.filter(e => num(e.nutrients.kcal) === null).length;
      for (const meal of MEALS) {
        const s = sum(entries.filter(e => e.meal === meal));
        byMeal[meal] = s.total;
        missingByMeal[meal] = s.missing;
        uncountedByMeal[meal] = noKcal(entries.filter(e => e.meal === meal));
      }
      return { total: all.total, byMeal, missing: all.missing, missingByMeal,
        uncounted: noKcal(entries), uncountedByMeal };
    },

    // Usual meals for one-tap logging. The returned entries carry no id, date or createdAt, so passing them
    // to addEntries() logs them now.
    repeats(meal, now = new Date(), limit = 6) {
      const today = dayNumber(localDate(now));
      const data = load();
      const current = e => {   // repeating a batch uses its numbers as they are now
        const r = data.recipes.find(x => RECIPE_PREFIX + x.id === e.foodId);
        return r && e.unit === 'serving' && e.qty > 0 ? { ...e, ...servingsOf(r, e.qty) } : e;
      };
      const history = data.entries
        .filter(e => e.meal === meal && num(e.nutrients?.kcal) !== null && dayNumber(e.date) <= today)
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : byCreated(a, b)));

      const batches = [];
      let prev = null;
      for (const e of history) {
        if (!prev || e.date !== prev.date || Date.parse(e.createdAt) - Date.parse(prev.createdAt) > BATCH_GAP_MS) {
          batches.push([]);
        }
        batches.at(-1).push(e);
        prev = e;
      }

      const combos = new Map();
      for (const items of batches) {   // oldest first, so the latest amounts win
        const key = items.map(e => e.foodId ?? e.name.trim().toLowerCase()).sort().join('|');
        const c = combos.get(key) ?? { key, score: 0, count: 0 };
        c.score += 0.5 ** ((today - dayNumber(items[0].date)) / HALF_LIFE_DAYS);
        c.count++;
        c.items = items;
        c.last = `${items[0].date} ${items.at(-1).createdAt}`;
        combos.set(key, c);
      }

      return [...combos.values()]
        .sort((a, b) => b.score - a.score || b.last.localeCompare(a.last) || a.key.localeCompare(b.key))
        .slice(0, limit)
        .map(({ key, count, items: logged }) => {
          const items = logged.map(current);
          const names = items.map(e => e.name);
          return {
            key,
            count,
            label: names.length > 3 ? `${names.slice(0, 3).join(' + ')} + ${names.length - 3} more` : names.join(' + '),
            kcal: Math.round(sum(items).total.kcal),
            entries: items.map(({ id, date, createdAt, ...rest }) => ({ ...clone(rest), meal, via: 'repeat' })),
          };
        });
    },

    // null when there is nothing worth offering. A wholly empty yesterday offers all three main meals;
    // a partly logged one offers only meals the user logs on at least half of recent days, so someone who
    // skips breakfast is not asked about it every day.
    yesterdayGap(now = new Date()) {
      const today = dayNumber(localDate(now));
      const date = fromDayNumber(today - 1);
      const days = new Map();
      for (const e of load().entries) {
        if (dayNumber(e.date) >= today) continue;
        if (!days.has(e.date)) days.set(e.date, new Set());
        days.get(e.date).add(e.meal);
      }
      if (!days.size) return null;   // new user: nothing was "missed"
      const logged = days.get(date);
      let missingMeals = MAIN_MEALS.filter(m => !logged?.has(m));
      const earlier = [...days.keys()].filter(d => d < date).sort().slice(-14);
      if (logged && earlier.length >= 3) {
        missingMeals = missingMeals.filter(m =>
          earlier.filter(d => days.get(d).has(m)).length * 2 >= earlier.length);
      }
      return missingMeals.length ? { date, missingMeals } : null;
    },

    saveRecipe(input) {
      const data = load();
      const recipe = makeRecipe(input, new Date());
      if (data.recipes.some(r => r.id === recipe.id)) recipe.id = newId();
      commit({ ...data, recipes: [...data.recipes, recipe] });
      return clone(recipe);
    },

    // Returns the updated batch, or null if unknown. Entries already logged keep their numbers.
    updateRecipe(id, patch) {
      const data = load();
      const old = data.recipes.find(r => r.id === id);
      if (!old) return null;
      const next = makeRecipe({ ...old, ...patch, id, createdAt: old.createdAt }, new Date());
      commit({ ...data, recipes: data.recipes.map(r => (r.id === id ? next : r)) });
      return clone(next);
    },

    // Returns the removed batch (pass it to saveRecipe to undo), or null.
    removeRecipe(id) {
      const data = load();
      const gone = data.recipes.find(r => r.id === id);
      if (!gone) return null;
      commit({ ...data, recipes: data.recipes.filter(r => r.id !== id) });
      return clone(gone);
    },

    recipes: () => clone([...load().recipes].reverse().sort((a, b) => byCreated(b, a))),

    // Logs qty servings of a batch (today, unless date / meal say otherwise). Returns the entry, or null.
    logServings(id, qty = 1, { date, meal, via = 'pick' } = {}) {
      const data = load();
      const recipe = data.recipes.find(r => r.id === id);
      if (!recipe) return null;
      if (!(num(qty) > 0)) throw new StoreError('invalid-entry', 'Servings must be above 0.');
      const now = new Date();
      const entry = makeEntry({ ...servingsOf(recipe, qty), date: date ?? localDate(now), meal, via }, now);
      commit({ ...data, entries: [...data.entries, entry] });
      return clone(entry);
    },

    // Remember a food he named. f = { name, qty, unit, grams, nutrients, statedKcal?, certainty?, aliases? }, the
    // amounts describing the serving he said. Call once a talk session settles. The same name updates the food
    // (latest wins), except that something less certain or without calories never replaces what he told us.
    learnFood(f) {
      if (!isObject(f) || !slug(f.name)) throw new StoreError('invalid-entry', 'A food needs a name.');
      const data = load(), now = new Date();
      const old = findLearned(data.learned, f.name);
      const serving = isObject(f.serving) ? f.serving : f;
      let id = old?.id ?? LEARNED_PREFIX + slug(f.name);
      for (let n = 2; !old && data.learned.some(x => x.id === id); n++) id = `${LEARNED_PREFIX}${slug(f.name)}-${n}`;
      const next = makeLearned({
        id, name: old?.name ?? String(f.name).trim(), aliases: f.aliases ?? old?.aliases, serving,
        createdAt: old?.createdAt,
      }, now);
      const weaker = old && old.serving.nutrients.kcal !== null && (next.serving.nutrients.kcal === null
        || (next.serving.statedKcal === null && CERTAINTY.indexOf(next.certainty) < CERTAINTY.indexOf(old.certainty)));
      const food = weaker ? old : next;
      const entries = fillWaiting(data.entries, food);
      if (!weaker || entries.some((e, i) => e !== data.entries[i])) {
        commit({ ...data, entries, learned: [...data.learned.filter(x => x.id !== food.id), food] });
      }
      return clone(food);
    },

    learnedFoods: () => clone([...load().learned].reverse().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))),

    // A correction from "My foods". patch: { name?, aliases?, statedKcal?, nutrients?, qty?, unit?, grams?,
    // certainty? }. Returns the food, or null. Logged entries only change if they were waiting for calories.
    updateLearned(id, patch) {
      const data = load();
      const old = data.learned.find(f => f.id === id);
      if (!old) return null;
      const serving = { ...old.serving };
      for (const k of ['qty', 'unit', 'grams', 'certainty']) if (k in patch) serving[k] = patch[k];
      if ('nutrients' in patch || 'statedKcal' in patch) {
        const before = old.serving.nutrients;
        const kcal = num(patch.statedKcal);
        serving.nutrients = 'nutrients' in patch ? { ...before, ...patch.nutrients }
          : kcal !== null && before.kcal > 0 ? scale(before, kcal / before.kcal) : { ...before, kcal };
        serving.statedKcal = kcal;
        if (!('certainty' in patch)) {
          serving.certainty = ['protein', 'carbs', 'fat'].every(k => num(patch.nutrients?.[k]) !== null)
            ? 'known' : 'macros';
        }
      }
      const food = makeLearned({
        id, name: String(patch.name ?? '').trim() || old.name, aliases: patch.aliases ?? old.aliases, serving,
        createdAt: old.createdAt,
      }, new Date());
      commit({ ...data, entries: fillWaiting(data.entries, food),
        learned: data.learned.map(f => (f.id === id ? food : f)) });
      return clone(food);
    },

    // Returns the removed food (pass it to learnFood to undo), or null.
    removeLearned(id) {
      const data = load();
      const gone = data.learned.find(f => f.id === id);
      if (!gone) return null;
      commit({ ...data, learned: data.learned.filter(f => f.id !== id) });
      return clone(gone);
    },

    getSettings: () => ({ ...DEFAULT_SETTINGS, ...load().settings }),

    // Merges the patch. Unknown keys are ignored; a bad value for a known key throws.
    setSettings(patch) {
      if (!isObject(patch)) throw new StoreError('invalid-entry', 'Settings must be an object.');
      for (const [k, allowed] of Object.entries(SETTINGS)) {
        if (k in patch && !allowed.includes(patch[k])) {
          throw new StoreError('invalid-entry', `Bad value for ${k}: ${patch[k]}`);
        }
      }
      const data = load();
      const settings = { ...data.settings, ...cleanSettings(patch) };
      if (JSON.stringify(settings) !== JSON.stringify(data.settings)) commit({ ...data, settings });
      return { ...DEFAULT_SETTINGS, ...settings };
    },

    getProfile() {
      const { profile } = load();
      return profile && { ...PROFILE_DEFAULTS, ...clone(profile) };
    },

    setProfile(p) {
      if (p !== null && !isObject(p)) throw new StoreError('invalid-entry', 'Profile must be an object.');
      if (p && ((p.goalType !== undefined && !GOAL_TYPES.includes(p.goalType))
        || (p.lifts !== undefined && typeof p.lifts !== 'boolean'))) {
        throw new StoreError('invalid-entry', 'Bad goal type or lifting answer.');
      }
      commit({ ...load(), profile: clone(p) });
    },

    logWeight(date, lb) {
      if (!isDate(date) || !(num(lb) > 0)) throw new StoreError('invalid-entry', 'Bad date or weight.');
      const data = load();
      const weights = [...data.weights.filter(w => w.date !== date), { date, lb }]
        .sort((a, b) => a.date.localeCompare(b.date));
      commit({ ...data, weights });
    },

    weights: () => clone(load().weights),

    exportJSON() {
      const data = load();
      if (locked) throw locked;
      return JSON.stringify({
        app: 'calorie-app', exportedAt: new Date().toISOString(), ...data,
        settings: { ...DEFAULT_SETTINGS, ...data.settings },
      });
    },

    // Replaces everything, but only after the whole file has been validated.
    importJSON(text) {
      const bad = why => new StoreError('invalid-import', `That file was not imported: ${why}. Nothing changed.`);
      let d;
      try { d = JSON.parse(text); } catch { throw bad('it is not valid JSON'); }
      if (!isObject(d) || !Number.isInteger(d.version) || d.version < 0) throw bad('it is not a backup from this app');
      if (d.version > SCHEMA_VERSION) throw bad('it was made by a newer version');
      const hasRecipes = d.recipes !== undefined, hasSettings = d.settings !== undefined;
      const hasLearned = d.learned !== undefined;
      try { d = migrate(d); } catch { throw bad('it could not be upgraded'); }
      if (!Array.isArray(d.entries) || !d.entries.every(isStoredEntry)) throw bad('its food log is damaged');
      if (new Set(d.entries.map(e => e.id)).size !== d.entries.length) throw bad('it has duplicate entries');
      if (d.weights !== undefined && !(Array.isArray(d.weights) && d.weights.every(isWeight))) {
        throw bad('its weight log is damaged');
      }
      if (d.profile != null && !isObject(d.profile)) throw bad('its profile is damaged');
      if (d.settings != null && !isObject(d.settings)) throw bad('its settings are damaged');
      if (hasRecipes && !(Array.isArray(d.recipes) && d.recipes.every(isStoredRecipe)
        && new Set(d.recipes.map(r => r.id)).size === d.recipes.length)) {
        throw bad('its saved batches are damaged');
      }
      if (hasLearned && !(Array.isArray(d.learned) && d.learned.every(isStoredLearned)
        && new Set(d.learned.map(f => f.id)).size === d.learned.length)) {
        throw bad('its saved foods are damaged');
      }

      const current = load();
      if (locked) throw locked;
      const previous = storage?.getItem(KEY);
      if (previous) {
        try { setItem(PRE_IMPORT_KEY, previous); } catch { /* best effort: no room for a second copy */ }
      }
      const now = new Date();
      commit({
        version: SCHEMA_VERSION,
        entries: d.entries.map(e => makeEntry(e, now)),
        profile: d.profile ?? null,
        weights: clone(d.weights ?? []),
        // A backup without settings keeps the current ones; unrecognised values are dropped.
        settings: { ...(hasSettings ? {} : current.settings), ...cleanSettings(d.settings) },
        // Likewise, a backup from before batch meals keeps the current batches.
        recipes: hasRecipes ? d.recipes.map(r => makeRecipe(r, now)) : current.recipes,
        learned: hasLearned ? d.learned.map(f => makeLearned(f, now)) : current.learned,
      });
      return { entries: d.entries.length };
    },

    /** null, or { backupKey, reason } if damaged data was set aside (the raw copy is under backupKey). */
    recovery() { load(); return clone(recovered); },

    /** null, or the StoreError that is blocking all writes. */
    problem() { load(); return locked; },

    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
