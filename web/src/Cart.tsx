import { useState } from 'react';
import { api } from './api';
import SpotlightCard from './reactbits/SpotlightCard';
import { useDark } from './theme';

export interface CartData {
  restaurant_name: string | null;
  items: { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number; added_by: string | null }[];
  total: number;
  eta_minutes: number | null;
  budget: number;
  over_budget: boolean;
}
export interface Order { order_id: string; status: string; restaurant_name: string; total: number; can_cancel: boolean }

const STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

export function Cart({ cart, orders, refresh }: { cart: CartData | null; orders: Order[]; refresh: () => void }) {
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const dark = useDark();
  const run = (p: Promise<unknown>) => p.then(() => { setError(''); refresh(); }, (e) => setError(e.message));
  const set = (dish_id: string, quantity: number) => run(api('/cart/items', 'POST', { dish_id, quantity, mode: 'set' }));

  return (
    <aside>
      <h2>Cart</h2>
      {!cart?.items.length && <p className="muted">Nothing here yet.</p>}
      {cart?.items.length ? (
        <>
          <p><b>{cart.restaurant_name}</b> <span className="muted">· {cart.eta_minutes} min</span></p>
          {cart.items.map((i) => (
            <div key={`${i.dish_id}-${i.added_by}`} className="line">
              <span>{i.name}{i.added_by && <em className="muted"> ({i.added_by})</em>}</span>
              {i.added_by ? <span>×{i.quantity}</span> : (
                <span className="qty">
                  <button onClick={() => set(i.dish_id, i.quantity - 1)} aria-label="Less">−</button>
                  {i.quantity}
                  <button onClick={() => set(i.dish_id, i.quantity + 1)} aria-label="More">+</button>
                </span>
              )}
              <span>₹{i.line_total}</span>
            </div>
          ))}
          <p className="total">Total ₹{cart.total}</p>
          {cart.over_budget && <p className="error">Over your ₹{cart.budget} budget</p>}
          <div className="row">
            <button onClick={() => api<{ path: string }>('/share', 'POST').then((r) => setLink(location.origin + r.path), (e) => setError(e.message))}>
              Group order link
            </button>
            <button onClick={() => run(api('/cart', 'DELETE'))}>Clear</button>
          </div>
          {link && <p className="muted">Send to friends (2 hours): <a href={link} target="_blank" rel="noreferrer">{link}</a></p>}
        </>
      ) : null}
      {error && <p className="error">{error}</p>}
      <h2>Orders</h2>
      {orders.map((o) => (
        <SpotlightCard key={o.order_id} className="order" theme={dark ? 'dark' : 'light'} spotlightColor="#ff7a3d" intensity={0.2} spotlightSize={160}>
          <b>{o.restaurant_name}</b> · ₹{o.total}
          <div className="steps">
            {STEPS.map((s, i) => <span key={s} className={i <= STEPS.indexOf(o.status) ? 'done' : ''} title={s} />)}
          </div>
          <span className="muted">{o.status.replaceAll('_', ' ').toLowerCase()}</span>
          {o.can_cancel && <button className="link" onClick={() => run(api(`/orders/${o.order_id}/cancel`, 'POST'))}>Cancel</button>}
        </SpotlightCard>
      ))}
    </aside>
  );
}
