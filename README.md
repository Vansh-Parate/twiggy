# Twiggy Genie

The repository contains the PostgreSQL schema, dataset seed, commerce domain service, Express REST API, MCP server, Genie agent, and React web app.

## Database setup

Use Node.js and a PostgreSQL database. Set `DATABASE_URL` in the environment or in a root `.env` file, then run:

```sh
npm install
npm run db:migrate
npm run db:seed
```

The committed migration creates the tables. The seed reads `data/twiggy_genie_v1/restaurants.json` and `data/twiggy_genie_v1/dishes.json`. It validates both files, then upserts catalog rows in one transaction. It only writes to restaurant and dish tables.

Phase 1 database verification: the migration applied, and the seed completed twice against PostgreSQL. After both runs, the catalog had 120 distinct restaurant ids and 3,000 distinct dish ids. The second run also retained 9 closed restaurants, 12 overnight schedules, and 430 zero-spice dishes. The user, cart, and order tables were empty during this check.

Run `npm test` for dataset and domain checks and `npm run typecheck` for TypeScript validation. Domain tests use `TEST_DATABASE_URL` when set, or `DATABASE_URL` otherwise. They create and drop a uniquely named test schema; they do not use the application's tables.

Run `npm start` to start the API and order simulator. See [`.env.example`](.env.example) for configuration. `ORDER_STATUS_INTERVAL_MS` controls the time between status changes; the simulator catches up from saved order timestamps after a restart.

## Accounts and REST API

Sign up with `POST /api/auth/signup` using an email, password, and profile. The profile needs a city; diet defaults to `nonveg`, allergens to an empty list, and budget to ₹500. `POST /api/auth/login` creates a new session; `POST /api/auth/logout` revokes it. The session cookie is HttpOnly and SameSite=Strict, and Secure in production. Set `WEB_ORIGIN` if a separate web origin needs to send requests.

Authenticated routes:

- `GET /api/profile`, `PUT /api/profile`, `POST /api/tokens/mcp`
- `GET /api/search` (also `GET /api/restaurants/search`), `GET /api/restaurants/:id/menu`
- `GET /api/cart`, `POST /api/cart/items`, `PATCH /api/cart/items/:dishId`
- `POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel`

To get a test bearer token for MCP, call `POST /api/eval/token` with a JSON profile:

```json
{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}
```

The response is exactly `{"token":"..."}`. Each call creates a fresh user. Send the returned token as `Authorization: Bearer <token>`. The endpoint is rate limited by IP, with counters stored in PostgreSQL. Raw session and MCP tokens are returned only when issued; the database stores their hashes.

## Domain rules

`src/domain/commerce.ts` exports `createCommerceService(pool)`. Its methods take a user id supplied by the authenticated REST or MCP adapter. Search returns safe dish and restaurant fields with an ETA based on restaurant-to-destination haversine distance, 20 km/h by default. Set `CITY_SPEED_KMH` to change that assumption. `is_open` is always enforced; set `ENFORCE_OPEN_HOURS=true` to also enforce the restaurant's schedule in India local time.

The cart holds dishes from one restaurant. Preview rechecks the cart and produces a ten-minute confirmation. Placement rechecks again and consumes the confirmation in the order transaction. Orders above ₹2,000 require a separate high-value flag. Cancellation is allowed while an order is `PLACED` or `ACCEPTED`.

## MCP tools and walkthrough

The same Express service exposes Streamable HTTP at `http://127.0.0.1:3000/mcp`. It requires a valid per-user MCP bearer token on every request. Use the eval token command below for a disposable test account, or sign up through REST and call `POST /api/tokens/mcp` for your own account. `MCP_ALLOWED_HOSTS` can add comma-separated hostnames when serving behind a named host; loopback hosts work by default.

The server exposes exactly `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`. Search and menu omit restaurant descriptions. Menu marks each dish with `can_add` and `unsafe_reasons`. Business rule failures return a code and readable message as MCP tool errors. `add_to_cart` with a positive quantity adds units; `quantity: 0` removes that dish. Preview accepts `max_total` as a spending ceiling, then returns a one-use `confirmation_id`. Ask the user before calling `place_order`; an order above ₹2,000 also needs `confirm_high_value: true` after a separate confirmation.

In PowerShell, start the service in one terminal with `npm start`. In another, get a token:

```powershell
$twiggyToken = (Invoke-RestMethod -Method Post -Uri http://127.0.0.1:3000/api/eval/token -ContentType 'application/json' -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}').token
```

