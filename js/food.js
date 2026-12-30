// Food database: lookup, typo-tolerant search and matching. Pure module (no DOM, no fetch).
const KEYS = ['kcal', 'protein', 'carbs', 'fat', 'fiber', 'sugar', 'sodiumMg'];
const STOP = new Set(['a', 'an', 'the', 'of', 'some', 'with', 'and', 'my', 'in', 'on']);
const KEEP = new Set(['hummus', 'couscous', 'asparagus', 'molasses', 'swiss', 'citrus', 'hibiscus', 'schnapps', 'tahini', 'bitters']);
const ODD = { leaves: 'leaf', loaves: 'loaf', halves: 'half', cookies: 'cookie', brownies: 'brownie', smoothies: 'smoothie', veggies: 'veggie', pies: 'pie', fries: 'fry', chilies: 'chili', chiles: 'chili', chile: 'chili', chilli: 'chili', yoghurt: 'yogurt', yoghourt: 'yogurt', donut: 'doughnut', ketchups: 'ketchup', garbanzos: 'garbanzo' };

function stem(w) {
  if (ODD[w]) return ODD[w];
  if (w.length < 4 || KEEP.has(w) || /(ss|us|is)$/.test(w)) return w;
  if (w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (/(oes|ches|shes|sses|xes)$/.test(w)) return w.slice(0, -2);
  return w.endsWith('s') ? w.slice(0, -1) : w;
}
const words = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/['’]/g, '').replace(/&/g, ' and ').split(/[^a-z0-9%]+/).filter(Boolean);
function tokens(s) {
  const all = words(s), t = all.filter(w => !STOP.has(w));
  return (t.length ? t : all).map(stem);
}

let foods = [], byId = new Map(), phrases = [], vocab = [];

export function loadFoods(json) {
  foods = json?.foods ?? [];
  byId = new Map(foods.map(f => [f.id, f]));
  phrases = [];
  const v = new Set();
  foods.forEach((food, order) => {
    const names = [food.name, ...(food.aliases ?? [])];
    // "chipotle black beans": chain and brand foods also answer to brand + name.
    const all = food.brand ? names.concat(names.map(n => `${food.brand} ${n}`)) : names;
    const brand = food.brand ? tokens(food.brand) : null;
    all.forEach((text, i) => {
      const t = tokens(text);
      t.forEach(w => v.add(w));
      phrases.push({ food, order, brand, alias: i > 0, t, key: t.join(' '), sorted: [...t].sort().join(' ') });
    });
  });
  vocab = [...v];
}

export const getFood = id => byId.get(id) ?? null;

// Damerau-Levenshtein, giving up above max.
function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let p2 = [], p = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const c = [i];
    let low = i;
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, p2[j - 2] + 1);
      c[j] = d;
      if (d < low) low = d;
    }
    if (low > max) return max + 1;
    p2 = p; p = c;
  }
  return p[b.length];
}

// How well each known word matches one query word (0 entries omitted).
function similar(q, prefix) {
  const out = new Map();
  const max = q.length >= 7 ? 2 : q.length >= 4 ? 1 : 0;
  for (const w of vocab) {
    let s = 0;
    if (w === q) s = 1;
    else if (prefix && w.startsWith(q)) s = 0.7 + 0.2 * (q.length / w.length);
    else if (max && !/\d/.test(q)) {
      const d = distance(q, w, max);
      // A different first letter is more likely a different word than a typo.
      if (d <= max && (w[0] === q[0] || (d === 1 && q.length >= 5 && w.length === q.length))) s = d === 1 ? 0.8 : 0.65;
    }
    if (s) out.set(w, s);
  }
  return out;
}

function rank(query, typing) {
  const q = tokens(query);
  if (!q.length) return [];
  const key = q.join(' '), sorted = [...q].sort().join(' ');
  const sims = q.map((w, i) => similar(w, typing && i === q.length - 1));
  const best = new Map();
  const any = new Set(sims.flatMap(m => [...m.keys()]));
  for (const p of phrases) {
    if (!p.t.some(w => any.has(w))) continue;
    let score, whole = true;
    if (p.key === key) score = p.alias ? 0.995 : 1;
    else if (p.sorted === sorted) score = 0.97;
    else {
      const used = new Set();
      let sum = 0, weight = 0, head = 0;
      for (let i = 0; i < q.length; i++) {
        let s = 0, at = -1;
        for (let j = 0; j < p.t.length; j++) {
          const x = used.has(j) ? 0 : sims[i].get(p.t[j]) ?? 0;
          if (x > s) { s = x; at = j; }
        }
        // The last word of an English food phrase is usually the food itself ("almond MILK").
        const w = i === q.length - 1 ? 1.4 : 1;
        if (at >= 0) { used.add(at); if (i === q.length - 1) head = s; } else whole = false;
        sum += s * w; weight += w;
      }
      if (!sum) continue;
      const cover = sum / weight, used01 = used.size / p.t.length;
      score = 0.93 * cover * cover * (0.6 + 0.4 * used01) * (head || typing ? 1 : 0.75);
    }
    // The bulk import (tier 2) never outranks an everyday item, and only answers when every word fits.
    if (p.food.tier === 2) { if (!whole && !typing) continue; score *= 0.88; }
    // A chain's version ranks below the plain food unless the chain is named or the item name is exact.
    else if (p.brand && !(p.alias && p.key === key) && !p.brand.some(b => q.includes(b))) score *= 0.9;
    const prev = best.get(p.food);
    if (!prev || score > prev.score) best.set(p.food, { food: p.food, score, order: p.order });
  }
  return [...best.values()].sort((a, b) => b.score - a.score || a.order - b.order);
}

