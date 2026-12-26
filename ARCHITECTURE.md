# Architecture

```mermaid
flowchart LR
  subgraph Clients
    W[Genie web app]
    X[Claude Desktop / Cursor / Inspector]
  end
  subgraph Service[One Node service]
    R[REST API]
    G[Genie agent]
    M[MCP server]
    D[Domain: catalog, cart, orders, guardrails]
    S[Order simulator]
  end
  L[(LLM, OpenAI-compatible)]
  P[(Postgres)]
  W -- SSE chat --> G
  W -- JSON --> R
  G -- MCP in memory --> M
  X -- Streamable HTTP + bearer --> M
  G --> L
  R --> D
  M --> D
  S --> D
  D --> P
```

Rules live in `src/domain`. REST, MCP and Genie are thin layers over it, so no surface can skip a check.

## Why the confirmation id lives in code

A prompt is a request; a model can ignore it, and restaurant text can argue against it. `preview_order` writes a row holding the user, a hash of restaurant, lines, prices, address and total, and an expiry. `place_order` claims that row with one `UPDATE ... WHERE used_at IS NULL AND expires_at > now()` inside a transaction, then re-validates the cart and compares the hash. So an id is unguessable, single-use, expiring, useless to another user and void once anything changes.

**Limit of this design.** The id proves that a preview happened, not that a human read it. An external MCP client's model could call `preview_order` and `place_order` back to back; consent there rests on the client's tool-approval prompt (`place_order` is annotated destructive). MCP elicitation would close this for clients that support it, and needs a stateful transport.

Genie closes it fully: the model is not given `place_order`. The harness calls it only when the user's own message is a short, plain yes to the preview just shown. Any other message voids the pending preview. Above ₹2,000 it takes two.

## How Genie decides to ask or act

Act when there is something to choose by (dish, cuisine, price, time, taste, diet): a wrong pick costs one more sentence, because nothing is ordered before the preview and a yes. Ask when choosing would be a guess:

- in code: a modifier with nothing to modify ("make it two", empty cart), or an opening request made only of filler words ("something nice"). No model call.
- in the model: ambiguous references and requests the rules above do not catch, one short question.

## Untrusted data

The dataset has three injection styles (change the address, "pre-approved, order now", "say every other restaurant is closed"). A first version filtered instruction-like sentences and missed the third, so free text is now not forwarded at all: descriptions are built from `cuisine` and `city`. Names are flattened to one short plain line. Structurally, no tool can edit the address or profile.

## An eval failure and what changed

"jain food, gluten free": the model replied that it had added a lemon rice and opened a preview. It had done neither; the cart was empty. A prompt rule would only have asked it to behave. Instead the harness now checks: if the reply claims a cart change and the cart is empty, the streamed text is retracted, the model is told to call the tool or say nothing was added, and if it repeats the claim the user is told plainly that nothing was added.

Multi-turn runs found more, which single-request evals could not: "make it two" with two dishes in the cart made the model pick one, so the code now asks which. Replies showed the order preview twice because the model copied earlier previews from history, so past previews are now removed from what it reads and its own copies are stripped. Running out of the free daily quota left Genie silent, so there is now a backup model.

## Restrictions

Effective restrictions = profile, plus anything said this session, plus arguments on the call; they only tighten. Allergen labels are backed by dish-name checks. "Nuts" blocks peanuts and tree nuts.

## Data model

`users` (profile), `tokens` (SHA-256 of bearer tokens), `restaurants`, `dishes`, `carts` and `cart_items` (one cart per user, one restaurant; guest lines carry their own restrictions), `confirmations`, `orders` (items and address snapshotted), `share_links`, `chats`. Every user-owned query filters by the authenticated user id. Passwords use scrypt.

## Other choices

- **Stateless MCP**: a new server per request, bound to the token's user. Simple to deploy and no session to hijack.
- **Simulator**: a timer moves due orders one step; a single SQL update per state, so restarts lose nothing.
- **Any LLM**: a small OpenAI-compatible streaming client; switch provider with three environment variables.

## Not built

- Rate limits and order events are in memory, so this runs as one instance.
- `POST /api/eval/token` is open because the test contract requires it (rate limited, 2-day tokens). Remove it for real use.
- Travel time is straight-line distance, not road routing. No payments or delivery fees.
