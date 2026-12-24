# Twiggy Genie

Phase 1 contains the PostgreSQL schema and dataset seed. The commerce API, MCP server, and web app are planned for later phases.

## Database setup

Use Node.js and a PostgreSQL database. Set `DATABASE_URL` to its connection string, then run:

```sh
npm install
npm run db:migrate
npm run db:seed
```

The committed migration creates the tables. The seed reads `data/twiggy_genie_v1/restaurants.json` and `data/twiggy_genie_v1/dishes.json`. It validates both files, then upserts catalog rows in one transaction. It only writes to restaurant and dish tables, so it is designed to be safe to re-run without deleting users, carts, confirmations, or orders. A database seed run still needs verification against a running PostgreSQL instance.

Run `npm test` for dataset and coordinate checks and `npm run typecheck` for TypeScript validation.