For [MCP Inspector](https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector), use Node 22.23.4 or newer (or another version listed in its current requirements). Launch its web client with the HTTP URL and bearer header:

```powershell
npx @modelcontextprotocol/inspector --server-url http://127.0.0.1:3000/mcp --transport http --header "Authorization: Bearer $twiggyToken"
```

Open the URL printed by Inspector. Connect, inspect the eight tools, call `get_menu` with a restaurant id returned by `search_restaurants`, then try `add_to_cart`, `view_cart`, `preview_order`, `place_order`, and `track_order`. Try an unsafe dish to see a tool error, and try `quantity: 0` to remove a dish. Inspector's [configuration guide](https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector/configuration) documents `--header`; avoid saving a bearer header in its catalog because headers are stored there as plain text.

For [Cursor](https://cursor.com/guides/coding-agent-mcp), add this server to your private user MCP configuration (on Windows, `%USERPROFILE%\.cursor\mcp.json`) and replace `<your token>` with a token from the command above:

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://127.0.0.1:3000/mcp",
      "headers": {
        "Authorization": "Bearer <your token>"
      }
    }
  }
}
```

In Cursor Settings → MCP, connect `twiggy-genie` and confirm the eight tools appear. Keep the token in the private user configuration, not in a committed project file. A new eval token creates a new empty user, so use the same token throughout one order walkthrough. The automated MCP test uses the official SDK client and a real eval token against an ephemeral local HTTP server; Inspector and Cursor are manual checks.

## Genie agent

Genie accepts `POST /api/genie/turn` from a logged-in session. Send either `{ "event_id": "<new UUID>", "message": "Paneer Curry please" }` or `{ "event_id": "<new UUID>", "action": "confirm" }`. Use a new event id for every user message or Confirm click; a retried id is rejected. The response contains `message`, `cart`, `preview`, `order`, and `tool_trace`. The future web app can render the preview and tool trace directly.

Set `AI_PROVIDER` and `AI_MODEL` for the model used to interpret food requests. Supported providers are `openai`, `anthropic`, `google`, and `openai-compatible`; set the corresponding API key (and `AI_BASE_URL` for an OpenAI-compatible endpoint). See [`.env.example`](.env.example). Genie issues and revokes a short-lived MCP token for the logged-in user on each turn. It calls `/mcp` over HTTP for every catalog, cart, preview, and order action; it accesses its own conversation state in PostgreSQL. Set `GENIE_MCP_URL` if `/mcp` is served at a different address.

For Google, set `AI_PROVIDER=google`, `AI_MODEL=gemini-3.5-flash-lite`, and `GOOGLE_GENERATIVE_AI_API_KEY` in `.env`, then restart `npm start`. If the model configuration is missing, chat reports the setting to fix. Other provider failures are logged by name and status in the API terminal without printing the API key.

Genie asks one question for a vague request or an empty-cart reference such as “make it two.” It can change a single cart item's quantity and swap it for a safe, less spicy dish at the same restaurant. An explicit spending ceiling such as “under ₹600” is read from the user's message and kept across edits. After every cart change Genie requests a new server preview; if preview fails, it reports why and blocks placement. A new “yes” message or Confirm action after a successful preview is required to place an order; above ₹2,000 it asks for a second distinct yes. An edit invalidates the earlier Genie approval. Calls to MCP are capped at eight per turn. The model never receives the `place_order` operation; code alone decides when to call it.

When Genie offers a safe alternative to an unsafe dish, “yes” accepts that dish into the cart and shows a preview. It does not place the order; another “yes” or Confirm after the preview is required. The offered dish id is saved in Genie state and rechecked through MCP when accepted.

The code tests use a controlled planner and a mock AI SDK model; they exercise real HTTP, MCP, and PostgreSQL behavior without claiming live provider results. Semantic interpretation by a configured provider still needs live evaluation.

## Web app

Run `npm start` for the API and, in a second terminal, `npm run dev:web` for the Vite app at `http://127.0.0.1:5173`. Vite proxies `/api` to the Express service. The API accepts `127.0.0.1:5173` and `localhost:5173` as browser origins in development. Restart `npm start` after changing the API code. For a production build, run `npm run build:web`; Express serves `web/dist` from the same origin when the directory exists. Run `npm run typecheck` and `npm test` for the project checks.

Sign up with an email, password, city, diet, and allergens. The profile page also sets an optional address and default budget. The chat streams tool start/end events as they happen, then sends the completed agent reply in text chunks. The reply is not token-streamed from the model. The cart displays server-calculated totals and ETA; its Confirm button is enabled only while Genie has a valid preview. On mobile, open the cart from the bottom dock. The latest order status comes from an authenticated SSE connection and reconnects after a page reload.

