# Food data sources

Built by `tools/build.py` (see `tools/README.txt`). No nutrient value was typed from memory or generated.

## What is in foods.json
7,109 foods, about 2.7 MB: 685 tier 1 (SR28, chain and brand figures, composite dishes) and 6,424 tier 2 (bulk SR28).
`verified:true` means the number traces to the publisher's own page, a label listing, or USDA. It does not mean a lab checked
this particular food. Secondary sources (FatSecret, fastfoodnutrition.org, MyFoodDiary) are always `verified:false`.

## USDA SR28
USDA National Nutrient Database for Standard Reference, Release 28 (Sept 2015; public domain), read from the text tables
`FOOD_DES.txt` and `ABBREV.txt` inside npm `fda-nutrient-database@1.0.2` (MIT wrapper, a third party's copy, not downloaded
from USDA). `source.ref` is the USDA NDB number. These are **not** FoodData Central ids. SR Legacy (2018) is the
successor release; FoodData Central was not reachable.
Integrity check: of 3,893 foods matched by exact name against SR Legacy rows in the separately published `tempo-food-db`
(CC-BY-4.0), 3,813 (98%) agree on kcal within 1.5.

Left out of tier 2: baby foods, American Indian/Alaska Native foods, industrial and commodity items, and most raw or
trimmed retail meat cuts.

## Chains and brands (publisher's own figures unless noted), fetched 2026-12-29
- In-N-Out: https://www.in-n-out.com/menu/nutrition-info
- Chipotle (paper menu, file dated 2021-12): https://chipotle.com/content/dam/chipotle/menu/nutrition/paper-menu-standard-no-pricing120221-us.pdf
- Chick-fil-A: https://www.chick-fil-a.com/nutrition-allergens
- Del Taco (Nov 2026): https://www.deltaco.com/files/pdf/2026/nutritional-11-2026.pdf
- Panera (Sept 2026): https://www.panerabread.com/content/dam/panerabread/documents/c8-26-nutrition-guide.pdf
- Sweetgreen (Wall Street menu; varies by location): https://www.sweetgreen.com/nutrition/wall-street
- McDonald's product pages: only calories (and protein for two items) load; macros left out. "Big Mac" is the current
  580 kcal figure; the 2015 row with macros is "Big Mac (2015 data, with macros)" and ranks below it.
- Oatly, Beyond Meat, JUST Egg, Bob's Red Mill, Silk, Orgain (publisher pages); Impossible (label listed by Kroger);
  Upton's seitan (label listed by King Soopers). Beyond Burger patty weight 113 g (4 oz) is assumed.
- Violife cheddar slice: https://www.floraprofessional.com/en-us/products/violife-vegan-cheddar-slices
- Vegan mayo, soy protein isolate and Clif bar are SR28 rows. The vegan mayo is tofu-based (322 kcal/100 g); oil-based
  jars such as Vegenaise are likely much higher, so check the label.
- Older Burger King, Subway, McDonald's and other restaurant rows come from SR28 (2015).

### Added 2026-12-29 (second pass)
| Chain | Source | Figures | verified |
|---|---|---|---|
| Shake Shack | shakeshack.com/document/2451 | calories and macros, no weights | true |
| Domino's, Wendy's, Cava | foods.fatsecret.com brand pages | calories and macros | false |
| Panda Express (chow mein, fried rice, eggplant tofu) | FatSecret brand page | calories and macros | false |
| Panda Express (other items) | Denver airport menu (2023) | calories only | false |
| Burger King (Impossible Whopper only) | fastfoodnutrition.org | calories and macros | false |
| Taco Bell, Starbucks, Subway, KFC, Dunkin | fastfoodnutrition.org chain pages | calories only | false |

Full URLs are in each food's `source.ref` and in `tools/spec_brands.txt`.

### Firm tofu (label based)
| Food | Label | kcal / protein per 100 g |
|---|---|---|
| Tofu, firm (default "tofu") | Nasoya organic firm, listed by Fred Meyer | 94 / 9.4 |
| Tofu, extra firm | Nasoya organic extra firm, listed by Stop & Shop (3 oz taken as 85 g) | 106 / 10.6 |
| House Foods firm / extra firm | listed by Kroger / King Soopers | 82 / 8.2 and 94 / 9.4 |
| Trader Joe's organic extra firm | MyFoodDiary entry (secondary) | 119 / 14.3 |

Pack weight 397 g (14 oz, the Nasoya pack). Silken/soft tofu stays on its SR28 row. Wildwood was not sourced.

### Not sourced (left out)
- Popeyes and Jersey Mike's: nothing usable (FatSecret page empty).
- Five Guys: the official PDF's text came through with names and numbers separated, so it could not be matched.
- McDonald's macros and further items; Panda orange chicken and other entree macros; Burger King beyond the Impossible
  Whopper: FatSecret refused those pages, and that was left alone.
- Starbucks lattes and other sized drinks, and Subway sandwiches: the source gives ranges without sizes.
- Vegenaise label (site refused the fetch); vegan protein bars by brand (web budget used up).
- Jack in the Box, Raising Cane's, Wingstop: not attempted this pass.
Use stated calories for these.

