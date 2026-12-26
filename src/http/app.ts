import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { parseCookie, stringifySetCookie } from 'cookie';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import { resetChat, runTurn, type GenieEvent } from '../agent/genie.js';
import type { Llm } from '../agent/llm.js';
import * as auth from '../domain/auth.js';
import { addToCart, clearCart, viewCart } from '../domain/cart.js';
import { getMenu, searchRestaurants } from '../domain/catalog.js';
import { cancelOrder, listOrders, orderEvents, placeOrder, previewOrder, trackOrder, type OrderView } from '../domain/orders.js';
import { AppError, DIETS, type User } from '../domain/types.js';
import { createMcpServer } from '../mcp/server.js';
import { rateLimit } from './rate-limit.js';
import { suggestions } from './suggestions.js';

type Authed = Request & { user: User; token: string };
const COOKIE = 'twiggy_session';

const searchQuery = z.object({
  query: z.string().optional(), cuisine: z.string().optional(), veg_only: z.stringbool().optional(),
  max_price: z.coerce.number().positive().optional(), min_rating: z.coerce.number().optional(),
  max_eta_minutes: z.coerce.number().int().positive().optional(), sort_by: z.enum(['rating', 'eta', 'price']).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});
const cartBody = z.object({
  dish_id: z.string(), quantity: z.number().int().min(0).max(50).default(1), mode: z.enum(['add', 'set']).default('add'),
  replace_cart: z.boolean().optional(),
});

