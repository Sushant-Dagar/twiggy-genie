/** Drive a running server the way an MCP client does. Usage: npm run smoke -- https://host */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '');
const res = await fetch(`${base}/api/eval/token`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }),
});
const { token } = (await res.json()) as { token: string };
const client = new Client({ name: 'smoke', version: '1' });
await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
console.log('tools:', (await client.listTools()).tools.map((t) => t.name).join(', '));
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args });
  console.log(`${name} -> ${(r.content as { text: string }[])[0].text.slice(0, 160)}`);
  return r.structuredContent as any;
};
await call('search_restaurants', { min_spice: 4, max_price: 300, max_eta_minutes: 45, limit: 1 });
await call('add_to_cart', { dish_id: 'D0001' });
await call('place_order', { confirmation_id: 'made-up' });
const preview = await call('preview_order');
const order = await call('place_order', { confirmation_id: preview.confirmation_id });
await call('track_order', { order_id: order.order_id });
await call('cancel_order', { order_id: order.order_id });
await client.close();
