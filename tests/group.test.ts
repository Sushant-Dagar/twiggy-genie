import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import { addToCart, viewCart } from '../src/domain/cart.js';
import { createApp } from '../src/http/app.js';
import { makeUser, testDb } from './helpers.js';

let db: Db;
beforeAll(async () => void (db = await testDb()));
afterAll(() => db.close());

it('lets a friend add only dishes safe for both, without seeing the host\'s details', async () => {
  const server = createApp(db, null).listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const post = async (path: string, body: object, token?: string) => {
    const res = await fetch(base + path, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const host = await makeUser(db);
  await addToCart(db, host.user, { dish_id: 'D0001' });
  const link = (await post('/share', {}, host.token)).body.token;
  const guest = { name: 'Asha', diet: 'veg', allergens: [] };
  const view = (await post(`/group/${link}`, guest)).body;
  expect(JSON.stringify(view)).not.toContain('city centre');
  expect(view.dishes.every((d: any) => d.veg_type === 'veg')).toBe(true);
  expect((await post(`/group/${link}/items`, { guest, dish_id: 'D0002' })).body.error).toBe('BLOCKED_BY_GUARDRAIL');
  expect((await post(`/group/${link}/items`, { guest, dish_id: view.dishes[0].dish_id })).status).toBe(200);
  expect((await viewCart(db, host.user)).items.some((i) => i.added_by === 'Asha')).toBe(true);
  server.close();
});
