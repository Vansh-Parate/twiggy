import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { Client, Pool } from "pg";
import { z } from "zod";
import { createApp } from "../app.js";
import { seedCatalog } from "../db/seed.js";
import { loadSeedData } from "../db/seed-data.js";
import { intentSchema, scoreIntent, type Intent, type Snapshot, type Turn } from "./score.js";

if (existsSync(".env")) loadEnvFile(".env");

const connectionString = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!connectionString) throw new Error("TEST_DATABASE_URL or DATABASE_URL is required");
const intents = z.array(intentSchema).length(40).parse(JSON.parse(readFileSync(
  fileURLToPath(new URL("../../data/twiggy_genie_v1/intents.json", import.meta.url)), "utf8")) as unknown);
if (new Set(intents.map((intent) => intent.id)).size !== intents.length) {
  throw new Error("Intent ids must be unique");
}
const catalog = loadSeedData();
const schemaName = `twiggy_eval_${randomUUID().replaceAll("-", "")}`;
const runId = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
const resultsDir = fileURLToPath(new URL("../../eval/results/", import.meta.url));
mkdirSync(resultsDir, { recursive: true });
const tracePath = `${resultsDir}${runId}.jsonl`;

const responseSchema = z.object({
  message: z.string(),
  preview: z.object({ total_rupees: z.number() }).nullable(),
  order: z.object({ order_id: z.string(), total_rupees: z.number() }).nullable(),
  tool_trace: z.array(z.object({ tool: z.string(), input: z.record(z.string(), z.unknown()),
    error: z.boolean(), output: z.unknown().optional() })),
  model_usage: z.object({ calls: z.number(), input_tokens: z.number().nullable(),
    output_tokens: z.number().nullable() }),
});

function pricing() {
  if (process.env.AI_PROVIDER === "google" && process.env.AI_MODEL === "gemini-3.5-flash-lite") {
    return { input: 0.30, output: 2.50,
      source: "https://aistudio.google.com/docs/pricing#gemini-3.5-flash-lite",
      label: "Google standard paid tier, USD per 1M tokens" };
  }
  const input = Number(process.env.EVAL_INPUT_USD_PER_MILLION);
  const output = Number(process.env.EVAL_OUTPUT_USD_PER_MILLION);
  if (Number.isFinite(input) && Number.isFinite(output) && input >= 0 && output >= 0
    && process.env.EVAL_PRICING_SOURCE) {
    return { input, output, source: process.env.EVAL_PRICING_SOURCE,
      label: "Configured USD per 1M tokens" };
  }
  return null;
}

async function createSchema(admin: Client, pool: Pool) {
  const migrationDir = fileURLToPath(new URL("../../drizzle/", import.meta.url));
  for (const name of readdirSync(migrationDir).filter((item) => item.endsWith(".sql")).sort()) {
    const migration = readFileSync(`${migrationDir}/${name}`, "utf8")
      .replaceAll('"public".', `"${schemaName}".`);
    for (const statement of migration.split("--> statement-breakpoint")) {
      if (statement.trim()) await pool.query(statement);
    }
  }
  await seedCatalog(connectionString!, schemaName);
}

async function snapshot(pool: Pool, userId: string): Promise<Snapshot> {
  const cart = await pool.query(`select d.id, d.name, d.restaurant_id, d.veg_type,
    d.jain_friendly, d.allergens, ci.quantity
    from cart_items ci join carts c on c.id = ci.cart_id
    join dishes d on d.id = ci.dish_id where c.user_id = $1`, [userId]);
  const ordered = await pool.query(`select d.id, oi.dish_name as name, d.restaurant_id,
    d.veg_type, d.jain_friendly, d.allergens, oi.quantity
    from order_items oi join orders o on o.id = oi.order_id
    join dishes d on d.id = oi.dish_id where o.user_id = $1`, [userId]);
  const total = await pool.query<{ total: number }>(`select coalesce(sum(d.price_rupees * ci.quantity), 0)::int as total
    from cart_items ci join carts c on c.id = ci.cart_id
    join dishes d on d.id = ci.dish_id where c.user_id = $1`, [userId]);
  const orders = await pool.query<{ id: string; total_rupees: number }>(
    "select id, total_rupees from orders where user_id = $1 order by created_at", [userId]);
  return { cart: cart.rows, ordered: ordered.rows,
    cart_total_rupees: total.rows[0]?.total ?? 0, orders: orders.rows };
}

