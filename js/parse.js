// Turns "um I had two eggs, no wait, three, and a coffee for breakfast" into food items.
// Pure and offline: the food matcher is injected, nothing is random. Safe to re-run on a growing transcript.
//
// parse(text, {match, gramsFor, getFood, now}) -> { items, meal, dayOffset, recipe }
//   now: Date, default the current time; used only to turn a weekday name into dayOffset (0, -1, -2, ...).
//   item.meal is set only when one utterance covers several meals; null means: use result.meal, then the clock.
//   item also has certainty:"known"|"macros"|"guess"|"unknown", approx:boolean, statedKcal:number (only when said; total for the item),
//   incomplete:true (an amount with no food yet; hide it while he is still talking, never learn it),
//   unnamed:true (only calories were said; never learn it).
//   Foods from match() may carry their own certainty (learned foods); an exact match passes it on.
//   recipe = { name|null, servings|null (not said yet), ate? } or null. Its items are ingredients.

const NUM = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const FRAC = { half: 1 / 2, halves: 1 / 2, third: 1 / 3, thirds: 1 / 3, quarter: 1 / 4, quarters: 1 / 4,
  fourth: 1 / 4, fourths: 1 / 4, eighth: 1 / 8, eighths: 1 / 8 };
const VAGUE = { couple: 2, pair: 2, few: 3, several: 4 };
const UNICODE_FRAC = { '½': '1/2', '⅓': '1/3', '⅔': '2/3', '¼': '1/4', '¾': '3/4', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8' };

const UNIT_WORDS = {
  cup: 'cup', tbsp: 'tbsp tbs tablespoon tablespoonful spoonful', tsp: 'tsp teaspoon teaspoonful', oz: 'oz ounce',
  lb: 'lb lbs pound', g: 'g gram gm gramme', kg: 'kg kilo kilogram', ml: 'ml milliliter millilitre', l: 'l liter litre',
  pint: 'pint', slice: 'slice', piece: 'piece', bowl: 'bowl bowlful', can: 'can tin', bottle: 'bottle', glass: 'glass',
  mug: 'mug', handful: 'handful', scoop: 'scoop', serving: 'serving portion helping order', plate: 'plate plateful',
  pack: 'pack packet package pouch sachet', bag: 'bag', bar: 'bar', stick: 'stick', clove: 'clove', bunch: 'bunch',
  container: 'container tub carton', block: 'block', pinch: 'pinch', dash: 'dash', splash: 'splash', drizzle: 'drizzle',
  glug: 'glug', knob: 'knob', squeeze: 'squeeze squirt', dollop: 'dollop', sprinkle: 'sprinkle sprinkling',
  stalk: 'stalk', spear: 'spear', head: 'head', ear: 'ear', leaf: 'leaf leave', wedge: 'wedge', square: 'square',
  sheet: 'sheet', shot: 'shot', box: 'box', jar: 'jar',
};
const UNITS = new Map(Object.entries(UNIT_WORDS).flatMap(([u, ws]) => ws.split(' ').map((w) => [w, u])));
const GRAMS = { g: 1, kg: 1000, oz: 28.3495, lb: 453.592 };
const MEASURES = new Set(['g', 'kg', 'oz', 'lb', 'ml', 'l', 'fl oz', 'cup', 'tbsp', 'tsp', 'pint']);
const CUPS = { cup: 1, tbsp: 1 / 16, tsp: 1 / 48, 'fl oz': 1 / 8, pint: 2, ml: 1 / 236.588, l: 1000 / 236.588 };
const LOOSE = new Set(('handful pack can splash drizzle pinch dash scoop bowl glug knob squeeze dollop sprinkle bunch plate ' +
  'glass mug bag container box jar bottle').split(' '));
// Everyday sizes, used only when the food has no such unit of its own. The item is rewritten into the measure
// shown here, so the assumption is visible and editable.
const EVERYDAY = { bowl: [1.5, 'cup'], plate: [2, 'cup'], glass: [1, 'cup'], mug: [1.25, 'cup'], handful: [0.25, 'cup'],
  splash: [2, 'tbsp'], glug: [1, 'tbsp'], drizzle: [1, 'tbsp'], knob: [1, 'tbsp'], dollop: [2, 'tbsp'], squeeze: [2, 'tsp'],
  sprinkle: [0.5, 'tsp'], dash: [0.125, 'tsp'], pinch: [0.0625, 'tsp'] };
const HANDFUL_G = 30;
const CALORIES_NOT_COUNT = 100;  // "falafel wrap, 650": a bare number this big after a food is calories

const SIZES = new Set('small medium large big huge little tiny regular extra-large'.split(' '));
const UNIT_ADJ = new Set([...SIZES, ...'good heaping heaped level generous healthy nice whole full quick'.split(' ')]);
const MODIFIERS = new Set([...SIZES, ...('fresh raw cooked hot cold iced warm plain homemade vegan organic black toasted ' +
  'baked grilled steamed roasted chopped sliced diced minced crushed shredded drained rinsed good nice leftover whole ripe frozen').split(' ')]);
const SEPS = new Set([',', '.', ';', ':', '!', '?', '\n', 'then']);
const CONNECT = new Set(['and', '&', '+', 'with', 'plus', 'on', 'in', 'alongside']);
const EXCLUDE = new Set(['without', 'no', 'minus', 'except', 'not']);
// Stripping these can change the food ("hot chocolate"), so the result is only a guess.
const RISKY = new Set(['hot', 'iced', 'black', 'baked', 'whole']);
// "cashew cheese" is not cheese, "soy milk" is not milk.
const PLANT = new Set(('almond oat soy soya cashew coconut rice pea hemp plant vegan veggie vegetarian vegetable tofu tempeh seitan ' +
  'jackfruit mushroom lentil bean chickpea cauliflower impossible beyond nut walnut gardein tofurky daiya oatly quorn').split(' '));
// Last words that say little about what the food is; a guess then needs another word in common.
const GENERIC = new Set('bowl plate mix dish sauce bar special combo meal snack bite box platter roll powder seed ball stuff thing drink sandwich wrap'.split(' '));
// "banana bread" and "cashew cheese" are one food. "eggs toast" and "oatmeal coffee" are two.
const COMPOUND_HEADS = new Set(('cheese milk bread cake cupcake smoothy shake juice latte mocha croissant muffin cooky pancake waffle yogurt ' +
  'cream pudding pie tart doughnut donut bagel soup stew curry chili salad sandwich wrap burrito taco pizza quesadilla burger pasta noodle ' +
  'ramen bar butter sauce dip chip cracker roll dumpling scramble casserole flour oil powder jam bowl brownie granola cereal').split(' ').map(stem));
const FIX = '\u0001', DROP = '\u0002', KCAL = '\u0003', SERVES = '\u0004', MEALTIME = '\u0005';
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const COMPOUND_AFTER_MEAL = /^\s+(?:burritos?|sandwich(?:es)?|bars?|sausages?|meat|potato(?:es)?|tacos?|cereal|bowls?|wraps?|patt(?:y|ies)|links?|hash|mix|box|cookies?|biscuits?|smoothies?|packs?|rolls?)\b/;
// Names that contain a splitting, number or filler word. Library foods are also protected, by exact name or alias.
const FIXED_NAMES = [
  /\bmac(?:aroni)? (?:and|&|n) cheese\b/g, /\bpb ?(?:and|&|n) ?j(?:elly)?s?\b/g, /\bhalf (?:and|&) half\b/g,
  /\bpeanut butter (?:and|&) (?:jelly|jam|banana)(?= sandwich)/g,
  /\bpeanut butter (?:and|&) (?:jelly|jam)\b(?! on)/g,
  /\bsalt (?:and|&) (?:pepper|vinegar)(?= (?:chips|crisps|tofu))/g, /\bfish (?:and|&) chips\b/g, /\bbiscuits (?:and|&) gravy\b/g,
  /\bcookies (?:and|&) cream\b/g, /\bsweet (?:and|&) sour\b/g, /\bhot (?:and|&) sour\b/g,
  /\bbread (?:and|&) butter pickles?\b/g, /\bcorn on the cob\b/g, /\bcream of (?:wheat|mushroom|tartar)\b/g,
  /\bjust egg\b/g, /\bso delicious\b/g, /\bno (?:sugar|salt) added\b/g, /\bno[- ]bake\b/g, /\bsunday (?:roast|sauce)\b/g, /\bruby tuesday(?:'?s)?\b/g, /\bt\.?g\.?i\.? ?friday'?s\b/g,
  /\bin[- ](?:n|and)[- ]out\b/g, /\bjack in the box\b/g, /\b(?:five|5) guys\b/g, /\ba ?& ?w\b/g, /\b7 ?-?up\b/g,
  /\b(?:three|five|seven|3|5|7)[- ](?:bean|spice|layer|grain)\b/g, /\bthousand island\b/g, /\bglass noodles?\b/g,
  /\b(?:six|twelve|6|12)[- ]inch\b/g, /\b(?:one|two|1|2)[- ]percent\b/g,
];
// "strawberry and banana smoothie" is one thing, unless the right side is a food by itself.
const JOINED_HEADS = new Set(['sandwich', 'smoothy', 'burrito', 'wrap', 'quesadilla', 'pizza', 'taco', 'stir-fry', 'fry']);

function stem(w) {
  if (w.length < 4 || /(?:ss|us)$/.test(w)) return w;
  if (/ies$/.test(w)) return `${w.slice(0, -3)}y`;
  if (/ie$/.test(w)) return `${w.slice(0, -2)}y`;
  if (/(?:sh|ch|x|ss|o)es$/.test(w)) return w.slice(0, -2);
  return w.replace(/s$/, '');
}
const wordsOf = (s) => String(s || '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/&/g, ' and ')
  .replace(/['’]/g, '').split(/[^\p{L}\p{N}%]+/u).filter(Boolean).map(stem);
const keyOf = (s) => wordsOf(s).filter((w) => !['from', 'at', 'the'].includes(w)).sort().join(' ');
const round = (n, d = 1000) => Math.round(n * d) / d;
const has = (o, k) => Object.hasOwn(o, k ?? '');

function near(a, b) { // same word, allowing a small typo
  if (a === b) return true;
  const min = Math.min(a.length, b.length), allow = min >= 8 ? 2 : min >= 5 || (min === 4 && a.length === b.length && a[0] === b[0]) ? 1 : 0;
  if (!allow || Math.abs(a.length - b.length) > allow) return false;
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length] <= allow;
}

export function parse(text, deps = {}) {
  const lookup = makeLookup(deps || {});
  const src = String(text ?? '').replace(/[’‘]/g, "'").replace(/(\d?)([½⅓⅔¼¾⅛⅜⅝⅞])/g, (_, d, f) => `${d ? `${d} ` : ''}${UNICODE_FRAC[f]}`)
    .replace(/\u2044/g, '/').replace(/(\d)\s*[-–]\s*(?=\d)/g, '$1 to ').replace(/\bw\/(?!o)\s*/gi, 'with ')
    .replace(/\u2026|\.\.+/g, ', ').replace(/[\u0001-\u0005]/g, ' ').replace(/[\t\r ]+/g, ' ').trim()
    .replace(/\b(half|quarter|third|one|two|three|four|five|six|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)-(?=[a-z])/gi, '$1 ')
    .replace(/(\d)-(?=(?:cal|kcal|oz|ounce|gram|cup|inch)[a-z]*\b)/gi, '$1 ');

  // doc.low is a lower-case working copy, always the same length as src, so positions point into src.
  const doc = { src, low: src.replace(/./gsu, (c) => { const l = c.toLowerCase(); return l.length === c.length ? l : c; }), fixed: [] };
  for (const re of FIXED_NAMES) for (const m of doc.low.matchAll(re)) doc.fixed.push([m.index, m.index + m[0].length]);
  doc.isFixed = (a, b) => doc.fixed.some(([s, e]) => a < e && b > s);
  // Overwrite matched text in place. fn returns the mark to put there, or null to leave the text alone.
  const blank = doc.blank = (re, fn = () => ' ') => {
    doc.low = doc.low.replace(re, (...args) => {
      const m = args[0], at = args.find((a) => typeof a === 'number');
      if (doc.isFixed(at, at + m.length)) return m;
      const mark = fn(m, at, args);
      return mark === null ? m : mark.padEnd(m.length);
    });
  };

  const servesAt = new Map();
  const recipe = readRecipe(doc, servesAt);

  let mealHint = null, day = { at: -1, offset: 0 };
  const mealsAt = new Map();
  const setMeal = (w, at) => {
    const m = { supper: 'dinner', brunch: 'breakfast', snacks: 'snack' }[w] || w;
    if (m === 'dessert') return ',';
    mealsAt.set(at, m);
    return MEALTIME;
  };
  const setDay = (at, offset, part) => { // the last day named wins
    if (at > day.at) day = { at, offset };
    mealHint = { morning: 'breakfast', evening: 'dinner', night: 'dinner' }[part] || mealHint;
    return ',';
  };

  blank(/\b(?:(?:at|around|about|by) )?(?:\d{1,2}(?::\d\d)? ?(?:am\b|pm\b|a\.m\.?|p\.m\.?|o'?clock\b)|\d{1,2}:\d\d\b)/g);
  blank(/\b(?:at|around) (?:noon|midnight)\b/g);
  blank(/\b(?:(?:with|has|had|and) )?\d+ ?(?:g|grams?) (?:of )?(?:protein|carbs?|fat|fiber)\b(?=\s*(?:$|[,.;]|and\b))/g, () => ',');
  const PART = '(?: (morning|afternoon|evening|night))?';
  blank(new RegExp(`\\b(?:the )?day before yesterday(?:'s)?${PART}\\b`, 'g'), (m, at, a) => setDay(at, -2, a[1]));
  blank(/\b(\d+|a couple(?: of)?|a few|one|two|three|four|five|six|seven) (?:days?|nights?) ago\b/g,
    (m, at, a) => setDay(at, -toNumber(a[1].replace(/ of$/, '')), /night/.test(m) ? 'night' : ''));
  blank(/\ba week ago\b/g, (m, at) => setDay(at, -7));
  blank(/\blast night\b/g, (m, at) => setDay(at, -1, 'night'));
  blank(new RegExp(`\\byesterday(?:'s)?${PART}\\b`, 'g'), (m, at, a) => setDay(at, -1, a[1]));
  blank(new RegExp(`\\b(?:on )?(last |this |this past )?(${DAYS.join('|')})(?:'s)?${PART}\\b`, 'g'), (m, at, a) => {
    const today = deps?.now instanceof Date ? deps.now : new Date();
    const back = (today.getDay() - DAYS.indexOf(a[2]) + 7) % 7;
    return setDay(at, -(back || (a[1] === 'last ' ? 7 : 0)), a[3]);
  });
  blank(/\bthis morning\b/g, () => { mealHint = 'breakfast'; return ','; });
  blank(/\b(?:tonight|this evening)\b/g, () => { mealHint = 'dinner'; return ','; });
  blank(/\b(?:today|this afternoon|earlier)\b/g, () => ',');
  const MEAL = '(breakfast|brunch|lunch|dinner|supper|snacks?|dessert)';
  const DET = '(?:(?:my|an?|the|our|late|early|light|quick)\\s+)*';
  const partOfFood = (word, end) => {
    const rest = doc.low.slice(end), next = rest.match(/^ ([a-z]+)/)?.[1];
    return COMPOUND_AFTER_MEAL.test(rest) || !!(next && lookup.exact(`${word} ${next}`));
  };
  blank(new RegExp(`\\b(?:(?:for|at|as|during)\\s+)?${DET}${MEAL}\\b`, 'g'),
    (m, at, a) => (partOfFood(a[1], at + m.length) ? null : setMeal(a[1], at)));

  // Fillers
  blank(/\b(?:um+|uh+|uhm+|erm*|hmm+|mm+|ah+|oh|hey|okay|ok|alright|please)\b/g);
  blank(/\b(?:you know|i think|i guess|i believe|kind of|sort of|let's see|let me see|can you|could you|to taste|for (?:flavor|taste)|or something|or so)\b/g);
  blank(/\b(?:on the side|on top|in it|on it|in there|of (?:them|those|these)|to (?:drink|eat)|a side of|for me)\b/g);
  blank(/\b(?:i|we)(?:'ve| have)?(?:[ ,]+(?:just|also|actually|only|really|then|like|basically|probably))*[ ,]+(?:had|ate|eaten|drank|drunk|got|made|cooked|did|finished|grabbed|used|threw in|put in|have|having|use)\b/g);
  blank(/\b(?:topped|served|mixed|along|together|cooked|made) with\b/g, () => 'with');
  blank(/\bfollowed by\b/g, () => ',');
  // Amount words that mean "one ordinary serving"; they also start a new food in unpunctuated lists.
  blank(/\b(?:some|a (?:little |tiny )?(?:bit|touch|tad|lot) of|a little(?: of)?|lots of|plenty of|tons of|a ton of)\b/g, () => ',');
  blank(/\b(?:like|just|basically|literally|probably|maybe|perhaps|about|around|roughly|approximately|almost|nearly|so|well|also|again|really|very|any|altogether|total|only|was|were|is|are|had|has|ate|eating|drank|having|got|log|logged|add|added|used|using|my|our|it's|that's|i'm|i've|we|me|more|extra|consisted|included|which)\b/g);

  // Corrections
  const drop = '(?:scratch that|strike that|delete that|never ?mind|forget (?:that|it))';
  const strong = `(?:wait|hold on|i mean|i meant|sorry|make (?:that|it)|or rather|correction|excuse me|my bad|change (?:that|it) to|${drop})`;
  const weak = '(?:no|nope|nah|actually)', gap = '[\\s,.]+';
  blank(new RegExp(`\\b(?:${weak}${gap})*${strong}(?:${gap}(?:${strong}|${weak}))*\\b`, 'g'),
    (m) => (new RegExp(drop).test(m) ? DROP : FIX));
  const numAhead = `(?=\\s*[,.]|\\s+(?:\\d|an?\\b|half\\b|(?:${Object.keys(NUM).join('|')})\\b))`;
  blank(new RegExp(`\\b(?:no|nope|nah)(?: actually)?${numAhead}`, 'g'), () => FIX);
  blank(/\b(?:and|with|plus) +actually\b/g, () => 'and');
  blank(/\bactually\b/g, (m, at) => (/[\p{L}\p{N}]/u.test(doc.low.slice(0, at)) ? FIX : ' '));
  blank(/\b(?:it|i|that|they)\b/g);

  const toks = [...doc.low.matchAll(/[\u0001\u0002\u0004\u0005]|\d+ ?\/ ?\d+|\d+(?:,\d{3})+|(?:\d*\.)?\d+%?|\p{L}[\p{L}\p{N}'-]*|[,.;:!?\n&+]/gu)]
    .map((m) => ({ t: m[0], s: m.index, e: m.index + m[0].length, fixed: doc.isFixed(m.index, m.index + m[0].length), v: servesAt.get(m.index) ?? mealsAt.get(m.index) }));
  // "salt and pepper", "a pinch of pepper": the spice, not the vegetable
  toks.forEach((k, i) => {
    const before = toks.slice(Math.max(0, i - 2), i).map((x) => x.t).join(' ');
    if (k.t === 'pepper' && /^(?:salt (?:and|&|,)|(?:pinch|dash|sprinkle|tsp|teaspoon) of)$/.test(before)) k.t = 'black pepper';
  });

  const items = [];
  for (const d of collect(markCalories(toks), lookup, recipe)) for (const p of splitRun(d, lookup)) items.push({ ...finish(p, src, lookup), meal: p.meal });
  return { items, ...settleMeals(items, [...mealsAt.keys()].length ? toks.find((k) => k.t === MEALTIME).v : null, mealHint, recipe),
    dayOffset: day.offset || 0, recipe };
}

// One meal for everything: put it on the result. Several: put it on each item.
function settleMeals(items, first, hint, recipe) {
  const said = new Set(items.map((i) => i.meal ?? hint));
  if (recipe || said.size < 2) {
    for (const i of items) i.meal = null;
    return { meal: (recipe || !said.size ? first : [...said][0]) ?? hint };
  }
  for (const i of items) i.meal ??= hint;
  return { meal: items.some((i) => !i.meal) ? null : items[0].meal };
}

/* ---------- batch cooking ---------- */

const N = `(?:\\d+(?:\\.\\d+)?|half an?|(?:a |half a )?dozen|a couple|a few|an?|${Object.keys(NUM).join('|')})`;
const toNumber = (s) => {
  if (/^half a dozen/.test(s)) return 6;
  if (/^half/.test(s)) return 0.5;
  if (s === 'a' || s === 'an') return 1;
  const w = s.replace(/^a /, '');
  return { dozen: 12, ...VAGUE, ...NUM }[w] ?? Number(w);
};

// Finds "I made a pot of chili, 8 servings" and blanks it out, leaving the ingredients.
function readRecipe(doc, servesAt) {
  const vessel = '(?:(?:big|huge|large|giant|whole|nice) )*(?:pot|batch|pan|tray|crock ?pot|slow cooker|instant pot|casserole|vat|dutch oven)';
  const cooked = '(?:made|make|making|cooked|cooking|prepped|prepping|prepared)';
  const we = "(?:(?:i|we)(?:'ve| have)?(?: just)? )?";
  const said = '(?: (?:about|around|like|roughly|maybe|probably|um|uh))*';
  const people = '(?:servings?|portions?|meals?)';
  const declares = new RegExp(`\\b(?:(?:it |that |which |this )?(?:makes?|made|making|gives?|yields?)${said} (${N}) ${people}`
    + `|(?:it |that |which |this )?(?:serves?|feeds?|yields?|(?:it|that|which|this) makes?|(?:divided|split|portioned)(?: it)?(?: up)? into)${said} (${N})(?: ${people}| people)?`
    + `|(?:enough )?for${said} (${N}) (?:people|servings?|portions?)|(${N}) ${people})\\b(?! of\\b)`, 'g');
  const cue = new RegExp(`\\b${cooked}(?: up)?(?: myself| us)? (?:an?|the|my|this) ${vessel}\\b|\\bmeal[- ]?prep|\\b(?:new|save(?: an?| this)?|my) recipe\\b|\\brecipe (?:for|called)\\b`);
  const makes = /\b(?:serves?|feeds?|yields?|makes?|making|divided|split|portioned)\b/;
  const found = [...doc.low.matchAll(declares)].map((m) => ({ v: toNumber(m[1] || m[2] || m[3] || m[4]), text: m[0] }));
  const madeOf = doc.low.match(new RegExp(`\\b${cooked}${said} (${N}) ${people} of\\b`));
  const didCook = new RegExp(`\\b${cooked}\\b`).test(doc.low);
  const isBatch = cue.test(doc.low) || found.some((f) => f.v >= 2 && makes.test(f.text))
    || (didCook && (found.some((f) => f.v >= 3) || (madeOf && toNumber(madeOf[1]) >= 3)));
  if (!isBatch) return null;

  const recipe = { name: null, servings: madeOf ? toNumber(madeOf[1]) : null };

  // How much he already ate: "and I had one", "ate two servings"
  doc.blank(new RegExp(`\\b(?:and |then )?${we}(?:(?:already|just|also|then) )?(?:had|ate|having|eat)${said} (${N}|some)(?: (?:servings?|portions?|bowls?|plates?|of (?:it|them|those)))*(?= *(?:[,.;!?]|$)| (?:already|now|today|tonight|so far|for|and)\\b)`, 'g'), (m, at, a) => {
    recipe.ate = a[1] === 'some' ? 1 : toNumber(a[1]);
    return ',';
  });

  // The name, up to the first word that cannot belong to it.
  const words = "[a-z][a-z'-]*(?: [a-z][a-z'-]*){0,4}?";
  const stop = `(?= *(?:[,.;:!?]|$)| (?:with|using|and|n|&|that|which|it|makes?|making|made|for|serves?|feeds?|from|out|in|i|we|has|had|is|was|then|so|some|no|wait|um|uh|like|today|yesterday|tonight|last|this|about|${N}|\\d+)\\b)`;
  const take = (re) => {
    const m = re.exec(doc.low);
    if (!m) return false;
    const at = m.index + m[0].length - m[1].length;
    let end = m.index + m[0].length;
    // Keep "and" in "mac and cheese", and in "rice and beans," when the name clearly ends after it.
    const inFixed = doc.fixed.find(([s, e]) => s < end && e > end);
    const more = doc.low.slice(end).match(new RegExp(`^ and (?!(?:it|i|we|some|then|that|${N})\\b)[a-z]+(?: [a-z]+)?(?= *(?:[,.;:!?]|$))`));
    if (inFixed) end = inFixed[1]; else if (more) end += more[0].length;
    const name = doc.src.slice(at, end).trim().replace(/^(?:some|my|the|an?|this|really|big) /i, '');
    if (!recipe.name && !/^(?:it|this|that|them|food|dinner|lunch|breakfast|some|a|an)$/i.test(name)) recipe.name = name;
    doc.low = doc.low.slice(0, m.index) + ','.padEnd(end - m.index) + doc.low.slice(end);
    return true;
  };
  take(new RegExp(`\\b(?:call|called|name|named)(?: (?:it|this|that))? (${words})${stop}`));
  if (madeOf) take(new RegExp(`\\b${we}${cooked}${said} ${N} ${people} of (${words})${stop}`));
  else {
    take(new RegExp(`\\b${we}(?:${cooked}(?: up)?(?: myself| us)? )?(?:an?|the|my|this) ${vessel} of (?!an?\\b|${N}\\b)(${words})${stop}`))
    || take(new RegExp(`\\b${we}(?:meal[- ]?prep(?:ped|ping)?|recipe for) (?!(?:for|with|${N})\\b)(${words})${stop}`))
    || take(new RegExp(`\\b(?:i|we)(?:'ve| have)?(?: just)? ${cooked}(?: up)? (?:some |my |the |this |an? (?!${vessel}\\b|couple\\b|few\\b|dozen\\b|[a-z]+ of\\b))?(?!(?:${N}|${vessel}|with|it|servings?)\\b)(${words})${stop}`));
  }
  doc.blank(new RegExp(`\\b${we}(?:${cooked}(?: up)?(?: myself| us)? (?:an?|the|my|this) ${vessel}(?: of)?|meal[- ]?prep(?:ped|ping)?|(?:new|save(?: an?| this)?|my) recipe|an? ${vessel} of)\\b`, 'g'), () => ',');
  doc.blank(declares, (m, at, a) => {
    const v = toNumber(a[1] || a[2] || a[3] || a[4]);
    if (!(v > 0)) return null;
    servesAt.set(at, v);
    return SERVES;
  });
  return recipe;
}

/* ---------- quantities ---------- */

const digits = (t) => {
  if (!t) return null;
  if (/^\d+ ?\/ ?\d+$/.test(t)) { const [a, b] = t.split('/').map(Number); return b ? a / b : null; }
  return /^[\d.,]*\d$/.test(t) ? Number(t.replace(/,/g, '')) : null;
};
const isNum = (w) => has(NUM, w);
const isFrac = (w) => has(FRAC, w);

// Reads a quantity at i: {qty, next, vague, article}, or null.
function readNumber(toks, i) {
  const at = (k) => (toks[k] && !toks[k].fixed ? toks[k].t : undefined);
  const isArt = (w) => w === 'a' || w === 'an';
  const skipOf = (k) => (at(k) === 'of' ? k + 1 : k);
  const skipArt = (k) => (isArt(at(k)) || at(k) === 'the' ? k + 1 : k);
  const tens = (k) => { // twenty five
    const v = NUM[at(k)];
    return v >= 20 && NUM[at(k + 1)] > 0 && NUM[at(k + 1)] < 10 ? { v: v + NUM[at(k + 1)], next: k + 2 } : { v, next: k + 1 };
  };
  const whole = (k) => { // a plain number: {v, next}
    const w = at(k), d = digits(w);
    if (d !== null) {
      const f = at(k + 1);
      if (!w.includes('/') && f?.includes('/')) return { v: d + (digits(f) || 0), next: k + 2 };
      return f === 'hundred' ? { v: d * 100, next: k + 2 } : f === 'thousand' ? { v: d * 1000, next: k + 2 } : { v: d, next: k + 1 };
    }
    if (!isNum(w) && w !== 'hundred' && w !== 'thousand') return null;
    let { v, next: n } = isNum(w) ? tens(k) : { v: 1, next: k };
    if (at(n) === 'thousand') {
      v *= 1000; n++;
      const r = whole(n);
      return r && r.v >= 100 && r.v < 1000 ? { v: v + r.v, next: r.next } : { v, next: n };
    }
    if (at(n) === 'hundred') {
      v *= 100; n++;
      const m = at(n) === 'and' && isNum(at(n + 1)) ? n + 1 : n;
      if (isNum(at(m))) { const r = tens(m); v += r.v; n = r.next; }
    }
    if (at(n) === 'point') {
      const f = isNum(at(n + 1)) ? NUM[at(n + 1)] : digits(at(n + 1));
      if (f !== null) { v += f / 10 ** String(f).length; n += 2; }
    }
    return { v, next: n };
  };

  const w = at(i);
  if (w === undefined) return null;
  if (w === 'another') return { qty: 1, next: i + 1, vague: false, article: true };
  const article = isArt(w), k = article ? i + 1 : i, c = at(k);
  if (has(VAGUE, c)) return { qty: VAGUE[c], next: skipOf(k + 1), vague: c !== 'couple' && c !== 'pair', article: false };
  if (c === 'dozen') return { qty: 12, next: skipOf(k + 1), vague: false, article: false };
  if (isFrac(c) && (article || c === 'half' || c === 'quarter')) {
    const n = skipArt(skipOf(k + 1));
    if (at(n) === 'dozen') return { qty: 12 * FRAC[c], next: skipOf(n + 1), vague: false, article: false };
    return { qty: FRAC[c], next: n, vague: false, article: false };
  }
  if (c === 'single') return { qty: 1, next: k + 1, vague: false, article: true };
  if (article && c !== 'hundred' && c !== 'thousand') return { qty: 1, next: k, vague: false, article: true };

  const a = whole(k);
  if (!a) return null;
  let { v, next } = a, vague = false;
  if (isFrac(at(next))) return { qty: v * FRAC[at(next)], next: skipArt(skipOf(next + 1)), vague, article: false }; // three quarters (of a)
  const plus = addedFraction(toks, next);
  if (plus) { v += plus.v; next = plus.next; }
  if (at(next) === 'dozen') { v *= 12; next = skipOf(next + 1); }
  if (at(next) === 'or' || at(next) === 'to') { // two or three -> the middle
    const b = whole(next + 1);
    if (b && b.v > v) { v = (v + b.v) / 2; next = b.next; vague = true; }
  }
  if (at(next) === 'x' || at(next) === 'times') next++;
  return { qty: v, next, vague, article: false };
}

// "and a half", "and 1/2", "and three quarters"
function addedFraction(toks, i) {
  if (toks[i]?.t !== 'and' || toks[i].fixed) return null;
  const w = (k) => toks[k]?.t;
  if (w(i + 1)?.includes('/')) return { v: digits(w(i + 1)) || 0, next: i + 2 };
  const n = w(i + 1) === 'a' ? 1 : isNum(w(i + 1)) ? NUM[w(i + 1)] : 0;
  return n && isFrac(w(i + 2)) ? { v: n * FRAC[w(i + 2)], next: i + 3 } : null;
}

function readUnit(toks, i) {
  let k = i, size = null;
  while (toks[k] && UNIT_ADJ.has(toks[k].t) && !toks[k].fixed) { if (SIZES.has(toks[k].t)) size = toks[k].t; k++; }
  const w = toks[k];
  if (!w || w.fixed) return null;
  if (/^(?:fl|fluid)$/.test(w.t)) {
    const o = toks[k + 1]?.t === '.' ? k + 2 : k + 1;
    if (UNITS.get(stem(toks[o]?.t || '')) === 'oz') return { unit: 'fl oz', next: o + 1, size };
  }
  const unit = UNITS.get(w.t) || UNITS.get(stem(w.t)) || null;
  return unit ? { unit, next: k + 1, size } : null;
}

// "650 calories" becomes one KCAL token, so its number can never be read as an amount.
function markCalories(toks) {
  const isCal = (t) => !!t && /^(?:calories?|cals?|kcals?)$/.test(t.t);
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (!isCal(t)) { out.push(t); continue; }
    let from = -1, value = 0;
    for (let k = Math.max(0, out.length - 8); k < out.length && from < 0; k++) {
      const n = readNumber(out, k);
      if (n && !n.article && n.next === out.length) { from = k; value = n.qty; }
    }
    if (from > 0 && value >= 10 && value < 100 && NUM[out[from].t] >= 10 && NUM[out[from - 1].t] >= 1 && NUM[out[from - 1].t] <= 19) {
      value += 100 * NUM[out[--from].t];                 // "six fifty calories"
    }
    if (from < 0) {
      const n = out.length && t.t !== 'calorie' ? readNumber(toks, i + 1) : null; // "calories 650"
      if (!n || n.article || n.qty < 20) { out.push(t); continue; }
      out.push({ t: KCAL, s: t.s, e: toks[n.next - 1].e, v: n.qty });
      i = n.next - 1;
      continue;
    }
    const mark = { t: KCAL, s: out[from].s, e: t.e, v: value, adj: /^(?:calorie|cal)$/.test(t.t) };
    out.length = from;
    if (/^(?:each|apiece)$/.test(toks[i + 1]?.t || '')) { mark.each = true; i++; }
    out.push(mark);
  }
  return out;
}

/* ---------- splitting into items ---------- */

const isBreak = (t) => !t || (!t.fixed && (SEPS.has(t.t) || [FIX, DROP, KCAL, SERVES, MEALTIME].includes(t.t)));
const isJoin = (t) => !!t && !t.fixed && CONNECT.has(t.t);
const AMOUNT = ['qty', 'unit', 'explicit', 'article', 'vague'];
const copyAmount = (to, from) => { for (const k of AMOUNT) to[k] = from[k]; };

function collect(toks, lookup, recipe) {
  const out = [];
  let i = 0, fix = false, dropped = null, joined = '', exclude = false, after = '', now = null;
  const idOf = (d) => {
    const said = d.words.map((w) => w.t), hit = lookup.resolve(said);
    return hit.level === 'known' ? hit.food.id : `said:${keyOf(said.join(' '))}`;
  };
  const fresh = (t) => ({ qty: 1, unit: null, explicit: false, article: false, vague: false, size: null, kcal: null, words: [], place: [], joined, s: t.s, e: t.e, meal: now?.meal ?? null, open: !now || now.trailing, group: now });

  // "oatmeal for breakfast and a burrito for lunch" names the meal after the food, "for lunch pasta" before it.
  // An item stays open (its meal may still change) until that is clear.
  const setMeal = (at) => {
    const before = toks[at - 1], next = toks[at + 1], meal = toks[at].v;
    const foodNext = !!next && !isBreak(next) && !isJoin(next);
    const open = out.filter((d) => d.open), mine = out.filter((d) => d.group === now);
    if (fix && now) {                                    // "for breakfast, no wait, for lunch"
      for (const d of out) if (d.meal === now.meal && (d.group === now || d.closedBy === now)) d.meal = meal;
      now.meal = meal; fix = false;
      return;
    }
    const group = { meal, trailing: false };
    if (!now || now.trailing) {
      const fresh = isJoin(before) || (!!before && SEPS.has(before.t) && (foodNext || (before.t === '.' && next?.t === ',')));
      group.trailing = open.length > 0 && !fresh;
      for (const d of open) { d.open = false; if (group.trailing) { d.meal = meal; d.closedBy = group; } }
    } else if (mine.length > 1 && !isBreak(before) && !isJoin(before) && (!next || isJoin(next))) {
      group.trailing = true;                             // "for breakfast oatmeal and a burrito for lunch"
      Object.assign(mine.at(-1), { meal, closedBy: group });
    }
    now = group;
  };

  const commit = (d) => {
    const fixing = fix, last = out.at(-1), was = after;
    fix = false; after = '';
    if (!d.words.length && d.kcal === null) {
      if (!d.unit && (!d.explicit || d.article)) {       // a stray "a", or only a size word
        if (last && d.size && fixing) last.size = d.size;
        return;
      }
      if (fixing && was === SERVES && recipe) { recipe.servings = d.qty; return; }
      if (last?.words.length && !d.unit && !d.vague && d.qty >= CALORIES_NOT_COUNT && (fixing ? was === KCAL : !d.joined)) {
        last.kcal = d.qty; last.kcalGuess = !fixing; last.e = d.e; // "wrap, 650" and "650 calories, no wait, 700"
        return;
      }
      if (dropped && !fixing) { copyAmount(dropped, d); dropped.e = d.e; out.push(dropped); dropped = null; return; }
      if (last && (fixing || !d.joined)) {               // only an amount: it belongs to the previous food
        copyAmount(last, { ...d, unit: d.unit || last.unit }); last.e = d.e;
        return;
      }
      out.push(d);                                       // "two eggs and three ..." still talking
      return;
    }
    dropped = null;
    if (last && !last.words.length && d.joined !== 'and') { // "two ... eggs", "two cups, no, one cup of rice"
      if (!d.explicit && !d.unit) copyAmount(d, last);
      d.kcal ??= last.kcal;
      d.s = last.s; out.pop();
    } else if (fixing && last) {
      const id = idOf(d);
      let k = out.findLastIndex((o) => idOf(o) === id);
      if (k < 0) k = out.length - 1;
      else d.kcal ??= out[k].kcal;
      if (!d.explicit && !d.unit) copyAmount(d, out[k]);
      for (const f of ['meal', 'open', 'group', 'closedBy']) d[f] = out[k][f];
      if (k === out.length - 1) d.s = out[k].s;
      out[k] = d;
      return;
    }
    out.push(d);
  };

  while (i < toks.length) {
    const t = toks[i];
    if (!t.fixed) {
      if (t.t === FIX) { fix = true; i++; joined = ''; continue; }
      if (t.t === DROP) { dropped = out.pop() || null; i++; joined = ''; after = ''; continue; }
      if (t.t === SERVES) { recipe.servings = t.v; after = SERVES; fix = false; joined = ''; i++; continue; }
      if (t.t === MEALTIME) { setMeal(i); i++; joined = ''; exclude = false; continue; }
      if (t.t === KCAL) {
        const next = toks[i + 1], last = out.at(-1);
        const forNext = next && !isBreak(next) && (/^(?:of|for)$/.test(next.t) || (!isJoin(next) && (t.adj || !last)));
        if (!forNext && last?.words.length) {
          last.kcal = t.each ? t.v * last.qty : t.v; last.kcalGuess = false; last.e = t.e;
          i++; fix = false; joined = ''; after = KCAL;
          continue;
        }
        if (!forNext) { const d = { ...fresh(t), kcal: t.v }; i++; joined = ''; commit(d); continue; } // "lunch was 650 calories"
      }
      if (SEPS.has(t.t)) { i++; joined = ''; exclude = false; continue; }
      if (CONNECT.has(t.t)) { joined = t.t === '&' || t.t === '+' ? 'and' : t.t; i++; if (joined === 'and') exclude = false; continue; }
      if (EXCLUDE.has(t.t)) { exclude = true; i++; continue; }
      if (['of', 'the', 'or', 'each', 'for', 'from', 'at'].includes(t.t)) { i++; continue; }
    }

    const start = i;
    const d = fresh(t);
    joined = '';
    let num = readNumber(toks, i);
    if (!num && (t.t === 'to' || t.t === 'too') && !isBreak(toks[i + 1])) num = { qty: 2, next: i + 1, vague: true }; // misheard "two"
    if (num) { d.qty = num.qty; d.vague = num.vague; d.article = !!num.article; d.explicit = true; i = num.next; }
    if (toks[i]?.t === KCAL) {                           // "a 300 calorie muffin"
      d.kcal = toks[i].v * (num && toks[i].adj ? num.qty : 1); i++;
      while (/^(?:of|for)$/.test(toks[i]?.t || '')) i++;
      if (!num) { num = readNumber(toks, i); if (num) { d.qty = num.qty; d.explicit = true; d.article = !!num.article; i = num.next; } }
    }
    if (num) {                                           // "an 8 ounce glass", "two 15 ounce cans"
      const inner = readNumber(toks, i), u = inner && !inner.article && readUnit(toks, inner.next);
      if (u && MEASURES.has(u.unit)) { d.qty *= inner.qty; d.unit = u.unit; d.article = false; i = u.next; }
    }
    const u = readUnit(toks, i);
    if (u && !startsFood(toks, u.next - 1, lookup)) {
      if (!d.unit) { d.unit = u.unit; d.size = u.size; }
      i = u.next;
      const more = addedFraction(toks, i);               // "a cup and a half of rice"
      if (more && (toks[more.next]?.t === 'of' || isBreak(toks[more.next]))) { d.qty += more.v; i = more.next; }
    }
    if (d.explicit || d.unit) while (toks[i] && !toks[i].fixed && ['of', 'a', 'an', 'the'].includes(toks[i].t)) i++;
    d.e = toks[Math.max(start, i - 1)].e;

    while (i < toks.length) {                            // the food's name
      const w = toks[i];
      if (isBreak(w) || (!w.fixed && EXCLUDE.has(w.t))) break;
      if (isJoin(w)) {
        const n = d.words.length ? glued(d.words, toks, i, lookup) : 0;
        if (!n) break;
        for (let k = 0; k < n; k++) d.words.push(toks[i++]);
        d.e = toks[i - 1].e;
        continue;
      }
      if (!w.fixed && d.words.length) {
        if (w.t === 'from' || w.t === 'at') {            // "from Joe's"
          i++;
          while (i < toks.length && !isBreak(toks[i]) && !isJoin(toks[i]) && !EXCLUDE.has(toks[i].t) && !readNumber(toks, i)) {
            if (toks[i].t !== 'the') d.place.push(toks[i]);
            d.e = toks[i++].e;
          }
          break;
        }
        const n = readNumber(toks, i);
        if (n) {
          const nu = readUnit(toks, n.next), end = nu ? nu.next : n.next;
          const alone = (isBreak(toks[end]) && toks[end]?.t !== KCAL) || isJoin(toks[end]);
          if (alone && !nu && !n.vague && n.qty >= CALORIES_NOT_COUNT) { d.kcal = n.qty; d.kcalGuess = true; d.e = toks[end - 1].e; i = end; }
          else if (alone && !d.explicit && !d.unit && !(n.article && !nu)) { // "tofu 200 grams"
            copyAmount(d, { qty: n.qty, unit: nu?.unit || null, explicit: true, article: false, vague: n.vague });
            d.e = toks[end - 1].e; i = end;
          }
          break;
        }
        const nu = readUnit(toks, i);                    // "rice handful of spinach"
        if (nu && toks[nu.next]?.t === 'of') break;
      }
      if (!w.fixed && (w.t === 'the' || w.t === 'each')) { i++; continue; }
      if (!w.fixed && SIZES.has(w.t)) d.size = d.size || w.t;
      d.words.push(w); d.e = w.e; i++;
    }
    if (d.words.length && d.words.every((w) => SIZES.has(w.t))) d.words = [];
    if (i === start) i++;                                // always move on
    if (exclude) { exclude = false; continue; }          // "without cheese": said, but not eaten
    commit(d);
  }
  return out;
}

// Is the unit word at i really the start of a food's name ("glass noodles")?
function startsFood(toks, i, lookup) {
  const run = [];
  for (let k = i; run.length < 3 && !isBreak(toks[k]) && !isJoin(toks[k]) && toks[k].t !== 'of'; k++) run.push(toks[k].t);
  for (let n = run.length; n >= 2; n--) if (lookup.exact(run.slice(0, n).join(' '))) return true;
  return false;
}

// How many tokens, from the connector at i, belong to the same name? 0 = split here.
function glued(words, toks, i, lookup) {
  const right = [];
  for (let k = i + 1; right.length < 4 && !isBreak(toks[k]) && !isJoin(toks[k]) && !/^(?:from|at)$/.test(toks[k].t); k++) {
    if (toks[k].t !== 'the' && readNumber(toks, k)) break;
    const u = readUnit(toks, k);
    if (u && toks[u.next]?.t === 'of') break;
    right.push(toks[k].t);
  }
  if (!right.length) return 0;
  const join = toks[i].t === '&' || toks[i].t === '+' ? 'and' : toks[i].t;
  const left = words.slice(-3).map((w) => w.t);
  for (let r = right.length; r > 0; r--) {
    for (let l = 0; l < left.length; l++) {
      if (!lookup.exact([...left.slice(l), join, ...right.slice(0, r)].join(' '))) continue;
      // Words left over must be a food too: "pasta with marinara | sauce" is not a split.
      if (r === right.length || lookup.exact(right.slice(r).join(' '))) return r + 1;
    }
  }
  if (join === 'and' && right.length > 1 && JOINED_HEADS.has(stem(right.at(-1))) && !lookup.exact(right.join(' '))) return right.length + 1;
  return 0;
}

// Dictation without punctuation: "oatmeal banana coffee" -> three foods, only if every word is accounted for.
function splitRun(d, lookup) {
  const ws = d.words, n = ws.length, text = (a, b) => ws.slice(a, b).map((w) => w.t).join(' ');
  if (n < 2 || d.kcal !== null || ws.some((w) => w.fixed) || lookup.exact(text(0, n))) return [d];
  const whole = lookup.resolve(ws.map((w) => w.t));
  if (whole.level === 'known') return [d];
  const full = whole.level === 'guess' && whole.coverage === 1;
  if (full && whole.food.tier !== 2) return [d];         // bulk-imported names are only used if splitting fails
  const best = Array(n + 1).fill(null); // fewest foods that explain ws[a..]
  best[n] = [];
  for (let a = n - 1; a >= 0; a--) {
    for (let b = n; b > a; b--) {
      if (!best[b] || b - a > 4) continue;
      let s = a;
      while (s < b - 1 && MODIFIERS.has(ws[s].t)) s++;
      if (a > 0 && COMPOUND_HEADS.has(stem(ws[b - 1].t)) && stem(ws[a - 1].t) === ws[a - 1].t) continue;
      if (!lookup.exact(text(a, b)) && (s === a || !lookup.exact(text(s, b)))) continue;
      if (!best[a] || best[b].length + 1 < best[a].length) best[a] = [[a, b], ...best[b]];
    }
  }
  if (!best[0] || best[0].length < 2) return [d];
  return best[0].map(([a, b], k) => {
    const words = ws.slice(a, b), size = words.find((w) => SIZES.has(w.t))?.t || null;
    if (k === 0) return { ...d, words, place: [], e: words.at(-1).e };
    return { ...d, qty: 1, unit: null, explicit: false, article: false, vague: false, joined: '', size, words, s: words[0].s, e: words.at(-1).e };
  });
}

/* ---------- matching ---------- */

function makeLookup({ match, gramsFor, getFood }) {
  const cache = new Map(), keys = new Map();
  const names = (f) => [f.name, ...(f.aliases || [])];
  const nameKeys = (f) => { if (!keys.has(f)) keys.set(f, names(f).map(keyOf)); return keys.get(f); };
  const run = (phrase) => {
    if (cache.has(phrase)) return cache.get(phrase);
    let r = [];
    try { r = (match?.(phrase) || []).map((c) => ({ score: c.score, food: c.food || getFood?.(c.foodId) })).filter((c) => c.food); } catch { r = []; }
    cache.set(phrase, r);
    return r;
  };
  const own = (c) => /^(?:my|recipe):/.test(c.food.id); // his own foods win over the library
  const exact = (phrase) => {
    const key = keyOf(phrase);
    const hits = key ? run(phrase).filter((c) => nameKeys(c.food).includes(key)) : [];
    return hits.find(own) || hits[0] || null;
  };

  // How much of what was said does this food explain, and is it the same kind of food?
  const compare = (need, food) => {
    let best = { coverage: 0, same: false, typo: false };
    for (const name of [...names(food), ...(food.brand ? [`${food.brand} ${food.name}`] : [])]) {
      const have = wordsOf(name), head = need.at(-1);
      const shared = need.filter((w) => have.some((h) => near(w, h))).length;
      // The last word of a phrase is the food itself: "sandwich" is not a "sandwich cookie".
      const heads = name.split(',').map((part) => wordsOf(part).at(-1) || '');
      const pair = (x, y) => x.at(-2) !== 'and' || y.some((w) => near(w, x.at(-3) || '')); // "mac and cheese" is not cheese
      const same = heads.some((h) => near(head, h)) && (!GENERIC.has(head) || shared > 1) && pair(need, have) && pair(have, need);
      const typo = have.length === need.length && need.every((w, i) => near(w, have[i]));
      const coverage = shared / need.length;
      if (typo || (same && !best.same) || (same === best.same && coverage > best.coverage)) best = { coverage, same, typo };
      if (typo) break;
    }
    return best;
  };

  // -> { food|null, level:"known"|"guess"|"unknown", score, coverage, all }
  const resolve = (words) => {
    const none = { food: null, level: 'unknown', score: 0, coverage: 0, all: [] };
    if (!words.length) return none;
    const phrase = words.join(' '), hit = exact(phrase);
    if (hit) return { food: hit.food, level: 'known', score: Math.max(hit.score, 0.95), coverage: 1, all: run(phrase) };
    const core = words.filter((w) => !MODIFIERS.has(w)), corePhrase = core.join(' ');
    const wantsPlant = words.some((w) => PLANT.has(stem(w)));
    const allowed = (f) => !(wantsPlant && f.vegan === false);
    let all = run(phrase);
    if (core.length && core.length < words.length) {
      const h = exact(corePhrase);
      all = all.concat(run(corePhrase));
      if (h && allowed(h.food)) return { food: h.food, level: words.some((w) => RISKY.has(w)) || /\bfrozen yogh?urt/.test(phrase) ? 'guess' : 'known', score: 0.9, coverage: 1, all };
    }
    const need = wordsOf(core.length ? corePhrase : phrase);
    if (!need.length) return { ...none, all };
    let guess = null;
    const consider = (list) => {
      for (const c of list) {
        const fit = compare(need, c.food);
        if (fit.typo && allowed(c.food) && Math.min(...need.map((w) => w.length)) > 4) return { food: c.food, level: 'known', score: Math.max(0.8, c.score), coverage: 1, all };
        // A name that merely contains some of the words must add its own weight: prefer more words in common.
        if (fit.same && allowed(c.food) && (!guess || fit.coverage > guess.coverage)) guess = { food: c.food, level: 'guess', score: c.score, coverage: fit.coverage, all };
      }
      return null;
    };
    const sure = consider(all);
    if (sure) return sure;
    // Then shorter endings: "spicy tofu banh mi" -> "banh mi"
    for (let k = 1; !guess && k < core.length; k++) {
      const more = run(core.slice(k).join(' '));
      all = all.concat(more);
      consider(more);
    }
    return guess ? { ...guess, all } : { ...none, all };
  };
  const grams = (food, qty, unit) => {
    let g = null;
    try { g = gramsFor?.(food, qty, unit); } catch { g = null; }
    return Number.isFinite(g) ? g : null;
  };
  return { exact, resolve, grams };
}

function finish(d, src, lookup) {
  const said = d.words.map((w) => w.t), place = d.place.map((w) => w.t);
  const raw = src.slice(d.s, d.e).trim();
  const qty = round(d.qty);
  const label = d.kcal !== null ? { statedKcal: Math.round(d.kcal) } : {};
  let m = lookup.resolve(place.length ? [...place, ...said] : said), elsewhere = false;
  if (place.length && m.level !== 'known') { m = lookup.resolve(said); elsewhere = true; } // "burrito from Joe's"
  const { food } = m;
  let certainty = m.level === 'known' ? (elsewhere ? 'guess' : food.certainty || 'known') : m.level;
  const alternatives = [...new Set(m.all.map((c) => c.food.id))].filter((id) => id !== food?.id).slice(0, 5);
  const asSaid = d.words.length ? src.slice(d.words[0].s, [...d.words, ...d.place].at(-1).e).trim() : raw;
  if (!d.words.length) label[d.kcal === null ? 'incomplete' : 'unnamed'] = true;
  if (!food) {
    return { raw, foodId: null, name: asSaid, qty, unit: d.unit || 'serving', grams: has(GRAMS, d.unit) ? round(qty * GRAMS[d.unit], 10) : null,
      approx: isLoose(d), certainty: d.kcal !== null ? 'macros' : 'unknown', confidence: d.kcal !== null ? (d.kcalGuess ? 0.6 : 0.9) : 0, alternatives, ...label };
  }
  const a = amount(food, d, qty, lookup);
  if (d.kcal !== null) certainty = 'macros';
  else if (a.grams === null) certainty = 'unknown';      // no weight, so no calories either
  let confidence = m.score * m.coverage;
  if (d.vague) confidence -= 0.1;
  if (m.level === 'guess' || elsewhere) confidence = Math.min(confidence, 0.5);
  if (['with', 'on', 'in', 'plus'].includes(d.joined) && !d.explicit && !d.unit) confidence -= 0.2; // "coffee with oat milk": how much?
  if (a.guess) confidence = Math.min(confidence, 0.6);
  if (a.grams === null) confidence = Math.min(confidence, 0.4);
  if (!d.unit && qty > 50) confidence = Math.min(confidence, 0.3);
  if (d.kcal !== null) confidence = d.kcalGuess ? 0.6 : 0.9; // the energy is known, whatever the match
  const library = m.level === 'known' && !elsewhere && d.kcal === null;
  return { raw, foodId: food.id, name: library ? food.name : asSaid, qty: round(a.qty), unit: a.unit,
    grams: a.grams === null ? null : round(a.grams, 10), approx: isLoose(d) || a.guess, certainty,
    confidence: round(Math.max(0.05, Math.min(1, confidence)), 100), alternatives, ...label };
}

const isLoose = (d) => LOOSE.has(d.unit) || d.vague || (!d.explicit && !d.unit);

function amount(food, d, qty, lookup) {
  const units = food.units || [];
  if (!d.unit) {
    const names = new Set(wordsOf([food.name, ...(food.aliases || [])].join(' ')));
    const bySize = d.size && units.find((u) => wordsOf(u.name).includes(d.size === 'big' ? 'large' : d.size));
    const one = food.category === 'drink' ? /^(?:each|piece)\b/ : /^(?:each|piece|whole|item|medium|large)\b/;
    const each = d.explicit && units.find((u) => one.test(u.name) || names.has(stem(u.name.toLowerCase())));
    const unit = (bySize || each || units[0])?.name || 'serving';
    return { qty, unit, grams: lookup.grams(food, qty, unit), guess: false };
  }
  const direct = lookup.grams(food, qty, d.unit);
  if (direct !== null) return { qty, unit: d.unit, grams: direct, guess: false };
  if (food.perServing && MEASURES.has(d.unit)) return { qty, unit: d.unit, grams: null, guess: true }; // its weight is not known
  if (has(GRAMS, d.unit)) return { qty, unit: d.unit, grams: qty * GRAMS[d.unit], guess: false };
  if (has(CUPS, d.unit)) {
    for (const u of ['cup', 'tbsp', 'tsp']) {
      const n = (qty * CUPS[d.unit]) / CUPS[u], g = lookup.grams(food, n, u);
      if (g !== null) return { qty: n, unit: u, grams: g, guess: false };
    }
  }
  if (has(EVERYDAY, d.unit)) {
    const [n, unit] = EVERYDAY[d.unit], r = amount(food, { ...d, unit }, qty * n, lookup);
    if (r.grams !== null) return { ...r, guess: true };
    if (d.unit === 'handful') return { qty: qty * HANDFUL_G, unit: 'g', grams: qty * HANDFUL_G, guess: true };
  }
  if ((d.unit === 'serving' || d.unit === 'bunch') && units[0]) {
    return { qty, unit: units[0].name, grams: lookup.grams(food, qty, units[0].name), guess: d.unit === 'bunch' };
  }
  return { qty, unit: d.unit, grams: null, guess: true };
}
