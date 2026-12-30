// Daily energy and macro goals. Pure module. Estimates for a healthy adult, not medical advice.
//
// Basis:
// - Resting energy: Mifflin MD, St Jeor ST et al., Am J Clin Nutr 1990;51:241.
//   10*kg + 6.25*cm - 5*age + 5 (male) or - 161 (female). Individual error of about 10% is normal.
// - Activity multipliers: the conventional 1.2 / 1.375 / 1.55 / 1.725 (a rule of thumb, not from that paper).
// - 3500 kcal per lb (Wishnofsky 1958), i.e. 500 kcal/day per lb/week. It overstates long-run loss as the
//   body adapts (Hall et al., Lancet 2011), so the ETA is the optimistic end.
// - Protein, regular lifting (profile.lifts): 1.6 g/kg (0.73 g/lb), Morton et al., Br J Sports Med 2018; within
//   the ISSN 1.4-2.0 g/kg range for exercising adults (Jager 2017).
// - Protein, no regular lifting: 1.2 g/kg (0.54 g/lb), the lower end of the 1.2-1.6 g/kg that supports weight
//   management (Leidy et al., Am J Clin Nutr 2015); above the 0.8 g/kg RDA, leaving room for plant protein.
//   Both use the lower of current and target weight, and are limited to 35% of energy (AMDR upper bound).
// - Fat 30% of energy (AMDR 20-35%); carbohydrate is the remainder.

const KG_PER_LB = 0.45359237;
const CM_PER_IN = 2.54;
const KCAL_PER_LB_DAY = 3500 / 7;
const ACTIVITY = { sedentary: 1.2, light: 1.375, moderate: 1.55, active: 1.725 };
const FLOOR = { male: 1500, female: 1200 };
const MIN_BMI = 18.5;
const MAX_LOSS_LB = 2;
const MAX_LOSS_FRACTION = 0.01;   // of body weight per week
const MAX_GAIN_LB = 1;            // not in the contract; a conservative limit for a surplus
const PROTEIN_G_PER_KG = { lifts: 1.6, other: 1.2 };
const SODIUM_LIMIT_MG = 2300;     // Dietary Guidelines for Americans

const bmi = (lb, inches) => (lb * KG_PER_LB) / (inches * CM_PER_IN / 100) ** 2;
const r1 = n => Math.round(n * 10) / 10;

const noGoal = (tdee = null, warnings = []) =>
  ({ kcal: null, protein: null, carbs: null, fat: null, tdee, etaWeeks: null, warnings });