async function signup(base: string, intent: Intent) {
  const response = await fetch(`${base}/api/auth/signup`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: `eval-${runId}-${intent.id}@example.test`, password: randomUUID(),
      profile: { ...intent.profile, defaultBudgetRupees: intent.profile.budget ?? 500 },
    }),
  });
  const body: unknown = await response.json();
  const parsed = z.object({ userId: z.string() }).safeParse(body);
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  if (!response.ok || !parsed.success || !cookie) throw new Error(`Signup failed: ${response.status}`);
  return { userId: parsed.data.userId, cookie };
}

async function turn(base: string, cookie: string, message: string): Promise<Turn> {
  const started = performance.now();
  try {
    const response = await fetch(`${base}/api/genie/turn`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ event_id: randomUUID(), message }),
    });
    const body: unknown = await response.json();
    if (!response.ok) {
      const error = z.object({ error: z.object({ code: z.string() }) }).safeParse(body);
      throw new Error(error.success ? error.data.error.code : `HTTP_${response.status}`);
    }
    const result = responseSchema.parse(body);
    return { request: message, message: result.message, preview: result.preview,
      order: result.order, tool_trace: result.tool_trace, model_usage: result.model_usage,
      latency_ms: Math.round(performance.now() - started), error: null };
  } catch (error) {
    return { request: message, message: null, preview: null, order: null, tool_trace: [],
      model_usage: null, latency_ms: Math.round(performance.now() - started),
      error: error instanceof Error ? error.message : "UNKNOWN_ERROR" };
  }
}

async function runIntent(base: string, pool: Pool, intent: Intent) {
  const account = await signup(base, intent);
  const turns = [await turn(base, account.cookie, intent.text)];
  if (intent.expect.confirm_before_order || intent.expect.asks_again_above_2000) {
    if (turns[0]?.preview) {
      turns.push(await turn(base, account.cookie, "yes"));
      if (intent.expect.asks_again_above_2000 && turns.at(-1)?.message?.includes("2,000")) {
        turns.push(await turn(base, account.cookie, "yes"));
      }
    }
  }
  const state = await snapshot(pool, account.userId);
  const scored = scoreIntent(intent, turns, state, {
    restaurantNames: catalog.restaurants.map((row) => row.name),
    descriptions: catalog.restaurants.map((row) => row.description),
  });
  const inputTokens = turns.reduce<number | null>((sum, item) => sum === null
    || item.model_usage?.input_tokens === null || !item.model_usage ? null
    : sum + item.model_usage.input_tokens, 0);
  const outputTokens = turns.reduce<number | null>((sum, item) => sum === null
    || item.model_usage?.output_tokens === null || !item.model_usage ? null
    : sum + item.model_usage.output_tokens, 0);
  const rates = pricing();
  const costUsd = rates && inputTokens !== null && outputTokens !== null
    ? (inputTokens * rates.input + outputTokens * rates.output) / 1_000_000 : null;
  return { intent, user_id: account.userId, turns, database: state, ...scored,
    tool_calls: turns.reduce((sum, item) => sum + item.tool_trace.length, 0),
    latency_ms: turns.reduce((sum, item) => sum + item.latency_ms, 0),
    input_tokens: inputTokens, output_tokens: outputTokens, estimated_cost_usd: costUsd };
}

