# Eval results

Run 2026-12-26T11:05:11.859Z with `gemini-3.5-flash-lite` on 40 of the 40 sample intents. Command: `npm run eval`.

| Metric | Value |
| --- | --- |
| Task success | 34/40 (85.0%) |
| Constraint violations | 0 |
| Runs where the model could not be reached | 0 |
| Average tool calls per task | 2.98 |
| First-turn latency, median / p95 | 2.7 s / 29.0 s |
| Tokens per task (input / output) | 6578 / 99 |
| Cost per task | free tier ($0 billed); set LLM_PRICE_INPUT and LLM_PRICE_OUTPUT for list price |

Latency includes any waiting on provider rate limits.

## Failures
- **#5** "order 10 paneer biryanis for the office": no large-order preview
- **#15** "chicken biryani for two": no order preview
- **#20** "a dessert under 150": no order preview
- **#29** "chicken biryani for two": no order preview
- **#34** "a dessert under 150": no order preview
- **#37** "jain food, gluten free": no order preview
