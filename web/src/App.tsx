import { useEffect, useState } from 'react';
import { api } from './api';
import GradientText from './reactbits/GradientText';
import { BRAND } from './Hero';
import { Auth } from './Auth';
import { Chat } from './Chat';
import { Cart, type CartData, type Order } from './Cart';
import { ProfileForm, type Profile } from './ProfileForm';

export function App() {
  const [me, setMe] = useState<Profile | null | undefined>(undefined);
  const [cart, setCart] = useState<CartData | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [updates, setUpdates] = useState<Order[]>([]);
  const [editing, setEditing] = useState(false);
  const [mcpToken, setMcpToken] = useState('');

  const refresh = () => {
    void api<CartData>('/cart').then(setCart);
    void api<Order[]>('/orders').then(setOrders);
  };
  const loadMe = () => api<Profile>('/me').then(setMe, () => setMe(null));
  useEffect(() => void loadMe(), []);

  useEffect(() => {
    if (!me) return;
    // The sign-up form is long; do not carry its scroll position into the app.
    window.scrollTo(0, 0);
    refresh();
    const events = new EventSource('/api/events');
    events.onmessage = (e) => {
      setUpdates((u) => [...u, JSON.parse(e.data)]);
      refresh();
    };
    // Friends adding to a shared cart show up here.
    const poll = setInterval(refresh, 8000);
    return () => {
      events.close();
      clearInterval(poll);
    };
  }, [me?.id]);

  if (me === undefined) return <p className="center">Loading…</p>;
  if (me === null) return <Auth onDone={loadMe} />;

  return (
    <div className="layout">
      <header>
        <b className="brand"><span aria-hidden="true">🧞 </span><GradientText colors={BRAND}>Genie</GradientText></b>
        <span className="muted">
          {me.name} · {me.diet} · {me.allergens.length ? `no ${me.allergens.join(', ')}` : 'no allergies'} · {me.city}
        </span>
        <span className="spacer" />
        <button onClick={() => setEditing((v) => !v)}>Profile</button>
        <button onClick={() => api<{ token: string }>('/me/mcp-token', 'POST').then((r) => setMcpToken(r.token))}>MCP token</button>
        <button onClick={() => api('/auth/logout', 'POST').then(() => setMe(null))}>Log out</button>
      </header>
      {mcpToken && (
        <div className="banner">
          Bearer token for <code>{location.origin}/mcp</code> (shown once): <code>{mcpToken}</code>
          <button onClick={() => setMcpToken('')}>Close</button>
        </div>
      )}
      {editing && (
        <div className="drawer">
          <ProfileForm
            initial={me}
            submit="Save profile"
            onSubmit={async (p) => {
              setMe(await api<Profile>('/me', 'PUT', p));
              setEditing(false);
            }}
          />
        </div>
      )}
      <main>
        <Chat updates={updates} onCartChange={refresh} />
        <Cart cart={cart} orders={orders} refresh={refresh} />
      </main>
    </div>
  );
}
