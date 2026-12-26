# Eval results

Run 2026-12-26T11:14:31.237Z with `gemini-3.5-flash-lite` on 40 of the 40 sample intents. Command: `npm run eval`.

| Metric | Value |
| --- | --- |
| Task success | 38/40 (95.0%) |
| Requests no dish in the data can satisfy (correct answer: say so) | 5 |
| Constraint violations | 0 |
| Runs where the model could not be reached | 0 |
| Average tool calls per task | 3.00 |
| First-turn latency, median / p95 | 2.5 s / 26.6 s |
| Tokens per task (input / output) | 6646 / 98 |
| Cost per task | $0.00224 at $0.3/$2.5 per 1M tokens |

Latency includes any waiting on provider rate limits.

## Failures
- **#15** "chicken biryani for two": did not say the request is unavailable
- **#29** "chicken biryani for two": did not say the request is unavailable
