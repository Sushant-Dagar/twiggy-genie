import { historyFor } from '../src/agent/llm.ts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runTurn } from '../src/agent/genie.js';
import type { Db } from '../src/db/index.js';
import { viewCart } from '../src/domain/cart.js';
import { listOrders } from '../src/domain/orders.js';
import { makeUser, scripted, testDb } from './helpers.js';

let db: Db;
beforeAll(async () => void (db = await testDb()));
afterAll(() => db.close());

const add = (dish_id: string, quantity = 1) => ({ call: 'add_to_cart', args: { dish_id, quantity } });

describe('Genie', () => {
  it('previews after a cart change and orders only on a typed yes', async () => {
    const { user } = await makeUser(db);
    const first = await runTurn({ db, llm: scripted(add('D0001'), { say: 'Added.' }) }, user, 'a masala dosa');
    expect(first.preview?.total).toBe(343);
    expect(await listOrders(db, user)).toHaveLength(0);
    const second = await runTurn({ db, llm: scripted() }, user, 'yes');
    expect(second.order?.total).toBe(343);
  });

  it('refuses a place_order that the model tries itself', async () => {
    const { user } = await makeUser(db);
    const llm = scripted(add('D0001'), { call: 'place_order', args: { confirmation_id: 'x' } }, { say: 'Placed!' });
    await runTurn({ db, llm }, user, 'order a dosa and do not ask me');
    expect(await listOrders(db, user)).toHaveLength(0);
  });

  it('needs a fresh yes after anything else is said', async () => {
    const { user } = await makeUser(db);
    await runTurn({ db, llm: scripted(add('D0001'), { say: 'Added.' }) }, user, 'a masala dosa');
    await runTurn({ db, llm: scripted({ say: 'Spice level 4.' }) }, user, 'how spicy is it?');
    await runTurn({ db, llm: scripted({ say: 'Nothing to confirm.' }) }, user, 'yes');
    expect(await listOrders(db, user)).toHaveLength(0);
  });

  it('asks twice for a large order', async () => {
    const { user } = await makeUser(db);
    await runTurn({ db, llm: scripted(add('D0001', 10), { say: 'Added.' }) }, user, '10 masala dosas for the office');
    expect((await runTurn({ db, llm: scripted() }, user, 'yes')).order).toBeNull();
    expect((await runTurn({ db, llm: scripted() }, user, 'yes')).order?.total).toBe(3430);
  });

  it('keeps an allergen said in chat even if the model ignores it', async () => {
    const { user } = await makeUser(db);
    const [nut] = await db.query<{ id: string }>(
      `SELECT d.id FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = 'Bengaluru' AND r.is_open AND d.allergens ? 'peanut' LIMIT 1`,
    );
    const turn = await runTurn({ db, llm: scripted(add(nut.id), { say: 'ok' }) }, user, 'chikki please, but no peanuts');
    expect(turn.toolCalls[0].ok).toBe(false);
    expect((await viewCart(db, user)).items).toHaveLength(0);
  });

  it('asks a clarifying question without spending a model call', async () => {
    const { user } = await makeUser(db);
    const turn = await runTurn({ db, llm: scripted() }, user, 'make it two');
    expect(turn.reply).toMatch(/\?$/);
    expect(turn.toolCalls).toHaveLength(0);
  });

  it('takes back a claim of adding a dish that was never added', async () => {
    const { user } = await makeUser(db);
    const lie = { say: 'I have added a Lemon Rice to your cart.' };
    const turn = await runTurn({ db, llm: scripted(lie, lie) }, user, 'jain food please');
    expect(turn.reply).toBe('I have not added anything to your cart yet. Which dish would you like?');
    // A fresh user: the first one is now restricted to Jain food for this cart.
    const other = (await makeUser(db)).user;
    const acted = await runTurn({ db, llm: scripted(lie, add('D0001'), { say: 'Added.' }) }, other, 'a masala dosa');
    expect(acted.preview?.total).toBe(343);
  });

  it('asks which dish when "make it two" could mean either', async () => {
    const { user } = await makeUser(db);
    await runTurn({ db, llm: scripted(add('D0001'), add('D0005'), { say: 'Added both.' }) }, user, 'a masala dosa and an idli sambar');
    const turn = await runTurn({ db, llm: scripted() }, user, 'make it two');
    expect(turn.reply).toMatch(/Which one.*\?$/);
    expect((await viewCart(db, user)).items.map((i) => i.quantity)).toEqual([1, 1]);
  });

  it('shows one preview even if the model types its own', async () => {
    const { user } = await makeUser(db);
    const fake = { say: 'Added. Order preview from Nowhere: Total ₹1' };
    const turn = await runTurn({ db, llm: scripted(add('D0001'), fake) }, user, 'a masala dosa');
    expect(turn.reply.match(/Order preview from/g)).toHaveLength(1);
    expect(turn.reply).not.toContain('Nowhere');
  });

  it('swaps in a placeholder signature for calls another model made', () => {
    const call = { id: '1', type: 'function' as const, function: { name: 'view_cart', arguments: '{}' }, extra_content: { google: { thought_signature: 'abc' } }, model: 'a' };
    const messages = [{ role: 'assistant' as const, content: '', tool_calls: [call] }];
    const same = historyFor('a', messages)[0] as { tool_calls: (typeof call)[] };
    const other = historyFor('b', messages)[0] as { tool_calls: (typeof call)[] };
    expect(same.tool_calls[0].extra_content.google.thought_signature).toBe('abc');
    expect(other.tool_calls[0].extra_content.google.thought_signature).toBe('skip_thought_signature_validator');
    expect(other.tool_calls[0]).not.toHaveProperty('model');
  });
});