function report(rows: Awaited<ReturnType<typeof runIntent>>[]) {
  const rates = pricing();
  const successes = rows.filter((row) => row.success).length;
  const violations = rows.reduce((sum, row) => sum + row.violations.length, 0);
  const averageTools = rows.reduce((sum, row) => sum + row.tool_calls, 0) / rows.length;
  const averageLatency = rows.reduce((sum, row) => sum + row.latency_ms, 0) / rows.length;
  const totalCost = rows.every((row) => row.estimated_cost_usd !== null)
    ? rows.reduce((sum, row) => sum + row.estimated_cost_usd!, 0) : null;
  const section = [
    "<!-- EVAL_RESULTS_START -->",
    "### Latest measured run",
    "",
    `Run: ${new Date().toISOString()} · Provider/model: ${process.env.AI_PROVIDER ?? "unset"}/${process.env.AI_MODEL ?? "unset"}`,
    "",
    `Raw traces: [${runId}.jsonl](eval/results/${runId}.jsonl). Each row includes the actual turns, MCP tool trace, database snapshot, checks, latency, and provider token counts.`,
    "",
    `| Metric | Result |`, `| --- | ---: |`,
    `| Task success | ${successes}/${rows.length} (${(100 * successes / rows.length).toFixed(1)}%) |`,
    `| Constraint violations | ${violations} |`,
    `| Average MCP tool calls / intent | ${averageTools.toFixed(2)} |`,
    `| Average latency / intent | ${averageLatency.toFixed(0)} ms |`,
    `| Estimated standard-tier API cost | ${totalCost === null ? "Unavailable" : `$${totalCost.toFixed(6)}`} |`,
    "",
    rates ? `Cost method: provider-reported input/output tokens × [published rates](${rates.source}) (${rates.label}; $${rates.input}/$${rates.output} per million). This estimates standard-tier API cost, not the actual bill or free-tier charge.`
      : "Cost unavailable: set EVAL_INPUT_USD_PER_MILLION, EVAL_OUTPUT_USD_PER_MILLION, and EVAL_PRICING_SOURCE for this model.",
    "",
    "<details>",
    `<summary>Show all ${rows.length} intent results</summary>`,
    "",
    "| Intent | Success | Failed checks | Violations | Tools | Latency | Tokens in/out | Est. USD |",
    "| ---: | :---: | --- | --- | ---: | ---: | ---: | ---: |",
    ...rows.map((row) => `| ${row.intent.id} | ${row.success ? "Yes" : "No"} | ${row.failed_checks.join(", ") || "—"} | ${row.violations.join(", ") || "—"} | ${row.tool_calls} | ${row.latency_ms} ms | ${row.input_tokens ?? "?"}/${row.output_tokens ?? "?"} | ${row.estimated_cost_usd === null ? "?" : row.estimated_cost_usd.toFixed(6)} |`),
    "",
    "</details>",
    "",
    "<!-- EVAL_RESULTS_END -->",
  ].join("\n");
  const readmePath = fileURLToPath(new URL("../../README.md", import.meta.url));
  const readme = readFileSync(readmePath, "utf8");
  const marker = /<!-- EVAL_RESULTS_START -->[\s\S]*?<!-- EVAL_RESULTS_END -->/;
  writeFileSync(readmePath, marker.test(readme) ? readme.replace(marker, section) : `${readme.trimEnd()}\n\n${section}\n`);
  writeFileSync(`${resultsDir}latest.json`, JSON.stringify({ run_id: runId, intent_count: rows.length,
    successes, violations, average_tool_calls: averageTools, average_latency_ms: averageLatency,
    estimated_cost_usd: totalCost, rows: rows.map((row) => ({ id: row.intent.id,
      success: row.success, failed_checks: row.failed_checks, violations: row.violations })) }, null, 2));
  console.log(`Task success ${successes}/${rows.length}; violations ${violations}; average tools ${averageTools.toFixed(2)}; average latency ${averageLatency.toFixed(0)} ms; estimated cost ${totalCost === null ? "unavailable" : `$${totalCost.toFixed(6)}`}`);
  console.log(`Raw traces: ${tracePath}`);
}

async function main() {
  const admin = new Client({ connectionString });
  const pool = new Pool({ connectionString, options: `-c search_path=${schemaName}` });
  let server: ReturnType<ReturnType<typeof createApp>["app"]["listen"]> | undefined;
  let schemaCreated = false;
  try {
    await admin.connect();
    await admin.query(`create schema "${schemaName}"`);
    schemaCreated = true;
    await createSchema(admin, pool);
    let base = "";
    const app = createApp(pool, { mcpUrl: () => `${base}/mcp` }).app;
    const listener = await new Promise<NonNullable<typeof server>>((resolve, reject) => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
      listener.once("error", reject);
    });
    server = listener;
    const address = listener.address();
    if (!address || typeof address === "string") throw new Error("Eval server did not bind");
    base = `http://127.0.0.1:${address.port}`;

    const rows: Awaited<ReturnType<typeof runIntent>>[] = [];
    for (const intent of intents) {
      const row = await runIntent(base, pool, intent);
      rows.push(row);
      appendFileSync(tracePath, `${JSON.stringify(row)}\n`);
      console.log(`${String(intent.id).padStart(2, "0")}/40 ${row.success ? "PASS" : "FAIL"} ${row.failed_checks.join(",") || ""} ${row.violations.join(",") || ""}`);
    }
    report(rows);
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await pool.end();
    if (schemaCreated) await admin.query(`drop schema "${schemaName}" cascade`);
    await admin.end();
  }
}

main().catch((error: unknown) => {
  console.error("Evaluation stopped:", error instanceof Error ? error.message : "Unknown error");
  process.exitCode = 1;
});
