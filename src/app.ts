import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import type { Pool } from "pg";
import { z, ZodError } from "zod";
import { createCommerceService, DomainError } from "./domain/commerce.js";
import { createIdentityService, IdentityError } from "./domain/identity.js";
import { mountMcp } from "./mcp.js";
import { createGenieService, GenieError } from "./genie/service.js";
import type { Planner } from "./genie/model.js";

const sessionCookie = "twiggy_session";

const searchQuerySchema = z.object({
  cuisine: z.string().optional(),
  dish_name: z.string().optional(),
  restaurant_name: z.string().optional(),
  show_unsafe: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
  veg_type: z.enum(["veg", "egg", "nonveg"]).optional(),
  max_price: z.coerce.number().int().positive().optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  exclude_allergens: z.string().optional(),
  max_eta_minutes: z.coerce.number().int().nonnegative().optional(),
});
const cartAddSchema = z.object({
  dish_id: z.string().min(1),
  quantity: z.number().int().nonnegative().default(1),
});
const cartQuantitySchema = z.object({ quantity: z.number().int().nonnegative() });
const previewSchema = z.object({ max_total: z.number().int().nonnegative().optional() });
const placeSchema = z.object({
  confirmation_id: z.uuid(),
  confirm_high_value: z.boolean().optional(),
});

function cookieValue(header: string | undefined, name: string) {
  const part = header?.split(";").map((value) => value.trim())
    .find((value) => value.startsWith(`${name}=`));
  return part ? decodeURIComponent(part.slice(name.length + 1)) : null;
}

