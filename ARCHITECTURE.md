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

## Good-to-have follow-up: Streaming, past choices, and status in chat

- **What:** Stream tool events immediately and stream a short model-written introduction only for browse cards through AI SDK `streamText`. Keep safety, price, preview, and order wording in code. Reject a model introduction that makes factual claims, asks a question, or fails; clear partial text and use the code-owned introduction. Record provider-reported token usage for both model calls.
- **Why:** Browse replies can appear as the model produces them, while MCP and the commerce domain remain the source of restaurant facts and order decisions. A second model call costs time and tokens, so it is limited to browse replies.
- **Rejected:** Splitting a finished reply into artificial chunks, streaming model-written prices or safety claims, and passing untrusted catalog descriptions to the narrator.
- **What:** Add `previously_ordered` to the existing authenticated search tool. Read non-cancelled order items for that user, rank by ordered quantity, and apply current diet, allergy, and restaurant checks before offering one past choice. A yes adds and previews it; only another yes after preview can place an order.
- **Why:** Past orders already hold the needed preference signal, and the existing search tool keeps Genie on its MCP path without a ninth tool or a separate preference table.
- **Rejected:** Inferring a favorite from chat text, trusting a stale order snapshot as currently safe, adding a ninth MCP tool, or sharing choices across users.
- **What:** Append authenticated SSE status events to the chat as deduplicated status rows. Rebuild them from the order event history in the stream's initial payload after reload, alongside the compact tracking card.
- **Why:** Status changes are visible in the conversation without another model call, while the order simulator and saved events remain authoritative.
- **Rejected:** Asking the model to paraphrase status, duplicating rows on reconnect, or using only browser memory for restored status.
- **What:** Route an explicit “order from/at [restaurant]” request through the named restaurant search even when the planner labels the message as browsing or asking.
- **Why:** A live evaluation showed the planner can classify such a request as browsing, which previously dropped the restaurant name and returned unrelated cards. The named search can state that the restaurant is absent and offer a real alternative.
- **Rejected:** Relying on the planner label alone or adding a special case for the missing dataset restaurant.
- **What:** Treat a meal request stated through dietary needs as actionable even when the planner labels it as a question. Search with the authenticated profile's diet and allergens, add a safe match, and preview it.
- **Why:** A live evaluation showed “Jain, gluten-free food” could be classified as too vague despite specifying a clear food need. The domain still decides which dishes meet the stored profile.
- **Rejected:** Asking for a cuisine as the only response to a clear dietary meal need or treating model classification as the safety check.

## Bonus follow-up: Starter prompts and focused tracking

- **What:** Show two compact prompt buttons above the composer when the cart is empty and no preview is pending. Choose breakfast, lunch, snack, or dinner from India local time, with the saved budget when positive. Use the authenticated REST search with `previously_ordered=true` to show “Order my usual” only when a past dish is currently safe; otherwise show “Browse restaurants.” A tap sends an ordinary Genie message.
- **Why:** The prompts make the first action easier without adding a tool or making a browser-side food decision. Genie and the commerce domain still check the choice and require a preview and a separate order confirmation.
- **Rejected:** Guessing current weather without a live source, inventing a favorite from chat history, showing “my usual” when no safe past choice exists, or allowing a prompt to place an order directly.
- **What:** Keep live SSE order updates in the compact tracking card above the conversation and remove duplicate status lines from the transcript.
- **Why:** The card already makes current status and ETA visible, and repeating each change in the chat adds noise.
- **Rejected:** Removing live tracking, relying on the model to report status, or keeping the same update in both locations.

## Bonus: Group orders from a shared link

