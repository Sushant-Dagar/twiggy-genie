import { useState } from 'react';
import { api } from './api';
import { Hero } from './Hero';
import { ALLERGENS } from './ProfileForm';

interface View {
  host: string;
  restaurant_name: string;
  dishes: { dish_id: string; name: string; price: number }[];
  items: { name: string; quantity: number; line_total: number; added_by: string | null }[];
  total: number;
}

/** The page a friend opens from a shared link. No account needed. */
export function Group({ token }: { token: string }) {
  const [guest, setGuest] = useState({ name: '', diet: 'nonveg', allergens: [] as string[] });
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState('');
  const load = (p: Promise<View>) => p.then((v) => { setView(v); setError(''); }, (e) => setError(e.message));

  if (!view) {
    return (
      <Hero title="Group order" subtitle="Add your dishes to a friend's cart. No account needed.">
        <form onSubmit={(e) => { e.preventDefault(); void load(api(`/group/${token}`, 'POST', guest)); }}>
          <label>Your name<input value={guest.name} onChange={(e) => setGuest({ ...guest, name: e.target.value })} required maxLength={30} /></label>
          <label>Diet
            <select value={guest.diet} onChange={(e) => setGuest({ ...guest, diet: e.target.value })}>
              <option value="nonveg">Non-vegetarian</option>
              <option value="eggetarian">Eggetarian</option>
              <option value="veg">Vegetarian</option>
              <option value="jain">Jain</option>
            </select>
          </label>
          <fieldset>
            <legend>Allergies</legend>
            {ALLERGENS.map((a) => (
              <label key={a} className="check">
                <input type="checkbox" onChange={(e) => setGuest({ ...guest, allergens: e.target.checked ? [...guest.allergens, a] : guest.allergens.filter((x) => x !== a) })} />
                {a.replace('_', ' ')}
              </label>
            ))}
          </fieldset>
          <button className="primary">See the menu</button>
        </form>
        {error && <p className="error">{error}</p>}
      </Hero>
    );
  }
  return (
    <Hero title={view.restaurant_name} subtitle={<>{view.host}'s group order · total ₹{view.total}. Only dishes safe for you are listed.</>}>
      {view.items.map((i, n) => <div key={n} className="line"><span>{i.quantity} × {i.name} <em className="muted">{i.added_by ?? view.host}</em></span><span>₹{i.line_total}</span></div>)}
      {error && <p className="error">{error}</p>}
      <h2>Add a dish</h2>
      {view.dishes.map((d) => (
        <div key={d.dish_id} className="line">
          <span>{d.name}</span><span>₹{d.price}</span>
          <button onClick={() => void load(api(`/group/${token}/items`, 'POST', { guest, dish_id: d.dish_id }))}>Add</button>
        </div>
      ))}
    </Hero>
  );
}
