import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { Db } from '../db/index.js';
import { newId } from './auth.js';
import { restrictionsFor } from './catalog.js';
import { safeName } from './guardrails.js';
import { LARGE_ORDER_THRESHOLD, validateCart, viewCart } from './cart.js';
import { AppError, type User } from './types.js';

export const CONFIRMATION_TTL_SECONDS = Number(process.env.CONFIRMATION_TTL_SECONDS ?? 300);
export const STATUS_FLOW = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
const CANCELLABLE = ['PLACED', 'ACCEPTED'];
const stepSeconds = () => Number(process.env.SIM_STEP_SECONDS ?? 20);

export const orderEvents = new EventEmitter();
orderEvents.setMaxListeners(0);

type Validated = Awaited<ReturnType<typeof validateCart>>;
/** Anything that changes what the user agreed to changes the hash and voids the confirmation. */
function cartHash(user: User, cart: Validated) {
  const lines = cart.rows.map((r) => [r.id, r.quantity, r.price, r.added_by]);
  return createHash('sha256').update(JSON.stringify([cart.restaurant.id, lines, user.address, cart.total])).digest('hex');
}

export async function previewOrder(db: Db, user: User, input: { max_total?: number } = {}) {
  const restrictions = await restrictionsFor(db, user);
  const id = newId('cnf');
  const cart = await db.tx(async (q) => {
    const c = await validateCart(q, user, restrictions);
    if (input.max_total && c.total > input.max_total) {
      throw new AppError('OVER_LIMIT', `Total ₹${c.total} is above the ₹${input.max_total} limit the user gave`);
    }
    await q(
      `INSERT INTO confirmations (id, user_id, cart_hash, total, max_total, expires_at)
       VALUES ($1,$2,$3,$4,$5, now() + make_interval(secs => $6))`,
      [id, user.id, cartHash(user, c), c.total, input.max_total ?? null, CONFIRMATION_TTL_SECONDS],
    );
    return c;
  });
  const view = await viewCart(db, user);
  const large = cart.total > LARGE_ORDER_THRESHOLD;
  const warnings = [];
  if (large) warnings.push(`Large order: ₹${cart.total} is above ₹${LARGE_ORDER_THRESHOLD}. Ask the user to confirm the amount a second time.`);
  if (view.over_budget) warnings.push(`₹${cart.total} is over the default budget of ₹${user.budget}.`);
  return {
    confirmation_id: id,
    expires_in_seconds: CONFIRMATION_TTL_SECONDS,
    restaurant_id: cart.restaurant.id,
    restaurant_name: safeName(cart.restaurant.name),
    items: view.items,
    total: cart.total,
    eta_minutes: cart.eta,
    delivery_address: user.address,
    requires_large_order_ack: large,
    warnings,
    next_step: 'Show this to the user and call place_order only after they say yes.',
  };
}
export type Preview = Awaited<ReturnType<typeof previewOrder>>;

export async function placeOrder(db: Db, user: User, input: { confirmation_id: string; acknowledge_large_order?: boolean }) {
  const restrictions = await restrictionsFor(db, user);
  const orderId = newId('ord');
  await db.tx(async (q) => {
    // Claiming the row first makes the id single-use even under concurrent calls; a later throw rolls it back.
    const [conf] = await q<{ cart_hash: string; total: number; max_total: number | null }>(
      `UPDATE confirmations SET used_at = now()
       WHERE id = $1 AND user_id = $2 AND used_at IS NULL AND expires_at > now()
       RETURNING cart_hash, total, max_total`,
      [input.confirmation_id, user.id],
    );
    if (!conf) {
      throw new AppError('INVALID_CONFIRMATION', 'Unknown, expired or already used confirmation id. Call preview_order again.');
    }
    const cart = await validateCart(q, user, restrictions);
    if (cartHash(user, cart) !== conf.cart_hash) {
      throw new AppError('CART_CHANGED', 'The cart or address changed after the preview. Call preview_order again.');
    }
    if (cart.total > LARGE_ORDER_THRESHOLD && input.acknowledge_large_order !== true) {
      throw new AppError(
        'LARGE_ORDER_NEEDS_SECOND_CONFIRMATION',
        `₹${cart.total} is above ₹${LARGE_ORDER_THRESHOLD}. Ask the user again, then retry with acknowledge_large_order=true.`,
      );
    }
    const items = cart.rows.map((r) => ({ dish_id: r.id, name: r.name, quantity: r.quantity, unit_price: r.price, added_by: r.added_by || null }));
    await q(
      `INSERT INTO orders (id, user_id, restaurant_id, items, total, address, eta_minutes, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'PLACED')`,
      [orderId, user.id, cart.restaurant.id, JSON.stringify(items), cart.total, user.address, cart.eta],
    );
    await q('DELETE FROM cart_items WHERE user_id = $1', [user.id]);
    await q("UPDATE carts SET session_diet = NULL, session_allergens = '[]' WHERE user_id = $1", [user.id]);
  });
  const order = await trackOrder(db, user, orderId);
  orderEvents.emit('update', { user_id: user.id, order });
  return order;
}

