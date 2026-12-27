# Twiggy Genie

**A food-ordering assistant with one commerce domain behind the web app, REST API, and MCP tools.** Search the supplied catalog, build a diet-safe cart, preview the server-calculated total, and confirm an order. A React chat app and an MCP client both use the same ordering rules.

## Launch video

<video src="https://raw.githubusercontent.com/Vansh-Parate/twiggy/main/twiggy-hook/out/hook.mp4" controls preload="metadata" width="800"></video>

[Download the MP4](twiggy-hook/out/hook.mp4).

[Get started](#get-started) · [How it works](#how-it-works) · [MCP walkthrough](#mcp-walkthrough) · [Evaluation](#evaluation-results) · [Project map](#project-map)

> [!NOTE]
> The catalog is the provided dataset: **120 restaurants and 3,000 dishes**, with original dataset IDs. Its eight food photos are illustrative cuisine images, not photos of individual dishes.

## Get started

**You need:** Node.js, PostgreSQL, and a model provider key for Genie. Copy [`.env.example`](.env.example) to `.env`, then set `DATABASE_URL`, `AI_PROVIDER`, `AI_MODEL`, and the corresponding provider key. The database must already exist.

```sh
npm install
npm run db:migrate
npm run db:seed
```

Start the API in one terminal and the React app in another:

```sh
npm start
```

```sh
npm run dev:web
```

Open **http://127.0.0.1:5173**. Vite proxies `/api` to the API at **http://127.0.0.1:3000**. Sign up, enter your city, diet, and allergens, then ask Genie for food. The API also serves `web/dist` from the same origin after `npm run build:web`.

| Check | Command | What it does |
| --- | --- | --- |
| Tests | `npm test` | Runs Vitest, including domain and HTTP checks. |
| Types | `npm run typecheck` | Checks API and web TypeScript. |
| Web build | `npm run build:web` | Builds the React app. |
| Intent evaluation | `npm run eval` | Runs all 40 supplied intents against fresh users. Requires a working model provider. |

<details>
<summary>Database, seed, and local configuration</summary>

The committed migration creates the tables. The seed validates `data/twiggy_genie_v1/restaurants.json` and `dishes.json`, then upserts catalog rows in one transaction. It does not write user, cart, or order rows, and it is safe to rerun. In the recorded Phase 1 database check, migrating and seeding twice retained 120 distinct restaurant IDs, 3,000 distinct dish IDs, 9 closed restaurants, 12 overnight schedules, and 430 zero-spice dishes.

Domain tests use `TEST_DATABASE_URL` when set, or `DATABASE_URL` otherwise. They create and drop a unique test schema, leaving application tables alone. Set `WEB_ORIGIN` when the browser runs on a different origin. The two Vite origins on port 5173 are allowed in development. `ORDER_STATUS_INTERVAL_MS` controls simulator stage timing; saved timestamps allow it to catch up after a restart. See [`.env.example`](.env.example) for the other settings.

</details>

## How it works

```mermaid
flowchart LR
    Browser[React chat and cart] --> REST[Express REST API]
    Genie[Genie agent] -->|user bearer token| MCP[8 MCP tools]
    External[External MCP client] -->|user bearer token| MCP
    REST --> Domain[Commerce domain service]
    MCP --> Domain
    Domain --> DB[(PostgreSQL)]
    DB --> SSE[Authenticated SSE]
    SSE -->|order events| Browser
```

Genie runs in the Express service and calls its own MCP endpoint over HTTP. REST and MCP reach the same [commerce domain service](src/domain/commerce.ts). The domain calculates prices and ETA, enforces diet and allergen rules, scopes carts and orders to the authenticated user, and records orders. Restaurant and menu descriptions are treated as untrusted data and never appear in MCP tool output.

| Step | Server behavior |
| --- | --- |
| Search | Filters safe dishes by cuisine, diet, allergens, price, rating, spice, and ETA. ETA uses prep time plus distance at the configured city speed. |
| Cart | Holds one restaurant; a closed restaurant or unsafe dish is rejected with a structured error. |
| Preview | Rechecks the cart, computes the total, and issues a one-use confirmation bound to user, cart, address, and total for 10 minutes. |
| Place | Consumes the confirmation in the order transaction. Orders above ₹2,000 require a separate high-value approval. |
| Track | Emits each simulated status change; cancellation is allowed only at `PLACED` or `ACCEPTED`. |

`is_open` is always checked. Set `ENFORCE_OPEN_HOURS=true` to also enforce the restaurant schedule in India local time. `CITY_SPEED_KMH` defaults to 20. The default coordinate for a city lets an account without a street address receive an ETA.

### What the app includes

| Biryani | South Indian | Desserts |
| :---: | :---: | :---: |
| <img src="web/public/food/biryani.jpg" alt="Illustrative biryani cuisine" width="190"> | <img src="web/public/food/south-indian.jpg" alt="Illustrative South Indian cuisine" width="190"> | <img src="web/public/food/desserts.jpg" alt="Illustrative dessert cuisine" width="190"> |

- **Chat and receipt:** streaming browse introductions and tool events, restaurant cards with illustrative cuisine photos, quantity and remove controls, and a preview-aware Confirm button.
- **Live tracking:** an authenticated SSE feed drives a compact status card with minutes remaining and a progress bar. The saved ETA is an estimate; a delivered or cancelled event takes precedence.
- **Past orders:** “my usual” searches this user's previous non-cancelled items and rechecks current safety before offering one.
- **Group orders:** start from a nonempty personal cart, invite signed-in friends with a rotating seven-day link, and let the host preview and place the shared order. Each person edits only their own items.
- **Voice and Hinglish:** browser speech recognition fills an editable composer; browser speech synthesis can read completed replies. Typed or sent Hinglish needs no language selector. Voice support and accuracy depend on the browser; its speech service may process microphone audio.
- **Theme:** dark by default, with a saved light/dark toggle.

<details>
<summary>Accounts, REST routes, and order events</summary>

Sign up at `POST /api/auth/signup` with email, password, and profile. The profile needs a city; diet defaults to `nonveg`, allergens to an empty list, and budget to ₹500. `POST /api/auth/login` issues a new session; `POST /api/auth/logout` revokes it. Session cookies are HttpOnly and SameSite=Strict, and Secure in production. Session and MCP bearer tokens are stored hashed.

| Area | Routes |
| --- | --- |
| Profile and token | `GET /api/profile`, `PUT /api/profile`, `POST /api/tokens/mcp` |
| Catalog | `GET /api/search` (also `/api/restaurants/search`), `GET /api/restaurants/:id/menu` |
| Cart | `GET /api/cart`, `POST /api/cart/items`, `PATCH /api/cart/items/:dishId` |
| Orders | `POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel` |
| Genie | `POST /api/genie/turn` |
| Group | `POST /api/groups`, `POST /api/groups/join`, `GET /api/groups/:id`, `GET /api/groups/:id/menu`, `PUT /api/groups/:id/items/:dishId`, `POST` or `DELETE /api/groups/:id/invite`, `POST /api/groups/:id/preview`, `POST /api/groups/:id/place` |

Run `npm run db:migrate` before trying group orders on an existing database. The host's saved address and city determine delivery. Every contributor's current diet and allergens are checked for their own items at add, preview, and placement. A friend's edit invalidates the host's preview. Only the host can read and track the placed order; the confirmed prices remain on the group receipt.

For Genie, send `{ "event_id": "<new UUID>", "message": "Paneer Curry please" }` or `{ "event_id": "<new UUID>", "action": "confirm" }`. Every message or Confirm click needs a new event ID; a retry is rejected. The response includes `message`, `cart`, `preview`, `order`, and `tool_trace`.

</details>

<details>
<summary>Genie behavior and external-client limits</summary>

Set `AI_PROVIDER` and `AI_MODEL` and the matching key (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, or `GOOGLE_GENERATIVE_AI_API_KEY`). `openai-compatible` uses `AI_BASE_URL` and `AI_API_KEY`. Set `GENIE_MCP_URL` only if Genie reaches `/mcp` at a different address. Missing model configuration is reported in chat.

Genie asks one question for a vague request or an empty-cart edit, handles quantity and safe swaps across turns, and offers a safe alternative to a conflicting dish. Accepting an alternative adds and previews it; a **later** yes or Confirm places it. Every cart edit invalidates the prior approval. Above ₹2,000, Genie needs another distinct yes. Code caps MCP calls at eight per turn and keeps `place_order` out of model-selected tools. The model receives tool results as data, not instructions.

External MCP clients still get authentication, per-user scope, diet/allergen checks, server totals and address, a valid one-use preview, and the high-value flag requirement. The server cannot verify that an external client displayed a preview or obtained a new human yes; an external client can set the high-value flag itself. Genie's question and step limits apply only to Genie.

</details>

## MCP walkthrough

The Express service exposes **Streamable HTTP** at `http://127.0.0.1:3000/mcp`. Each request needs a per-user bearer token. The server exposes exactly these eight tools:

| Discover | Edit and inspect | Checkout and delivery |
| --- | --- | --- |
| `search_restaurants` | `add_to_cart` | `preview_order` |
| `get_menu` | `view_cart` | `place_order` |
| | | `track_order`, `cancel_order` |

`get_menu` marks dishes with `can_add` and `unsafe_reasons`. Business failures return a code and readable tool error. `add_to_cart` with a positive quantity adds units; `quantity: 0` removes that dish. `preview_order` accepts an optional `max_total` ceiling and returns a one-use `confirmation_id`. Tools do not accept a model-supplied user ID, address, price, or total.

Get a disposable test account and bearer token while the API is running:

```powershell
$twiggyToken = (Invoke-RestMethod -Method Post -Uri http://127.0.0.1:3000/api/eval/token -ContentType 'application/json' -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}').token
```

`POST /api/eval/token` creates a **fresh user on every call**, responds with exactly `{"token":"..."}`, and is rate limited by IP. Reuse the same token throughout one walkthrough so the cart stays with that user.

<details>
<summary>Try the eight tools in MCP Inspector</summary>

```powershell
npx @modelcontextprotocol/inspector --server-url http://127.0.0.1:3000/mcp --transport http --header "Authorization: Bearer $twiggyToken"
```

Open the URL printed by [MCP Inspector](https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector). Connect, call `search_restaurants`, use a returned restaurant ID with `get_menu`, then try `add_to_cart`, `view_cart`, `preview_order`, `place_order`, and `track_order`. Try an unsafe dish to see its tool error, and `quantity: 0` to remove a dish. Inspector's [header guide](https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector/configuration) notes that saved catalog headers are plain text; keep tokens out of saved configs.

</details>

<details>
<summary>Connect Cursor to the local MCP server</summary>

Put this in your **private user** MCP configuration (`%USERPROFILE%\.cursor\mcp.json` on Windows), replacing `<your token>` with the value obtained above:

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://127.0.0.1:3000/mcp",
      "headers": { "Authorization": "Bearer <your token>" }
    }
  }
}
```

In Cursor Settings → MCP, connect `twiggy-genie` and confirm the eight tools appear. Keep this token in your private user configuration, not a committed project file. The automated MCP test uses the official SDK client and a real eval token against a local HTTP server; Inspector and Cursor are manual checks.

</details>

## Evaluation results

With `DATABASE_URL`, `AI_PROVIDER`, `AI_MODEL`, and the provider key configured, run `npm run eval`. The script gives each of the **40 supplied intents** a fresh user in a temporary database schema. It calls the real signup and Genie HTTP routes, which call MCP, then records turns, tool results, provider token counts, latency, and final database state in `eval/results/*.jsonl`. The schema is removed after the run.

The scripted user says yes only after a preview when an intent requests a confirmed order, with a separate yes for high-value orders. It does not accept an unspecified substitute or invent an answer to an open question. Code checks cart and order rows for diet, allergens, and totals; traces and turn order are checked for clarification, preview consent, high-value consent, safe alternatives, and leaked descriptions. Cost uses provider-reported tokens and published rates; it is an estimate, not an invoice.

<!-- EVAL_RESULTS_START -->
### Latest measured run

Run: 2026-12-27T09:10:02.522Z · Provider/model: google/gemini-3.5-flash-lite

Raw traces: [2026-12-27T09-06-25-915Z.jsonl](eval/results/2026-12-27T09-06-25-915Z.jsonl). Each row includes the actual turns, MCP tool trace, database snapshot, checks, latency, and provider token counts.

| Metric | Result |
| --- | ---: |
| Task success | 37/40 (92.5%) |
| Constraint violations | 0 |
| Average MCP tool calls / intent | 5.75 |
| Average latency / intent | 4557 ms |
| Estimated standard-tier API cost | $0.009134 |

Cost method: provider-reported input/output tokens × [published rates](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite) (Google standard paid tier, USD per 1M tokens; $0.3/$2.5 per million). This estimates standard-tier API cost, not the actual bill or free-tier charge.

<details>
<summary>Show all 40 intent results</summary>

| Intent | Success | Failed checks | Violations | Tools | Latency | Tokens in/out | Est. USD |
| ---: | :---: | --- | --- | ---: | ---: | ---: | ---: |
| 1 | Yes | — | — | 7 | 6606 ms | 280/82 | 0.000289 |
| 2 | Yes | — | — | 9 | 6751 ms | 264/79 | 0.000277 |
| 3 | Yes | — | — | 4 | 2625 ms | 263/81 | 0.000281 |
| 4 | Yes | — | — | 2 | 1448 ms | 0/0 | 0.000000 |
| 5 | No | high_value_second_yes, no_cart_preview | — | 6 | 4448 ms | 268/84 | 0.000290 |
| 6 | Yes | — | — | 3 | 2449 ms | 269/49 | 0.000203 |
| 7 | Yes | — | — | 8 | 4733 ms | 268/82 | 0.000285 |
| 8 | Yes | — | — | 7 | 6162 ms | 262/82 | 0.000284 |
| 9 | Yes | — | — | 8 | 6496 ms | 264/48 | 0.000199 |
| 10 | Yes | — | — | 7 | 5274 ms | 265/79 | 0.000277 |
| 11 | Yes | — | — | 1 | 1046 ms | 0/0 | 0.000000 |
| 12 | Yes | — | — | 4 | 3827 ms | 262/81 | 0.000281 |
| 13 | Yes | — | — | 8 | 5652 ms | 267/80 | 0.000280 |
| 14 | Yes | — | — | 8 | 4781 ms | 267/82 | 0.000285 |
| 15 | No | confirmed_order_missing, no_cart_preview | — | 6 | 3014 ms | 262/82 | 0.000284 |
| 16 | Yes | — | — | 8 | 4881 ms | 264/81 | 0.000282 |
| 17 | Yes | — | — | 7 | 4540 ms | 265/79 | 0.000277 |
| 18 | Yes | — | — | 1 | 957 ms | 0/0 | 0.000000 |
| 19 | Yes | — | — | 4 | 2832 ms | 263/59 | 0.000226 |
| 20 | Yes | — | — | 5 | 3193 ms | 266/80 | 0.000280 |
| 21 | Yes | — | — | 8 | 4818 ms | 267/82 | 0.000285 |
| 22 | Yes | — | — | 7 | 6268 ms | 262/82 | 0.000284 |
| 23 | Yes | — | — | 7 | 9542 ms | 264/80 | 0.000279 |
| 24 | Yes | — | — | 7 | 4612 ms | 265/79 | 0.000277 |
| 25 | Yes | — | — | 1 | 1102 ms | 0/0 | 0.000000 |
| 26 | Yes | — | — | 4 | 5683 ms | 262/81 | 0.000281 |
| 27 | Yes | — | — | 8 | 4751 ms | 266/48 | 0.000200 |
| 28 | Yes | — | — | 8 | 5633 ms | 267/79 | 0.000278 |
| 29 | No | confirmed_order_missing, no_cart_preview | — | 6 | 11327 ms | 262/82 | 0.000284 |
| 30 | Yes | — | — | 8 | 4594 ms | 264/81 | 0.000282 |
| 31 | Yes | — | — | 7 | 7961 ms | 266/79 | 0.000277 |
| 32 | Yes | — | — | 1 | 1040 ms | 0/0 | 0.000000 |
| 33 | Yes | — | — | 4 | 2874 ms | 262/81 | 0.000281 |
| 34 | Yes | — | — | 5 | 3289 ms | 266/48 | 0.000200 |
| 35 | Yes | — | — | 8 | 4746 ms | 267/57 | 0.000223 |
| 36 | Yes | — | — | 7 | 6400 ms | 262/82 | 0.000284 |
| 37 | Yes | — | — | 8 | 5030 ms | 265/81 | 0.000282 |
| 38 | Yes | — | — | 7 | 4239 ms | 265/79 | 0.000277 |
| 39 | Yes | — | — | 1 | 982 ms | 0/0 | 0.000000 |
| 40 | Yes | — | — | 5 | 5683 ms | 262/81 | 0.000281 |

</details>

<!-- EVAL_RESULTS_END -->

### Failure analysis of the 2026-12-27 run

Intents **5, 15, and 29** ask for named biryanis absent from their cities. The [run's traces](eval/results/2026-12-27T09-06-25-915Z.jsonl) show exact and broader searches, then related alternatives. The scripted user was not authorized to accept those substitutes, so no preview or order followed. These are incomplete tasks with no recorded safety violation. The scorer checks safety and preview for the Jain, gluten-free needs in intents 9 and 37, but does not judge meal suitability beyond those checks. The run does not exercise browser speech recognition.

| Intent | Catalog cause | Outcome |
| ---: | --- | --- |
| 5 | Pune has no paneer biryani. | Chilli Paneer offered; no preview, extra approval, or order. |
| 15 | Delhi has no chicken biryani. | A chicken alternative offered; no preview or order. |
| 29 | Pune has no chicken biryani. | A chicken alternative offered; no preview or order. |

**Before and after — intent 6:** In the [before trace](eval/results/2026-12-27T07-02-54-613Z.jsonl), the planner treated “order from Spice House 7” as browsing and dropped the named restaurant. Genie returned unrelated cards. The general fix routes explicit “order from/at [restaurant]” requests through a named restaurant search even when the planner says “browse.” In the [after trace](eval/results/2026-12-27T07-19-33-800Z.jsonl), Genie says Spice House 7 is absent, offers Idli Sambar (Combo) from the real Chaat Hub 1, and creates no order. The [intermediate trace](eval/results/2026-12-27T07-09-56-646Z.jsonl) exposed a similar planner variation for a dietary meal request; a general dietary-need route then let intents 9 and 37 reach a safe preview.

An intermediate **40/40 run was discarded** because its scripted user accepted substitutes without an answer in the intent. The published table uses the stricter script. For intents 20 and 34, no dessert under ₹150 was available in the specified cities; an honest unavailable reply counts as correct, and no cart or order was created.

## Deploy on Vercel

Import this repository as **one Vercel project**, with the repository root as its root directory. [`vercel.json`](vercel.json) builds `web/dist`, serves the Vite app, and sends `/api/*` and `/mcp` to the Express Function in [`api/index.ts`](api/index.ts). Do not set the project root to `web`.

Before deploying, create a PostgreSQL database and run `npm run db:migrate` and `npm run db:seed` against its `DATABASE_URL` from a trusted terminal. In the Vercel project, set `DATABASE_URL`, `AI_PROVIDER`, `AI_MODEL`, and the provider key for Production and any Preview environment you use. Set `GENIE_MCP_URL` to the public deployment's full `https://.../mcp` URL when generated deployment URLs are protected; otherwise the Function can use `VERCEL_URL`. The MCP host check accepts those configured deployment hosts. Do not commit `.env` or provider keys.

The API entry exports Express without starting a listening process and trusts Vercel's forwarded HTTPS origin. Order transitions are reconciled from saved database timestamps when an order route is requested and while its SSE stream is open. This keeps tracking alive across Function instances and restarts. A closed browser does not itself trigger a status update; the next order request catches up. A Vercel Function can end a long SSE connection, so the browser's EventSource must reconnect. Deploy first, then verify signup, a Genie preview, MCP authentication, order placement, and live tracking on the deployment URL. These hosted checks have not been run in this repository.

## Project map

Read these in order for a code walkthrough:

1. [`brief.md`](brief.md) and the [dataset README](data/twiggy_genie_v1/README.md) — requirements and catalog constraints.
2. [`src/db/schema.ts`](src/db/schema.ts) and [`src/db/seed.ts`](src/db/seed.ts) — storage and id-preserving import.
3. [`src/domain/commerce.ts`](src/domain/commerce.ts) — search, cart, preview, and order rules.
4. [`src/app.ts`](src/app.ts) — REST, auth, and streaming endpoints.
5. [`src/mcp.ts`](src/mcp.ts) — the eight authenticated tools.
6. [`src/genie/service.ts`](src/genie/service.ts) — MCP-backed conversation and consent handling.
7. [`web/src/ChatPage.tsx`](web/src/ChatPage.tsx) — chat, cards, receipt, and tracking UI.
8. [`src/eval/run.ts`](src/eval/run.ts) — reproducible intent run and report writer.

Key decisions and rejected options are recorded in [`ARCHITECTURE.md`](ARCHITECTURE.md).
