/** A minimal streaming client for any OpenAI-compatible chat API (Gemini, Groq, OpenRouter). */
export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
  /** Gemini returns a thought signature here that must be sent back unchanged. */
  extra_content?: unknown;
  /** Which model made the call, since a signature only means something to that model. */
  model?: string;
}
export type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: ToolCall[] }
  | { role: 'tool'; content: string; tool_call_id: string };

export interface ToolSpec {
  type: 'function';
  function: { name: string; description: string; parameters: unknown };
}
export interface Usage {
  input_tokens: number;
  output_tokens: number;
  /** Time spent pacing or backing off for rate limits, so latency can be reported without it. */
  waited_ms?: number;
}
export interface Completion {
  content: string;
  tool_calls: ToolCall[];
  usage: Usage;
}
export type Llm = (messages: Message[], tools: ToolSpec[], onText: (t: string) => void) => Promise<Completion>;

/** Gemini's documented placeholder for history written by a different model. */
const FOREIGN_SIGNATURE = { google: { thought_signature: 'skip_thought_signature_validator' } };

export function historyFor(model: string, messages: Message[]): Message[] {
  return messages.map((m) =>
    m.role === 'assistant' && m.tool_calls
      ? {
          ...m,
          tool_calls: m.tool_calls.map(({ model: author, ...call }) =>
            author && author !== model ? { ...call, extra_content: FOREIGN_SIGNATURE } : call,
          ),
        }
      : m,
  );
}

export function llmConfig() {
  const key = process.env.LLM_API_KEY;
  if (!key) return null;
  const baseUrl = (process.env.LLM_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/$/, '');
  return {
    key,
    baseUrl,
    model: process.env.LLM_MODEL || 'gemini-3.5-flash-lite',
    // Free daily quotas are per model, so a second model keeps Genie up when the first runs out.
    fallbackModel: process.env.LLM_FALLBACK_MODEL ?? (baseUrl.includes('googleapis.com') ? 'gemini-3.1-flash-lite' : ''),
  };
}

export function openAiCompatible(config: NonNullable<ReturnType<typeof llmConfig>>): Llm {
  // Free tiers allow only a few requests a minute. Batch runs set these to pace themselves.
  const minInterval = Number(process.env.LLM_MIN_INTERVAL_MS ?? 0);
  const maxAttempts = Number(process.env.LLM_MAX_ATTEMPTS ?? 4);
  let nextSlot = 0;
  let primaryBlockedUntil = 0;
  return async (messages, tools, onText) => {
    let res: Response;
    let waited = 0;
    const sleep = async (ms: number) => {
      waited += ms;
      await new Promise((r) => setTimeout(r, ms));
    };
    let model = config.fallbackModel && Date.now() < primaryBlockedUntil ? config.fallbackModel : config.model;
    for (let attempt = 0; ; attempt++) {
      const gap = nextSlot - Date.now();
      if (gap > 0) await sleep(gap);
      nextSlot = Date.now() + minInterval;
      res = await fetch(`${config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${config.key}` },
        body: JSON.stringify({ model, messages: historyFor(model, messages), tools, stream: true, stream_options: { include_usage: true }, temperature: 0.2 }),
        signal: AbortSignal.timeout(60_000),
      });
      if (res.ok) break;
      // Honour the provider's own delay (header or body), otherwise back off.
      const body = await res.text();
      if (res.status === 429 && /PerDay/.test(body) && config.fallbackModel && model !== config.fallbackModel) {
        console.warn(`${model} is out of daily quota; using ${config.fallbackModel}`);
        primaryBlockedUntil = Date.now() + 60 * 60_000;
        model = config.fallbackModel;
        attempt = -1;
        continue;
      }
      if (attempt >= maxAttempts || (res.status !== 429 && res.status < 500)) {
        const quota = body.match(/"quotaId":\s*"([^"]+)"/)?.[1];
        throw new Error(`LLM ${res.status}${quota ? ` (${quota})` : ''}: ${body.slice(0, 600)}`);
      }
      const asked = Number(res.headers.get('retry-after')) || Number(body.match(/"retryDelay":\s*"(\d+)/)?.[1]);
      await sleep(Math.min(asked || 2 ** attempt * 3, 60) * 1000);
    }

    const out: Completion = { content: '', tool_calls: [], usage: { input_tokens: 0, output_tokens: 0, waited_ms: waited } };
    const calls = new Map<number, ToolCall>();
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const raw of lines) {
        const data = raw.trim().replace(/^data:\s*/, '');
        if (!raw.startsWith('data:') || data === '[DONE]') continue;
        const json = JSON.parse(data);
        if (json.usage) out.usage = { input_tokens: json.usage.prompt_tokens ?? 0, output_tokens: json.usage.completion_tokens ?? 0, waited_ms: waited };
        const delta = json.choices?.[0]?.delta;
        if (!delta) continue;
        if (delta.content) {
          out.content += delta.content;
          onText(delta.content);
        }
        for (const t of delta.tool_calls ?? []) {
          // Some providers omit the index and send each call whole.
          const index = t.index ?? (t.id ? calls.size : calls.size - 1);
          const call = calls.get(index) ?? { id: '', type: 'function' as const, function: { name: '', arguments: '' } };
          if (t.id) call.id = t.id;
          if (t.function?.name) call.function.name = t.function.name;
          if (t.function?.arguments) call.function.arguments += t.function.arguments;
          if (t.extra_content) call.extra_content = t.extra_content;
          calls.set(index, call);
        }
      }
    }
    out.tool_calls = [...calls.values()].map((c, i) => ({ ...c, id: c.id || `call_${Date.now()}_${i}`, model }));
    return out;
  };
}
