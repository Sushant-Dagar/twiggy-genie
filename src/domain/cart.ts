import type { Db, Query } from '../db/index.js';
import { getRestaurant, isOpenNow, restrictionsFor, type Extra } from './catalog.js';
import { combine, dishViolations, expandAllergen, safeName, type Restrictions } from './guardrails.js';
import { etaMinutes } from './geo.js';
import { AppError, type Diet, type Dish, type Restaurant, type User } from './types.js';

export const LARGE_ORDER_THRESHOLD = 2000;

interface CartRow extends Dish {
  quantity: number;
  added_by: string;
  guest_diet: Diet | null;
  guest_allergens: string[];
}

async function cartRows(query: Query, userId: string) {
  return query<CartRow>(
    `SELECT d.*, i.quantity, i.added_by, i.guest_diet, i.guest_allergens
     FROM cart_items i JOIN dishes d ON d.id = i.dish_id WHERE i.user_id = $1 ORDER BY d.id, i.added_by`,
    [userId],
  );
}

export async function viewCart(db: Db, user: User) {
  const [cart] = await db.query<{ restaurant_id: string | null }>('SELECT restaurant_id FROM carts WHERE user_id = $1', [
    user.id,
  ]);
  const rows = await cartRows(db.query, user.id);
  const r = rows.length && cart?.restaurant_id ? await getRestaurant(db, cart.restaurant_id) : null;
  const restrictions = await restrictionsFor(db, user);
  const total = rows.reduce((s, i) => s + i.price * i.quantity, 0);
  return {
    restaurant_id: r?.id ?? null,
    restaurant_name: r ? safeName(r.name) : null,
    items: rows.map((i) => ({
      dish_id: i.id,
      name: safeName(i.name),
      quantity: i.quantity,
      unit_price: i.price,
      line_total: i.price * i.quantity,
      spice_level: i.spice_level,
      veg_type: i.veg_type,
      added_by: i.added_by || null,
    })),
    total,
    eta_minutes: r && rows.length ? etaMinutes(Math.max(...rows.map((i) => i.prep_minutes)), r, user) : null,
    budget: user.budget,
    over_budget: total > user.budget,
    applied_restrictions: restrictions,
  };
}
export type CartView = Awaited<ReturnType<typeof viewCart>>;