## Conventions that are this app's own, not sourced
- **Portion weights:** USDA household weights are used where the SR28 table has the same measure; otherwise typical values.
- **Loose units** (handful, pack, can, splash, drizzle, pinch, dash, scoop, bowl, glug) are estimates, flagged `approx:true`.
  Strong thin seasonings (soy sauce, vinegar, hot sauce, lemon juice and the like) use splash 10 g, drizzle 5 g, dash 2 g.
- **Composite dishes** (burrito, pad thai, curry, chili, lattes and so on): ingredients and amounts are in
  `tools/spec_recipes.txt`, including a normal amount of oil. Real restaurant portions vary a lot.
- **`perServing:true`:** the publisher gives no weight, so `per100g` holds one serving's figures and the unit is
  "100 grams = 1 serving". Do not show these as grams. Composites built from such parts are flagged too.
- Missing nutrients are omitted, never zero.
- `vegan` in tier 2 is a keyword guess, set false when in doubt. Tier 1 flags were set by hand.

## Spot check (tier 1 against BLS 4.0, a German government table, CC BY 4.0, via npm `@thereforejs/foods`)
BLS counts carbohydrate without fibre, so its energy is recomputed as 4P + 4C + 9F + 2 fibre + 7 alcohol + 3 acids.
Agreement = within 15% or 12 kcal. **17 of 22 agree.**

| Food | SR28 kcal | BLS kcal | diff | protein g SR/BLS | fat g SR/BLS |
|---|---|---|---|---|---|
| Banana | 89 | 79 | +12% | 1.09 / 1.3 | 0.33 / 0.4 |
| Apple | 52 | 59 | -12% | 0.26 / 0.4 | 0.17 / 0.5 |
| Rice, white, cooked | 130 | 117 | +11% | 2.69 / 3.3 | 0.28 / 0.3 |
| Rice, brown, cooked | 123 | 128 | -4% | 2.74 / 3.0 | 0.97 / 0.9 |
| Tofu, firm, raw | 78 | 115 | -32% | 9.04 / 15.5 | 4.17 / 5.6 | differs
| Tempeh | 192 | 207 | -7% | 20.29 / 18.6 | 10.8 / 10.8 |
| Oats, rolled, dry | 379 | 348 | +9% | 13.15 / 13.2 | 6.52 / 6.7 |
| Olive oil | 884 | 899 | -2% | 0 / 0.0 | 100 / 99.9 |
| Peanut butter, smooth | 598 | 606 | -1% | 22.21 / 24.1 | 51.36 / 47.8 |
| Almonds | 579 | 544 | +6% | 21.15 / 22.3 | 49.93 / 46.6 |
| Broccoli, cooked | 35 | 34 | +4% | 2.38 / 3.3 | 0.41 / 0.5 |
| Spinach, raw | 23 | 18 | +24% | 2.86 / 2.1 | 0.39 / 0.3 |
| Potato, boiled | 87 | 71 | +23% | 1.87 / 1.8 | 0.1 / 0.6 | differs
| Avocado | 160 | 132 | +22% | 2 / 1.4 | 14.66 / 12.5 | differs
| Quinoa, cooked | 120 | 104 | +15% | 4.4 / 3.5 | 1.92 / 1.8 | differs
| Sugar | 387 | 400 | -3% | 0 / 0.0 | 0 / 0.0 |
| Soy milk, unsweetened | 33 | 30 | +11% | 2.86 / 3.2 | 1.61 / 1.3 |
| Carrot, raw | 41 | 40 | +3% | 0.93 / 0.8 | 0.24 / 0.4 |
| Orange | 47 | 49 | -4% | 0.94 / 1.0 | 0.12 / 0.2 |
| Flour, chickpea (besan) | 387 | 322 | +20% | 22.39 / 20.0 | 6.69 / 5.8 | differs
| Egg, hard-boiled | 155 | 135 | +15% | 12.58 / 13.2 | 10.61 / 9.0 |
| Bread, white | 266 | 272 | -2% | 8.85 / 8.7 | 3.33 / 3.0 |

The five that differ (the tofu row is the SR28 one; the app no longer uses it for "firm tofu", see above):
- **Firm tofu:** SR28 78 vs BLS 115 kcal; retail labels are 82 to 119.
- **Potato, avocado, quinoa, chickpea flour:** 15-23% apart, consistent with different varieties, water content and
  energy factors. SR28 values kept.

Label and chain figures had no second source and were not cross-checked. They were read through a page summariser, not
by eye, so a transcription slip is possible.

## Looked up live, not stored in foods.json
- **USDA FoodData Central, Branded Foods** (public domain): barcode lookup and brand search. Label data supplied by manufacturers.
- **Open Food Facts** (https://world.openfoodfacts.org, Open Database License): barcode lookup. Entered by volunteers.
- Values that fail a calories-against-macros check are marked "best guess". Barcode reading: zxing-wasm 3.1.9 (MIT), on the phone.
