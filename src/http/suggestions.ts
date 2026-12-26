import type { Db } from '../db/index.js';
import { listOrders } from '../domain/orders.js';
import type { User } from '../domain/types.js';

export function mealFor(hourIst: number) {
  if (hourIst >= 5 && hourIst < 11) return { meal: 'breakfast', ideas: ['Masala dosa under ₹250', 'Idli sambar that arrives fast'] };
  if (hourIst >= 11 && hourIst < 16) return { meal: 'lunch', ideas: ['A veg thali under ₹350', 'Biryani that arrives in 40 minutes'] };
  if (hourIst >= 16 && hourIst < 19) return { meal: 'snack', ideas: ['Something spicy under ₹200', 'Vada pav or pani puri'] };
  return { meal: 'dinner', ideas: ['A filling dinner under ₹400', 'Something from a top rated place'] };
}

async function weather(user: User): Promise<string | null> {
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${user.lat}&longitude=${user.lng}&current=temperature_2m,precipitation`;
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    const { current } = (await res.json()) as { current: { temperature_2m: number; precipitation: number } };
    if (current.precipitation > 0) return 'It is raining: something hot would be nice';
    if (current.temperature_2m >= 32) return 'Hot outside: a light meal or a cold dessert';
    if (current.temperature_2m <= 18) return 'Cool outside: something warm and spicy';
    return null;
  } catch {
    return null;
  }
}

/** Chips for the chat: time of day, weather, and "your usual" from past orders. */
export async function suggestions(db: Db, user: User) {
  const hour = Math.floor((((new Date().getUTCHours() * 60 + new Date().getUTCMinutes() + 330) % 1440) / 60));
  const { meal, ideas } = mealFor(hour);
  const [last] = await listOrders(db, user, 1);
  return {
    meal,
    weather: await weather(user),
    ideas: [...(last ? [`My usual from ${last.restaurant_name}`] : []), ...ideas],
  };
}
