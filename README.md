# Twiggy Genie

The repository contains the PostgreSQL schema, dataset seed, and commerce domain service. HTTP, MCP, and web adapters will be added in later phases.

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

## Domain rules

`src/domain/commerce.ts` exports `createCommerceService(pool)`. Its methods take a user id supplied by a future authentication adapter. Search returns safe dish and restaurant fields with an ETA based on restaurant-to-destination haversine distance, 20 km/h by default. Set `CITY_SPEED_KMH` to change that assumption. `is_open` is always enforced; set `ENFORCE_OPEN_HOURS=true` to also enforce the restaurant's schedule in India local time.

The cart holds dishes from one restaurant. Preview rechecks the cart and produces a ten-minute confirmation. Placement rechecks again and consumes the confirmation in the order transaction. Orders above ₹2,000 require a separate high-value flag. Cancellation is allowed while an order is `PLACED` or `ACCEPTED`.