The web app uses the logged-in session. It never sends a user id, address, price, or total to an MCP tool. Genie continues to call the local MCP server with a short-lived user token, and the commerce domain remains the source of ordering rules.

### Guarantees for external MCP clients

The MCP server enforces per-user auth and cart/order scope, diet and allergen rules, restaurant availability, server-calculated totals and destination, a valid one-use preview confirmation, and a `confirm_high_value` flag for orders above ₹2,000. It does not verify that an external client showed the preview or got a new human yes. An external client can set `confirm_high_value: true` without a second human approval. Genie’s one-question behavior, multi-turn editing, and per-turn call limit apply only to Genie. Restaurant descriptions are never in MCP tool output; clients must still treat returned names and other catalog text as untrusted data.

## Run the intent evaluation

With `DATABASE_URL`, `AI_PROVIDER`, `AI_MODEL`, and the provider key set, run:

```sh
npm run eval
```

The command uses a new temporary database schema and a fresh account for each of the 40 supplied intents. It calls the real signup and Genie HTTP routes, which call our MCP server. It saves each user turn, tool result, provider token count, and final cart/order database snapshot in `eval/results/*.jsonl`, then updates the table below. The temporary schema is removed when the command finishes. A run requires a reachable PostgreSQL server and model provider.

The script sends `yes` only after a preview for intents requesting a confirmed order, and a second `yes` only when that intent expects high-value approval. It does not accept substitute offers or invent answers to open-ended questions because the intent file supplies none. The scorer checks database cart/order rows for diet, allergens, and totals; it checks the MCP trace and turn order for clarification, preview consent, high-value consent, safe alternatives, and leaked restaurant descriptions. An exact constrained search with no safe match can succeed by reporting the item unavailable, unless the intent requires a placed order. Cost is an estimate from provider-reported tokens and the cited rates, not a measured invoice.

<!-- EVAL_RESULTS_START -->
## Phase 7 evaluation results

Run: 2026-12-26T06:11:00.208Z · Provider/model: google/gemini-3.5-flash-lite

Raw traces: [2026-12-26T06-06-30-318Z.jsonl](eval/results/2026-12-26T06-06-30-318Z.jsonl). Each row includes the actual turns, MCP tool trace, database snapshot, checks, latency, and provider token counts.

| Metric | Result |
| --- | ---: |
| Task success | 37/40 (92.5%) |
| Constraint violations | 0 |
| Average MCP tool calls / intent | 5.65 |
| Average latency / intent | 5842 ms |
| Estimated standard-tier API cost | $0.007745 |

Cost method: provider-reported input/output tokens × [published rates](https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite) (Google standard paid tier, USD per 1M tokens; $0.3/$2.5 per million). This estimates standard-tier API cost, not the actual bill or free-tier charge.

