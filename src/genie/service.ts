import { Client as McpClient, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { z } from "zod";
import { genieEvents, genieState } from "../db/schema.js";
import type { createIdentityService } from "../domain/identity.js";
import { narrateWithModel, planWithModel, planSchema,
  type ModelUsage, type Narrator, type Planner } from "./model.js";

const turnSchema = z.object({
  event_id: z.uuid(),
  message: z.string().trim().min(1).max(1000).optional(),
  action: z.enum(["confirm", "add_dish", "cart_item"]).optional(),
  dish_id: z.string().regex(/^D\d{4}$/).optional(),
  change: z.enum(["increase", "remove"]).optional(),
}).strict().refine((value) => value.action === "add_dish"
  ? Boolean(value.dish_id) && !value.message && !value.change
  : value.action === "cart_item" ? Boolean(value.dish_id) && Boolean(value.change) && !value.message
    : value.action === "confirm" ? !value.message && !value.dish_id && !value.change
      : Boolean(value.message) && !value.dish_id && !value.change);
const profileSchema = z.object({
  city: z.string(), diet: z.string(), allergens: z.array(z.string()),
  defaultBudgetRupees: z.number().int(),
});
const cartSchema = z.object({
  restaurant_name: z.string().nullable(),
  items: z.array(z.object({
    dish_id: z.string(), restaurant_id: z.string(), name: z.string(), quantity: z.number().int(),
    unit_price_rupees: z.number().int(), line_total_rupees: z.number().int(),
  })),
  total_rupees: z.number().int(),
  eta_minutes: z.number().int().nullable(),
});
const searchSchema = z.object({
  restaurants: z.array(z.object({
    id: z.string(), name: z.string(), cuisine: z.string(), rating: z.number(),
    matching_dishes: z.array(z.object({
      id: z.string(), name: z.string(), price_rupees: z.number().int(),
      spice_level: z.number().int(), eta_minutes: z.number().int(),
      can_add: z.boolean(), unsafe_reasons: z.array(z.string()),
    })),
  })),
});
const recommendationSchema = z.array(z.object({
  id: z.string(), name: z.string(), cuisine: z.string(), rating: z.number(),
  eta_minutes: z.number().int(),
  dishes: z.array(z.object({ id: z.string(), name: z.string(), price_rupees: z.number().int() })),
}));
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
const orderSchema = z.object({ order_id: z.uuid(), status: z.string(), total_rupees: z.number().int(),
  estimated_delivery_at: z.iso.datetime().nullable() });

type Identity = ReturnType<typeof createIdentityService>;
type Cart = z.infer<typeof cartSchema>;
type Preview = z.infer<typeof previewSchema>;
type Trace = { tool: string; input: Record<string, unknown>; error: boolean; output?: unknown };
export type GenieProgress =
  | { type: "tool_start"; tool: string; input: Record<string, unknown> }
  | { type: "tool_end"; trace: Trace }
  | { type: "text_delta"; text: string }
  | { type: "text_reset" };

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
  return /^(yes|yes please|yep|confirm|go ahead|place (the|my) order|sounds good|haan|han|haan ji|hanji|ji haan|हाँ|हां)[.!।]?$/i.test(text.trim());
}

function isHinglish(text: string) {
  return /[\u0900-\u097f]|\b(?:haan|hanji|chahiye|mujhe|karo|kardo|kar do|khana|khaana|nahi|andar|se kam|hamesha wala|pehle wala)\b/i.test(text);
}

function exactReference(text: string) {
  const hinglish = /^(\d+|ek|do|teen|char|chaar|paanch)\s*(?:kar do|kardo|kar dena|karo)[.!।]?$/i.exec(text.trim());
  if (hinglish) {
    const words: Record<string, number> = { ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5 };
    return words[hinglish[1]!.toLowerCase()] ?? Number(hinglish[1]);
  }
  const match = /^(?:make it|change it to|set (?:the )?quantity to) (\d+|one|two|three|four|five|six|seven|eight|nine|ten)[.!]?$/i.exec(text.trim());
  if (!match) return null;
  const words = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
  const quantity = Number(match[1]);
  return Number.isNaN(quantity) ? words.indexOf(match[1]!.toLowerCase()) + 1 : quantity;
}