export function createApp(db: Db, llm: Llm | null) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  const bearer = (req: Request) => req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
  const session = (req: Request) => bearer(req) ?? parseCookie(req.headers.cookie ?? '')[COOKIE];

  const requireUser = async (req: Request, res: Response, next: NextFunction) => {
    const token = session(req);
    const user = token ? await auth.userForToken(db, token) : null;
    if (!user) return void res.status(401).json({ error: 'UNAUTHORIZED', message: 'Log in first' });
    Object.assign(req, { user, token });
    next();
  };
  /** Wraps a handler for a logged-in user. */
  const authed = (fn: (req: Authed, res: Response) => Promise<unknown>) => [
    requireUser,
    async (req: Request, res: Response) => {
      const out = await fn(req as Authed, res);
      if (!res.headersSent) res.json(out ?? { ok: true });
    },
  ];
  const setSession = (req: Request, res: Response, token: string, maxAge = 30 * 86400) =>
    res.setHeader('set-cookie', stringifySetCookie({
      name: COOKIE, value: token, httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/', maxAge,
    }));

  app.get('/healthz', (_req, res) => void res.json({ ok: true, llm: Boolean(llm) }));

  /* ---------- MCP: Streamable HTTP, stateless, one bearer token per user ---------- */
  app.post('/mcp', async (req, res) => {
    const token = bearer(req);
    const user = token ? await auth.userForToken(db, token) : null;
    if (!user) {
      res.setHeader('www-authenticate', 'Bearer realm="twiggy"');
      return void res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'Missing or invalid bearer token' }, id: null });
    }
    const server = createMcpServer(db, user);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => void server.close());
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all('/mcp', (_req, res) => void res.status(405).set('allow', 'POST').end());

  /* ---------- Auth and profile ---------- */
  const authLimit = rateLimit(20, 60_000);
  app.post('/api/eval/token', rateLimit(120, 60_000), async (req, res) => {
    res.json({ token: await auth.createEvalUser(db, req.body ?? {}) });
  });
  app.post('/api/auth/signup', authLimit, async (req, res) => {
    const { email, password, profile } = req.body ?? {};
    const token = await auth.signup(db, String(email ?? ''), String(password ?? ''), profile ?? {});
    setSession(req, res, token);
    res.json({ token });
  });
  app.post('/api/auth/login', authLimit, async (req, res) => {
    const token = await auth.login(db, String(req.body?.email ?? ''), String(req.body?.password ?? ''));
    setSession(req, res, token);
    res.json({ token });
  });
  app.post('/api/auth/logout', ...authed(async (req, res) => {
    await auth.revokeToken(db, req.token);
    setSession(req, res, '', 0);
  }));
  app.get('/api/me', ...authed(async (req) => req.user));
  app.put('/api/me', ...authed(async (req) => {
    await auth.updateProfile(db, req.user.id, req.body);
    return auth.userForToken(db, req.token);
  }));
  /** A token to paste into Claude Desktop, Cursor or MCP Inspector. */
  app.post('/api/me/mcp-token', ...authed(async (req) => ({ token: await auth.issueToken(db, req.user.id, 90) })));
  app.get('/api/meta', async (_req, res) => {
    const cities = await db.query<{ city: string }>('SELECT DISTINCT city FROM restaurants ORDER BY city');
    res.json({ cities: cities.map((c) => c.city), diets: DIETS });
  });

  /* ---------- Commerce API ---------- */
  app.get('/api/restaurants', ...authed(async (req) => searchRestaurants(db, req.user, searchQuery.parse(req.query))));
  app.get('/api/restaurants/:id/menu', ...authed(async (req) => getMenu(db, req.user, String(req.params.id), { include_blocked: true })));
  app.get('/api/cart', ...authed(async (req) => viewCart(db, req.user)));
  app.post('/api/cart/items', ...authed(async (req) => addToCart(db, req.user, cartBody.parse(req.body))));
  app.delete('/api/cart', ...authed(async (req) => {
    await clearCart(db, req.user.id);
    return viewCart(db, req.user);
  }));
  app.post('/api/orders/preview', ...authed(async (req) => previewOrder(db, req.user, z.object({ max_total: z.number().positive().optional() }).parse(req.body ?? {}))));
  app.post('/api/orders', ...authed(async (req) =>
    placeOrder(db, req.user, z.object({ confirmation_id: z.string(), acknowledge_large_order: z.boolean().optional() }).parse(req.body))));
  app.get('/api/orders', ...authed(async (req) => listOrders(db, req.user)));
  app.get('/api/orders/:id', ...authed(async (req) => trackOrder(db, req.user, String(req.params.id))));
  app.post('/api/orders/:id/cancel', ...authed(async (req) => cancelOrder(db, req.user, String(req.params.id))));

  /* ---------- Live order updates (SSE) ---------- */
  app.get('/api/events', requireUser, (req, res) => {
    const { user } = req as Authed;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
    res.write(': connected\n\n');
    const send = (e: { user_id: string; order: OrderView }) => {
      if (e.user_id === user.id) res.write(`data: ${JSON.stringify(e.order)}\n\n`);
    };
    const beat = setInterval(() => res.write(': ping\n\n'), 25_000);
    orderEvents.on('update', send);
    req.on('close', () => {
      clearInterval(beat);
      orderEvents.off('update', send);
    });
  });

  /* ---------- Genie ---------- */
  const busy = new Set<string>();
  app.post('/api/chat', rateLimit(30, 60_000), ...authed(async (req, res) => {
    const message = z.string().trim().min(1).max(1000).parse(req.body?.message);
    // One turn at a time per user, so two "yes" messages cannot race.
    if (busy.has(req.user.id)) throw new AppError('BUSY', 'Genie is still replying', 409);
    busy.add(req.user.id);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
    const send = (e: GenieEvent | { type: 'done'; usage: unknown } | { type: 'error'; message: string }) =>
      res.write(`data: ${JSON.stringify(e)}\n\n`);
    try {
      const turn = await runTurn({ db, llm }, req.user, message, send);
      send({ type: 'done', usage: turn.usage });
    } catch (e) {
      console.error('chat', e);
      send({ type: 'error', message: 'Something went wrong. Please try again.' });
    } finally {
      busy.delete(req.user.id);
      res.end();
    }
  }));
  app.delete('/api/chat', ...authed(async (req) => resetChat(db, req.user.id)));
  app.get('/api/suggestions', ...authed(async (req) => suggestions(db, req.user)));

  /* ---------- Group orders: friends add to the host's cart from a link ---------- */
  app.post('/api/share', ...authed(async (req) => {
    if ((await viewCart(db, req.user)).items.length === 0) throw new AppError('EMPTY_CART', 'Add one dish first, then share the cart');
    const token = randomBytes(16).toString('base64url');
    await db.query("INSERT INTO share_links (token, user_id, expires_at) VALUES ($1,$2, now() + interval '2 hours')", [token, req.user.id]);
    return { token, path: `/?group=${token}` };
  }));
  const host = async (token: string) => {
    const [row] = await db.query<User>(
      `SELECT u.* FROM share_links s JOIN users u ON u.id = s.user_id WHERE s.token = $1 AND s.expires_at > now()`,
      [token],
    );
    if (!row) throw new AppError('NOT_FOUND', 'This group link has expired', 404);
    return row;
  };
  const guest = z.object({
    name: z.string().trim().min(1).max(30), diet: z.enum(DIETS).default('nonveg'), allergens: z.array(z.string().max(30)).max(12).default([]),
  });
  /** A guest sees the menu and line items only: never the host's address, email or budget. */
  const groupView = async (user: User, filter: z.infer<typeof guest>) => {
    const cart = await viewCart(db, user);
    if (!cart.restaurant_id) throw new AppError('EMPTY_CART', 'The host has not picked a restaurant yet');
    const menu = await getMenu(db, user, cart.restaurant_id, { diet: filter.diet, avoid_allergens: filter.allergens });
    return {
      host: user.name,
      restaurant_name: menu.name,
      dishes: menu.dishes,
      items: cart.items.map((i) => ({ name: i.name, quantity: i.quantity, line_total: i.line_total, added_by: i.added_by })),
      total: cart.total,
    };
  };
  app.post('/api/group/:token', rateLimit(60, 60_000), async (req, res) => {
    res.json(await groupView(await host(String(req.params.token)), guest.parse(req.body)));
  });
  app.post('/api/group/:token/items', rateLimit(60, 60_000), async (req, res) => {
    const user = await host(String(req.params.token));
    const who = guest.parse(req.body?.guest);
    const { dish_id } = z.object({ dish_id: z.string() }).parse(req.body);
    const cart = await viewCart(db, user);
    const menu = await getMenu(db, user, cart.restaurant_id ?? '');
    // Guests may only add from the host's restaurant, and can never replace the cart.
    if (!menu.dishes.some((d) => d.dish_id === dish_id)) throw new AppError('BLOCKED_BY_GUARDRAIL', 'That dish cannot be added to this group order');
    await addToCart(db, user, { dish_id, guest: who });
    res.json(await groupView(user, who));
  });

  const web = fileURLToPath(new URL('../../web/dist', import.meta.url));
  if (existsSync(web)) app.use(express.static(web));

  app.use((_req, res) => void res.status(404).json({ error: 'NOT_FOUND', message: 'No such route' }));
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) return void res.status(err.status).json({ error: err.code, message: err.message });
    if (err instanceof z.ZodError) return void res.status(400).json({ error: 'INVALID_INPUT', message: z.prettifyError(err) });
    if ((err as { type?: string }).type === 'entity.parse.failed') return void res.status(400).json({ error: 'INVALID_JSON', message: 'Body is not valid JSON' });
    console.error(err);
    res.status(500).json({ error: 'INTERNAL', message: 'Something went wrong' });
  });
  return app;
}