- **What:** Start a group from a host's nonempty personal cart, selecting its restaurant and moving those items into a separate group draft. Friends sign in through a random, 7-day invite link. Store only the link's SHA-256 hash, and let the host replace or disable it. Members can view the draft and edit only their own quantities; the host alone previews and places the combined order through authenticated REST routes and the commerce domain.
- **Why:** Separate group items preserve the one-cart-per-user and authenticated cart/order scope rules. The shared link grants membership, while the session identifies each contributor. One restaurant and one host destination keep ETA and checkout unambiguous. The original eight MCP tools remain stable for external clients.
- **Rejected:** Letting a friend mutate the host's private cart, using the link alone as a login, accepting a user id or total from the browser, or adding a ninth MCP tool.
- **What:** Lock the group draft for edits, preview, and placement. Recheck each contributor's current diet and allergens, restaurant availability, prices, and the host's destination. Bind a 10-minute group confirmation to the host, draft version, items, total, and destination; consume it in the same transaction that creates the host-owned order. Require an extra high-value confirmation above ₹2,000. A draft edit invalidates the prior preview.
- **Why:** Concurrent friends can edit without lost draft versions, and two simultaneous placement requests can create only one order. The existing order simulator tracks the resulting host-owned order. Friends see that the host placed it, while only the host can read its order status.
- **Rejected:** Trusting the browser's displayed total, sharing an order id as access to another user's order, or treating the invite link as order consent.
- **What:** Snapshot each group line's unit price and the group total when placement commits; keep showing those amounts on the placed group page.
- **Why:** Menu prices can change after checkout, but the receipt should match the host-owned order that was actually placed.
- **Rejected:** Recalculating a placed group's total from today's menu prices or letting friends query the host's order row to recover its total.

## Bonus: Voice and Hinglish

- **What:** Use browser speech recognition to fill the editable composer and browser speech synthesis to read only completed Genie replies. Offer English and Hinglish speech modes, a microphone stop control, and an explicit read-aloud toggle.
- **Why:** Voice follows the same submitted-message path as typing, preserving the existing preview and fresh-confirmation checks. Browser APIs need no audio service or stored recording. Unsupported browsers retain typed chat; the UI says browser speech processing may occur outside Twiggy.
- **Rejected:** Auto-sending recognition results, speaking tool traces or partial order facts, recording audio on our server, or making speech a requirement to order.
- **What:** Initially accepted a presentation-only `reply_style` in Genie turns, recognized common standalone Hinglish assent and quantity and spending expressions in code, and provided code-owned Hinglish preview, high-value, and key clarification wording. The selector and `reply_style` were later removed in favor of automatic detection below. Teach the structured planner to interpret Hinglish food requests.
- **Why:** “Haan” still has to arrive as a distinct user turn after a valid preview, and the second assent for orders above ₹2,000 remains a separate turn. The commerce domain and MCP contract stay unchanged.
- **Rejected:** Letting the model decide whether a spoken phrase authorized placement, translating order facts with a second model call, or adding voice fields to MCP tools.
- **What:** Remove the language selector and infer Hinglish reply style from the submitted text; use the previous Genie reply for style continuity through a confirmation or card action. Keep the browser recognizer at `en-IN` and the transcript editable.
- **Why:** A typed or dictated request can switch languages without an extra setting, while confirmations stay bound to the same server preview. Browser speech recognition has no reliable mixed-language auto-detection guarantee.
- **Rejected:** Claiming that Web Speech API auto-detects spoken English and Hindi, or using the model to authorize a confirmation.
- **What:** Use Lucide React for existing small action icons, Radix Dropdown Menu for audio options, and Radix Select for city and diet on signup and profile. Keep the current spacing, rounded surfaces, and labels.
- **Why:** The icon set is consistent and the dropdowns provide keyboard navigation and focus handling without custom menu code. The production JavaScript grew from about 107 KB to 154 KB gzipped in the measured builds; this is the cost of the primitives and icons.
- **Rejected:** Hand-drawn icon SVGs and text glyphs for actions, or building dropdown interaction ourselves.

## Follow-up: Group navigation and theme

