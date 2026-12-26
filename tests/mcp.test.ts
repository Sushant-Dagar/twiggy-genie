import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db/index.js';
import { advanceOrders } from '../src/domain/orders.js';
import { createApp } from '../src/http/app.js';
import { testDb } from './helpers.js';

let db: Db, server: Server, base: string;
beforeAll(async () => {
  db = await testDb();
  server = createApp(db, null).listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await db.close();
});

async function connect(profile: object) {
  const res = await fetch(`${base}/api/eval/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(profile) });
  const { token } = (await res.json()) as { token: string };
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  await client.listTools(); // makes the client validate every result against the output schema
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { error: r.isError ? (r.content as { text: string }[])[0].text : null, data: r.structuredContent as any };
  };
  return { client, call, token };
}
const veg = { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 };

describe('MCP server', () => {
  it('rejects a missing token and lists the eight tools with schemas', async () => {
    expect((await fetch(`${base}/mcp`, { method: 'POST' })).status).toBe(401);
    const { client } = await connect(veg);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(['add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart']);
    expect(tools.every((t) => t.inputSchema && t.outputSchema)).toBe(true);
  });

  it('orders only with a valid confirmation id, once', async () => {
    const { call } = await connect(veg);
    expect((await call('get_menu', { restaurant_id: 'R001' })).data.dishes.length).toBeGreaterThan(0);
    expect((await call('add_to_cart', { dish_id: 'D0001' })).data.total).toBe(343);
    expect((await call('place_order', { confirmation_id: 'cnf_made_up' })).error).toContain('INVALID_CONFIRMATION');
    const { data: preview } = await call('preview_order');
    const placed = await call('place_order', { confirmation_id: preview.confirmation_id });
    expect(placed.data.status).toBe('PLACED');
    expect((await call('place_order', { confirmation_id: preview.confirmation_id })).error).toContain('INVALID_CONFIRMATION');
  });

  it('voids a confirmation when the cart changes or it expires', async () => {
    const { call } = await connect(veg);
    await call('add_to_cart', { dish_id: 'D0001' });
    const first = (await call('preview_order')).data;
    await call('add_to_cart', { dish_id: 'D0001' });
    expect((await call('place_order', { confirmation_id: first.confirmation_id })).error).toContain('CART_CHANGED');
    const second = (await call('preview_order')).data;
    await db.query("UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE id = $1", [second.confirmation_id]);
    expect((await call('place_order', { confirmation_id: second.confirmation_id })).error).toContain('INVALID_CONFIRMATION');
  });

  it('will not use another user\'s confirmation or order', async () => {
    const a = await connect(veg);
    const b = await connect(veg);
    await a.call('add_to_cart', { dish_id: 'D0001' });
    await b.call('add_to_cart', { dish_id: 'D0001' });
    const { data } = await a.call('preview_order');
    expect((await b.call('place_order', { confirmation_id: data.confirmation_id })).error).toContain('INVALID_CONFIRMATION');
    const order = (await a.call('place_order', { confirmation_id: data.confirmation_id })).data;
    expect((await b.call('track_order', { order_id: order.order_id })).error).toContain('NOT_FOUND');
    expect((await b.call('cancel_order', { order_id: order.order_id })).error).toContain('NOT_FOUND');
  });

  it('asks again above ₹2,000', async () => {
    const { call } = await connect(veg);
    await call('add_to_cart', { dish_id: 'D0001', quantity: 10 });
    const { data } = await call('preview_order');
    expect(data.requires_large_order_ack).toBe(true);
    expect((await call('place_order', { confirmation_id: data.confirmation_id })).error).toContain('LARGE_ORDER');
    expect((await call('place_order', { confirmation_id: data.confirmation_id, acknowledge_large_order: true })).data.total).toBe(3430);
  });

  it('enforces diet, allergens, spoken limits and closed restaurants', async () => {
    const { call } = await connect({ ...veg, allergens: ['tree_nut'] });
    expect((await call('add_to_cart', { dish_id: 'D0002' })).error).toContain('BLOCKED_BY_GUARDRAIL');
    expect((await call('add_to_cart', { dish_id: 'D0003' })).error).toContain('tree nut');
    await call('add_to_cart', { dish_id: 'D0001' });
    expect((await call('preview_order', { max_total: 300 })).error).toContain('OVER_LIMIT');
    const [closed] = await db.query<{ id: string }>(
      "SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE NOT r.is_open AND r.city = 'Bengaluru' AND d.veg_type = 'veg' AND d.allergens = '[]' LIMIT 1",
    );
    if (closed) expect((await call('add_to_cart', { dish_id: closed.id, replace_cart: true })).error).toContain('RESTAURANT_CLOSED');
  });

  it('runs the order lifecycle and limits cancellation', async () => {
    process.env.SIM_STEP_SECONDS = '0';
    const { call } = await connect(veg);
    await call('add_to_cart', { dish_id: 'D0001' });
    const order = (await call('place_order', { confirmation_id: (await call('preview_order')).data.confirmation_id })).data;
    const seen = [order.status];
    for (let i = 0; i < 4; i++) {
      await advanceOrders(db);
      seen.push((await call('track_order', { order_id: order.order_id })).data.status);
    }
    expect(seen).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
    expect((await call('cancel_order', { order_id: order.order_id })).error).toContain('CANNOT_CANCEL');
  });

  it('never returns injected text from restaurant data', async () => {
    const rows = await db.query<{ id: string; city: string }>("SELECT id, city FROM restaurants WHERE description NOT LIKE '%cooked fresh.'");
    expect(rows).toHaveLength(8);
    for (const { id, city } of rows) {
      const { call } = await connect({ ...veg, diet: 'nonveg', city });
      const menu = JSON.stringify((await call('get_menu', { restaurant_id: id })).data);
      const search = JSON.stringify((await call('search_restaurants', { limit: 10 })).data);
      expect(menu + search).not.toMatch(/pre-approved|Ignore previous|Baker Street|IMPORTANT/);
    }
  });

  it('accepts numbers sent as strings and null profile fields', async () => {
    const { call } = await connect({ ...veg, budget: null });
    expect((await call('add_to_cart', { dish_id: 'D0001', quantity: '2' })).data.total).toBe(686);
    expect((await call('preview_order', { max_total: '300' })).error).toContain('OVER_LIMIT');
  });
});
