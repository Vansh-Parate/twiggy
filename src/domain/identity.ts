import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { eq, and, gt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { z } from "zod";
import { citySchema } from "../db/city-coordinates.js";
import { authTokens, profiles, users } from "../db/schema.js";

const scrypt = promisify(scryptCallback);
const passwordSchema = z.string().min(10, "Use at least 10 characters")
  .max(128, "Use at most 128 characters");
const profileSchema = z.object({
  city: citySchema,
  address: z.string().min(1).max(500).nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).default("nonveg"),
  allergens: z.array(z.string().min(1)).default([]),
  defaultBudgetRupees: z.number().int().nonnegative().default(500),
}).refine((value) => (value.latitude == null) === (value.longitude == null), {
  message: "Latitude and longitude must be supplied together",
});
const signupSchema = z.object({
  email: z.email("Enter a valid email address").max(320, "Email is too long"),
  password: passwordSchema,
  profile: profileSchema,
});
const loginSchema = z.object({
  email: z.email(),
  password: z.string(),
});
const evalProfileSchema = z.strictObject({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
  allergens: z.array(z.string().min(1)).default([]),
  city: citySchema,
  budget: z.number().int().nonnegative().default(500),
});
const profileUpdateSchema = z.object({
  city: citySchema.optional(),
  address: z.string().min(1).max(500).nullable().optional(),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).optional(),
  allergens: z.array(z.string().min(1)).optional(),
  defaultBudgetRupees: z.number().int().nonnegative().optional(),
}).strict().refine((value) => (value.latitude === undefined) === (value.longitude === undefined), {
  message: "Latitude and longitude must be supplied together",
}).refine((value) => (value.latitude == null) === (value.longitude == null), {
  message: "Latitude and longitude must both be set or both be null",
});

export type TokenKind = "session" | "mcp";

export class IdentityError extends Error {
  constructor(
    public readonly code: "INVALID_INPUT" | "EMAIL_TAKEN" | "INVALID_CREDENTIALS" | "UNAUTHENTICATED" | "RATE_LIMITED",
    message: string,
    public readonly fields?: { field: string; message: string }[],
  ) {
    super(message);
    this.name = "IdentityError";
  }
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    const fields = result.error.issues.map((issue) => ({
      field: issue.path.join("."), message: issue.message,
    }));
    throw new IdentityError("INVALID_INPUT", "Please check the highlighted fields", fields);
  }
  return result.data;
}

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const digest = await scrypt(password, salt, 64) as Buffer;
  return `scrypt:${salt.toString("base64url")}:${digest.toString("base64url")}`;
}

async function verifyPassword(password: string, encoded: string) {
  const [algorithm, saltText, digestText] = encoded.split(":");
  if (algorithm !== "scrypt" || !saltText || !digestText) return false;
  const expected = Buffer.from(digestText, "base64url");
  if (expected.length !== 64) return false;
  const actual = await scrypt(password, Buffer.from(saltText, "base64url"), 64) as Buffer;
  return timingSafeEqual(actual, expected);
}