- **What:** Keep **Group order** visible in the navbar. Before a group exists, show a short start guide and a route back to dish browsing; keep actual group creation in the nonempty cart. The empty cart also names that step.
- **Why:** The group feature is discoverable before checkout without creating a draft from an empty cart. After creation, the same navbar item opens the active group.
- **Rejected:** Hiding the nav item until creation or silently moving cart items when the user clicks navigation.
- **What:** Add a light/dark icon toggle on account and signed-in screens. Store the choice in browser local storage, apply it to the document, and use dark surfaces across chat, receipts, group pages, forms, and portalled menus.
- **Why:** Theme choice follows the user across page reloads and keeps the existing layout and accent. A small startup script applies the saved choice before React loads to avoid a light flash.
- **Rejected:** Switching only the page background, storing theme in the user profile, or adding theme controls to ordering APIs.
- **What:** Refresh saved Genie history when chat mounts after a navbar visit, unless a new turn has already started.
- **Why:** Moving to the group guide and back should restore the conversation without overwriting an in-progress streamed reply.
- **Rejected:** Relying on the original account snapshot after navigation or keeping every page mounted only to preserve chat text.
- **What:** Default to dark when no browser theme preference exists, while honoring a previously saved light choice.
- **Why:** The dark theme is the requested starting appearance, and a user's manual change should survive reloads.
- **Rejected:** Overwriting saved light preferences whenever the app starts.

## Submission documentation and repository cleanup

- **What:** Put the quick start, architecture flow, feature overview, MCP walkthrough, and evaluation summary near the top of the GitHub README. Use native Markdown links, a Mermaid diagram, and expandable `<details>` sections for longer guidance and the 40-intent table. Keep the measured values and raw trace links, and update the eval report writer to preserve the disclosure layout on later runs.
- **Why:** A reviewer can find the run commands and safety design quickly while still opening the full evidence and integration steps. GitHub renders these elements without a separate site or client script.
- **Rejected:** A custom HTML/CSS/JavaScript README UI that GitHub would not reliably render, and replacing the measured evaluation table with static claims or badges.
- **What:** Remove five superseded December 26 raw traces, retain the latest run and three before/after evidence traces, and ignore editor/OS clutter, logs, and TypeScript build metadata. Keep the provided dataset, migrations, tests, and illustrative web assets.
- **Why:** The submitted repository stays smaller while every README result and root-cause link still has its underlying trace. `.gitignore` prevents new temporary files; tracked historical traces required explicit removal.
- **Rejected:** Ignoring all evaluation traces, which would leave future README links pointing at uncommitted files, and deleting any supplied dataset or migration files.

## Vercel deployment

- **What:** Build the React app as static files and export the existing Express application from one Vercel Function. Route `/api/*` and `/mcp` to that Function, keeping web requests on one origin. Genie uses the deployment URL for its HTTP MCP calls.
- **Why:** The existing REST, MCP, and Genie adapters still use the same commerce service, while Vercel can serve the Vite build and Express from one project.
- **Rejected:** A second backend project with cross-origin session cookies, or a Genie shortcut around MCP. The local listener has a separate filename so Vercel does not detect it as the deployed Express entry.
- **What:** Reconcile due order transitions from PostgreSQL on order requests and during order SSE polling. Keep the existing interval simulator for the local long-running server.
- **Why:** A Function instance cannot own a reliable permanent timer. Saved timestamps make the next request catch up after idle time, and database polling lets an SSE connection see changes made by another instance.
- **Rejected:** Starting the local simulator in a Vercel Function or relying on an in-memory event emitter across Function instances.
- **What:** Add the configured Genie MCP host and Vercel deployment hosts to the MCP host allowlist, while preserving the bearer-token check. Prefer an explicit public `GENIE_MCP_URL` when a generated deployment URL has Vercel protection.
- **Why:** The hosted Genie calls its own `/mcp` endpoint over HTTPS; allowing only localhost rejected the call before any commerce tool ran. Deployment protection can also reject server-to-server fetches before Express sees them.
- **Rejected:** Removing MCP host validation or bypassing MCP with a direct database call from Genie.

