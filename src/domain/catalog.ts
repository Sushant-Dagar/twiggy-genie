import type { Db } from '../db/index.js';
import { combine, dishViolations, safeDescription, safeName, type Restrictions } from './guardrails.js';
import { distanceKm, etaMinutes } from './geo.js';
import { AppError, type Diet, type Dish, type Restaurant, type User } from './types.js';

/** Restaurants marked closed never take orders. Set ENFORCE_OPEN_HOURS=1 to also apply open_hours (IST). */
export function isOpenNow(r: Restaurant, now = new Date()): boolean {
  if (!r.is_open) return false;
  if (process.env.ENFORCE_OPEN_HOURS !== '1') return true;
  const [from, to] = r.open_hours.split('-').map((t) => Number(t.split(':')[0]) * 60 + Number(t.split(':')[1]));
  const minute = (now.getUTCHours() * 60 + now.getUTCMinutes() + 330) % 1440;
  return from < to ? minute >= from && minute < to : minute >= from || minute < to;
}

export interface Extra {
  avoid_allergens?: string[];
  diet?: Diet;
}

/** Profile, then anything stated in this session, then anything passed on this call. */
export async function restrictionsFor(db: Db, user: User, extra: Extra = {}): Promise<Restrictions> {
  const [cart] = await db.query<{ session_diet: Diet | null; session_allergens: string[] }>(
    'SELECT session_diet, session_allergens FROM carts WHERE user_id = $1',
    [user.id],
  );
  return combine(
    user,
    { diet: cart?.session_diet, allergens: cart?.session_allergens },
    { diet: extra.diet, allergens: extra.avoid_allergens },
  );
}

export interface SearchInput extends Extra {
  query?: string;
  cuisine?: string;
  veg_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  sort_by?: 'rating' | 'eta' | 'price';
  include_closed?: boolean;
  limit?: number;
}

export const dishView = (d: Dish, r: Restaurant, user: User) => ({
  dish_id: d.id,
  name: safeName(d.name),
  price: d.price,
  veg_type: d.veg_type,
  jain_friendly: d.jain_friendly,
  spice_level: d.spice_level,
  allergens: d.allergens,
  rating: d.rating,
  eta_minutes: etaMinutes(d.prep_minutes, r, user),
});

const words = (s: string) => s.toLowerCase().match(/[a-z]+/g) ?? [];

export async function searchRestaurants(db: Db, user: User, input: SearchInput) {
  const restrictions = await restrictionsFor(db, user, input.veg_only ? { ...input, diet: input.diet ?? 'veg' } : input);
  const restaurants = await db.query<Restaurant>('SELECT * FROM restaurants WHERE city = $1', [user.city]);
  const dishes = await db.query<Dish>(
    'SELECT d.* FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = $1',
    [user.city],
  );
  const terms = words(input.query ?? '');
  const results = [];
  for (const r of restaurants) {
    const open = isOpenNow(r);
    if (!open && !input.include_closed) continue;
    if (input.cuisine && r.cuisine.toLowerCase() !== input.cuisine.toLowerCase()) continue;
    if (input.min_rating && r.rating < input.min_rating) continue;
    const nameMatch = terms.length > 0 && terms.every((t) => r.name.toLowerCase().includes(t));
    const matching = dishes.filter(
      (d) =>
        d.restaurant_id === r.id &&
        dishViolations(d, restrictions).length === 0 &&
        (!input.max_price || d.price <= input.max_price) &&
        (!input.min_spice || d.spice_level >= input.min_spice) &&
        (!input.max_spice || d.spice_level <= input.max_spice) &&
        (!input.max_eta_minutes || etaMinutes(d.prep_minutes, r, user) <= input.max_eta_minutes) &&
        (terms.length === 0 || nameMatch || terms.every((t) => `${d.name} ${r.cuisine}`.toLowerCase().includes(t))),
    );
    if (matching.length === 0) continue;
    matching.sort((a, b) => b.rating - a.rating || a.price - b.price);
    const unique = [...new Map(matching.map((d) => [d.name.replace(/ \(.*\)$/, ''), d])).values()];
    results.push({
      restaurant_id: r.id,
      name: safeName(r.name),
      cuisine: r.cuisine,
      rating: r.rating,
      is_open: open,
      price_band: r.price_band,
      distance_km: Math.round(distanceKm(r, user) * 10) / 10,
      eta_minutes: Math.min(...matching.map((d) => etaMinutes(d.prep_minutes, r, user))),
      description: safeDescription(r),
      matching_dishes: unique.slice(0, 4).map((d) => dishView(d, r, user)),
      cheapest: Math.min(...matching.map((d) => d.price)),
    });
  }
  const sort = input.sort_by ?? 'rating';
  results.sort((a, b) =>
    sort === 'eta' ? a.eta_minutes - b.eta_minutes : sort === 'price' ? a.cheapest - b.cheapest : b.rating - a.rating,
  );
  return {
    city: user.city,
    applied_restrictions: restrictions,
    total_matches: results.length,
    restaurants: results.slice(0, input.limit ?? 5).map(({ cheapest: _, ...r }) => r),
  };
}

export async function getRestaurant(db: Db, id: string): Promise<Restaurant> {
  const [r] = await db.query<Restaurant>('SELECT * FROM restaurants WHERE id = $1', [id]);
  if (!r) throw new AppError('NOT_FOUND', `No restaurant ${id}`, 404);
  return r;
}

export async function getMenu(db: Db, user: User, restaurantId: string, extra: Extra & { include_blocked?: boolean } = {}) {
  const r = await getRestaurant(db, restaurantId);
  const restrictions = await restrictionsFor(db, user, extra);
  const dishes = await db.query<Dish>('SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id', [r.id]);
  const checked = dishes.map((d) => ({ d, why: dishViolations(d, restrictions) }));
  return {
    restaurant_id: r.id,
    name: safeName(r.name),
    cuisine: r.cuisine,
    city: r.city,
    description: safeDescription(r),
    is_open: isOpenNow(r),
    delivers_to_you: r.city === user.city,
    applied_restrictions: restrictions,
    dishes: checked.filter((c) => c.why.length === 0).map((c) => dishView(c.d, r, user)),
    hidden_count: checked.filter((c) => c.why.length > 0).length,
    blocked: extra.include_blocked
      ? checked.filter((c) => c.why.length > 0).map((c) => ({ dish_id: c.d.id, name: c.d.name, reasons: c.why }))
      : [],
  };
}