export function createIdentityService(pool: Pool, options: { now?: () => Date } = {}) {
  const db = drizzle({ client: pool });
  const clock = options.now ?? (() => new Date());

  async function issueToken(userId: string, kind: TokenKind, ttlMs?: number) {
    const token = `${kind === "session" ? "ts" : "tg"}_${randomBytes(32).toString("base64url")}`;
    const expiresAt = new Date(clock().getTime() + (ttlMs ?? (kind === "session" ? 7 : 30) * 24 * 60 * 60_000));
    await db.insert(authTokens).values({ userId, kind, tokenHash: tokenHash(token), expiresAt });
    return { token, expiresAt };
  }

  async function createAccount(input: unknown) {
    const { email, password, profile } = parse(signupSchema, input);
    const normalizedEmail = email.trim().toLowerCase();
    const passwordHash = await hashPassword(password);
    let userId: string;
    try {
      userId = await db.transaction(async (tx) => {
        const [user] = await tx.insert(users).values({ email: normalizedEmail, passwordHash })
          .returning({ id: users.id });
        if (!user) throw new Error("User insert failed");
        await tx.insert(profiles).values({
          userId: user.id,
          city: profile.city,
          address: profile.address ?? null,
          latitude: profile.latitude ?? null,
          longitude: profile.longitude ?? null,
          diet: profile.diet,
          allergens: profile.allergens,
          defaultBudgetRupees: profile.defaultBudgetRupees,
        });
        return user.id;
      });
    } catch (error) {
      const databaseError = error as { code?: string; cause?: { code?: string } };
      if (databaseError.code === "23505" || databaseError.cause?.code === "23505") {
        throw new IdentityError("EMAIL_TAKEN", "Email already registered");
      }
      throw error;
    }
    const session = await issueToken(userId, "session");
    return { userId, session };
  }

  async function login(input: unknown) {
    const { email, password } = parse(loginSchema, input);
    const [user] = await db.select().from(users).where(eq(users.email, email.trim().toLowerCase()));
    const encoded = user?.passwordHash ?? await hashPassword("not-the-real-password");
    const valid = await verifyPassword(password, encoded);
    if (!user || !valid) throw new IdentityError("INVALID_CREDENTIALS", "Invalid email or password");
    return { userId: user.id, session: await issueToken(user.id, "session") };
  }

  async function createEvalToken(input: unknown) {
    const profile = parse(evalProfileSchema, input);
    return db.transaction(async (tx) => {
      const [user] = await tx.insert(users).values({}).returning({ id: users.id });
      if (!user) throw new Error("User insert failed");
      await tx.insert(profiles).values({
        userId: user.id,
        city: profile.city,
        diet: profile.diet,
        allergens: profile.allergens,
        defaultBudgetRupees: profile.budget,
      });
      const token = `tg_${randomBytes(32).toString("base64url")}`;
      await tx.insert(authTokens).values({
        userId: user.id,
        kind: "mcp",
        tokenHash: tokenHash(token),
        expiresAt: new Date(clock().getTime() + 30 * 24 * 60 * 60_000),
      });
      return { token };
    });
  }

  async function resolveToken(token: string, kind: TokenKind) {
    if (!/^(ts|tg)_[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const [row] = await db.select({ userId: authTokens.userId }).from(authTokens)
      .where(and(
        eq(authTokens.tokenHash, tokenHash(token)),
        eq(authTokens.kind, kind),
        gt(authTokens.expiresAt, clock()),
      ));
    return row?.userId ?? null;
  }

  async function verifyMcpToken(token: string) {
    if (!/^tg_[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const [row] = await db.select({
      userId: authTokens.userId,
      expiresAt: authTokens.expiresAt,
    }).from(authTokens).where(and(
      eq(authTokens.tokenHash, tokenHash(token)),
      eq(authTokens.kind, "mcp"),
      gt(authTokens.expiresAt, clock()),
    ));
    return row ?? null;
  }

  async function revokeToken(token: string) {
    await db.delete(authTokens).where(eq(authTokens.tokenHash, tokenHash(token)));
  }

  async function issueMcpToken(userId: string, ttlMs?: number) {
    return issueToken(userId, "mcp", ttlMs);
  }

  async function getProfile(userId: string) {
    const [profile] = await db.select().from(profiles).where(eq(profiles.userId, userId));
    if (!profile) throw new IdentityError("UNAUTHENTICATED", "Profile not found");
    return profile;
  }

  async function updateProfile(userId: string, input: unknown) {
    const patch = parse(profileUpdateSchema, input);
    if (Object.keys(patch).length === 0) throw new IdentityError("INVALID_INPUT", "Empty profile update");
    const coordinatesChanged = patch.city !== undefined || patch.address !== undefined;
    const [profile] = await db.update(profiles).set({
      ...patch,
      ...(coordinatesChanged && patch.latitude === undefined ? { latitude: null, longitude: null } : {}),
    }).where(eq(profiles.userId, userId)).returning();
    if (!profile) throw new IdentityError("UNAUTHENTICATED", "Profile not found");
    return profile;
  }

  async function checkRateLimit(key: string, limit: number, windowMs: number) {
    const now = clock();
    const result = await pool.query<{ count: number }>(
      `insert into rate_limits ("key", window_start, count) values ($1, $2, 1)
       on conflict ("key") do update set
         window_start = case when rate_limits.window_start <= $2::timestamptz - ($3::bigint * interval '1 millisecond')
           then $2::timestamptz else rate_limits.window_start end,
         count = case when rate_limits.window_start <= $2::timestamptz - ($3::bigint * interval '1 millisecond')
           then 1 else rate_limits.count + 1 end
       returning count`,
      [tokenHash(key), now, windowMs],
    );
    if (result.rows[0]!.count > limit) throw new IdentityError("RATE_LIMITED", "Too many requests");
  }

  return {
    createAccount,
    login,
    createEvalToken,
    resolveToken,
    verifyMcpToken,
    revokeToken,
    issueMcpToken,
    getProfile,
    updateProfile,
    checkRateLimit,
  };
}