function explicitCeiling(text: string) {
  const before = /\b(?:under|below|within|at most|no more than|max(?:imum)?(?: total| budget)?|budget(?: of)?)\s*(?:₹|rs\.?\s*)?([\d,]+)/i.exec(text);
  const after = /(?:₹|rs\.?\s*)?([\d,]+)\s*(?:max|maximum|se kam|ke andar|tak)\b/i.exec(text);
  const amount = Number((before?.[1] ?? after?.[1] ?? "").replaceAll(",", ""));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}

export function createGenieService(
  pool: Pool,
  identity: Identity,
  options: { mcpUrl?: () => string; planner?: Planner; narrator?: Narrator | null } = {},
) {
  const db = drizzle({ client: pool });
  const planner = options.planner ?? planWithModel;
  const narrator = options.narrator === undefined
    ? options.planner ? null : narrateWithModel : options.narrator;
  const getMcpUrl = options.mcpUrl ?? (() => process.env.GENIE_MCP_URL
    ?? `http://127.0.0.1:${process.env.PORT ?? 3000}/mcp`);

  async function turn(userId: string, rawInput: unknown, onProgress?: (event: GenieProgress) => void) {
    const input = turnSchema.parse(rawInput);
    const issued = await identity.issueMcpToken(userId, 5 * 60_000);
    const mcpUrl = new URL(getMcpUrl());
    const client = new McpClient({ name: "twiggy-genie", version: "0.1.0" });
    const trace: Trace[] = [];
    let toolCount = 0;
    let modelUsage: { calls: number; input_tokens: number | null; output_tokens: number | null } = {
      calls: 0, input_tokens: 0, output_tokens: 0,
    };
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
        onProgress?.({ type: "tool_start", tool: name, input: args });
        const result = await client.callTool({ name, arguments: args });
        const entry = { tool: name, input: args, error: result.isError === true,
          output: result.structuredContent ?? result.content };
        trace.push(entry);
        onProgress?.({ type: "tool_end", trace: entry });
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

        const previousReply = [...state.history].reverse().find((entry) => entry.role === "assistant")?.text ?? "";
        const hinglish = isHinglish(input.message && !isYes(input.message) ? input.message : previousReply);
        const say = (english: string, mixed: string) => hinglish ? mixed : english;

        let userText = input.message ?? (input.action === "add_dish"
          ? `[Add dish ${input.dish_id}]` : input.action === "cart_item"
            ? `[Change cart item ${input.dish_id}]` : "[Confirm button]");
        let pendingId = state.pendingConfirmationId;
        let previewTotal = state.previewTotalRupees;
        let previewExpires = state.previewExpiresAt;
        let firstYes = state.firstYesEventId;
        let suggestedDishId = state.suggestedDishId;
        let suggestedQuantity = state.suggestedQuantity;
        let lastOrderId = state.lastOrderId;
        let ceiling = state.spendingCeilingRupees;

        async function finish(message: string, cart: Cart | null = null, preview: Preview | null = null,
          order: z.infer<typeof orderSchema> | null = null,
          recommendations: z.infer<typeof recommendationSchema> = [], streamedMessage = false) {
          const history = [...state.history, { role: "user" as const, text: userText },
            { role: "assistant" as const, text: message }].slice(-12);
          await tx.update(genieState).set({
            history, pendingConfirmationId: pendingId, previewTotalRupees: previewTotal,
            previewExpiresAt: previewExpires, firstYesEventId: firstYes,
            suggestedDishId, suggestedQuantity,
            lastOrderId,
            spendingCeilingRupees: ceiling, updatedAt: new Date(),
          }).where(eq(genieState.userId, userId));
          return { message, cart, preview, order, recommendations, streamed_message: streamedMessage,
            tool_trace: trace, model_usage: modelUsage };
        }

        function clearPreview() {
          pendingId = null;
          previewTotal = null;
          previewExpires = null;
          firstYes = null;
        }

        async function previewCart(cart: Cart) {
          if (cart.items.length === 0) return finish(say("Your cart is empty. What would you like to eat?",
            "Aapka cart khaali hai. Kya khana chahenge?"), cart);
          const preview = await call("preview_order", ceiling === null ? {} : { max_total: ceiling }, previewSchema);
          pendingId = preview.confirmation_id;
          previewTotal = preview.total_rupees;
          previewExpires = new Date(preview.expires_at);
          firstYes = null;
          const items = preview.items.map((item) => `${item.quantity} × ${item.name}`).join(", ");
          const source = cart.restaurant_name ? ` from ${cart.restaurant_name}` : "";
          const text = say(
            `Preview${source}: ${items}. Total ₹${preview.total_rupees} to ${preview.destination_city}. Reply yes or press Confirm to place the order.`,
            `Order preview${source}: ${items}. Total ₹${preview.total_rupees}, delivery ${preview.destination_city}. Order place karne ke liye naya message "haan" bhejein ya Confirm dabayein.`);
          return finish(text, cart, preview);
        }

        if (input.action === "confirm" || (input.message && isYes(input.message))) {
          if (!pendingId || previewTotal === null || !previewExpires) {
            if (!suggestedDishId || input.action === "confirm") {
              return finish(say("What would you like to order?", "Aap kya order karna chahenge?"));
            }
            const dishId = suggestedDishId;
            const quantity = suggestedQuantity ?? 1;
            suggestedDishId = null;
            suggestedQuantity = null;
            try {
              await call("add_to_cart", { dish_id: dishId, quantity }, cartSchema);
              return await previewCart(await call("view_cart", {}, cartSchema));
            } catch (error) {
              if (error instanceof GenieError && error.code === "MCP_ERROR") {
                return finish(`That alternative is no longer available: ${error.message}. What else would you like?`);
              }
              throw error;
            }
          }
          if (previewExpires <= new Date()) {
            clearPreview();
            return finish(say("That preview expired. Please ask me to preview the cart again.",
              "Order preview expire ho gaya. Cart ka naya preview maangiye."));
          }
          if (previewTotal > 2000 && !firstYes) {
            firstYes = input.event_id;
            return finish(say(`This order is ₹${previewTotal}, above ₹2,000. Please send a second yes to place it.`,
              `Yeh order ₹${previewTotal} ka hai, ₹2,000 se zyada. Place karne ke liye ek aur alag "haan" bhejein.`));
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
            lastOrderId = order.order_id;
            return finish(say(`Order ${order.order_id} was placed for ₹${order.total_rupees}.`,
              `Order ${order.order_id} place ho gaya. Total ₹${order.total_rupees}.`), null, null, order);
          } catch (error) {
            if (error instanceof GenieError && error.code === "MCP_ERROR") {
              return finish(`I could not place that order: ${error.message}. Please preview the cart again.`);
            }
            throw error;
          }
        }

        suggestedDishId = null;
        suggestedQuantity = null;
        clearPreview();
        const cart = await call("view_cart", {}, cartSchema);
        if (!profile.city || !profile.diet || !Array.isArray(profile.allergens)) {
          return finish("What city, diet, and allergies should I use before ordering?", cart);
        }
        if (input.action === "cart_item") {
          const item = cart.items.find((entry) => entry.dish_id === input.dish_id);
          if (!item) return finish("That dish is no longer in your cart.", cart);
          userText = `${input.change === "increase" ? "Add one more" : "Remove"} ${item.name}`;
          let changed = false;
          try {
            await call("add_to_cart", { dish_id: item.dish_id,
              quantity: input.change === "increase" ? 1 : 0 }, cartSchema);
            changed = true;
            return await previewCart(await call("view_cart", {}, cartSchema));
          } catch (error) {
            if (error instanceof GenieError && error.code === "MCP_ERROR") {
              const current = changed ? await call("view_cart", {}, cartSchema) : cart;
              const message = changed ? `Cart updated, but preview failed: ${error.message}.`
                : `I could not change that item: ${error.message}.`;
              return finish(message, current);
            }
            throw error;
          }
        }
        if (input.action === "add_dish") {
          suggestedDishId = null;
          suggestedQuantity = null;
          clearPreview();
          let added = false;
          try {
            await call("add_to_cart", { dish_id: input.dish_id!, quantity: 1 }, cartSchema);
            added = true;
            const updated = await call("view_cart", {}, cartSchema);
            const chosen = updated.items.find((item) => item.dish_id === input.dish_id);
            if (chosen) userText = `Add ${chosen.name}`;
            return await previewCart(updated);
          } catch (error) {
            if (error instanceof GenieError && error.code === "MCP_ERROR") {
              const current = added ? await call("view_cart", {}, cartSchema) : cart;
              const message = added ? `Cart updated, but preview failed: ${error.message}.`
                : `I could not add that dish: ${error.message}.`;
              return finish(message, current);
            }
            throw error;
          }
        }
        const reference = input.message ? exactReference(input.message) : null;
        if (reference !== null && cart.items.length === 0) {
          return finish(say("Which dish would you like two of?", "Kis dish ki quantity badhaani hai?"), cart);
        }
        const usualRequest = /\b(?:usual|same as last time|hamesha wala|wahi pehle wala)\b/i.test(input.message ?? "");
        const vagueRequest = /^(something nice|surprise me|anything good|kuch acha|kuch accha)[.!।]?$/i.test(input.message ?? "");
        if (usualRequest && cart.items.length > 0) return previewCart(cart);
        if ((usualRequest || vagueRequest) && cart.items.length === 0) {
          const previous = await call("search_restaurants", {
            previously_ordered: true, limit: 10,
          }, searchSchema);
          const favorite = previous.restaurants.flatMap((restaurant) =>
            restaurant.matching_dishes.filter((dish) => dish.can_add)
              .map((dish) => ({ dish, restaurant })))[0];
          if (favorite) {
            suggestedDishId = favorite.dish.id;
            suggestedQuantity = 1;
            return finish(`Would you like your usual ${favorite.dish.name} from ${favorite.restaurant.name}?`, cart);
          }
          if (usualRequest) return finish(say("I could not find a safe previous order. What food or cuisine would you like?",
            "Aapka koi safe pichhla order nahi mila. Kya khana chahenge?"), cart);
          return finish(say("What food or cuisine are you in the mood for?", "Aaj kya khane ka mann hai?"), cart);
        }

        let plan = reference !== null && cart.items.length === 1
          ? planSchema.parse({ action: "set_quantity", food: null, cuisine: null, restaurant: null,
            target: null, quantity: reference,
            maxEta: null, minSpice: null, maxSpice: null, question: null })
          : await planner({ message: input.message ?? "", profile, cart, history: state.history },
            (usage: ModelUsage) => {
              modelUsage = { calls: 1, input_tokens: usage.inputTokens,
                output_tokens: usage.outputTokens };
            });
        const namedRestaurant = /\b(?:order|food)\s+(?:from|at)\s+([^,?.!]+)/i
          .exec(input.message ?? "")?.[1]?.trim();
        const dietaryNeed = /\b(food|meal|lunch|dinner|breakfast|snack)\b/i.test(input.message ?? "")
          && /\b(jain|vegetarian|vegan|veg|nonveg|eggetarian|gluten[- ]?free|dairy[- ]?free|nut[- ]?free|allerg(?:y|ic|en))\b/i.test(input.message ?? "");
        if (namedRestaurant && (plan.action === "ask" || plan.action === "browse_restaurants")) {
          plan = planSchema.parse({ ...plan, action: "find_food", restaurant: namedRestaurant,
            question: null });
        } else if (plan.action === "ask" && dietaryNeed) {
          plan = planSchema.parse({ ...plan, action: "find_food", question: null });
        }
        const browseRequest = /\b(restaurants?|places to eat)\b/i.test(input.message ?? "")
          && /\b(available|open|nearby|near me|show|list|browse|find|what|which)\b/i.test(input.message ?? "");
        const browseFoodRequest = /\b(search|browse|show|options?|available)\b/i.test(input.message ?? "")
          && !/\b(order|add|buy)\b/i.test(input.message ?? "")
          && Boolean(plan.food || plan.cuisine);
        if (browseRequest || browseFoodRequest) {
          plan = planSchema.parse({ ...plan, action: "browse_restaurants", restaurant: null,
            question: null });
        }
        const userCeiling = explicitCeiling(input.message ?? "");
        if (plan.action === "find_food") ceiling = userCeiling;
        else if (userCeiling !== null) ceiling = userCeiling;
        if (plan.action === "ask") {
          return finish(hinglish ? "Kya khana chahenge?" : oneQuestion(plan.question, "What food or cuisine would you like"), cart);
        }
        if (plan.action === "show_cart") return previewCart(cart);

        let cartChanged = false;
        try {
          if (plan.action === "browse_restaurants") {
            const matches = await call("search_restaurants", {
              ...(plan.food ? { dish_name: plan.food } : {}),
              ...(plan.cuisine ? { cuisine: plan.cuisine } : {}),
              ...(plan.maxEta !== null ? { max_eta_minutes: plan.maxEta } : {}),
              ...(userCeiling !== null ? { max_price_rupees: userCeiling } : {}),
              limit: 6,
            }, searchSchema);
            const recommendations = recommendationSchema.parse(matches.restaurants.flatMap((restaurant) => {
              const safeDishes = restaurant.matching_dishes.filter((dish) => dish.can_add);
              if (safeDishes.length === 0) return [];
              return [{ id: restaurant.id, name: restaurant.name, cuisine: restaurant.cuisine,
                rating: restaurant.rating,
                eta_minutes: Math.min(...safeDishes.map((dish) => dish.eta_minutes)),
                dishes: safeDishes.map((dish) => ({ id: dish.id, name: dish.name,
                  price_rupees: dish.price_rupees })) }];
            }));
            const target = plan.food ?? plan.cuisine;
            const message = recommendations.length
              ? target ? `Here are ${target} options from available restaurants in ${profile.city}. Choose one to add to your cart.`
                : `Here are a few available restaurants in ${profile.city}. Choose a dish to add to your cart.`
              : target ? `I could not find safe ${target} options at an open restaurant in ${profile.city}.`
                : `I could not find an open restaurant with safe dishes in ${profile.city}.`;
            if (recommendations.length && narrator) {
              const previousUsage = modelUsage;
              modelUsage = { calls: previousUsage.calls + 1, input_tokens: null, output_tokens: null };
              let emitted = false;
              try {
                const narration = await narrator((chunk) => {
                  emitted = true;
                  onProgress?.({ type: "text_delta", text: chunk });
                });
                modelUsage = { calls: previousUsage.calls + 1,
                  input_tokens: previousUsage.input_tokens === null || narration.usage.inputTokens === null
                    ? null : previousUsage.input_tokens + narration.usage.inputTokens,
                  output_tokens: previousUsage.output_tokens === null || narration.usage.outputTokens === null
                    ? null : previousUsage.output_tokens + narration.usage.outputTokens };
                return finish(narration.text, cart, null, null, recommendations,
                  Boolean(onProgress && emitted));
              } catch {
                if (emitted) onProgress?.({ type: "text_reset" });
              }
            }
            return finish(message, cart, null, null, recommendations);
          }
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
              || dietaryNeed || userCeiling !== null || plan.maxEta !== null || minSpice !== null || maxSpice !== null;
            if (!plan.food && !plan.cuisine && !plan.restaurant && !clearNeed) {
              return finish("What food or cuisine would you like?", cart);
            }
            const constraints = {
              ...(plan.maxEta !== null ? { max_eta_minutes: plan.maxEta } : {}),
              ...(minSpice !== null ? { min_spice: minSpice } : {}),
              ...(maxSpice !== null ? { max_spice: maxSpice } : {}),
              ...(ceiling !== null ? { max_price_rupees: Math.max(1, Math.floor(ceiling / (plan.quantity ?? 1))) } : {}),
              limit: 20,
            };
            const searchArgs = {
              ...constraints,
              ...(plan.food ? { dish_name: plan.food } : {}),
              ...(plan.cuisine ? { cuisine: plan.cuisine } : {}),
              ...(plan.restaurant ? { restaurant_name: plan.restaurant } : {}),
            };
            const matches = await call("search_restaurants", searchArgs, searchSchema);
            let choice = matches.restaurants.flatMap((restaurant) => restaurant.matching_dishes
              .map((dish) => ({ ...dish, restaurant_id: restaurant.id }))).find((dish) => dish.can_add);
            if (!choice) {
              if (plan.food) {
                const blocked = await call("search_restaurants", { ...searchArgs, show_unsafe: true }, searchSchema);
                const unsafe = blocked.restaurants.flatMap((restaurant) => restaurant.matching_dishes)
                  .find((dish) => !dish.can_add);
                if (unsafe) {
                  const safe = await call("search_restaurants", constraints, searchSchema);
                  const alternative = safe.restaurants.flatMap((restaurant) => restaurant.matching_dishes)
                    .find((dish) => dish.can_add);
                  suggestedDishId = alternative?.id ?? null;
                  suggestedQuantity = alternative ? plan.quantity ?? 1 : null;
                  const suggestion = alternative ? say(` A safe alternative is ${alternative.name}.`,
                    ` Safe alternative ${alternative.name} hai.`) : "";
                  const question = alternative ? say(" Would you like that instead?", " Kya yeh add karein?")
                    : say(" What else would you like?", " Aur kya khana chahenge?");
                  return finish(`${unsafe.unsafe_reasons.join("; ")}.${suggestion}${question}`, cart);
                }
              }
              const broad = await call("search_restaurants", constraints, searchSchema);
              const candidates = broad.restaurants.flatMap((restaurant) => restaurant.matching_dishes
                .filter((dish) => dish.can_add).map((dish) => ({ ...dish,
                  restaurant_id: restaurant.id, restaurant_name: restaurant.name,
                  cuisine: restaurant.cuisine })));
              const categoryName = (value: string) => value.toLowerCase().replace(/[^a-z]+/g, " ")
                .trim().replace(/s$/, "");
              const wantedCategory = [plan.cuisine, plan.food].filter((value): value is string => Boolean(value))
                .map(categoryName);
              const categoryChoice = candidates.find((dish) => wantedCategory.includes(categoryName(dish.cuisine)));
              const broadNeed = !plan.food && !plan.restaurant
                || /\b(food|lunch|dinner|breakfast|snack|meal)\b/i.test(plan.food ?? "");
              if (!plan.restaurant && (categoryChoice || broadNeed && candidates.length > 0)) {
                choice = categoryChoice ?? candidates[0];
              } else {
                let alternative = plan.restaurant ? candidates[0] : undefined;
                if (plan.food && !plan.restaurant) {
                  for (const word of (plan.food.toLowerCase().match(/[a-z]{4,}/g) ?? [])
                    .slice(-2).reverse()) {
                    const similar = await call("search_restaurants", { ...constraints, dish_name: word }, searchSchema);
                    const found = similar.restaurants.flatMap((restaurant) => restaurant.matching_dishes
                      .filter((dish) => dish.can_add).map((dish) => ({ ...dish,
                        restaurant_id: restaurant.id, restaurant_name: restaurant.name,
                        cuisine: restaurant.cuisine })))[0];
                    if (found) { alternative = found; break; }
                  }
                }
                suggestedDishId = alternative?.id ?? null;
                suggestedQuantity = alternative ? plan.quantity ?? 1 : null;
                const unavailable = plan.restaurant ? `I could not find ${plan.restaurant} in ${profile.city}.`
                  : `I could not find ${plan.food ?? plan.cuisine ?? "that request"} in ${profile.city}.`;
                const suggestion = alternative
                  ? ` ${alternative.name} from ${alternative.restaurant_name} is available. Would you like that instead?`
                  : " What other food or cuisine would you like?";
                return finish(unavailable + suggestion, cart);
              }
            }
            if (!choice) return finish("I could not find a safe match. What else would you like?", cart);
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

  async function state(userId: string) {
    const [row] = await db.select().from(genieState).where(eq(genieState.userId, userId));
    return {
      history: row?.history ?? [],
      pending_preview: Boolean(row?.pendingConfirmationId && row.previewExpiresAt
        && row.previewExpiresAt > new Date()),
      preview_total_rupees: row?.previewTotalRupees ?? null,
      preview_expires_at: row?.previewExpiresAt?.toISOString() ?? null,
      needs_second_yes: Boolean(row?.firstYesEventId),
      last_order_id: row?.lastOrderId ?? null,
    };
  }

  return { turn, state };
}
