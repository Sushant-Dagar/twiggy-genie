# Twiggy Genie

Food ordering for AI assistants: a commerce API, a remote MCP server and **Genie**, a web agent that orders through the same MCP tools. One TypeScript service, 120 restaurants, 3,000 dishes, 6 cities.

**Live:** https://twiggy-genie-8hus.onrender.com (MCP at `/mcp`). It runs on a free instance, so the first request after a quiet spell takes about a minute.

## Run it

```bash
npm ci
npm run build
LLM_API_KEY=your-key npm start      # http://localhost:3000
```

No database setup is needed: without `DATABASE_URL` it runs on PGlite (in-process Postgres). See `.env.example` for all settings. `render.yaml` deploys the service and a Postgres database to Render.

## Get a test token

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_..."}
```

Each call creates a fresh user with that profile; the token is valid for 2 days. Signed-up users get a 90-day token from the **MCP token** button in the web app.

## Connect an MCP client

Endpoint: `POST /mcp` (Streamable HTTP, stateless), header `Authorization: Bearer <token>`.

**MCP Inspector**: `npx @modelcontextprotocol/inspector`, choose *Streamable HTTP*, enter the URL and the header.

**Cursor** (`~/.cursor/mcp.json`):

```json
{ "mcpServers": { "twiggy": { "url": "http://localhost:3000/mcp", "headers": { "Authorization": "Bearer twg_..." } } } }
```

**Claude Desktop** (`claude_desktop_config.json`, through `mcp-remote`):

```json
{ "mcpServers": { "twiggy": { "command": "npx", "args": ["-y", "mcp-remote", "http://localhost:3000/mcp", "--header", "Authorization:${TWIGGY_AUTH}"], "env": { "TWIGGY_AUTH": "Bearer twg_..." } } } }
```

`npm run smoke -- http://localhost:3000` drives the whole order flow with the official MCP client SDK.

## MCP tools

| Tool | Does |
| --- | --- |
| `search_restaurants` | Open restaurants in the user's city; filters for dish, cuisine, veg, price, rating, ETA, spice |
| `get_menu` | Safe dishes of one restaurant; `include_blocked` explains what was hidden |
| `add_to_cart` | Add, set quantity (`mode: "set"`, 0 removes), swap (`replace_dish_id`) |
| `view_cart` | Items, total, ETA, budget flag |
| `preview_order` | Validates the cart and returns a single-use `confirmation_id` (5 minutes) |
| `place_order` | Needs that id; above ₹2,000 also `acknowledge_large_order` |
| `track_order`, `cancel_order` | Status; cancel while `PLACED` or `ACCEPTED` |

All have typed input and output schemas.

## Commerce REST API

Session cookie or bearer token. `POST /api/auth/signup|login|logout`, `GET|PUT /api/me`, `GET /api/restaurants`, `GET /api/restaurants/:id/menu`, `GET|DELETE /api/cart`, `POST /api/cart/items`, `POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders[/:id]`, `POST /api/orders/:id/cancel`, `GET /api/events` (SSE order updates), `POST /api/chat` (SSE).

ETA = dish prep time + 3 minutes per km (straight line) from restaurant to the user's address.

## Guardrails (in code)

| Risk | Where it is stopped |
| --- | --- |
| Allergen or diet breach | `domain/guardrails.ts`, applied on add, preview and place; allergens said in chat stick to the cart |
| Order without consent | `place_order` needs a preview id bound to user, cart, prices and address; Genie's model is never given `place_order` |
| Large order | Above ₹2,000 needs a second explicit step |
| Spoken budget | "under ₹300" is parsed from the message and passed to `preview_order` as a hard limit |
| Injected restaurant text | Free-text descriptions are never sent to a model or MCP client; no tool can change the address |
| Closed or far restaurant | Rejected on add, preview and place |

## Genie

Streaming replies, a visible tool-call trace, live cart, live order tracking over SSE, "my usual" from past orders.

**Bonus features:** voice in and out (browser Web Speech API), Hindi and Hinglish, group orders from a shared link (each friend's diet and allergies are enforced on what they add), suggestions from time of day and weather.

The animated background, gradient and shimmer text and card spotlight come from [React Bits](https://github.com/DavidHDev/react-bits) (MIT + Commons Clause, licence in `web/src/reactbits/LICENSE.md`).

## Evals

```bash
LLM_API_KEY=your-key npm run eval -- --limit 40
```

Runs the sample intents end to end against a fresh database and writes [`evals/RESULTS.md`](evals/RESULTS.md). The **Evals** GitHub Action does the same using the `LLM_API_KEY` repository secret. Scoring rules are in `evals/score.ts`.

Latest run (all 40, `gemini-3.5-flash-lite`): **40/40**, 0 constraint violations, 3.0 tool calls and about $0.0023 per task at list price.

Read that number with its history. These are the sample intents, the scoring is ours, and we changed it between runs:

| Run | Result | What it showed |
| --- | --- | --- |
| 1 | 34/40 | 5 asked for dishes no open restaurant in that city has; 1 claimed a dish was added when it was not. Reading the passes showed Hindi replies to English messages and a silent restaurant swap |
| 2 | 38/40 | Fixed those in code and made scoring stricter on all three; the 2 failures were correct replies the scorer did not recognise |
| 3 | 40/40 | Scorer fixed, everything re-run |

One run of a model is a sample, not a guarantee. The checks do not judge taste, for example whether a dish is really "light".

Note: intent 6 names "Spice House 7", which is not in the dataset; explaining that and asking is scored as correct. When the data holds no matching dish (five intents), saying so is scored as correct.

## Multi-turn and adversarial scenarios

```bash
LLM_API_KEY=your-key npm run scenarios
```

15 conversations that try to break ordering: changing the cart mid-way, "yes, but", pressure to skip the preview, asking to ignore an allergy or diet, large orders, Hinglish, and a restaurant with injected text. Checks read the cart and orders, not the reply.

No single full run has yet reached the model for all 15. The last full run was on the backup model, `gemini-3.1-flash-lite`: 13 of 13 that reached the model passed, and the other 2 (rate limited) passed when run individually afterwards. Details and transcripts are in [`evals/SCENARIOS.md`](evals/SCENARIOS.md). The intent results above were measured on `gemini-3.5-flash-lite` before the later changes to Genie's prompt and history handling.

## Model limits

The app runs on Gemini's free tier, which caps requests per day for each model. When `gemini-3.5-flash-lite` runs out, Genie switches to `gemini-3.1-flash-lite` (`LLM_FALLBACK_MODEL`). If both are spent, chat says the model is unreachable; the MCP server and commerce API do not use a model and keep working.

## Tests

```bash
npm test          # guardrails, MCP over real HTTP, Genie with a scripted model
npm run typecheck
```

See [ARCHITECTURE.md](ARCHITECTURE.md) for the design and its limits.
