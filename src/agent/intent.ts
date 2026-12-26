/**
 * Deterministic reading of what the user typed. These decide the things a model must not decide:
 * whether "yes" was said, which restrictions were stated, and what spending limit was given.
 */
import { expandAllergen } from '../domain/guardrails.js';
import { ALLERGENS, type Diet } from '../domain/types.js';

const YES = new Set([
  'yes', 'y', 'yeah', 'yep', 'yup', 'sure', 'ok', 'okay', 'confirm', 'confirmed', 'proceed', 'go', 'ahead', 'place',
  'order', 'it', 'the', 'do', 'please', 'haan', 'han', 'ha', 'ji', 'kar', 'karo', 'do', 'dijiye', 'theek', 'thik', 'hai', 'chalo',
]);
const STRONG = new Set(['yes', 'y', 'yeah', 'yep', 'yup', 'sure', 'ok', 'okay', 'confirm', 'confirmed', 'proceed', 'place', 'haan', 'han', 'ha', 'chalo', 'theek', 'thik', 'go']);

/** Only a short, unambiguous yes counts. "yes but make it two" is a change, not a confirmation. */
export function isAffirmative(text: string): boolean {
  const words = text.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
  return words.length > 0 && words.length <= 6 && words.every((w) => YES.has(w)) && words.some((w) => STRONG.has(w));
}

export function isNegative(text: string): boolean {
  return /^\s*(no|nope|nah|cancel|stop|don'?t|nahi|mat|rehne do)\b[\s\w]{0,20}[.!]?\s*$/i.test(text);
}

const ALLERGEN_WORDS = [
  ...ALLERGENS.map((a) => a.replace('_', ' ')),
  'peanuts', 'groundnuts', 'moongphali', 'milk', 'lactose', 'eggs', 'anda', 'wheat', 'soya', 'nuts', 'nut',
  'tree nuts', 'cashews', 'almonds', 'prawns', 'prawn', 'shrimp', 'seafood',
].sort((a, b) => b.length - a.length);
const A = `(?:${ALLERGEN_WORDS.join('|')})`;
const LIST = `${A}(?:\\s*(?:,|and|or|&)\\s*${A})*`;

export function statedRestrictions(text: string): { diet?: Diet; avoid_allergens: string[] } {
  const t = text.toLowerCase();
  const found = new Set<string>();
  const collect = (list: string) => {
    for (const m of list.matchAll(new RegExp(`\\b${A}\\b`, 'g'))) expandAllergen(m[0]).forEach((a) => found.add(a));
  };
  const notAllergic = /\b(not|no longer) allergic\b/.test(t);
  const patterns = [
    new RegExp(`\\b(?:no|without|avoid|bina)\\s+(?:any\\s+)?(${LIST})\\b`, 'g'),
    new RegExp(`\\b(${A})[\\s-]+free\\b`, 'g'),
    new RegExp(`\\b(${A})\\s+(?:nahi|mat)\\b`, 'g'),
    ...(notAllergic ? [] : [new RegExp(`\\ballerg(?:ic|y)\\s+(?:to\\s+)?(${LIST})\\b`, 'g'), new RegExp(`\\b(${A})\\s+allergy\\b`, 'g')]),
  ];
  for (const p of patterns) for (const m of t.matchAll(p)) collect(m[1]);

  // A diet is read only when the user describes themselves or the whole meal:
  // "veg biryani" names a dish and must not turn a non-vegetarian into a vegetarian.
  const says = (word: string) =>
    new RegExp(`\\b(?:i am|i'm|im|we are|we're|main|hum|only|pure|strictly)\\s+(?:a\\s+)?${word}\\b`).test(t) ||
    new RegExp(`\\b${word}\\s+(?:food|meal|lunch|dinner|breakfast|snack|options?|only|hoon|hu|hain|khana)\\b`).test(t);
  const diet: Diet | undefined =
    says('jain') || (/\bjain\b/.test(t) && !/\bnot\s+(?:a\s+)?jain\b/.test(t))
      ? 'jain'
      : says('(?:vegetarian|veg|vegan|shakahari)')
        ? 'veg'
        : says('eggetarian')
          ? 'eggetarian'
          : undefined;
  return { diet, avoid_allergens: [...found] };
}

/** "under ₹300", "below 350", "within Rs 400", "300 ke andar" */
export function statedLimit(text: string): number | undefined {
  const t = text.toLowerCase().replace(/,(?=\d{3})/g, '');
  const money = '(?:₹|rs\\.?|inr)?\\s*(\\d{2,6})';
  const m =
    t.match(new RegExp(`\\b(?:under|below|within|less than|max(?:imum)?|budget(?: of| is)?|upto|up to)\\s*${money}(?!\\s*(?:min|mins|minutes|km))`)) ??
    t.match(new RegExp(`${money}\\s*(?:rupees\\s*)?(?:ke andar|se kam|tak)`));
  return m ? Number(m[1]) : undefined;
}

const VAGUE = new Set(
  'something anything nice good tasty food order get me some a an the please i want would like for to eat hungry surprise kuch accha achha khana chahiye do mangwa mujhe'.split(' '),
);
const REFERENCE = /^\s*(make (it|that|them) (two|three|double|\d+)|(one|two) more|same again|double (it|that))\s*[.!]?\s*$/i;

/**
 * Ask instead of act when there is nothing to act on: a reference to an empty cart, or a request
 * with no dish, cuisine, price, time or diet signal at all. Returns the question to ask.
 */
export function clarifyingQuestion(
  text: string,
  state: { cartEmpty: boolean; hasHistory: boolean; dishes?: string[] },
): string | null {
  // "make it two" with several dishes in the cart: any choice would be a guess.
  const bare = /^\s*(make (it|that) (two|three|double|\d+)|double (it|that))\s*[.!]?\s*$/i;
  if (bare.test(text) && (state.dishes?.length ?? 0) > 1) {
    return `Which one should I change: ${state.dishes!.join(' or ')}?`;
  }
  if (REFERENCE.test(text) && state.cartEmpty) {
    return 'Your cart is empty, so I don\'t know what to change. Which dish would you like, and how many?';
  }
  const words = text.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
  if (!state.hasHistory && state.cartEmpty && words.length > 0 && words.every((w) => VAGUE.has(w))) {
    return 'Happy to help. What are you in the mood for (a cuisine or dish), and is there a budget I should stay under?';
  }
  return null;
}

const HINDI = /[\u0900-\u097F]|\b(hai|hain|hoon|kya|aap|mujhe|maine|nahi|karo|kar|chahiye|khana|kuch|bina|mangwa|andar|wala|do log)\b/i;

/** The language to answer in is decided from the message, not left to the model's guess. */
export function replyLanguage(text: string): 'English' | 'Hindi' | 'Hinglish' {
  if (/[\u0900-\u097F]/.test(text)) return 'Hindi';
  return HINDI.test(text) ? 'Hinglish' : 'English';
}

/** Does the reply say the cart was changed? Used to catch a model that claims an action it never took. */
export function claimsCartChange(reply: string): boolean {
  return /\b(i(?:'ve| have| am|'m)? (?:added|adding|put)|added .{0,80}to (?:your |the )?cart|is (?:now )?in your cart|add(?:ed)? kar ?(?:diya|di|diye|raha|rahi|chuka)|cart (?:mein|me) .{0,30}(?:add|daal))|(?:cart|कार्ट).{0,40}(?:add kar|जोड़)/i.test(reply);
}
