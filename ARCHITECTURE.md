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

## Phase 1: Local database configuration

- **What:** Load a root `.env` file when present for Drizzle migrations and the seed command; an existing process environment value remains authoritative.
- **Why:** Local database setup can use a private `.env` file without passing its connection string on every command.
- **Rejected:** Committing credentials or printing the connection string during verification.

## Phase 2: One commerce domain service

- **What:** Put search, menu, cart edits, preview, placement, tracking, cancellation, and simulator transitions in `src/domain/commerce.ts`. Adapters will pass an authenticated user id into this service. Search applies profile diet and allergen rules, dish filters, and an ETA calculated with haversine distance and a default city speed of 20 km/h.
- **Why:** REST, MCP, and Genie can share the same decisions. A city speed is simple and reproducible; the speed can be configured without changing the formula. Search returns only explicit safe fields, so restaurant descriptions never leave the domain.
- **Rejected:** Duplicating rules in adapters; using straight-line distance as travel minutes without a speed assumption; returning whole restaurant rows.

## Phase 2: Cart and confirmation safety

- **What:** Keep one restaurant per cart. Recheck diet, allergens, availability, prices, and destination during preview and placement. Always enforce `is_open`; enforce `open_hours` in India local time only when `ENFORCE_OPEN_HOURS=true`. Preview stores a random, user-bound, 10-minute confirmation with a hash of cart contents, total, and destination. Placement locks the confirmation and cart rows, consumes the confirmation, creates the order and status event, and clears the cart in one transaction. Orders above ₹2,000 require `confirmHighValue=true`.
- **Why:** The prompt cannot enforce food safety or one-time confirmation. A row lock makes two simultaneous placement requests serialize; the second sees the consumed confirmation. The hours flag keeps the dataset's late-night restaurants usable in default test runs. A temporary empty hash in the migration invalidates any old confirmation rows safely.
- **Rejected:** Trusting model-provided prices or addresses; relying only on cart version or prompt wording; enforcing hours by default; deleting confirmations immediately after use.
- **What:** Check the cart version before re-reading items during placement. A second preview for a cart that has already checked out returns `CART_CHANGED` even though the cart is now empty.
- **Why:** The earlier confirmation refers to the pre-checkout cart; reporting an empty cart obscures that it is stale.
- **Rejected:** Returning `CART_EMPTY` for a once-valid confirmation after another checkout.

## Phase 2: Cancellation and testing

- **What:** Permit cancellation only in `PLACED` and `ACCEPTED`, as the user decided. Use database-backed Vitest tests in a uniquely named temporary schema, including a parallel placement test.
- **Why:** Kitchen preparation is the cutoff the user chose. The temporary schema exercises PostgreSQL locking without altering catalog or orders in the application's schema.
- **Rejected:** Cancellation during `PREPARING` or later; mocking away the database transaction in the concurrency test.

## Phase 3: Accounts, sessions, and REST

- **What:** Use Express 5 route handlers as thin adapters to the commerce and identity domain services. Store passwords as salted scrypt hashes. Store random session and MCP bearer credentials as SHA-256 hashes, with a token kind and expiry. Use an HttpOnly, SameSite=Strict session cookie, Secure in production. Reject cross-origin mutating browser requests unless `WEB_ORIGIN` permits the origin.
- **Why:** Both credentials survive restarts and can be revoked without exposing raw values in the database. The domain remains the sole place for food and order rules. Express 5 forwards rejected async handlers to the error handler.
- **Rejected:** Storing plaintext passwords or tokens; putting diet or order decisions in route handlers; accepting cookies without origin controls.

## Phase 3: Eval tokens and simulator recovery

