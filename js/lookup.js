// Brand-name foods from two public databases, asked straight from the phone. Only the barcode or the words searched
// for are sent. No DOM at import time.
//  - USDA FoodData Central, Branded Foods: label data supplied by US manufacturers. Public domain.
//    DEMO_KEY is the USDA's public trial key: 30 requests an hour and 50 a day per connection.
//  - Open Food Facts: entered by volunteers, ODbL. 15 product reads a minute.
const USDA = "https://api.nal.usda.gov/fdc/v1/foods/search";
const OFF = "https://world.openfoodfacts.org/api/v2/product/";
const OFF_FIELDS = "code,product_name,product_name_en,brands,serving_size,serving_quantity,serving_quantity_unit,nutriments";
const KEY = "DEMO_KEY", TIMEOUT_MS = 9000;
const ID = { 1008: "kcal", 1003: "protein", 1005: "carbs", 1004: "fat", 1079: "fiber", 2000: "sugar", 1093: "sodiumMg" };

export class LookupError extends Error { constructor(code) { super(code); this.name = "LookupError"; this.code = code; } }   // "offline" | "busy"

const num = (v) => { const n = typeof v === "string" && v.trim() ? Number(v) : v; return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null; };
const round = (n, d = 10) => (n === null ? null : Math.round(n * d) / d);

function checkDigit(body) {
  let s = 0;
  for (let i = 0; i < body.length; i++) s += +body[body.length - 1 - i] * (i % 2 ? 1 : 3);
  return (10 - (s % 10)) % 10;
}
// The same product can be written as UPC-E (8 digits), UPC-A (12), EAN-13 or GTIN-14. All become the shortest full form.
export function normalizeCode(text, format = "") {
  let d = String(text).replace(/\D/g, "");
  if (d.length === 8 && /upc-?e/i.test(format)) {
    const [n, a, b, c, e, f, x, k] = d;
    d = n + (x < 3 ? a + b + x + "0000" + c + e + f : x === "3" ? a + b + c + "00000" + e + f : x === "4" ? a + b + c + e + "00000" + f : a + b + c + e + f + "0000" + x) + k;
  }
  if (![8, 12, 13, 14].includes(d.length) || checkDigit(d.slice(0, -1)) !== +d.at(-1)) return null;
  const bare = d.replace(/^0+/, "");
  if (d.length === 8 && bare.length <= 8) return d;
  return bare.length <= 12 ? bare.padStart(12, "0") : bare;
}
const sameCode = (a, b) => String(a).replace(/^0+/, "") === String(b).replace(/^0+/, "");

const SMALL = /^(and|of|with|in|the|a|an|for|no|or)$/;
// Labels often shout; "ORGANIC FIRM TOFU" reads better as "Organic Firm Tofu".
export function tidy(s) {
  s = String(s || "").replace(/\s+/g, " ").replace(/\s+,/g, ",").trim();
  if (/[a-z]/.test(s)) return s;
  return s.toLowerCase().split(" ").map((w, i) => (i && SMALL.test(w) ? w : w.replace(/^[^a-z]*[a-z]/, (c) => c.toUpperCase()))).join(" ");
}
function named(name, brand) {
  name = tidy(name); brand = tidy(String(brand || "").split(",")[0]);
  // "SOY MILK, SOY MILK": some labels repeat themselves
  const parts = name.split(", "); if (parts.length > 1 && parts.every((p) => p.toLowerCase() === parts[0].toLowerCase())) name = parts[0];
  const full = brand && !name.toLowerCase().includes(brand.toLowerCase()) ? `${brand} ${name}` : name;
  return { name: full.slice(0, 80).trim(), brand: brand || null };
}
// 4-4-9 check. Fibre and sugar alcohols can make labels read lower than the sum, so only a large gap counts.
export function plausible(n) {
  if (n.kcal === null || n.kcal > 950) return false;
  if ([n.protein, n.carbs, n.fat].some((x) => x === null)) return true;
  const sum = 4 * n.protein + 4 * n.carbs + 9 * n.fat, low = sum - 4 * (n.fiber || 0) - 60;
  return n.protein + n.carbs + n.fat <= 105 && n.kcal >= Math.min(low, sum * 0.6) - 15 && n.kcal <= sum * 1.25 + 40 + (sum < 30 ? 250 : 0);
}
function product({ code, name, brand, per100, grams, measure, source }) {
  if (!name || per100.kcal === null) return null;
  const size = grams && grams <= 2000 ? grams : null, k = size ? size / 100 : 1, nutrients = {};
  for (const [key, v] of Object.entries(per100)) nutrients[key] = v === null ? null : round(v * k);
  const macros = ["protein", "carbs", "fat"].every((m) => per100[m] !== null);
  return { code, ...named(name, brand), grams: size || 100, assumed: !size, measure: String(measure || "").trim().slice(0, 40), nutrients, certainty: !plausible(per100) ? "guess" : macros ? "known" : "macros", source };
}