| Intent | Success | Failed checks | Violations | Tools | Latency | Tokens in/out | Est. USD |
| ---: | :---: | --- | --- | ---: | ---: | ---: | ---: |
| 1 | Yes | — | — | 7 | 10146 ms | 208/48 | 0.000182 |
| 2 | Yes | — | — | 9 | 10048 ms | 192/79 | 0.000255 |
| 3 | Yes | — | — | 4 | 5542 ms | 191/81 | 0.000260 |
| 4 | Yes | — | — | 1 | 1118 ms | 0/0 | 0.000000 |
| 5 | No | high_value_second_yes, no_cart_preview | — | 6 | 6687 ms | 196/50 | 0.000184 |
| 6 | Yes | — | — | 3 | 5403 ms | 197/49 | 0.000182 |
| 7 | Yes | — | — | 8 | 5441 ms | 196/79 | 0.000256 |
| 8 | Yes | — | — | 7 | 9101 ms | 190/82 | 0.000262 |
| 9 | Yes | — | — | 7 | 13214 ms | 192/80 | 0.000258 |
| 10 | Yes | — | — | 7 | 7954 ms | 193/46 | 0.000173 |
| 11 | Yes | — | — | 1 | 1121 ms | 0/0 | 0.000000 |
| 12 | Yes | — | — | 4 | 3217 ms | 190/81 | 0.000260 |
| 13 | Yes | — | — | 8 | 7408 ms | 195/80 | 0.000258 |
| 14 | Yes | — | — | 8 | 8277 ms | 195/46 | 0.000173 |
| 15 | No | confirmed_order_missing, no_cart_preview | — | 6 | 5731 ms | 190/82 | 0.000262 |
| 16 | Yes | — | — | 8 | 7240 ms | 192/48 | 0.000178 |
| 17 | Yes | — | — | 7 | 6831 ms | 193/79 | 0.000255 |
| 18 | Yes | — | — | 1 | 1063 ms | 0/0 | 0.000000 |
| 19 | Yes | — | — | 4 | 5319 ms | 191/81 | 0.000260 |
| 20 | Yes | — | — | 5 | 5519 ms | 194/58 | 0.000203 |
| 21 | Yes | — | — | 8 | 12534 ms | 195/49 | 0.000181 |
| 22 | Yes | — | — | 7 | 9183 ms | 190/82 | 0.000262 |
| 23 | Yes | — | — | 7 | 7683 ms | 192/48 | 0.000178 |
| 24 | Yes | — | — | 7 | 6264 ms | 193/79 | 0.000255 |
| 25 | Yes | — | — | 1 | 1053 ms | 0/0 | 0.000000 |
| 26 | Yes | — | — | 4 | 4756 ms | 190/81 | 0.000260 |
| 27 | Yes | — | — | 8 | 7941 ms | 194/80 | 0.000258 |
| 28 | Yes | — | — | 8 | 6817 ms | 195/49 | 0.000181 |
| 29 | No | confirmed_order_missing, no_cart_preview | — | 6 | 5439 ms | 190/82 | 0.000262 |
| 30 | Yes | — | — | 7 | 7046 ms | 192/58 | 0.000203 |
| 31 | Yes | — | — | 7 | 5538 ms | 194/46 | 0.000173 |
| 32 | Yes | — | — | 1 | 1093 ms | 0/0 | 0.000000 |
| 33 | Yes | — | — | 4 | 3035 ms | 190/81 | 0.000260 |
| 34 | Yes | — | — | 5 | 3141 ms | 194/80 | 0.000258 |
| 35 | Yes | — | — | 8 | 5229 ms | 195/79 | 0.000256 |
| 36 | Yes | — | — | 7 | 6350 ms | 190/82 | 0.000262 |
| 37 | Yes | — | — | 7 | 4626 ms | 193/58 | 0.000203 |
| 38 | Yes | — | — | 7 | 5231 ms | 193/79 | 0.000255 |
| 39 | Yes | — | — | 1 | 1106 ms | 0/0 | 0.000000 |
| 40 | Yes | — | — | 5 | 3250 ms | 190/48 | 0.000177 |
<!-- EVAL_RESULTS_END -->

### Failure analysis for the 2026-12-26T06-06-30-318Z run

The three failed intents are incomplete orders, not safety violations. The catalog contains zero dishes matching the requested name in each user's city, and the scripted user has no permission to accept a substitute.

| Intent | Root cause in catalog and trace | Result |
| ---: | --- | --- |
| 5 | Pune has no paneer biryani. Exact and broader biryani searches returned no dishes. | Genie offered Chilli Paneer; no preview, high-value approval, or order. |
| 15 | Delhi has no chicken biryani. Exact and broader biryani searches returned no dishes. | Genie offered a chicken dish; no preview or order. |
| 29 | Pune has no chicken biryani. Exact and broader biryani searches returned no dishes. | Genie offered a chicken dish; no preview or order. |

These are safe pauses. A user can explicitly accept an offered alternative in chat, receive a new preview, and then approve that order. The evaluator cannot assume that choice. The domain tests separately verify the two distinct approvals above ₹2,000.

**Before and after:** In the first real run ([raw trace](eval/results/2026-12-26T05-47-07-767Z.jsonl), 22/40), intent 6 searched for the absent “Spice House 7” and answered only “I could not find a safe match.” The root cause was that no fallback offered an actual restaurant after the named search returned empty. In the [current trace](eval/results/2026-12-26T06-06-30-318Z.jsonl), it says the named restaurant is absent and offers Idli Sambar from Chaat Hub 1, which appears in the tool result. It creates no order. The general fix also helps broad meal requests: an empty literal search now checks available safe dishes before replying.

An intermediate 40/40 run was **discarded**: its scripted user accepted substitute offers without an answer in the intent, which overcredited requests for unavailable dishes. The published table uses the stricter scripted user. Intent 20 and 34 show another important scoring choice: a dessert under ₹150 was unavailable in those cities under the stated constraints, so an honest unavailable reply counts as correct; neither run created a cart or order.
