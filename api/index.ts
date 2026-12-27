import { Pool } from "pg";
import express from "express";
import { createApp } from "../src/app.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
process.env.TRUST_PROXY = "true";

// A function instance can serve several requests, so reuse its connection pool.
const pool = new Pool({ connectionString: databaseUrl });
const { app, commerce } = createApp(pool, {
  mcpUrl: () => {
    if (process.env.GENIE_MCP_URL) return process.env.GENIE_MCP_URL;
    if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}/mcp`;
    throw new Error("GENIE_MCP_URL or VERCEL_URL is required");
  },
});

// Scheduled transitions live in PostgreSQL. Reconcile them on requests and
// while an order stream is open; no interval needs to survive an invocation.
const entry = express();
entry.use("/api/orders", async (_req, _res, next) => {
  try { await commerce.advanceDueOrders(); next(); }
  catch (error) { next(error); }
});
entry.use(app);

export default entry;
