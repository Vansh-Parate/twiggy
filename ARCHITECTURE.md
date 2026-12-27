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

## Phase 6: Web layout and account flow

- **What:** Build the web app with React, Vite 7, Tailwind 4, and one locally loaded DM Sans typeface. Use a roomy white desktop frame, soft rounded panels, thin borders, and a restrained warm orange accent. Keep messages in a left-aligned column, show tool calls as compact expandable rows, and put the cart in a receipt panel. On narrow screens, move the cart to a bottom dock and native dialog sheet. Include sign up, login, profile, and logout, with visible loading and error states.
- **Why:** The spacing and curves follow the approved reference while the ordering flow stays easy to scan. A native dialog provides focus handling for the mobile sheet. Vite 7 works with the repository's Vitest 3 version. Local font files avoid depending on a third-party font request at runtime.
- **Rejected:** A promotional dashboard or AI-themed hero, decorative gradients, avatar bubbles, a separate mobile cart page, and a Vite 8 upgrade that would force an unrelated test-runner migration.

## Phase 6: Streaming and live state

- **What:** Keep the existing Genie turn as the sole agent path and add a session-authenticated SSE response with live tool start/end events, then text chunks and final state. Add a scoped order-status SSE endpoint with an initial event, status-change notifications, a polling fallback, and a heartbeat. Store the most recent order id in Genie state so tracking resumes after a page reload. Compute cart ETA in the commerce domain and return it to REST and MCP clients.
- **Why:** The web app can show progress during a turn and current order status without copying commerce rules into React. Scope checks happen before opening an order stream. The saved order id lets the browser reconnect after refresh; the fallback catches events from another service process.
- **Rejected:** Browser-side ETA calculations, direct database access from the web app, a separate socket service, and treating a partial streamed reply as approval to place an order. Text chunks are sent after the agent finishes; tool progress is streamed as it happens.

## Phase 6 follow-up: Local Vite origin

- **What:** Allow the exact `127.0.0.1:5173` and `localhost:5173` browser origins for mutating API requests outside production. Keep the configured `WEB_ORIGIN` and same-origin checks; make Vite fail if port 5173 is occupied.
- **Why:** The development proxy retains the browser's Vite Origin header, so signup was rejected without manual configuration. A fixed port makes the local allowlist predictable.
- **Rejected:** Disabling origin checks, allowing arbitrary localhost ports, or requiring every developer to set `WEB_ORIGIN` for the documented local setup.

## Phase 6 follow-up: Account validation feedback

- **What:** Carry safe Zod validation paths and messages from the identity service through the API to the React account form. Show errors beside the corresponding inputs and mark them with `aria-invalid`.
- **Why:** A generic `INVALID_INPUT` response did not tell people what to correct during signup. The domain schema remains the source of validation truth, and the browser only displays its results.
- **Rejected:** Copying the full server validation rules into React or returning submitted values in error responses.

## Phase 6 follow-up: Model setup errors

- **What:** Require an explicit provider, model, and matching key before Genie calls the AI SDK. Return a safe configuration error to the chat stream and log only the error name and status for other failures.
- **Why:** The existing Google key alone did not select a provider or model, and a generic stream error hid the missing setting.
- **Rejected:** Picking a model silently in code, exposing raw provider error text to the browser, or printing credentials in server logs.
- **What:** Configure the local Google key with `gemini-3.5-flash-lite` after a live planning request to `gemini-2.5-flash` returned 404 and a request to `gemini-3.5-flash-lite` returned a valid food plan.
- **Why:** The older model was unavailable for this key, while the newer model completed the exact structured planning path Genie uses.
- **Rejected:** Claiming the key or model worked from documentation alone, or adding an unverified automatic model fallback.

## Phase 6 follow-up: Alternative consent and chat scrolling

