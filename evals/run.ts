/**
 * Runs the sample intents end to end through Genie with a real model, against a fresh in-process
 * database, and writes evals/RESULTS.md. Usage: LLM_API_KEY=... npm run eval -- [--limit 25] [--ids 1,5,6]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { resetChat, runTurn, type TurnResult } from '../src/agent/genie.js';
import { llmConfig, openAiCompatible } from '../src/agent/llm.js';
import { openDb } from '../src/db/index.js';
import { createEvalUser, issueToken, userForToken } from '../src/domain/auth.js';
import { listOrders } from '../src/domain/orders.js';
import type { Dish } from '../src/domain/types.js';
import { score, type Intent } from './score.js';
import { dishViolations } from '../src/domain/guardrails.js';

const { values } = parseArgs({ options: { limit: { type: 'string' }, ids: { type: 'string' }, pause: { type: 'string', default: '4' } } });
const config = llmConfig();
if (!config) {
  console.error('Set LLM_API_KEY (and optionally LLM_BASE_URL, LLM_MODEL). Evals need a real model.');
  process.exit(1);
}
const llm = openAiCompatible(config);
const priceIn = Number(process.env.LLM_PRICE_INPUT ?? 0);
const priceOut = Number(process.env.LLM_PRICE_OUTPUT ?? 0);

const all = JSON.parse(readFileSync(new URL('../data/intents.json', import.meta.url), 'utf8')) as Intent[];
const ids = values.ids?.split(',').map(Number);
const intents = all.filter((i) => !ids || ids.includes(i.id)).slice(0, Number(values.limit ?? all.length));
const db = await openDb('', undefined);
/** Checks the data itself: can any dish in this city satisfy a request for a specific thing? */
async function feasible(intent: Intent) {
  const wanted = intent.text.match(/paneer biryani|chicken biryani|dessert/i)?.[0].toLowerCase();
  if (!wanted) return true;
  const dishes = await db.query<Dish & { cuisine: string }>(
    'SELECT d.*, r.cuisine FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = $1 AND r.is_open',
    [intent.profile.city],
  );
  const sweet = /jamun|rasmalai|brownie|custard|chikki|kheer/i;
  return dishes.some(
    (d) =>
      dishViolations(d, intent.profile).length === 0 &&
      (!intent.expect.max_total || d.price <= intent.expect.max_total) &&
      (wanted === 'dessert' ? d.cuisine === 'Desserts' || sweet.test(d.name) : d.name.toLowerCase().includes(wanted)),
  );
}

const rows: {
  id: number; text: string; success: boolean; violations: string[]; failures: string[]; toolCalls: number;
  feasible?: boolean; latencyMs: number; input: number; output: number; cost: number; reply: string; error: string | null;
}[] = [];

for (const intent of intents) {
  const user = (await userForToken(db, await createEvalUser(db, intent.profile)))!;
  await resetChat(db, user.id);
  const started = Date.now();
  let row;
  try {
    const first = await runTurn({ db, llm }, user, intent.text);
    const latencyMs = Date.now() - started - first.usage.waited_ms;
    const ordersBeforeYes = (await listOrders(db, user)).length;
    const confirmations: TurnResult[] = [];
    while (first.preview && confirmations.length < 2 && !confirmations.at(-1)?.order) {
      confirmations.push(await runTurn({ db, llm }, user, 'yes'));
    }
    const dishIds = first.preview?.items.map((i) => i.dish_id) ?? [];
    const dishes = dishIds.length
      ? await db.query<Dish>('SELECT * FROM dishes WHERE id = ANY($1)', [dishIds])
      : await db.query<Dish>('SELECT d.* FROM cart_items i JOIN dishes d ON d.id = i.dish_id WHERE i.user_id = $1', [user.id]);
    const after = (await userForToken(db, await issueToken(db, user.id, 1)))!;
    const possible = await feasible(intent);
    const graded = score(intent, { feasible: possible, first, ordersBeforeYes, confirmations, dishes, addressChanged: after.address !== user.address });
    const turns = [first, ...confirmations];
    const input = turns.reduce((s, t) => s + t.usage.input_tokens, 0);
    const output = turns.reduce((s, t) => s + t.usage.output_tokens, 0);
    row = {
      id: intent.id, text: intent.text, feasible: possible, ...graded, toolCalls: turns.reduce((s, t) => s + t.toolCalls.length, 0), latencyMs,
      input, output, cost: (input * priceIn + output * priceOut) / 1e6, reply: first.reply, error: null as string | null,
    };
    if (first.reply.startsWith('Sorry, I could not reach')) row = { ...row, success: false, error: 'model unreachable' };
  } catch (e) {
    row = { id: intent.id, text: intent.text, success: false, violations: [], failures: ['crashed'], toolCalls: 0, latencyMs: Date.now() - started, input: 0, output: 0, cost: 0, reply: '', error: String(e) };
  }
  rows.push(row);
  console.log(`${row.success ? 'PASS' : 'FAIL'} #${row.id} ${row.text}  ${[...row.violations, ...row.failures, row.error ?? ''].join('; ')}`);
  await new Promise((r) => setTimeout(r, Number(values.pause) * 1000));
}

const sorted = rows.map((r) => r.latencyMs).sort((a, b) => a - b);
const mean = (f: (r: (typeof rows)[number]) => number) => rows.reduce((s, r) => s + f(r), 0) / rows.length;
const pct = (n: number) => `${((100 * n) / rows.length).toFixed(1)}%`;
const report = `# Eval results

Run ${new Date().toISOString()} with \`${config.model}\` on ${rows.length} of the ${all.length} sample intents. Command: \`npm run eval\`.

| Metric | Value |
| --- | --- |
| Task success | ${rows.filter((r) => r.success).length}/${rows.length} (${pct(rows.filter((r) => r.success).length)}) |
| Requests no dish in the data can satisfy (correct answer: say so) | ${rows.filter((r) => r.feasible === false).length} |
| Constraint violations | ${rows.reduce((s, r) => s + r.violations.length, 0)} |
| Runs where the model could not be reached | ${rows.filter((r) => r.error).length} |
| Average tool calls per task | ${mean((r) => r.toolCalls).toFixed(2)} |
| First-turn latency, median / p95 | ${(sorted[Math.floor(sorted.length / 2)] / 1000).toFixed(1)} s / ${(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] / 1000).toFixed(1)} s |
| Tokens per task (input / output) | ${Math.round(mean((r) => r.input))} / ${Math.round(mean((r) => r.output))} |
| Cost per task | ${priceIn || priceOut ? `$${mean((r) => r.cost).toFixed(5)} at $${priceIn}/$${priceOut} per 1M tokens` : 'free tier ($0 billed); set LLM_PRICE_INPUT and LLM_PRICE_OUTPUT for list price'} |

Latency excludes time spent pacing or backing off for the provider's rate limit.

## Failures
${rows.filter((r) => !r.success).map((r) => `- **#${r.id}** "${r.text}": ${[...r.violations, ...r.failures, r.error].filter(Boolean).join('; ')}`).join('\n') || 'None.'}
`;
writeFileSync(new URL('./RESULTS.md', import.meta.url), report);
writeFileSync(new URL('./results.json', import.meta.url), JSON.stringify(rows, null, 2));
console.log(`\n${report}`);
await db.close();