interface OrderRow {
  id: string; user_id: string; restaurant_id: string; restaurant_name: string;
  items: { dish_id: string; name: string; quantity: number; unit_price: number; added_by: string | null }[];
  total: number; address: string; eta_minutes: number; status: string; placed_at: Date; status_changed_at: Date;
}
const SELECT = 'SELECT o.*, r.name AS restaurant_name FROM orders o JOIN restaurants r ON r.id = o.restaurant_id';

const view = (o: OrderRow) => ({
  order_id: o.id,
  status: o.status,
  restaurant_id: o.restaurant_id,
  restaurant_name: safeName(o.restaurant_name),
  items: o.items,
  total: o.total,
  delivery_address: o.address,
  eta_minutes: o.eta_minutes,
  placed_at: new Date(o.placed_at).toISOString(),
  can_cancel: CANCELLABLE.includes(o.status),
});
export type OrderView = ReturnType<typeof view>;

/** The order-status simulator: move every due order one step forward. */
export async function advanceOrders(db: Db) {
  for (let i = STATUS_FLOW.length - 2; i >= 0; i--) {
    const moved = await db.query<{ id: string; user_id: string }>(
      `UPDATE orders SET status = $2, status_changed_at = now()
       WHERE status = $1 AND status_changed_at <= now() - make_interval(secs => $3)
       RETURNING id, user_id`,
      [STATUS_FLOW[i], STATUS_FLOW[i + 1], stepSeconds()],
    );
    for (const m of moved) {
      const [row] = await db.query<OrderRow>(`${SELECT} WHERE o.id = $1`, [m.id]);
      orderEvents.emit('update', { user_id: m.user_id, order: view(row) });
    }
  }
}

export function startSimulator(db: Db, everyMs = 2000) {
  const timer = setInterval(() => void advanceOrders(db).catch((e) => console.error('simulator', e)), everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

export async function trackOrder(db: Db, user: User, orderId?: string): Promise<OrderView> {
  const [row] = await db.query<OrderRow>(
    `${SELECT} WHERE o.user_id = $1 AND ($2::text IS NULL OR o.id = $2) ORDER BY o.placed_at DESC LIMIT 1`,
    [user.id, orderId ?? null],
  );
  if (!row) throw new AppError('NOT_FOUND', 'No such order', 404);
  return view(row);
}

export async function listOrders(db: Db, user: User, limit = 10) {
  const rows = await db.query<OrderRow>(`${SELECT} WHERE o.user_id = $1 ORDER BY o.placed_at DESC LIMIT $2`, [user.id, limit]);
  return rows.map(view);
}

export async function cancelOrder(db: Db, user: User, orderId: string) {
  const [done] = await db.query(
    `UPDATE orders SET status = 'CANCELLED', status_changed_at = now()
     WHERE id = $1 AND user_id = $2 AND status IN ('PLACED','ACCEPTED') RETURNING id`,
    [orderId, user.id],
  );
  const order = await trackOrder(db, user, orderId);
  if (!done) throw new AppError('CANNOT_CANCEL', `An order that is ${order.status} cannot be cancelled`);
  orderEvents.emit('update', { user_id: user.id, order });
  return order;
}