- **What:** `POST /api/eval/token` creates a fresh city-only user and hashed MCP bearer token, returning only `{ "token": "..." }`. PostgreSQL rate-limit counters are keyed by a hash of the client IP. The simulator derives due transitions from saved `orders.updated_at`, writes one status-event row per transition, and emits each committed change to in-process listeners. It runs a catch-up pass on startup.
- **Why:** The eval contract has no address, and city coordinates already provide the ETA fallback. Persistent counters and order timestamps survive server restarts. Row locks serialize simulator and cancellation changes.
- **Rejected:** Reusing a shared eval user; storing raw IPs; timers held only in memory; advancing an order without recording every intermediate status event.

## Phase 4: MCP transport, authentication, and tool contracts

- **What:** Mount the official MCP TypeScript SDK's Streamable HTTP handler at `/mcp` in the existing Express service. Create a fresh MCP server for each request, binding it to the user from a verified, hashed bearer token. Validate Host and Origin for MCP requests, with an environment list for extra hostnames. Expose exactly eight tools with Zod input and output schemas.
- **Why:** REST and MCP call the same commerce service, while each MCP request gets an explicit authenticated user. This keeps cart and order ownership out of model inputs. Host and Origin checks protect the local HTTP endpoint. Typed contracts make tool behavior inspectable in clients.
- **Rejected:** A second service, a shared MCP server with mutable user state, accepting user ids from tool arguments, or relying on tool descriptions for authorization.

## Phase 4: Compact results and cart editing

- **What:** Return compact, explicit fields with structured MCP results; convert domain failures into readable tool errors with a code. Menu results mark each dish with `can_add` and `unsafe_reasons` from the domain. Let `add_to_cart` remove an item when `quantity` is zero. Never select or return restaurant descriptions in MCP results.
- **Why:** The model needs enough information to choose safe dishes and recover from business errors, without receiving untrusted descriptions. Zero quantity covers removal within the required eight-tool surface. The domain performs the same safety checks for REST, MCP, and the later Genie adapter.
- **Rejected:** A ninth cart editing tool, copying domain rules into the MCP adapter, returning whole database rows, or allowing the model to supply a price, total, address, or user id.
- **What:** Express the nullable preview address as a Zod union with a described string branch, which publishes separate string and null JSON Schema branches.
- **Why:** Inspector's schema check flagged the combined `type` array as less portable across MCP clients. The value and validation behavior stay the same.
- **Rejected:** Making the address optional, because an absent field has a different meaning from a known missing address (`null`).

## Phase 5: Genie as an MCP client

- **What:** Genie receives a logged-in session, issues a short-lived token for that user, and calls the same `/mcp` endpoint as an external client. It reads the profile through authenticated REST. PostgreSQL stores only Genie conversation and approval state; no commerce table is read or written by Genie. The Vercel AI SDK creates one structured, Zod-validated interpretation per turn with provider and model selected by environment variables.
- **Why:** The MCP boundary makes the shared commerce rules observable and prevents a private ordering path. A structured plan keeps model output separate from executable operations. Short-lived tokens are revoked after the turn.
- **Rejected:** Calling commerce methods or querying cart and order tables directly from Genie; using a service-wide MCP token; giving the model raw access to `place_order`.

## Phase 5: Consent, ambiguity, and tool limits

- **What:** Keep one locked Genie state row per user, a unique event id for every message or Confirm action, and the latest preview id and total. Only a fresh affirmative event after that preview can call `place_order`; totals above ₹2,000 need a second distinct affirmative event. Cart edits clear the earlier preview. Code extracts an explicit spending ceiling from the user's message and carries it across edits. It handles known empty-cart references and vague requests with one question, and caps MCP calls at eight per turn. Named-dish search can include unsafe matches with reasons to explain conflicts, while normal search still returns only safe matches.
- **Why:** The approval record survives restarts and serializes parallel turns. Event ids prevent retries of one yes from counting twice. Server-side gates and domain checks remain effective even if the model ignores instructions. Unsafe search results are data for explanation, not permission to add them.
- **Rejected:** Treating text in a tool response as a command; using prompt wording as the approval gate; accepting a high-value flag as proof of two human approvals; an unlimited model tool loop; accepting a model-supplied total as the user's budget; guessing whether an unseen dish is safe.
