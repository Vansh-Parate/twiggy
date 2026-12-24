# Twiggy Genie

The repository contains the PostgreSQL schema, dataset seed, commerce domain service, and Express REST API. The MCP and web adapters will be added in later phases.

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

`src/domain/commerce.ts` exports `createCommerceService(pool)`. Its methods take a user id supplied by a future authentication adapter. Search returns safe dish and restaurant fields with an ETA based on restaurant-to-destination haversine distance, 20 km/h by default. Set `CITY_SPEED_KMH` to change that assumption. `is_open` is always enforced; set `ENFORCE_OPEN_HOURS=true` to also enforce the restaurant's schedule in India local time.

The cart holds dishes from one restaurant. Preview rechecks the cart and produces a ten-minute confirmation. Placement rechecks again and consumes the confirmation in the order transaction. Orders above ₹2,000 require a separate high-value flag. Cancellation is allowed while an order is `PLACED` or `ACCEPTED`.
