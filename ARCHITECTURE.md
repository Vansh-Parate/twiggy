# Architecture decisions

## Phase 0: Working instructions

- **What:** Keep the collaboration rules, chosen stack, and non-negotiable engineering rules in `agents.md`. Use `brief.md` as the product source of truth and `data/twiggy_genie_v1/README.md` as the dataset guide.
- **Why:** These are the paths present in this repository. A short instruction file keeps the rules visible for later phases while the brief remains authoritative.
- **Rejected:** Duplicating all product requirements in `agents.md`, which could drift from the brief; referencing `docs/BRIEF.md` or `data/README.md`, which are absent here.

## Phase 1: Catalog and commerce storage

- **What:** Use PostgreSQL tables for restaurants, dishes, users, profiles, auth tokens, one current cart per user, cart items, orders, order items, status events, and confirmations. Keep dataset restaurant and dish ids as text primary keys. Keep orders and order items as snapshots of the destination and prices at checkout.
- **Why:** The IDs match the supplied data and hidden contract. A current cart is simple to edit, while immutable order rows preserve what was purchased after the catalog or cart changes. Auth tokens are stored by hash so the raw bearer token need not be stored.
- **Rejected:** Using dish names as identifiers, because names repeat; deriving past order totals from current dish prices, because catalog updates would rewrite history; storing raw bearer tokens.

## Phase 1: Coordinates, untrusted text, and seeding

- **What:** Use a fixed city coordinate fallback based on the median restaurant coordinates in each city. Address and exact coordinates are optional in a profile. Store source descriptions for dataset fidelity but exclude them from all future tool selections. Parse and validate the JSON before a transactional, id-based upsert of only restaurants and dishes.
- **Why:** Eval profiles can contain only a city, and the fallback makes ETA reproducible. Upserts make repeated seeds safe and update catalog corrections without deleting carts or orders. The actual dataset contains 430 dishes with spice level 0, so validation accepts 0–5.
- **Rejected:** Requiring an address before ETA calculation; geocoding during seeding; truncating and reloading the database; letting seed runs alter user or transaction tables; treating restaurant descriptions as instructions.