// USDA branded nutrients are per 100 g or 100 ml.
export function fromUsda(f) {
  const per100 = Object.fromEntries(Object.values(ID).map((k) => [k, null]));
  for (const n of f.foodNutrients || []) { const k = ID[n.nutrientId]; if (k && per100[k] === null) per100[k] = num(n.value); }
  const u = String(f.servingSizeUnit || "").toLowerCase(), metric = /^(g|gm|grm|grams?|ml|mlt|milliliters?)$/.test(u);
  return product({ code: normalizeCode(f.gtinUpc || "") || null, name: f.description, brand: f.brandName || f.brandOwner, per100, grams: metric ? num(f.servingSize) : null, measure: f.householdServingFullText, source: "USDA" });
}
export function fromOff(p, code) {
  const n = p.nutriments || {}, g = (k) => num(n[`${k}_100g`]), kj = g("energy-kj") ?? g("energy"), sodium = g("sodium");
  const per100 = { kcal: g("energy-kcal") ?? (kj === null ? null : kj / 4.184), protein: g("proteins"), carbs: g("carbohydrates"), fat: g("fat"), fiber: g("fiber"), sugar: g("sugars"), sodiumMg: sodium === null ? null : sodium * 1000 };
  return product({ code, name: p.product_name_en || p.product_name, brand: p.brands, per100, grams: num(p.serving_quantity) || null, measure: String(p.serving_size || "").replace(/\s*\(.*\)\s*$/, ""), source: "Open Food Facts" });
}

async function getJson(url, fetcher) {
  const stop = new AbortController(), t = setTimeout(() => stop.abort(), TIMEOUT_MS);
  try {
    const r = await fetcher(url, { signal: stop.signal, credentials: "omit", referrerPolicy: "no-referrer" });
    if (r.status === 404) return null;
    if (r.status === 429) throw new LookupError("busy");
    if (!r.ok) throw new LookupError("offline");
    return await r.json();
  } catch (e) { throw e instanceof LookupError ? e : new LookupError("offline"); } finally { clearTimeout(t); }
}
const usda = async (query, size, fetcher) => (await getJson(`${USDA}?api_key=${KEY}&dataType=Branded&pageSize=${size}&query=${encodeURIComponent(query)}`, fetcher))?.foods || [];

// A product for a barcode, or null when neither database has usable numbers. Throws LookupError when neither answered.
export async function lookupCode(code, fetcher = fetch) {
  const off = getJson(`${OFF}${code}.json?fields=${OFF_FIELDS}&app_name=Plate&app_version=1`, fetcher).then((j) => (j?.product && j.status !== 0 ? fromOff(j.product, code) : null));
  const gov = usda([...new Set([code, code.padStart(13, "0"), code.padStart(14, "0")])].join(" "), 10, fetcher)
    .then((fs) => fs.filter((f) => sameCode(f.gtinUpc, code)).map(fromUsda).find(Boolean) || null).then((p) => p && { ...p, code });
  const [a, b] = await Promise.allSettled([gov, off]), found = [a, b].map((r) => (r.status === "fulfilled" ? r.value : null)).filter(Boolean);
  if (found.length) return found.find((p) => p.certainty === "known" && !p.assumed) || found.find((p) => p.certainty === "known") || found[0];
  if (a.status === "rejected" && b.status === "rejected") throw a.reason.code === "busy" ? a.reason : b.reason;
  return null;
}

// Brand-name foods matching some words, best first, without the many near-identical repeats.
export async function searchBrands(words, fetcher = fetch) {
  const seen = new Set(), out = [];
  for (const f of await usda(words, 50, fetcher)) {
    const p = fromUsda(f), key = p && `${p.name.toLowerCase()}|${Math.round(p.nutrients.kcal / 5)}|${p.grams}`;
    if (p && !seen.has(key)) { seen.add(key); out.push(p); }
  }
  return out.slice(0, 25);
}