// Never throws. profile.goalType:
//   "lose"     deficit toward targetLb, within the safety limits (never a surplus).
//   "maintain" maintenance energy; targetLb is ignored.
//   "track"    no goal: kcal, protein, carbs, fat and etaWeeks are null (tdee is given if it can be worked out).
//   absent     inferred from targetLb (lose, gain or maintain). The store reports "track" for an unset goalType.
// A missing profile gives no goal. So does a missing sex, age, height or weight, with a warning unless tracking.
export function computeGoals(profile) {
  if (!profile) return noGoal();
  const p = profile;
  const { sex } = p;
  const age = Number(p.age), heightIn = Number(p.heightIn), weightLb = Number(p.weightLb);
  if (!FLOOR[sex] || !(age > 0) || !(heightIn > 0) || !(weightLb > 0)) {
    return noGoal(null, p.goalType === 'track' ? [] : ['Add sex, age, height and weight to get a goal.']);
  }
  const activity = ACTIVITY[p.activity] ? p.activity : 'sedentary';
  const targetLb = p.goalType !== 'maintain' && Number(p.targetLb) > 0 ? Number(p.targetLb) : weightLb;
  const asked = p.lbPerWeek == null || p.lbPerWeek === '' ? 1 : Math.abs(Number(p.lbPerWeek)) || 0;
  const warnings = [];

  const bmr = 10 * weightLb * KG_PER_LB + 6.25 * heightIn * CM_PER_IN - 5 * age + (sex === 'male' ? 5 : -161);
  const tdee = Math.round(bmr * ACTIVITY[activity]);
  if (p.goalType === 'track') return noGoal(tdee);

  let direction = Math.sign(targetLb - weightLb);   // -1 lose, 0 maintain, 1 gain
  let refused = false;
  if (age < 18) {
    refused = true;
    warnings.push('Weight goals here are for adults (18+). This shows an estimate of maintenance only; '
      + 'please talk with a doctor about your needs.');
  } else if (bmi(targetLb, heightIn) < MIN_BMI) {
    refused = true;
    const lowest = Math.ceil(MIN_BMI * (heightIn * CM_PER_IN / 100) ** 2 / KG_PER_LB);
    warnings.push(`A target of ${targetLb} lb is below a healthy range for your height (about ${lowest} lb `
      + 'or more), so no deficit is set.');
  }
  if (refused) direction = 0;
  else if (p.goalType === 'lose' && direction >= 0) {
    direction = 0;
    warnings.push('Set a target below your current weight to get a deficit.');
  }

  let rate = direction ? asked : 0;
  if (direction < 0) {
    const cap = Math.min(MAX_LOSS_LB, weightLb * MAX_LOSS_FRACTION);
    if (rate > cap) {
      rate = cap;
      warnings.push(`Pace limited to ${r1(cap)} lb per week (at most 2 lb or 1% of body weight).`);
    }
  } else if (direction > 0 && rate > MAX_GAIN_LB) {
    rate = MAX_GAIN_LB;
    warnings.push(`Pace limited to ${MAX_GAIN_LB} lb per week for gaining.`);
  }

  // Round up to the next 10 so rounding never deepens a deficit.
  let kcal = direction ? Math.ceil((tdee + direction * rate * KCAL_PER_LB_DAY) / 10) * 10 : tdee;
  if (kcal < FLOOR[sex]) {
    kcal = FLOOR[sex];
    warnings.push(`Daily goal held at the ${FLOOR[sex]} kcal minimum`
      + (direction < 0 ? ', so progress will be slower than asked.' : '.'));
  }

  const proteinBaseKg = (refused ? weightLb : Math.min(weightLb, targetLb)) * KG_PER_LB;
  const perKg = p.lifts === true ? PROTEIN_G_PER_KG.lifts : PROTEIN_G_PER_KG.other;
  const protein = Math.round(Math.min(perKg * proteinBaseKg, kcal * 0.35 / 4));
  const fat = Math.round(kcal * 0.30 / 9);
  const carbs = Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4));

  // ETA from the deficit or surplus actually left after the limits; null if none or already there.
  const actualRate = direction * (kcal - tdee) / KCAL_PER_LB_DAY;
  const etaWeeks = direction && actualRate > 0.05 ? Math.ceil(Math.abs(targetLb - weightLb) / actualRate) : null;

  return { kcal, protein, carbs, fat, tdee, etaWeeks, warnings };
}

// Accepts either a nutrients object or the whole totalsFor() result (which also carries `missing`).
export function insights(totals, goals) {
  const t = totals?.total ?? totals;
  if (!t || !goals) return [];
  const out = [];
  const add = (kind, text) => out.push({ kind, text });
  const unknown = totals.missing?.kcal ?? (t.kcal === null ? 1 : 0);
  if (unknown) {
    add('incomplete', `${unknown === 1 ? 'One item has' : `${unknown} items have`} no calorie value, `
      + 'so today\'s total is higher than shown.');
  }
  const kcal = t.kcal ?? 0;
  if (!kcal) return out;
  const eaten = goals.kcal > 0 ? kcal / goals.kcal : 0;

  if (eaten > 1.1) {
    add('energy', `${Math.round(kcal - goals.kcal)} kcal over today's goal. The weekly average matters more `
      + 'than one day.');
  }
  if (t.protein !== null && goals.protein > 0 && eaten >= 0.4 && eaten - t.protein / goals.protein > 0.2) {
    add('protein', `Protein is at ${Math.round(t.protein)} of ${goals.protein} g. Tofu, tempeh, seitan, `
      + 'lentils or soy milk would add to it.');
  }
  if (t.sodiumMg > SODIUM_LIMIT_MG) {
    add('sodium', `Sodium is about ${Math.round(t.sodiumMg)} mg; the general daily limit is ${SODIUM_LIMIT_MG} mg.`);
  }
  if (!unknown && !totals.missing?.fiber && t.fiber != null && eaten >= 0.8 && t.fiber < 25) {
    add('fiber', `Fiber is at ${Math.round(t.fiber)} g; around 25 to 38 g a day is typical advice.`);
  }
  if (!out.length && goals.kcal > 0 && eaten <= 1) {
    add('energy', `${Math.round(goals.kcal - kcal)} kcal left today.`);
  }
  return out.slice(0, 2);
}
