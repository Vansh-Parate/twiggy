import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { resolve } from "node:path";
import express from "express";
import { Pool } from "pg";
import { createApp } from "./app.js";
import { startOrderSimulator } from "./simulator.js";

if (existsSync(".env")) loadEnvFile(".env");

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port <= 0) throw new Error("PORT must be a positive integer");

const pool = new Pool({ connectionString: databaseUrl });
const { app, commerce } = createApp(pool);
const webDist = resolve("web/dist");
if (existsSync(webDist)) app.use(express.static(webDist));
const server = app.listen(port, () => console.log(`Twiggy API listening on port ${port}`));
const stopSimulator = startOrderSimulator(commerce);

async function shutdown() {
  stopSimulator();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
}
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