/** Persist restrictions stated mid-session so every later step, including place_order, enforces them. */
export async function addSessionRestrictions(db: Db, userId: string, extra: Extra) {
  if (!extra.diet && !extra.avoid_allergens?.length) return;
  await db.tx(async (q) => {
    await q('INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
    const [c] = await q<{ session_diet: Diet | null; session_allergens: string[] }>(
      'SELECT session_diet, session_allergens FROM carts WHERE user_id = $1 FOR UPDATE',
      [userId],
    );
    const merged = combine(
      { diet: c.session_diet ?? 'nonveg', allergens: c.session_allergens },
      { diet: extra.diet, allergens: extra.avoid_allergens },
    );
    await q('UPDATE carts SET session_diet = $2, session_allergens = $3 WHERE user_id = $1', [
      userId, merged.diet, JSON.stringify(merged.allergens),
    ]);
  });
}

export async function clearSessionRestrictions(db: Db, userId: string) {
  await db.query("UPDATE carts SET session_diet = NULL, session_allergens = '[]' WHERE user_id = $1", [userId]);
}

export interface AddInput extends Extra {
  dish_id: string;
  /** With mode "set", 0 removes the dish. */
  quantity?: number;
  mode?: 'add' | 'set';
  /** Remove this dish in the same step (a swap). */
  replace_dish_id?: string;
  /** Empty a cart from another restaurant first. */
  replace_cart?: boolean;
  guest?: { name: string; diet?: Diet; allergens?: string[] };
}

export async function addToCart(db: Db, user: User, input: AddInput) {
  const quantity = input.quantity ?? 1;
  const mode = input.mode ?? 'add';
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50 || (quantity === 0 && mode === 'add')) {
    throw new AppError('BAD_QUANTITY', 'Quantity must be between 1 and 50 (0 with mode "set" removes a dish)');
  }
  const [dish] = await db.query<Dish>('SELECT * FROM dishes WHERE id = $1', [input.dish_id]);
  if (!dish) throw new AppError('NOT_FOUND', `No dish ${input.dish_id}`, 404);
  const restaurant = await getRestaurant(db, dish.restaurant_id);
  const addedBy = input.guest?.name ?? '';
  const removing = quantity === 0;

  const base = await restrictionsFor(db, user, input);
  const effective = combine(base, { diet: input.guest?.diet, allergens: input.guest?.allergens });
  if (!removing) {
    if (restaurant.city !== user.city) throw new AppError('NOT_DELIVERABLE', `${restaurant.name} does not deliver to ${user.city}`);
    if (!isOpenNow(restaurant)) throw new AppError('RESTAURANT_CLOSED', `${restaurant.name} is closed and cannot take orders`);
    const why = dishViolations(dish, effective);
    if (why.length) throw new AppError('BLOCKED_BY_GUARDRAIL', `${dish.name} was not added: ${why.join(', ')}`);
  }

  await addSessionRestrictions(db, user.id, input);
  await db.tx(async (q) => {
    await q('INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
    const [cart] = await q<{ restaurant_id: string | null }>('SELECT restaurant_id FROM carts WHERE user_id = $1 FOR UPDATE', [user.id]);
    const others = await cartRows(q, user.id);
    if (!removing && others.length && cart.restaurant_id !== restaurant.id) {
      const onlySwap = others.every((o) => o.id === input.replace_dish_id);
      if (!input.replace_cart && !onlySwap) {
        throw new AppError(
          'DIFFERENT_RESTAURANT',
          'The cart has dishes from another restaurant. Ask the user, then retry with replace_cart=true.',
        );
      }
      await q('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
    }
    if (input.replace_dish_id) {
      await q('DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2 AND added_by = $3', [user.id, input.replace_dish_id, addedBy]);
    }
    if (removing) {
      await q('DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2 AND added_by = $3', [user.id, dish.id, addedBy]);
      return;
    }
    const next = mode === 'set' ? 'EXCLUDED.quantity' : 'LEAST(cart_items.quantity + EXCLUDED.quantity, 50)';
    await q(
      `INSERT INTO cart_items (user_id, dish_id, quantity, added_by, guest_diet, guest_allergens)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (user_id, dish_id, added_by) DO UPDATE SET quantity = ${next}`,
      [user.id, dish.id, quantity, addedBy, input.guest?.diet ?? null, JSON.stringify((input.guest?.allergens ?? []).flatMap(expandAllergen))],
    );
    await q('UPDATE carts SET restaurant_id = $2 WHERE user_id = $1', [user.id, restaurant.id]);
  });
  return viewCart(db, user);
}

export async function clearCart(db: Db, userId: string) {
  await db.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);
}

/** Re-checks the whole cart. Used by preview_order and again inside place_order. */
export async function validateCart(query: Query, user: User, restrictions: Restrictions) {
  const [cart] = await query<{ restaurant_id: string | null }>('SELECT restaurant_id FROM carts WHERE user_id = $1 FOR UPDATE', [user.id]);
  const rows = await cartRows(query, user.id);
  if (!cart?.restaurant_id || rows.length === 0) throw new AppError('EMPTY_CART', 'The cart is empty');
  const [restaurant] = await query<Restaurant>('SELECT * FROM restaurants WHERE id = $1', [cart.restaurant_id]);
  if (restaurant.city !== user.city) throw new AppError('NOT_DELIVERABLE', `${restaurant.name} does not deliver to ${user.city}`);
  if (!isOpenNow(restaurant)) throw new AppError('RESTAURANT_CLOSED', `${restaurant.name} is closed and cannot take orders`);
  for (const item of rows) {
    const why = dishViolations(item, combine(restrictions, { diet: item.guest_diet, allergens: item.guest_allergens }));
    if (why.length) throw new AppError('BLOCKED_BY_GUARDRAIL', `${item.name} cannot be ordered: ${why.join(', ')}. Remove it first.`);
  }
  return {
    restaurant,
    rows,
    total: rows.reduce((s, i) => s + i.price * i.quantity, 0),
    eta: etaMinutes(Math.max(...rows.map((i) => i.prep_minutes)), restaurant, user),
  };
}
