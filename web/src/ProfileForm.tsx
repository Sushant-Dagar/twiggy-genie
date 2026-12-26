import { useEffect, useState, type ReactNode } from 'react';
import { api } from './api';

export interface Profile {
  id?: string;
  name: string;
  diet: string;
  allergens: string[];
  city: string;
  address: string;
  lat?: number;
  lng?: number;
  budget: number;
}
export const ALLERGENS = ['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut', 'fish'];
const EMPTY: Profile = { name: '', diet: 'veg', allergens: [], city: 'Bengaluru', address: '', budget: 500 };

export function ProfileForm(props: { initial?: Profile; submit: string; before?: ReactNode; onSubmit: (p: Profile) => Promise<void> }) {
  const [p, setP] = useState<Profile>(props.initial ?? EMPTY);
  const [cities, setCities] = useState<string[]>([p.city]);
  const [error, setError] = useState('');
  useEffect(() => void api('/meta').then((m) => setCities(m.cities)), []);
  const set = (patch: Partial<Profile>) => setP((v) => ({ ...v, ...patch }));

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setError('');
        // A new city must not keep coordinates from the old one.
        const moved = props.initial && p.city !== props.initial.city;
        props.onSubmit(moved ? { ...p, lat: undefined, lng: undefined } : p).catch((x) => setError(x.message));
      }}
    >
      {props.before}
      <label>Name<input value={p.name} onChange={(e) => set({ name: e.target.value })} required /></label>
      <label>City
        <select value={p.city} onChange={(e) => set({ city: e.target.value })}>
          {cities.map((c) => <option key={c}>{c}</option>)}
        </select>
      </label>
      <label>Delivery address<input value={p.address} onChange={(e) => set({ address: e.target.value })} /></label>
      <label>Diet
        <select value={p.diet} onChange={(e) => set({ diet: e.target.value })}>
          <option value="veg">Vegetarian</option>
          <option value="jain">Jain</option>
          <option value="eggetarian">Eggetarian</option>
          <option value="nonveg">Non-vegetarian</option>
        </select>
      </label>
      <fieldset>
        <legend>Allergies</legend>
        {ALLERGENS.map((a) => (
          <label key={a} className="check">
            <input
              type="checkbox"
              checked={p.allergens.includes(a)}
              onChange={(e) => set({ allergens: e.target.checked ? [...p.allergens, a] : p.allergens.filter((x) => x !== a) })}
            />
            {a.replace('_', ' ')}
          </label>
        ))}
      </fieldset>
      <label>Default budget (₹)<input type="number" min={1} value={p.budget} onChange={(e) => set({ budget: Number(e.target.value) })} /></label>
      <button className="primary">{props.submit}</button>
      {error && <p className="error">{error}</p>}
    </form>
  );
}