- **What:** Save the offered safe dish id in the locked per-user Genie state. A new “yes” to that offer adds the dish through MCP and produces a fresh server preview; only a later “yes” after that preview can place the order. A different user message clears the offer. Limit the chat frame to the viewport and scroll the conversation element directly as messages arrive.
- **Why:** Previously the offer existed only as reply text, so Genie forgot it and treated “yes” as an empty-cart order confirmation. The existing `scrollIntoView` could move the whole page instead of the chat. Persisting the dish id preserves the choice across requests while the domain still rechecks food safety before adding it.
- **Rejected:** Treating acceptance of a suggested dish as consent to place an order, parsing the dish id back out of assistant prose, or using whole-page scrolling for new messages.

## Phase 7: Reproducible evaluation

- **What:** `npm run eval` creates a temporary PostgreSQL schema, applies the real migrations, seeds the unchanged catalog, and serves the real Express/MCP/Genie path locally. Each of the 40 intents signs up a fresh user. The runner records every turn, MCP trace, database snapshot, provider token count, and check in JSONL, then writes a README table.
- **Why:** Isolated users and a disposable schema keep evaluation repeatable without altering the application's data. Database rows and tool traces are stronger evidence for diet, allergens, totals, and consent than a language-model judgment. Provider usage supports a labeled price estimate; it is not an invoice.
- **Rejected:** Reusing one account, substituting canned model replies, judging outcomes with another LLM, inventing token counts, or silently treating the missing `Spice House 7` as a real restaurant.
- **What:** The scripted user says yes only after a preview when an intent requests a confirmed order, plus a second yes for an expected high-value approval. It does not answer substitute offers without an explicit answer in the intent. The scorer accepts an honest unavailable result when exact constrained searches return no safe item, and accepts a named safe alternative present in the tool trace. Genie checks a clearly named restaurant even if the planner asks which dish to order.
- **Why:** Unavailable catalog items must be reported honestly, while a recommendation from a named restaurant requires first checking that restaurant. A generic scripted yes to a substitute would make an unrelated dish look like a successful order.
- **Rejected:** Automatically accepting offered alternatives, requiring a preview for a dish that does not exist within the user's constraints, counting any vague apology as a safe alternative, or special-casing intent text in the ordering logic.
- **What:** For an unavailable named food, offer a safe dish only when a meaningful food word finds it; try the last food word first. For a missing restaurant, offer a real available restaurant. If no related food is found, state the requested item is unavailable.
- **Why:** An arbitrary safe item can still be a poor answer to a specific request, such as offering a savoury snack for dessert.
- **Rejected:** Choosing the first unrelated safe dish solely to produce a cart preview.

## Order tracking follow-up: Visible progress and ETA

- **What:** Save the server-calculated delivery estimate on each new order and include it in the authenticated REST, MCP, Genie, and SSE order responses. Show a prominent order card above the chat with five status stages, a progress bar, and a minute countdown. The mobile card keeps the current status visible and expands to show all stages. Restore the card from the saved last order id after reload.
- **Why:** The previous thin status row was easy to miss, and the cart ETA disappeared when placement cleared the cart. A persisted timestamp lets the countdown resume without model input or browser-side distance calculations. SSE status events remain the authority for delivered and cancelled states.
- **Rejected:** Keeping ETA only in React memory, inventing a time from the displayed stage, or letting an estimated countdown override a delivered or cancelled event. Existing orders without the new timestamp show ETA unavailable.

## Restaurant browsing follow-up: Safe cards and illustrative photos