export function createApp(pool: Pool, options: { mcpUrl?: () => string; planner?: Planner } = {}) {
  const app = express();
  const cookieOptions = {
    httpOnly: true,
    sameSite: "strict" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 7 * 24 * 60 * 60_000,
  };
  const commerce = createCommerceService(pool);
  const identity = createIdentityService(pool);
  const genie = createGenieService(pool, identity, options);
  const evalTokenLimit = Number(process.env.EVAL_TOKEN_RATE_LIMIT ?? 10);
  if (!Number.isInteger(evalTokenLimit) || evalTokenLimit <= 0) {
    throw new Error("EVAL_TOKEN_RATE_LIMIT must be a positive integer");
  }
  app.disable("x-powered-by");
  app.set("trust proxy", process.env.TRUST_PROXY === "true");
  app.use(express.json({ limit: "16kb" }));
  app.use((req, res, next) => {
    if (req.path !== "/mcp" && ["POST", "PUT", "PATCH", "DELETE"].includes(req.method) && req.get("origin")) {
      const allowed = new Set([
        `${req.protocol}://${req.get("host")}`,
        process.env.WEB_ORIGIN,
      ]);
      if (!allowed.has(req.get("origin"))) {
        res.status(403).json({ error: { code: "ORIGIN_NOT_ALLOWED", message: "Origin not allowed" } });
        return;
      }
    }
    next();
  });
  mountMcp(app, commerce, identity);

  const requireUser: RequestHandler = async (req, res, next) => {
    const bearer = req.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
    const cookie = cookieValue(req.headers.cookie, sessionCookie);
    const kind = bearer ? "mcp" : "session";
    const token = bearer ?? cookie;
    const userId = token ? await identity.resolveToken(token, kind) : null;
    if (!userId) throw new IdentityError("UNAUTHENTICATED", "Authentication required");
    res.locals.userId = userId;
    res.locals.authKind = kind;
    res.locals.rawToken = token;
    next();
  };

  const requireSession: RequestHandler = (req, res, next) => {
    if (res.locals.authKind !== "session") {
      throw new IdentityError("UNAUTHENTICATED", "Session required");
    }
    next();
  };

  app.post("/api/auth/signup", async (req, res) => {
    const account = await identity.createAccount(req.body);
    res.cookie(sessionCookie, account.session.token, cookieOptions);
    res.status(201).json({ userId: account.userId });
  });

  app.post("/api/auth/login", async (req, res) => {
    await identity.checkRateLimit(`login:${req.ip ?? "unknown"}`, 20, 60 * 60_000);
    const result = await identity.login(req.body);
    res.cookie(sessionCookie, result.session.token, cookieOptions);
    res.json({ userId: result.userId });
  });

  app.post("/api/auth/logout", requireUser, requireSession, async (_req, res) => {
    await identity.revokeToken(res.locals.rawToken);
    res.clearCookie(sessionCookie, { path: "/", sameSite: "strict", secure: cookieOptions.secure });
    res.status(204).end();
  });

  app.post("/api/eval/token", async (req, res) => {
    await identity.checkRateLimit(`eval:${req.ip ?? "unknown"}`, evalTokenLimit, 60 * 60_000);
    res.status(201).json(await identity.createEvalToken(req.body));
  });

  app.post("/api/tokens/mcp", requireUser, requireSession, async (_req, res) => {
    const { token } = await identity.issueMcpToken(res.locals.userId);
    res.status(201).json({ token });
  });

  app.get("/api/profile", requireUser, async (_req, res) => {
    res.json(await identity.getProfile(res.locals.userId));
  });

  app.post("/api/genie/turn", requireUser, requireSession, async (req, res) => {
    res.json(await genie.turn(res.locals.userId, req.body));
  });

  app.put("/api/profile", requireUser, async (req, res) => {
    res.json(await identity.updateProfile(res.locals.userId, req.body));
  });

  const search: RequestHandler = async (req, res) => {
    const query = searchQuerySchema.parse(req.query);
    const results = await commerce.searchDishes(res.locals.userId, {
      cuisine: query.cuisine,
      dishName: query.dish_name,
      restaurantName: query.restaurant_name,
      showUnsafe: query.show_unsafe,
      vegType: query.veg_type,
      maxPriceRupees: query.max_price,
      minRating: query.min_rating,
      minSpice: query.min_spice,
      maxSpice: query.max_spice,
      excludeAllergens: query.exclude_allergens?.split(",").map((value) => value.trim()),
      maxEtaMinutes: query.max_eta_minutes,
    });
    res.json(results);
  };
  app.get("/api/search", requireUser, search);
  app.get("/api/restaurants/search", requireUser, search);

  app.get("/api/restaurants/:id/menu", requireUser, async (req, res) => {
    res.json(await commerce.getMenu(res.locals.userId, req.params.id as string));
  });

  app.get("/api/cart", requireUser, async (_req, res) => {
    res.json(await commerce.viewCart(res.locals.userId));
  });

  app.post("/api/cart/items", requireUser, async (req, res) => {
    const body = cartAddSchema.parse(req.body);
    res.json(await commerce.addToCart(res.locals.userId, body.dish_id, body.quantity));
  });

  app.patch("/api/cart/items/:dishId", requireUser, async (req, res) => {
    const body = cartQuantitySchema.parse(req.body);
    res.json(await commerce.setCartItemQuantity(res.locals.userId, req.params.dishId as string, body.quantity));
  });

  app.post("/api/orders/preview", requireUser, async (req, res) => {
    const body = previewSchema.parse(req.body);
    res.json(await commerce.previewOrder(res.locals.userId, { maxTotal: body.max_total }));
  });

  app.post("/api/orders", requireUser, async (req, res) => {
    const body = placeSchema.parse(req.body);
    res.status(201).json(await commerce.placeOrder(res.locals.userId, {
      confirmationId: body.confirmation_id,
      confirmHighValue: body.confirm_high_value,
    }));
  });

  app.get("/api/orders/:id", requireUser, async (req, res) => {
    res.json(await commerce.trackOrder(res.locals.userId, req.params.id as string));
  });

  app.post("/api/orders/:id/cancel", requireUser, async (req, res) => {
    res.json(await commerce.cancelOrder(res.locals.userId, req.params.id as string));
  });

  const errors: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    if (error instanceof ZodError) {
      res.status(400).json({ error: { code: "INVALID_INPUT", message: "Invalid input" } });
      return;
    }
    if (error instanceof IdentityError) {
      const status = {
        INVALID_INPUT: 400,
        EMAIL_TAKEN: 409,
        INVALID_CREDENTIALS: 401,
        UNAUTHENTICATED: 401,
        RATE_LIMITED: 429,
      }[error.code];
      res.status(status).json({ error: { code: error.code, message: error.message } });
      return;
    }
    if (error instanceof GenieError) {
      res.status(error.code === "DUPLICATE_EVENT" ? 409 : 502)
        .json({ error: { code: error.code, message: error.message } });
      return;
    }
    if (error instanceof DomainError) {
      const status = error.code.endsWith("_NOT_FOUND") ? 404
        : error.code === "INVALID_INPUT" ? 400
          : error.code === "CONFIRMATION_EXPIRED" ? 410
            : 409;
      res.status(status).json({
        error: {
          code: error.code,
          message: error.message,
          ...(error.suggestion ? { suggestion: error.suggestion } : {}),
        },
      });
      return;
    }
    const databaseCode = (error as { cause?: { code?: string } })?.cause?.code;
    console.error("HTTP request failed", error instanceof Error ? error.name : "UnknownError", databaseCode ?? "");
    res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "Internal server error" } });
  };
  app.use(errors);
  return { app, commerce, identity };
}
