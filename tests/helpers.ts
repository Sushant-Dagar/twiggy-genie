import { openDb, type Db } from '../src/db/index.js';
import { createEvalUser, userForToken, type ProfileInput } from '../src/domain/auth.js';
import type { Llm, ToolCall } from '../src/agent/llm.js';

export const testDb = () => openDb('', undefined);

export async function makeUser(db: Db, profile: Partial<ProfileInput> = {}) {
  const token = await createEvalUser(db, { diet: 'nonveg', city: 'Bengaluru', allergens: [], budget: 500, ...profile });
  return { token, user: (await userForToken(db, token))! };
}

/** A stand-in model that replays scripted tool calls and text. */
export function scripted(...steps: ({ call: string; args: object } | { say: string })[]): Llm {
  let i = 0;
  return async (_messages, _tools, onText) => {
    const step = steps[i++] ?? { say: 'Done.' };
    const usage = { input_tokens: 0, output_tokens: 0 };
    if ('say' in step) {
      onText(step.say);
      return { content: step.say, tool_calls: [], usage };
    }
    const call: ToolCall = { id: `c${i}`, type: 'function', function: { name: step.call, arguments: JSON.stringify(step.args) } };
    return { content: '', tool_calls: [call], usage };
  };
}
