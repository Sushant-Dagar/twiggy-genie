import { llmConfig, openAiCompatible } from './agent/llm.js';
import { openDb } from './db/index.js';
import { startSimulator } from './domain/orders.js';
import { createApp } from './http/app.js';

const db = await openDb();
const config = llmConfig();
startSimulator(db);
const port = Number(process.env.PORT ?? 3000);
createApp(db, config ? openAiCompatible(config) : null).listen(port, () => {
  console.log(`Twiggy on http://localhost:${port}  (MCP at /mcp, model: ${config?.model ?? 'none, set LLM_API_KEY'})`);
});