- **What:** Treat clear requests to browse restaurants as a distinct Genie action. Genie calls the existing authenticated `search_restaurants` MCP tool, returns a short structured list of safe options, and leaves the cart untouched. A card Add button sends a dish id as a user action through Genie; Genie calls `add_to_cart` and `preview_order` over MCP, then waits for a separate confirmation to place the order.
- **Why:** The earlier planner could treat “what restaurants are available?” as a clarifying question and echo it without searching. A code-level browsing route makes the action reliable. Structured results make restaurant cards possible without interpreting model prose or duplicating domain safety rules in React.
- **Rejected:** Letting the model invent restaurant cards, accepting prices or safety claims from the browser, calling the commerce database directly from Genie, or treating Add as order consent.
- **What:** Generate one original food photo for each cuisine present in the unchanged dataset and keep the images in `web/public/food/`. Label them illustrative on cards. Use the existing Twiggy palette and a horizontal card layout on mobile.
- **Why:** The dataset has no image URLs. Cuisine imagery gives the chat visual variety while the restaurant and dish facts still come from MCP.
- **Rejected:** Reusing the reference app's imagery, copying arbitrary web photos without rights or provenance, and presenting a generic category photo as the exact dish being sold.
- **What:** Serve the generated illustrations as quality-82 JPEGs, with lazy loading on the cards. Keep the generated source PNGs outside the web build.
- **Why:** The eight web images total about 2 MB as JPEGs versus about 20 MB as PNGs, while remaining clear at card size.
- **Rejected:** Shipping the full-size PNGs to every browser or relying on third-party image hosts.

## Dish choices and order layout follow-up

- **What:** Treat requests to see or search dish options as browsing. Return several safe matching restaurants through the existing MCP search and the same cards; keep explicit ordering requests on the direct add-and-preview path.
- **Why:** Browsing should let the user choose a restaurant, while an explicit order request can still move straight to a preview. The domain service remains responsible for diet, allergy, availability, and price checks.
- **Rejected:** Picking the first match for an exploratory search or creating a separate catalog query in the web app.
- **What:** Include the restaurant name from `viewCart` in REST and MCP cart output, show it in the receipt, and include it in Genie’s preview message.
- **Why:** The one-restaurant cart rule makes this a single value, and reading it from the catalog keeps both displays correct after refresh or a direct Genie add.
- **Rejected:** Trusting a restaurant name sent by the browser or keeping it only in temporary chat state.
- **What:** Place the desktop order card below the cart with a vertical stage list. Keep the existing mobile tracking card. Hide the card rail’s scrollbar while preserving horizontal scroll and keyboard focus.
- **Why:** The order stages fit the desktop sidebar, and the next clipped restaurant card still signals more choices.
- **Rejected:** Changing the mobile tracking layout or removing horizontal scrolling from the restaurant cards.
- **What:** Move the order card back above the chat on all screen sizes. Show its current status, ETA, and slim progress bar while collapsed; a native details control reveals the order reference and complete stage list.
- **Why:** The desktop sidebar placement was harder to notice and took space below an empty cart. A compact chat header keeps the latest status visible without taking much conversation height.
- **Rejected:** Keeping the sidebar placement, showing all five stages at all times, or using a custom dropdown state for a simple disclosure.
- **What:** Tighten the collapsed order card further by removing its eyebrow and reducing padding and progress spacing. Add a plus button and an icon-only dustbin button to each receipt item on desktop and mobile, with text labels for assistive technology.
- **Why:** Current status and ETA remain visible with less height, while cart editing is available where users review the order.
- **Rejected:** A visible “Remove” label, a confirmation dialog for a reversible cart edit, or an icon without an accessible name.
- **What:** Send receipt edits as typed Genie actions through the existing `add_to_cart` MCP tool: quantity one increments, zero removes. Invalidate the prior Genie approval and request a new preview for a nonempty cart.
- **Why:** Genie and the receipt then share the same cart and confirmation state, and the domain still checks availability, diet, allergens, and totals.
- **Rejected:** Editing only browser state, adding another MCP tool, or changing the cart through REST while leaving Genie’s preview state stale.
- **What:** Reuse the existing cuisine illustration as a 36 px thumbnail beside the cart’s restaurant name on desktop and mobile. `viewCart` returns the restaurant cuisine it already reads, and both card components use one small image map. The cart labels the thumbnail illustrative.
- **Why:** The image gives the receipt a visual anchor without implying the generated cuisine photo shows the exact dish or adding another database lookup.
- **Rejected:** Repeating the thumbnail on every dish row, guessing an image from a dish name, or accepting an image path from untrusted catalog text.