export function match(phrase) {
  return rank(phrase, false).filter(r => r.score >= 0.4).slice(0, 8)
    .map(({ food, score }) => ({ food, score: Math.round(score * 1000) / 1000 }));
}

export function search(query, limit = 20) {
  if (!tokens(query).length) return foods.slice(0, limit);
  return rank(query, true).filter(r => r.score >= 0.3).slice(0, limit).map(r => r.food);
}

export function nutrientsFor(food, grams) {
  const out = {};
  for (const k of KEYS) {
    const v = food?.per100g?.[k];
    out[k] = v == null || !Number.isFinite(grams) ? null : Math.round(v * grams / 10) / 10;
  }
  return out;
}

const MASS = { g: 1, gram: 1, kg: 1000, kilogram: 1000, kilo: 1000, oz: 28.3495, ounce: 28.3495, lb: 453.592, pound: 453.592 };
const UNIT = { tablespoon: 'tbsp', tbs: 'tbsp', spoonful: 'tbsp', spoon: 'tbsp', teaspoon: 'tsp', milliliter: 'ml', millilitre: 'ml', liter: 'l', litre: 'l', 'fluid ounce': 'fl oz', floz: 'fl oz', gm: 'g', lbs: 'lb' };
const ML = { ml: 1, l: 1000, tsp: 4.93, tbsp: 14.79, 'fl oz': 29.57, cup: 236.6 };
// Thin, strong seasonings (same pattern as STRONG in tools/build.py): loose pours are small.
const STRONG = /soy sauce|tamari|shoyu|aminos|vinegar|hot sauce|sriracha|tabasco|(lemon|lime) juice|fish sauce|worcestershire|liquid smoke/i;
const POUR = { splash: 10, drizzle: 5, dash: 2, glug: 15 };
const singular = u => {
  let s = String(u ?? '').toLowerCase().trim().replace(/\./g, '');
  if (UNIT[s]) return UNIT[s];
  if (s.length > 2 && s.endsWith('s') && !s.endsWith('ss')) s = /(ches|shes|sses)$/.test(s) ? s.slice(0, -2) : s.slice(0, -1);
  return UNIT[s] ?? s;
};

export function gramsFor(food, qty, unit) {
  if (!Number.isFinite(qty) || qty < 0) return null;
  const u = singular(unit);
  // Where the publisher gives no weight, "100 g" only stands for one serving, so a real weight cannot be converted.
  if (MASS[u]) return food?.perServing ? null : Math.round(qty * MASS[u] * 10) / 10;
  const units = food?.units ?? [];
  const find = n => units.find(x => singular(x.name) === n || singular(x.plural) === n);
  let grams = null;
  const own = u ? find(u) : null;
  if (own) grams = own.grams;
  else if (!u || u === 'serving' || u === 'portion') grams = units[0]?.grams ?? null;
  else if (POUR[u] && STRONG.test(food?.name ?? '') && food.category !== 'drink') grams = POUR[u];
  else if (u === 'package' || u === 'packet' || u === 'bag' || u === 'block') grams = find('pack')?.grams ?? find('package')?.grams ?? null;
  else {
    // Derive volumes from whichever volume unit the food does have.
    const known = Object.keys(ML).map(n => [n, find(n)]).find(x => x[1]);
    const perMl = known ? known[1].grams / ML[known[0]] : null;
    if (perMl) {
      if (ML[u]) grams = perMl * ML[u];
      else if (u === 'glass' || u === 'mug') grams = perMl * ML.cup;
      else if (u === 'bowl') grams = perMl * ML.cup * 1.5;
      else if (u === 'handful') grams = perMl * ML.cup / 4;
      else if (u === 'splash' || u === 'drizzle') grams = perMl * ML.tbsp * (u === 'splash' ? 2 : 1);
      else if (u === 'glug') grams = perMl * ML.tbsp * 1.5;
      else if (u === 'pinch' || u === 'dash') grams = perMl * ML.tsp / (u === 'pinch' ? 16 : 8);
      else if (u === 'scoop') grams = perMl * ML.cup / 2;
    }
    if (grams == null && (u === 'piece' || u === 'item' || u === 'whole')) {
      grams = (find('medium') ?? find('piece') ?? units.find(x => !ML[singular(x.name)]))?.grams ?? null;
    }
  }
  return grams == null ? null : Math.round(qty * grams * 10) / 10;
}

// A calorie count he states himself ("falafel wrap from Joe's, 650 calories"): borrow the macro split of the
// closest known food. The stated number always wins; with no decent match the macros stay unknown.
export function estimateMacros(name, kcal) {
  const none = { nutrients: { ...Object.fromEntries(KEYS.map(k => [k, null])), kcal: Number.isFinite(kcal) ? kcal : null }, basis: null, estimated: true };
  if (!Number.isFinite(kcal) || kcal < 0) return none;
  const usable = r => r.score >= 0.45 && r.food.per100g.kcal > 0 && ['protein', 'carbs', 'fat'].every(k => r.food.per100g[k] != null);
  const text = String(name ?? '');
  const bare = text.replace(/\s+(from|at)\s+.*$/i, '');
  const all = words(bare);
  // Whole name first, then without the place, then shorter endings ("spicy tofu banh mi" -> "banh mi").
  const tries = [text, bare, ...all.slice(1).map((_, i) => all.slice(i + 1).join(' '))];
  for (const t of tries) {
    const hit = match(t).find(usable);
    if (!hit) continue;
    const nutrients = nutrientsFor(hit.food, kcal / hit.food.per100g.kcal * 100);
    nutrients.kcal = kcal;
    return { nutrients, basis: hit.food.id, estimated: true };
  }
  return none;
}
