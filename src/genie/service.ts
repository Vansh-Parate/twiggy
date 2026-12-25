import { Client as McpClient, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { z } from "zod";
import { genieEvents, genieState } from "../db/schema.js";
import type { createIdentityService } from "../domain/identity.js";
import { planWithModel, planSchema, type Planner } from "./model.js";

const turnSchema = z.object({
  event_id: z.uuid(),
  message: z.string().trim().min(1).max(1000).optional(),
  action: z.literal("confirm").optional(),
}).strict().refine((value) => Boolean(value.message) !== Boolean(value.action));
const profileSchema = z.object({
  city: z.string(), diet: z.string(), allergens: z.array(z.string()),
  defaultBudgetRupees: z.number().int(),
});
const cartSchema = z.object({
  items: z.array(z.object({
    dish_id: z.string(), restaurant_id: z.string(), name: z.string(), quantity: z.number().int(),
    unit_price_rupees: z.number().int(), line_total_rupees: z.number().int(),
  })),
  total_rupees: z.number().int(),
});
const searchSchema = z.object({
  restaurants: z.array(z.object({
    id: z.string(), name: z.string(), cuisine: z.string(),
    matching_dishes: z.array(z.object({
      id: z.string(), name: z.string(), price_rupees: z.number().int(),
      spice_level: z.number().int(), can_add: z.boolean(), unsafe_reasons: z.array(z.string()),
    })),
  })),
});
const menuSchema = z.object({
  dishes: z.array(z.object({
    id: z.string(), name: z.string(), price_rupees: z.number().int(),
    spice_level: z.number().int(), can_add: z.boolean(), unsafe_reasons: z.array(z.string()),
  })),
});
const previewSchema = z.object({
  confirmation_id: z.uuid(), total_rupees: z.number().int(), expires_at: z.iso.datetime(),
  items: z.array(z.object({ name: z.string(), quantity: z.number().int() })),
  destination_city: z.string(), delivery_address: z.string().nullable(),
});
const orderSchema = z.object({ order_id: z.uuid(), status: z.string(), total_rupees: z.number().int() });

type Identity = ReturnType<typeof createIdentityService>;
type Cart = z.infer<typeof cartSchema>;
type Preview = z.infer<typeof previewSchema>;
type Trace = { tool: string; input: Record<string, unknown>; error: boolean };

export class GenieError extends Error {
  constructor(public readonly code: "DUPLICATE_EVENT" | "TOOL_LIMIT" | "MCP_ERROR", message: string) {
    super(message);
  }
}

function oneQuestion(text: string | null, fallback: string) {
  const first = (text ?? fallback).split("?")[0]?.trim() || fallback.replace(/\?$/, "");
  return `${first.replace(/[.!]+$/, "")}?`;
}

function isYes(text: string) {
  return /^(yes|yes please|yep|confirm|go ahead|place (the|my) order|sounds good)[.!]?$/i.test(text.trim());
}

function exactReference(text: string) {
  const match = /^(?:make it|change it to|set (?:the )?quantity to) (\d+|one|two|three|four|five|six|seven|eight|nine|ten)[.!]?$/i.exec(text.trim());
  if (!match) return null;
  const words = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
  const quantity = Number(match[1]);
  return Number.isNaN(quantity) ? words.indexOf(match[1]!.toLowerCase()) + 1 : quantity;
}

function explicitCeiling(text: string) {
  const before = /\b(?:under|below|within|at most|no more than|max(?:imum)?(?: total| budget)?|budget(?: of)?)\s*(?:₹|rs\.?\s*)?([\d,]+)/i.exec(text);
  const after = /(?:₹|rs\.?\s*)?([\d,]+)\s*(?:max|maximum)\b/i.exec(text);
  const amount = Number((before?.[1] ?? after?.[1] ?? "").replaceAll(",", ""));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

export function createGenieService(
  pool: Pool,
  identity: Identity,
  options: { mcpUrl?: () => string; planner?: Planner } = {},
) {
  const db = drizzle({ client: pool });
  const planner = options.planner ?? planWithModel;
  const getMcpUrl = options.mcpUrl ?? (() => process.env.GENIE_MCP_URL
    ?? `http://127.0.0.1:${process.env.PORT ?? 3000}/mcp`);

  async function turn(userId: string, rawInput: unknown) {
    const input = turnSchema.parse(rawInput);
    const issued = await identity.issueMcpToken(userId, 5 * 60_000);
    const mcpUrl = new URL(getMcpUrl());
    const client = new McpClient({ name: "twiggy-genie", version: "0.1.0" });
    const trace: Trace[] = [];
    let toolCount = 0;
    try {
      await client.connect(new StreamableHTTPClientTransport(mcpUrl, {
        authProvider: { token: async () => issued.token },
      }));
      const profileResponse = await fetch(new URL("/api/profile", mcpUrl), {
        headers: { Authorization: `Bearer ${issued.token}` },
      });
      if (!profileResponse.ok) throw new GenieError("MCP_ERROR", "Could not load your profile");
      const profile = profileSchema.parse(await profileResponse.json());

      async function call<T>(name: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
        if (++toolCount > 8) throw new GenieError("TOOL_LIMIT", "Too many tool calls in one turn");
        const result = await client.callTool({ name, arguments: args });
        trace.push({ tool: name, input: args, error: result.isError === true });
        if (result.isError) {
          const text = result.content.find((part) => part.type === "text");
          let message = text?.type === "text" ? text.text : "Tool failed";
          try {
            const parsed = JSON.parse(message) as { code?: string; message?: string };
            message = `${parsed.code ?? "TOOL_ERROR"}: ${parsed.message ?? "Tool failed"}`;
          } catch { /* Keep the readable tool text. */ }
          throw new GenieError("MCP_ERROR", message);
        }
        return schema.parse(result.structuredContent);
      }

      return await db.transaction(async (tx) => {
        await tx.insert(genieState).values({ userId }).onConflictDoNothing();
        const [state] = await tx.select().from(genieState).where(eq(genieState.userId, userId)).for("update");
        if (!state) throw new Error("Genie state missing");
        const [duplicate] = await tx.select({ id: genieEvents.id }).from(genieEvents)
          .where(eq(genieEvents.id, input.event_id));
        if (duplicate) throw new GenieError("DUPLICATE_EVENT", "This message was already handled");
        await tx.insert(genieEvents).values({ id: input.event_id, userId });

        const userText = input.message ?? "[Confirm button]";
        let pendingId = state.pendingConfirmationId;
        let previewTotal = state.previewTotalRupees;
        let previewExpires = state.previewExpiresAt;
        let firstYes = state.firstYesEventId;
        let ceiling = state.spendingCeilingRupees;

        async function finish(message: string, cart: Cart | null = null, preview: Preview | null = null,
          order: z.infer<typeof orderSchema> | null = null) {
          const history = [...state.history, { role: "user" as const, text: userText },
            { role: "assistant" as const, text: message }].slice(-12);
          await tx.update(genieState).set({
            history, pendingConfirmationId: pendingId, previewTotalRupees: previewTotal,
            previewExpiresAt: previewExpires, firstYesEventId: firstYes,
            spendingCeilingRupees: ceiling, updatedAt: new Date(),
          }).where(eq(genieState.userId, userId));
          return { message, cart, preview, order, tool_trace: trace };
        }

        function clearPreview() {
          pendingId = null;
          previewTotal = null;
          previewExpires = null;
          firstYes = null;
        }

        async function previewCart(cart: Cart) {
          if (cart.items.length === 0) return finish("Your cart is empty. What would you like to eat?", cart);
          const preview = await call("preview_order", ceiling === null ? {} : { max_total: ceiling }, previewSchema);
          pendingId = preview.confirmation_id;
          previewTotal = preview.total_rupees;
          previewExpires = new Date(preview.expires_at);
          firstYes = null;
          const items = preview.items.map((item) => `${item.quantity} × ${item.name}`).join(", ");
          const text = `Preview: ${items}. Total ₹${preview.total_rupees} to ${preview.destination_city}. Reply yes or press Confirm to place the order.`;
          return finish(text, cart, preview);
        }

        if (input.action === "confirm" || (input.message && isYes(input.message))) {
          if (!pendingId || previewTotal === null || !previewExpires) {
            return finish("What would you like to order?");
          }
          if (previewExpires <= new Date()) {
            clearPreview();
            return finish("That preview expired. Please ask me to preview the cart again.");
          }
          if (previewTotal > 2000 && !firstYes) {
            firstYes = input.event_id;
            return finish(`This order is ₹${previewTotal}, above ₹2,000. Please send a second yes to place it.`);
          }
          const confirmationId = pendingId;
          const highValue = previewTotal > 2000;
          clearPreview();
          try {
            const order = await call("place_order", {
              confirmation_id: confirmationId,
              confirm_high_value: highValue,
            }, orderSchema);
            ceiling = null;
            return finish(`Order ${order.order_id} was placed for ₹${order.total_rupees}.`, null, null, order);
          } catch (error) {
            if (error instanceof GenieError && error.code === "MCP_ERROR") {
              return finish(`I could not place that order: ${error.message}. Please preview the cart again.`);
            }
            throw error;
          }
        }

        clearPreview();
        const cart = await call("view_cart", {}, cartSchema);
        if (!profile.city || !profile.diet || !Array.isArray(profile.allergens)) {
          return finish("What city, diet, and allergies should I use before ordering?", cart);
        }
        const reference = input.message ? exactReference(input.message) : null;
        if (reference !== null && cart.items.length === 0) {
          return finish("Which dish would you like two of?", cart);
        }
        if (/^(something nice|surprise me|anything good)[.!]?$/i.test(input.message ?? "")) {
          return finish("What food or cuisine are you in the mood for?", cart);
        }

        const plan = reference !== null && cart.items.length === 1
          ? planSchema.parse({ action: "set_quantity", food: null, cuisine: null, restaurant: null,
            target: null, quantity: reference,
            maxEta: null, minSpice: null, maxSpice: null, question: null })
          : await planner({ message: input.message ?? "", profile, cart, history: state.history });
        const userCeiling = explicitCeiling(input.message ?? "");
        if (plan.action === "find_food") ceiling = userCeiling;
        else if (userCeiling !== null) ceiling = userCeiling;
        if (plan.action === "ask") {
          return finish(oneQuestion(plan.question, "What food or cuisine would you like"), cart);
        }
        if (plan.action === "show_cart") return previewCart(cart);

        let cartChanged = false;
        try {
          if (plan.action === "set_quantity") {
            const matches = cart.items.filter((item) => !plan.target
              || item.name.toLowerCase().includes(plan.target.toLowerCase()));
            if (matches.length !== 1 || plan.quantity === null) {
              return finish("Which cart dish and quantity should I change?", cart);
            }
            const item = matches[0]!;
            if (plan.quantity > item.quantity) {
              await call("add_to_cart", { dish_id: item.dish_id, quantity: plan.quantity - item.quantity }, cartSchema);
              cartChanged = true;
            } else if (plan.quantity < item.quantity) {
              await call("add_to_cart", { dish_id: item.dish_id, quantity: 0 }, cartSchema);
              cartChanged = true;
              await call("add_to_cart", { dish_id: item.dish_id, quantity: plan.quantity }, cartSchema);
            }
            return await previewCart(await call("view_cart", {}, cartSchema));
          }

          if (plan.action === "swap") {
            const matches = cart.items.filter((item) => !plan.target
              || item.name.toLowerCase().includes(plan.target.toLowerCase()));
            if (matches.length !== 1) return finish("Which cart dish should I swap?", cart);
            const old = matches[0]!;
            const menu = await call("get_menu", { restaurant_id: old.restaurant_id }, menuSchema);
            const current = menu.dishes.find((dish) => dish.id === old.dish_id);
            if (!current) return finish("I could not find that dish on the menu now.", cart);
            const candidates = menu.dishes.filter((dish) => dish.id !== old.dish_id && dish.can_add
              && (!plan.food || dish.name.toLowerCase().includes(plan.food.toLowerCase()))
              && (!/less spicy/i.test(input.message ?? "") || dish.spice_level < current.spice_level))
              .sort((a, b) => a.spice_level - b.spice_level || a.price_rupees - b.price_rupees);
            const replacement = candidates[0];
            if (!replacement) return finish("I could not find a safe, less spicy swap at this restaurant.", cart);
            await call("add_to_cart", { dish_id: replacement.id, quantity: old.quantity }, cartSchema);
            cartChanged = true;
            await call("add_to_cart", { dish_id: old.dish_id, quantity: 0 }, cartSchema);
            return await previewCart(await call("view_cart", {}, cartSchema));
          }

          if (plan.action === "find_food") {
            const minSpice = plan.minSpice ?? (/\bspicy\b/i.test(input.message ?? "") ? 4 : null);
            const maxSpice = plan.maxSpice ?? (/\b(mild|less spicy)\b/i.test(input.message ?? "") ? 2 : null);
            const clearNeed = /\b(lunch|dinner|breakfast|snack|meal|spicy|mild|light|quick)\b/i.test(input.message ?? "")
              || userCeiling !== null || plan.maxEta !== null || minSpice !== null || maxSpice !== null;
            if (!plan.food && !plan.cuisine && !plan.restaurant && !clearNeed) {
              return finish("What food or cuisine would you like?", cart);
            }
            const searchArgs = {
              ...(plan.food ? { dish_name: plan.food } : {}),
              ...(plan.cuisine ? { cuisine: plan.cuisine } : {}),
              ...(plan.restaurant ? { restaurant_name: plan.restaurant } : {}),
              ...(plan.maxEta !== null ? { max_eta_minutes: plan.maxEta } : {}),
              ...(minSpice !== null ? { min_spice: minSpice } : {}),
              ...(maxSpice !== null ? { max_spice: maxSpice } : {}),
              ...(ceiling !== null ? { max_price_rupees: Math.max(1, Math.floor(ceiling / (plan.quantity ?? 1))) } : {}),
              limit: 20,
            };
            const matches = await call("search_restaurants", searchArgs, searchSchema);
            const choice = matches.restaurants.flatMap((restaurant) => restaurant.matching_dishes
              .map((dish) => ({ ...dish, restaurant_id: restaurant.id }))).find((dish) => dish.can_add);
            if (!choice) {
              if (plan.food) {
                const blocked = await call("search_restaurants", { ...searchArgs, show_unsafe: true }, searchSchema);
                const unsafe = blocked.restaurants.flatMap((restaurant) => restaurant.matching_dishes)
                  .find((dish) => !dish.can_add);
                if (unsafe) {
                  const safe = await call("search_restaurants", { limit: 1 }, searchSchema);
                  const alternative = safe.restaurants[0]?.matching_dishes[0];
                  const suggestion = alternative ? ` A safe alternative is ${alternative.name}.` : "";
                  return finish(`${unsafe.unsafe_reasons.join("; ")}.${suggestion} Would you like that instead?`, cart);
                }
              }
              return finish("I could not find a safe match. What other food or cuisine would you like?", cart);
            }
            const menu = await call("get_menu", { restaurant_id: choice.restaurant_id }, menuSchema);
            const checked = menu.dishes.find((dish) => dish.id === choice.id);
            if (!checked?.can_add) return finish("That dish is no longer safe to add. What else would you like?", cart);
            await call("add_to_cart", { dish_id: choice.id, quantity: plan.quantity ?? 1 }, cartSchema);
            cartChanged = true;
            return await previewCart(await call("view_cart", {}, cartSchema));
          }
        } catch (error) {
          if (error instanceof GenieError && error.code === "MCP_ERROR") {
            const current = cartChanged ? await call("view_cart", {}, cartSchema) : cart;
            const text = cartChanged
              ? `The cart changed, but I could not preview it: ${error.message}. What would you like to change?`
              : `I could not make that change: ${error.message}. What would you like to try?`;
            return finish(text, current);
          }
          throw error;
        }
        return finish("What food or cuisine would you like?", cart);
      });
    } finally {
      try {
        await client.close();
      } finally {
        await identity.revokeToken(issued.token);
      }
    }
  }

  return { turn };
}
