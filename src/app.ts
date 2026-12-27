import express, { type ErrorRequestHandler, type RequestHandler } from "express";
import type { Pool } from "pg";
import { z, ZodError } from "zod";
import { createCommerceService, DomainError } from "./domain/commerce.js";
import { createIdentityService, IdentityError } from "./domain/identity.js";
import { mountMcp } from "./mcp.js";
import { createGenieService, GenieError } from "./genie/service.js";
import { ModelConfigurationError } from "./genie/model.js";
import type { Narrator, Planner } from "./genie/model.js";

const sessionCookie = "twiggy_session";

const searchQuerySchema = z.object({
  cuisine: z.string().optional(),
  dish_name: z.string().optional(),
  restaurant_name: z.string().optional(),
  show_unsafe: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
  previously_ordered: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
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
const groupItemSchema = z.object({ quantity: z.number().int().min(0).max(50) });

function cookieValue(header: string | undefined, name: string) {
  const part = header?.split(";").map((value) => value.trim())
    .find((value) => value.startsWith(`${name}=`));
  return part ? decodeURIComponent(part.slice(name.length + 1)) : null;
}

export function createApp(pool: Pool, options: {
  mcpUrl?: () => string; planner?: Planner; narrator?: Narrator | null;
} = {}) {
  const app = express();
  const isProduction = process.env.NODE_ENV === "production";
  const cookieOptions = {
    httpOnly: true,
    sameSite: "strict" as const,
    secure: isProduction,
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
        ...(isProduction ? [] : [
          "http://127.0.0.1:5173",
          "http://localhost:5173",
        ]),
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

  app.get("/api/genie/state", requireUser, requireSession, async (_req, res) => {
    res.json(await genie.state(res.locals.userId));
  });

  app.post("/api/genie/stream", requireUser, requireSession, async (req, res) => {
    res.set({
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    const send = (event: string, data: unknown) => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };
    send("ready", {});
    try {
      const result = await genie.turn(res.locals.userId, req.body, (progress) => {
        send(progress.type, progress);
      });
      if (!result.streamed_message) send("text_delta", { text: result.message });
      send("state", { cart: result.cart, preview: result.preview, order: result.order,
        recommendations: result.recommendations });
      send("done", {});
    } catch (error) {
      const code = error instanceof ModelConfigurationError ? "MODEL_NOT_CONFIGURED"
        : error instanceof GenieError ? error.code
        : error instanceof ZodError ? "INVALID_INPUT" : "INTERNAL_ERROR";
      const message = error instanceof ModelConfigurationError || error instanceof GenieError
        ? error.message : "The response could not complete. Check the API terminal for details.";
      if (code === "INTERNAL_ERROR") {
        console.error("Genie turn failed", error instanceof Error ? error.name : "UnknownError",
          (error as { statusCode?: number }).statusCode ?? "");
      }
      send("error", { code, message });
    } finally {
      res.end();
    }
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
      previouslyOrdered: query.previously_ordered,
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

  app.get("/api/orders/:id/events", requireUser, requireSession, async (req, res) => {
    const userId = res.locals.userId as string;
    const orderId = req.params.id as string;
    const first = await commerce.trackOrder(userId, orderId);
    res.set({
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    let lastSignature = "";
    const send = (event: string, data: unknown) => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };
    const publish = (order: Awaited<ReturnType<typeof commerce.trackOrder>>) => {
      const signature = `${order.status}:${order.events.length}`;
      if (signature === lastSignature) return;
      lastSignature = signature;
      send("status", { id: order.id, status: order.status,
        estimatedDeliveryAt: order.estimatedDeliveryAt, events: order.events });
    };
    publish(first);
    const refresh = async () => {
      try {
        if (process.env.VERCEL) await commerce.advanceDueOrders();
        publish(await commerce.trackOrder(userId, orderId));
      } catch {
        send("error", { code: "TRACKING_UNAVAILABLE", message: "Order tracking is temporarily unavailable" });
      }
    };
    const unsubscribe = commerce.onStatusChange((event) => {
      if (event.userId === userId && event.orderId === orderId) void refresh();
    });
    const poll = setInterval(() => void refresh(), 5000);
    const heartbeat = setInterval(() => send("heartbeat", {}), 15_000);
    res.on("close", () => {
      unsubscribe();
      clearInterval(poll);
      clearInterval(heartbeat);
    });
  });

  app.post("/api/orders/:id/cancel", requireUser, async (req, res) => {
    res.json(await commerce.cancelOrder(res.locals.userId, req.params.id as string));
  });

  app.post("/api/groups", requireUser, requireSession, async (_req, res) => {
    res.status(201).json(await commerce.createGroup(res.locals.userId));
  });
  app.post("/api/groups/join", requireUser, requireSession, async (req, res) => {
    const body = z.object({ invite_token: z.string() }).parse(req.body);
    res.json(await commerce.joinGroup(res.locals.userId, body.invite_token));
  });
  app.get("/api/groups/:id", requireUser, requireSession, async (req, res) => {
    res.json(await commerce.viewGroup(res.locals.userId, z.uuid().parse(req.params.id)));
  });
  app.get("/api/groups/:id/menu", requireUser, requireSession, async (req, res) => {
    res.json(await commerce.groupMenu(res.locals.userId, z.uuid().parse(req.params.id)));
  });
  app.put("/api/groups/:id/items/:dishId", requireUser, requireSession, async (req, res) => {
    const body = groupItemSchema.parse(req.body);
    res.json(await commerce.setGroupItem(res.locals.userId, z.uuid().parse(req.params.id),
      req.params.dishId as string, body.quantity));
  });
  app.post("/api/groups/:id/invite", requireUser, requireSession, async (req, res) => {
    res.json(await commerce.rotateGroupInvite(res.locals.userId, z.uuid().parse(req.params.id)));
  });
  app.delete("/api/groups/:id/invite", requireUser, requireSession, async (req, res) => {
    res.json(await commerce.revokeGroupInvite(res.locals.userId, z.uuid().parse(req.params.id)));
  });
  app.post("/api/groups/:id/preview", requireUser, requireSession, async (req, res) => {
    const body = previewSchema.parse(req.body);
    res.json(await commerce.previewGroup(res.locals.userId, z.uuid().parse(req.params.id),
      { maxTotal: body.max_total }));
  });
  app.post("/api/groups/:id/place", requireUser, requireSession, async (req, res) => {
    const body = placeSchema.parse(req.body);
    res.status(201).json(await commerce.placeGroup(res.locals.userId, z.uuid().parse(req.params.id), {
      confirmationId: body.confirmation_id, confirmHighValue: body.confirm_high_value,
    }));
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
      res.status(status).json({ error: {
        code: error.code, message: error.message,
        ...(error.fields ? { fields: error.fields } : {}),
      } });
      return;
    }
    if (error instanceof GenieError) {
      res.status(error.code === "DUPLICATE_EVENT" ? 409 : 502)
        .json({ error: { code: error.code, message: error.message } });
      return;
    }
    if (error instanceof ModelConfigurationError) {
      res.status(503).json({ error: { code: "MODEL_NOT_CONFIGURED", message: error.message } });
      return;
    }
    if (error instanceof DomainError) {
      const status = error.code.endsWith("_NOT_FOUND") ? 404
        : error.code === "INVITE_INVALID" ? 404
          : error.code === "GROUP_NOT_HOST" ? 403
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
