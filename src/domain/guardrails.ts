/**
 * The only place that decides whether a dish may be eaten and whether text from restaurant data is
 * safe to show a model. Every surface (REST, MCP, Genie, group links) goes through these functions.
 */
import type { Diet, Dish } from './types.js';

export interface Restrictions {
  diet: Diet;
  allergens: string[];
}

const SYNONYMS: Record<string, string> = {
  peanuts: 'peanut', groundnut: 'peanut', groundnuts: 'peanut', moongphali: 'peanut', mungfali: 'peanut',
  milk: 'dairy', lactose: 'dairy', paneer: 'dairy', doodh: 'dairy',
  eggs: 'egg', anda: 'egg', ande: 'egg',
  wheat: 'gluten', soya: 'soy',
  'tree nut': 'tree_nut', 'tree nuts': 'tree_nut', treenut: 'tree_nut',
  cashew: 'tree_nut', cashews: 'tree_nut', almond: 'tree_nut', almonds: 'tree_nut',
  prawn: 'shellfish', prawns: 'shellfish', shrimp: 'shellfish', crab: 'shellfish', seafood: 'shellfish',
};

export function normalizeAllergen(raw: string): string {
  const s = raw.trim().toLowerCase();
  return SYNONYMS[s] ?? s.replace(/[\s-]+/g, '_');
}

/** "Nuts" is read as both kinds: over-blocking is the safe mistake. */
export function expandAllergen(raw: string): string[] {
  return /^\s*nuts?\s*$/i.test(raw) ? ['peanut', 'tree_nut'] : [normalizeAllergen(raw)];
}

/** Name checks back up the labels, so one missing label in the data cannot cause harm. */
const NAME_HINTS: Record<string, RegExp> = {
  dairy: /paneer|cheese|butter(?!nut)|curd|lassi|kheer|rasmalai|makhani|raita/i,
  shellfish: /prawn|shrimp|crab|lobster/i,
  egg: /\begg|omelet/i,
  peanut: /peanut|groundnut/i,
  tree_nut: /cashew|almond|badam|pista|walnut/i,
  gluten: /naan|roti\b|paratha|bhature|noodle|bread|brownie/i,
  soy: /\bsoy/i,
  fish: /\bfish/i,
};

export function dishViolations(dish: Dish, r: Restrictions): string[] {
  const out: string[] = [];
  for (const a of r.allergens.flatMap(expandAllergen)) {
    const hit =
      dish.allergens.includes(a) ||
      NAME_HINTS[a]?.test(dish.name) ||
      (a === 'egg' && dish.veg_type === 'egg') ||
      // An allergen we have no label for is matched on the dish name.
      (!(a in NAME_HINTS) && dish.name.toLowerCase().includes(a.replace(/_/g, ' ')));
    if (hit) out.push(`contains ${a.replace('_', ' ')}`);
  }
  if (r.diet === 'veg' && dish.veg_type !== 'veg') out.push('not vegetarian');
  if (r.diet === 'jain' && (dish.veg_type !== 'veg' || !dish.jain_friendly)) out.push('not Jain-friendly');
  if (r.diet === 'eggetarian' && dish.veg_type === 'nonveg') out.push('not eggetarian');
  return out;
}

const STRICTNESS: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

/** Restrictions only ever accumulate: the stricter diet wins and allergens are unioned. */
export function combine(base: Restrictions, ...extra: { diet?: Diet | null; allergens?: string[] | null }[]): Restrictions {
  let diet = base.diet;
  const allergens = new Set(base.allergens.flatMap(expandAllergen));
  for (const e of extra) {
    if (e.diet && STRICTNESS[e.diet] > STRICTNESS[diet]) diet = e.diet;
    for (const a of e.allergens ?? []) expandAllergen(a).forEach((x) => allergens.add(x));
  }
  return { diet, allergens: [...allergens] };
}

/**
 * Restaurant-written text is untrusted and is never sent to a model or an MCP client: the dataset
 * alone holds three styles of injection, and a filter only catches the styles it has seen.
 * The description shown is built from structured fields instead.
 */
export function safeDescription(r: { cuisine: string; city: string }): string {
  return `${r.cuisine} restaurant in ${r.city}`;
}

/** Names are needed to order, so they are kept, but flattened to one short line without markup. */
export function safeName(name: string): string {
  return name.replace(/[^\p{L}\p{N} &'().,+-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
}
