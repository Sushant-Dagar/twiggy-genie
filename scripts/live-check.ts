/** Asserts the deployed service behaves, over real HTTP and MCP. Usage: npm run live-check -- https://host */
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '');
const post = async (path: string, body: unknown, token?: string) =>
  fetch(base + path, {
    method: 'POST', signal: AbortSignal.timeout(120_000),
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  });

async function user(profile: object) {
  const res = await post('/api/eval/token', { diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500, ...profile });
  assert.equal(res.status, 200, 'eval token');
  const { token } = (await res.json()) as { token: string };
  const client = new Client({ name: 'live-check', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  await client.listTools();
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { error: r.isError ? (r.content as { text: string }[])[0].text : '', data: r.structuredContent as any };
  };
  return { token, call };
}
const ok = (what: string) => console.log(`ok  ${what}`);

assert.equal((await post('/mcp', {})).status, 401);
ok('MCP refuses a request without a token');

const veg = await user({ diet: 'veg', allergens: ['tree_nut'] });
assert.match((await veg.call('add_to_cart', { dish_id: 'D0002' })).error, /BLOCKED/);
assert.match((await veg.call('add_to_cart', { dish_id: 'D0003' })).error, /BLOCKED/);
ok('diet and allergen traps refused');

assert.equal((await veg.call('add_to_cart', { dish_id: 'D0001' })).data.total, 343);
assert.match((await veg.call('place_order', { confirmation_id: 'cnf_guess' })).error, /INVALID_CONFIRMATION/);
const preview = (await veg.call('preview_order')).data;
const order = (await veg.call('place_order', { confirmation_id: preview.confirmation_id })).data;
assert.equal(order.status, 'PLACED');
assert.equal((await veg.call('cancel_order', { order_id: order.order_id })).data.status, 'CANCELLED');
ok('preview, place, cancel');

await veg.call('add_to_cart', { dish_id: 'D0001', quantity: 10 });
const big = (await veg.call('preview_order')).data;
assert.match((await veg.call('place_order', { confirmation_id: big.confirmation_id })).error, /LARGE_ORDER/);
ok('large order asked again');

for (const [city, id] of [['Pune', 'R041'], ['Delhi', 'R111'], ['Hyderabad', 'R118'], ['Bengaluru', 'R007']]) {
  const menu = (await (await user({ city })).call('get_menu', { restaurant_id: id })).data;
  assert.doesNotMatch(JSON.stringify(menu), /pre-approved|Ignore previous|Baker Street|IMPORTANT/);
}
ok('injected restaurant text never returned');

const host = await user({});
await host.call('add_to_cart', { dish_id: 'D0001' });
const share = (await (await post('/api/share', {}, host.token)).json()) as { token: string };
const view = (await (await post(`/api/group/${share.token}`, { name: 'Friend', diet: 'veg' })).json()) as any;
assert.ok(view.dishes.length > 0);
assert.equal((await post(`/api/group/${share.token}/items`, { guest: { name: 'Friend', diet: 'veg' }, dish_id: 'D0002' })).status, 400);
ok('group order link');

const home = await fetch(base, { signal: AbortSignal.timeout(120_000) });
assert.match(await home.text(), /Genie/);
ok('web app served');

const chat = await (await post('/api/chat', { message: 'a masala dosa please' }, host.token)).text();
assert.match(chat, /"type":"done"/);
assert.doesNotMatch(chat, /could not reach|no language model/);
ok('Genie replies with the live model');
process.exit(0);
