# Twiggy Genie

The repository contains the PostgreSQL schema, dataset seed, commerce domain service, Express REST API, MCP server, and Genie agent endpoint. The web app will be added in a later phase.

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

Genie asks one question for a vague request or an empty-cart reference such as “make it two.” It can change a single cart item's quantity and swap it for a safe, less spicy dish at the same restaurant. An explicit spending ceiling such as “under ₹600” is read from the user's message and kept across edits. After every cart change Genie requests a new server preview; if preview fails, it reports why and blocks placement. A new “yes” message or Confirm action after a successful preview is required to place an order; above ₹2,000 it asks for a second distinct yes. An edit invalidates the earlier Genie approval. Calls to MCP are capped at eight per turn. The model never receives the `place_order` operation; code alone decides when to call it.

The code tests use a controlled planner and a mock AI SDK model; they exercise real HTTP, MCP, and PostgreSQL behavior without claiming live provider results. Semantic interpretation by a configured provider still needs live evaluation. Genie currently returns a complete response; the web app and streaming interface are later work.

### Guarantees for external MCP clients

The MCP server enforces per-user auth and cart/order scope, diet and allergen rules, restaurant availability, server-calculated totals and destination, a valid one-use preview confirmation, and a `confirm_high_value` flag for orders above ₹2,000. It does not verify that an external client showed the preview or got a new human yes. An external client can set `confirm_high_value: true` without a second human approval. Genie’s one-question behavior, multi-turn editing, and per-turn call limit apply only to Genie. Restaurant descriptions are never in MCP tool output; clients must still treat returned names and other catalog text as untrusted data.
