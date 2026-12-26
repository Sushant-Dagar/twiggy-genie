import { llmConfig, openAiCompatible } from './agent/llm.js';
import { openDb } from './db/index.js';
import { startSimulator } from './domain/orders.js';
import { createApp } from './http/app.js';

const db = await openDb();
const config = llmConfig();
startSimulator(db);
// A free Render instance sleeps when idle and takes about a minute to wake. Keep it up only until the
// given date (judging), because free hours are shared by every service in the workspace.
const { RENDER_EXTERNAL_URL: publicUrl, KEEP_AWAKE_UNTIL: until } = process.env;
if (publicUrl && until) {
  setInterval(() => {
    if (Date.now() < Date.parse(until)) void fetch(`${publicUrl}/healthz`).catch(() => {});
  }, 10 * 60_000).unref();
}
const port = Number(process.env.PORT ?? 3000);
createApp(db, config ? openAiCompatible(config) : null).listen(port, () => {
  console.log(`Twiggy on http://localhost:${port}  (MCP at /mcp, model: ${config?.model ?? 'none, set LLM_API_KEY'})`);
});