## Mobile receipt and preview imagery

- **What:** Render the mobile cart dock inside the chat panel before the composer, while keeping the desktop receipt in the workspace sidebar. Let the conversation be the flexible scroll area.
- **Why:** A fixed bottom offset cannot track the changing height of prompts, composer, speech controls, and mobile safe areas; normal layout keeps the dock and composer separate at each viewport height.
- **Rejected:** Increasing the fixed offset for one phone size or adding JavaScript measurements for a simple layout relationship.
- **What:** Show a compact illustrative cuisine image beside a direct order preview using the refreshed cart's restaurant cuisine and items. Browse replies continue to show the larger restaurant cards.
- **Why:** Direct ordering skips the browse-card response, so it previously showed no image in chat even though the receipt had a thumbnail. The photo remains clearly labelled as illustrative and no image source is taken from untrusted menu text.
- **Rejected:** Pretending a cuisine image depicts the exact dish or adding a photo URL to model tool output.

## Compact mobile account form and group controls

- **What:** Put the account theme toggle in the same header row as the wordmark. On mobile, reduce form spacing, keep city and diet in a two-column row, and hide the large introduction while signing up.
- **Why:** The previous absolute theme position drifted from the card, and the full introduction plus loose form spacing forced a normal phone viewport to scroll before reaching Create account. Errors may still expand the form when the user needs to read them.
- **Rejected:** Fixing the toggle with another pixel offset, hiding required profile fields, or shrinking input and button targets below a useful touch size.
- **What:** Align group item quantity buttons to the right beneath the line price and center their icons with CSS grid in equal-size touch targets.
- **Why:** The controls previously stretched across a full row while sitting at its left edge, which made them look detached from the item price and left the glyphs visually uneven.
- **Rejected:** Using text glyphs in place of the existing Lucide icons or absolute positioning inside each item row.
- **What:** Apply a compact signup card layout on desktop too, with city and diet sharing a row and shorter card, field, and section spacing. Keep the desktop introduction visible.
- **Why:** The signup form previously stacked every field with generous spacing, which could push the submit button below the fold at ordinary laptop heights.
- **Rejected:** Removing required fields or hiding the desktop introduction to solve a form spacing problem.

## Supplied Twiggy logo

- **What:** Use the supplied `data/logo.png` in the web wordmarks, browser icon, touch icon, and link-preview metadata. Serve one copy from `web/public/logo.png` and crop its outer whitespace with CSS at wordmark size.
- **Why:** The same user-provided identity appears in the app and browser surfaces without redrawing its artwork. Keeping the source file in `data` preserves the supplied asset.
- **Rejected:** Continuing to use the CSS letter badge and an unrelated generated mark in the launch video.

## Twiggy launch film

- **What:** Build the launch film in a separate `twiggy-hook` copy of the video skill template. Use the supplied logo, site palette and font, and screenshots captured in a fresh visible Edge session after the user signs in. Keep session state in memory and leave generated brand assets ignored.
- **Why:** The separate workspace avoids adding Remotion dependencies to the commerce app, and the visible browser captures the real authenticated UI without exporting or persisting login cookies.
- **Rejected:** Capturing the login screen with an unauthenticated headless browser, saving browser session state, or committing screenshots and generated brand assets to the public repository.

## README launch video

- **What:** Show a looping GIF preview in the root README, linked to the committed MP4. Allow only the MP4 and preview GIF through the film workspace's ignore rules.
- **Why:** GitHub removes HTML `<video>` elements from repository README rendering, while Markdown image syntax displays animated GIFs inline. The MP4 remains available to download; the preview is silent.
- **Rejected:** An HTML video player, which GitHub does not render in repository README files, and a still poster, which would not show the clip's motion.
