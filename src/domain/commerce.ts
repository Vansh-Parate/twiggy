import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { and, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { z } from "zod";
import { citySchema, destinationCoordinates } from "../db/city-coordinates.js";
import {
  cartItems,
  carts,
  confirmations,
  dishes,
  orders,
  orderItems,
  orderStatusEvents,
  profiles,
  restaurants,
} from "../db/schema.js";

export type ErrorCode =
  | "INVALID_INPUT"
  | "PROFILE_NOT_FOUND"
  | "DISH_NOT_FOUND"
  | "RESTAURANT_NOT_FOUND"
  | "RESTAURANT_CLOSED"
  | "DIET_CONFLICT"
  | "ALLERGEN_CONFLICT"
  | "CART_RESTAURANT_CONFLICT"
  | "CART_ITEM_NOT_FOUND"
  | "CART_EMPTY"
  | "MAX_TOTAL_EXCEEDED"
  | "CONFIRMATION_INVALID"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_USED"
  | "CART_CHANGED"
  | "HIGH_VALUE_CONFIRMATION_REQUIRED"
  | "ORDER_NOT_FOUND"
  | "CANCELLATION_CLOSED"
  | "ORDER_STATUS_FINAL";

export class DomainError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly suggestion?: { dishId: string; name: string; priceRupees: number },
  ) {
    super(message);
    this.name = "DomainError";
  }
}

const searchSchema = z.object({
  cuisine: z.string().min(1).optional(),
  dishName: z.string().min(1).optional(),
  restaurantName: z.string().min(1).optional(),
  showUnsafe: z.boolean().optional(),
  vegType: z.enum(["veg", "egg", "nonveg"]).optional(),
  maxPriceRupees: z.number().int().positive().optional(),
  minRating: z.number().min(0).max(5).optional(),
  minSpice: z.number().int().min(0).max(5).optional(),
  maxSpice: z.number().int().min(0).max(5).optional(),
  excludeAllergens: z.array(z.string().min(1)).optional(),
  maxEtaMinutes: z.number().int().nonnegative().optional(),
});
const previewSchema = z.object({ maxTotal: z.number().int().nonnegative().optional() });
const placeSchema = z.object({
  confirmationId: z.uuid(),
  confirmHighValue: z.boolean().optional(),
});

type SearchFilters = z.infer<typeof searchSchema>;
type Profile = typeof profiles.$inferSelect;
type Dish = typeof dishes.$inferSelect;
type Restaurant = typeof restaurants.$inferSelect;
type CartItem = { dish: Dish; quantity: number };

function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new DomainError("INVALID_INPUT", "Invalid input");
  return result.data;
}

function dietAllows(profile: Profile, dish: Dish) {
  switch (profile.diet) {
    case "veg": return dish.vegType === "veg";
    case "jain": return dish.jainFriendly;
    case "eggetarian": return dish.vegType === "veg" || dish.vegType === "egg";
    case "nonveg": return true;
  }
}

function hasAllergen(profile: Profile, dish: Dish) {
  const blocked = new Set(profile.allergens.map((value) => value.toLowerCase()));
  return dish.allergens.some((value) => blocked.has(value.toLowerCase()));
}

function isWithinHours(hours: string, now: Date) {
  const current = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
  const [start, end] = hours.split("-");
  return start <= end ? current >= start && current < end : current >= start || current < end;
}

function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const latitudeDelta = radians(b.lat - a.lat);
  const longitudeDelta = radians(b.lng - a.lng);
  const value = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

export function createCommerceService(
  pool: Pool,
  options: {
    now?: () => Date;
    citySpeedKmh?: number;
    enforceOpenHours?: boolean;
    statusIntervalMs?: number;
  } = {},
) {
  const db = drizzle({ client: pool });
  const statusEvents = new EventEmitter();
  const clock = options.now ?? (() => new Date());
  const speed = options.citySpeedKmh ?? Number(process.env.CITY_SPEED_KMH ?? 20);
  const enforceHours = options.enforceOpenHours ?? process.env.ENFORCE_OPEN_HOURS === "true";
  const statusIntervalMs = options.statusIntervalMs ?? Number(process.env.ORDER_STATUS_INTERVAL_MS ?? 60_000);
  if (!Number.isFinite(speed) || speed <= 0) throw new Error("CITY_SPEED_KMH must be positive");
  if (!Number.isInteger(statusIntervalMs) || statusIntervalMs <= 0) {
    throw new Error("ORDER_STATUS_INTERVAL_MS must be a positive integer");
  }

  function emitStatus(orderId: string, userId: string, status: string) {
    statusEvents.emit("status", { orderId, userId, status });
  }

  function onStatusChange(listener: (event: { orderId: string; userId: string; status: string }) => void) {
    statusEvents.on("status", listener);
    return () => statusEvents.off("status", listener);
  }

  async function getProfile(userId: string) {
    const [profile] = await db.select().from(profiles).where(eq(profiles.userId, userId));
    if (!profile) throw new DomainError("PROFILE_NOT_FOUND", "Profile not found");
    const city = citySchema.safeParse(profile.city);
    if (!city.success) throw new DomainError("INVALID_INPUT", "Profile city is unsupported");
    return { ...profile, city: city.data };
  }

  async function getCart(userId: string) {
    const [cart] = await db.select().from(carts).where(eq(carts.userId, userId));
    return cart;
  }

  async function getCartItems(cartId: string) {
    const rows = await db.select({
      dish: dishes,
      quantity: cartItems.quantity,
    }).from(cartItems)
      .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
      .where(eq(cartItems.cartId, cartId));
    return rows as CartItem[];
  }

  async function getRestaurant(id: string) {
    const [restaurant] = await db.select().from(restaurants).where(eq(restaurants.id, id));
    if (!restaurant) throw new DomainError("RESTAURANT_NOT_FOUND", "Restaurant not found");
    return restaurant;
  }

  async function getDish(id: string) {
    const [dish] = await db.select().from(dishes).where(eq(dishes.id, id));
    if (!dish) throw new DomainError("DISH_NOT_FOUND", "Dish not found");
    return dish;
  }

  function ensureOpen(restaurant: Restaurant) {
    if (!restaurant.isOpen || (enforceHours && !isWithinHours(restaurant.openHours, clock()))) {
      throw new DomainError("RESTAURANT_CLOSED", "Restaurant is closed");
    }
  }

  function unsafeReasons(profile: Profile, dish: Dish, restaurant: Restaurant) {
    const reasons: string[] = [];
    if (!restaurant.isOpen || (enforceHours && !isWithinHours(restaurant.openHours, clock()))) {
      reasons.push("Restaurant is closed");
    }
    if (!dietAllows(profile, dish)) reasons.push(`Does not match your ${profile.diet} diet`);
    for (const allergen of dish.allergens) {
      if (profile.allergens.some((blocked) => blocked.toLowerCase() === allergen.toLowerCase())) {
        reasons.push(`Contains your allergen: ${allergen}`);
      }
    }
    return reasons;
  }

  async function safeSuggestion(profile: Profile, rejected: Dish) {
    const rows = await db.select().from(dishes).where(eq(dishes.restaurantId, rejected.restaurantId));
    const alternative = rows
      .filter((dish) => dish.id !== rejected.id && dietAllows(profile, dish)
        && !hasAllergen(profile, dish) && dish.priceRupees <= profile.defaultBudgetRupees)
      .sort((a, b) => b.rating - a.rating)[0];
    return alternative
      ? { dishId: alternative.id, name: alternative.name, priceRupees: alternative.priceRupees }
      : undefined;
  }

  async function ensureDishAllowed(profile: Profile, dish: Dish, restaurant: Restaurant) {
    ensureOpen(restaurant);
    if (!dietAllows(profile, dish)) {
      throw new DomainError("DIET_CONFLICT", "Dish does not match your diet", await safeSuggestion(profile, dish));
    }
    if (hasAllergen(profile, dish)) {
      throw new DomainError("ALLERGEN_CONFLICT", "Dish contains an allergen in your profile", await safeSuggestion(profile, dish));
    }
  }

  type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

  async function checkedCart(tx: Transaction, userId: string, cartId: string) {
    const [rawProfile] = await tx.select().from(profiles)
      .where(eq(profiles.userId, userId)).for("share");
    if (!rawProfile) throw new DomainError("PROFILE_NOT_FOUND", "Profile not found");
    const city = citySchema.safeParse(rawProfile.city);
    if (!city.success) throw new DomainError("INVALID_INPUT", "Profile city is unsupported");
    const profile = { ...rawProfile, city: city.data };
    const items = await tx.select({ dish: dishes, quantity: cartItems.quantity })
      .from(cartItems).innerJoin(dishes, eq(cartItems.dishId, dishes.id))
      .where(eq(cartItems.cartId, cartId)).for("share");
    if (items.length === 0) throw new DomainError("CART_EMPTY", "Cart is empty");
    const restaurantId = items[0]!.dish.restaurantId;
    const [restaurant] = await tx.select().from(restaurants)
      .where(eq(restaurants.id, restaurantId)).for("share");
    if (!restaurant) throw new DomainError("RESTAURANT_NOT_FOUND", "Restaurant not found");
    for (const item of items) {
      if (item.dish.restaurantId !== restaurantId) {
        throw new DomainError("CART_RESTAURANT_CONFLICT", "Cart contains multiple restaurants");
      }
      await ensureDishAllowed(profile, item.dish, restaurant);
    }
    const totalRupees = items.reduce((sum, item) => sum + item.dish.priceRupees * item.quantity, 0);
    const destination = destinationCoordinates(profile);
    const travelMinutes = Math.ceil(haversineKm(
      { lat: restaurant.latitude, lng: restaurant.longitude }, destination,
    ) / speed * 60);
    const etaMinutes = Math.max(...items.map((item) => item.dish.prepMinutes)) + travelMinutes;
    return { profile, items, totalRupees, destination, etaMinutes };
  }

  function cartHash(
    userId: string,
    cartId: string,
    version: number,
    checked: Awaited<ReturnType<typeof checkedCart>>,
  ) {
    const payload = {
      userId,
      cartId,
      version,
      items: checked.items.map(({ dish, quantity }) => ({
        id: dish.id,
        restaurantId: dish.restaurantId,
        quantity,
        priceRupees: dish.priceRupees,
      })).sort((a, b) => a.id.localeCompare(b.id)),
      totalRupees: checked.totalRupees,
      city: checked.profile.city,
      address: checked.profile.address,
      destination: checked.destination,
    };
    return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  }

  async function searchDishes(userId: string, input: SearchFilters) {
    const filters = parseInput(searchSchema, input);
    const profile = await getProfile(userId);
    const destination = destinationCoordinates(profile);
    const rows = await db.select({
      dish: dishes,
      restaurant: restaurants,
    }).from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(eq(restaurants.city, profile.city));
    return rows.flatMap(({ dish, restaurant }) => {
      const reasons = unsafeReasons(profile, dish, restaurant);
      if (reasons.length && !filters.showUnsafe) return [];
      if (filters.cuisine && restaurant.cuisine.toLowerCase() !== filters.cuisine.toLowerCase()) return [];
      if (filters.dishName && !dish.name.toLowerCase().includes(filters.dishName.toLowerCase())) return [];
      if (filters.restaurantName
        && !restaurant.name.toLowerCase().includes(filters.restaurantName.toLowerCase())) return [];
      if (filters.vegType && dish.vegType !== filters.vegType) return [];
      if (filters.maxPriceRupees !== undefined && dish.priceRupees > filters.maxPriceRupees) return [];
      if (filters.minRating !== undefined && dish.rating < filters.minRating) return [];
      if (filters.minSpice !== undefined && dish.spiceLevel < filters.minSpice) return [];
      if (filters.maxSpice !== undefined && dish.spiceLevel > filters.maxSpice) return [];
      const excluded = new Set(filters.excludeAllergens?.map((value) => value.toLowerCase()));
      if (dish.allergens.some((value) => excluded.has(value.toLowerCase()))) return [];
      const distance = haversineKm(
        { lat: restaurant.latitude, lng: restaurant.longitude },
        destination,
      );
      const etaMinutes = dish.prepMinutes + Math.ceil(distance / speed * 60);
      if (filters.maxEtaMinutes !== undefined && etaMinutes > filters.maxEtaMinutes) return [];
      return [{
        id: dish.id,
        restaurantId: restaurant.id,
        restaurantName: restaurant.name,
        restaurantCuisine: restaurant.cuisine,
        restaurantRating: restaurant.rating,
        name: dish.name,
        vegType: dish.vegType,
        jainFriendly: dish.jainFriendly,
        spiceLevel: dish.spiceLevel,
        allergens: dish.allergens,
        priceRupees: dish.priceRupees,
        rating: dish.rating,
        etaMinutes,
        canAdd: reasons.length === 0,
        unsafeReasons: reasons,
      }];
    }).sort((a, b) => b.rating - a.rating || a.id.localeCompare(b.id));
  }

  async function getMenu(userId: string, restaurantId: string) {
    const profile = await getProfile(userId);
    const restaurant = await getRestaurant(restaurantId);
    const rows = await db.select().from(dishes).where(eq(dishes.restaurantId, restaurantId));
    return {
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        city: restaurant.city,
        cuisine: restaurant.cuisine,
        rating: restaurant.rating,
        isOpen: restaurant.isOpen,
      },
      dishes: rows.map((dish) => {
        const reasons = unsafeReasons(profile, dish, restaurant);
        return {
          id: dish.id,
          name: dish.name,
          vegType: dish.vegType,
          jainFriendly: dish.jainFriendly,
          spiceLevel: dish.spiceLevel,
          allergens: dish.allergens,
          priceRupees: dish.priceRupees,
          prepMinutes: dish.prepMinutes,
          rating: dish.rating,
          canAdd: reasons.length === 0,
          unsafeReasons: reasons,
        };
      }),
    };
  }

  async function addToCart(userId: string, dishId: string, quantity: number) {
    parseInput(z.number().int().nonnegative(), quantity);
    if (quantity === 0) return setCartItemQuantity(userId, dishId, 0);
    const profile = await getProfile(userId);
    const dish = await getDish(dishId);
    const restaurant = await getRestaurant(dish.restaurantId);
    await ensureDishAllowed(profile, dish, restaurant);
    await db.transaction(async (tx) => {
      await tx.insert(carts).values({ userId }).onConflictDoNothing({ target: carts.userId });
      const [cart] = await tx.select().from(carts).where(eq(carts.userId, userId)).for("update");
      if (!cart) throw new Error("Cart missing after insert");
      const existing = await tx.select({ dishId: cartItems.dishId, quantity: cartItems.quantity })
        .from(cartItems).where(eq(cartItems.cartId, cart.id));
      if (existing.length) {
        const [first] = await tx.select({ restaurantId: dishes.restaurantId }).from(dishes)
          .where(eq(dishes.id, existing[0]!.dishId));
        if (first?.restaurantId !== dish.restaurantId) {
          throw new DomainError("CART_RESTAURANT_CONFLICT", "Cart is for another restaurant");
        }
      }
      const previous = existing.find((item) => item.dishId === dishId);
      if (previous) {
        await tx.update(cartItems).set({ quantity: previous.quantity + quantity })
          .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dishId)));
      } else {
        await tx.insert(cartItems).values({ cartId: cart.id, dishId, quantity });
      }
      await tx.update(carts).set({ version: cart.version + 1, updatedAt: clock() }).where(eq(carts.id, cart.id));
    });
    return viewCart(userId);
  }

  async function viewCart(userId: string) {
    const cart = await getCart(userId);
    if (!cart) return { items: [], restaurantName: null, restaurantCuisine: null,
      totalRupees: 0, etaMinutes: null };
    const items = await getCartItems(cart.id);
    if (items.length === 0) return { items: [], restaurantName: null, restaurantCuisine: null,
      totalRupees: 0, etaMinutes: null };
    const profile = await getProfile(userId);
    const restaurant = await getRestaurant(items[0]!.dish.restaurantId);
    const travelMinutes = Math.ceil(haversineKm(
      { lat: restaurant.latitude, lng: restaurant.longitude },
      destinationCoordinates(profile),
    ) / speed * 60);
    return {
      restaurantName: restaurant.name,
      restaurantCuisine: restaurant.cuisine,
      items: items.map(({ dish, quantity }) => ({
        dishId: dish.id,
        name: dish.name,
        restaurantId: dish.restaurantId,
        quantity,
        unitPriceRupees: dish.priceRupees,
        lineTotalRupees: dish.priceRupees * quantity,
      })),
      totalRupees: items.reduce((sum, item) => sum + item.dish.priceRupees * item.quantity, 0),
      etaMinutes: Math.max(...items.map((item) => item.dish.prepMinutes)) + travelMinutes,
    };
  }

  async function setCartItemQuantity(userId: string, dishId: string, quantity: number) {
    parseInput(z.number().int().nonnegative(), quantity);
    await db.transaction(async (tx) => {
      const [cart] = await tx.select().from(carts).where(eq(carts.userId, userId)).for("update");
      if (!cart) throw new DomainError("CART_ITEM_NOT_FOUND", "Cart item not found");
      const [item] = await tx.select().from(cartItems)
        .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dishId)));
      if (!item) throw new DomainError("CART_ITEM_NOT_FOUND", "Cart item not found");
      if (quantity === 0) {
        await tx.delete(cartItems).where(eq(cartItems.id, item.id));
      } else {
        await checkedCart(tx, userId, cart.id);
        await tx.update(cartItems).set({ quantity }).where(eq(cartItems.id, item.id));
      }
      await tx.update(carts).set({ version: cart.version + 1, updatedAt: clock() }).where(eq(carts.id, cart.id));
    });
    return viewCart(userId);
  }

  async function previewOrder(userId: string, input: { maxTotal?: number }) {
    const { maxTotal } = parseInput(previewSchema, input);
    return db.transaction(async (tx) => {
      const [cart] = await tx.select().from(carts).where(eq(carts.userId, userId)).for("update");
      if (!cart) throw new DomainError("CART_EMPTY", "Cart is empty");
      const checked = await checkedCart(tx, userId, cart.id);
      if (maxTotal !== undefined && checked.totalRupees > maxTotal) {
        throw new DomainError("MAX_TOTAL_EXCEEDED", "Cart exceeds the requested maximum");
      }
      const [confirmation] = await tx.insert(confirmations).values({
        userId,
        cartId: cart.id,
        cartVersion: cart.version,
        cartHash: cartHash(userId, cart.id, cart.version, checked),
        totalRupees: checked.totalRupees,
        expiresAt: new Date(clock().getTime() + 10 * 60_000),
      }).returning({ id: confirmations.id, expiresAt: confirmations.expiresAt });
      if (!confirmation) throw new Error("Confirmation insert failed");
      return {
        confirmationId: confirmation.id,
        expiresAt: confirmation.expiresAt,
        totalRupees: checked.totalRupees,
        items: checked.items.map(({ dish, quantity }) => ({
          dishId: dish.id,
          name: dish.name,
          quantity,
          unitPriceRupees: dish.priceRupees,
        })),
        destination: {
          city: checked.profile.city,
          address: checked.profile.address,
          ...checked.destination,
        },
      };
    });
  }

  async function placeOrder(userId: string, input: { confirmationId: string; confirmHighValue?: boolean }) {
    const { confirmationId, confirmHighValue } = parseInput(placeSchema, input);
    const result = await db.transaction(async (tx) => {
      const [confirmation] = await tx.select().from(confirmations)
        .where(eq(confirmations.id, confirmationId)).for("update");
      if (!confirmation || confirmation.userId !== userId) {
        throw new DomainError("CONFIRMATION_INVALID", "Confirmation not found");
      }
      if (confirmation.consumedAt) throw new DomainError("CONFIRMATION_USED", "Confirmation already used");
      if (confirmation.expiresAt.getTime() <= clock().getTime()) {
        throw new DomainError("CONFIRMATION_EXPIRED", "Confirmation expired");
      }
      const [cart] = await tx.select().from(carts).where(eq(carts.id, confirmation.cartId)).for("update");
      if (!cart || cart.userId !== userId) throw new DomainError("CART_CHANGED", "Cart changed");
      if (cart.version !== confirmation.cartVersion) {
        throw new DomainError("CART_CHANGED", "Cart changed");
      }
      const checked = await checkedCart(tx, userId, cart.id);
      if (checked.totalRupees !== confirmation.totalRupees
        || cartHash(userId, cart.id, cart.version, checked) !== confirmation.cartHash) {
        throw new DomainError("CART_CHANGED", "Cart or destination changed");
      }
      if (checked.totalRupees > 2000 && confirmHighValue !== true) {
        throw new DomainError("HIGH_VALUE_CONFIRMATION_REQUIRED", "Ask the user to confirm this high-value order again");
      }
      await tx.update(confirmations).set({ consumedAt: clock() }).where(eq(confirmations.id, confirmationId));
      const placedAt = clock();
      const [order] = await tx.insert(orders).values({
        userId,
        totalRupees: checked.totalRupees,
        destinationCity: checked.profile.city,
        deliveryAddress: checked.profile.address,
        destinationLatitude: checked.destination.lat,
        destinationLongitude: checked.destination.lng,
        estimatedDeliveryAt: new Date(placedAt.getTime() + checked.etaMinutes * 60_000),
        createdAt: placedAt,
        updatedAt: placedAt,
      }).returning();
      if (!order) throw new Error("Order insert failed");
      await tx.insert(orderItems).values(checked.items.map(({ dish, quantity }) => ({
        orderId: order.id,
        dishId: dish.id,
        dishName: dish.name,
        unitPriceRupees: dish.priceRupees,
        quantity,
      })));
      await tx.insert(orderStatusEvents).values({ orderId: order.id, status: "PLACED", occurredAt: placedAt });
      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      await tx.update(carts).set({ version: cart.version + 1, updatedAt: clock() }).where(eq(carts.id, cart.id));
      return { id: order.id, status: order.status, totalRupees: order.totalRupees,
        estimatedDeliveryAt: order.estimatedDeliveryAt };
    });
    emitStatus(result.id, userId, result.status);
    return result;
  }

  async function trackOrder(userId: string, orderId: string) {
    const [order] = await db.select().from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.userId, userId)));
    if (!order) throw new DomainError("ORDER_NOT_FOUND", "Order not found");
    const events = await db.select({
      status: orderStatusEvents.status,
      occurredAt: orderStatusEvents.occurredAt,
    }).from(orderStatusEvents).where(eq(orderStatusEvents.orderId, orderId))
      .orderBy(orderStatusEvents.occurredAt);
    return { id: order.id, status: order.status, totalRupees: order.totalRupees,
      estimatedDeliveryAt: order.estimatedDeliveryAt, events };
  }

  async function cancelOrder(userId: string, orderId: string) {
    const result = await db.transaction(async (tx) => {
      const [order] = await tx.select().from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.userId, userId))).for("update");
      if (!order) throw new DomainError("ORDER_NOT_FOUND", "Order not found");
      if (order.status !== "PLACED" && order.status !== "ACCEPTED") {
        throw new DomainError("CANCELLATION_CLOSED", "Order can no longer be cancelled");
      }
      await tx.update(orders).set({ status: "CANCELLED", updatedAt: clock() }).where(eq(orders.id, orderId));
      await tx.insert(orderStatusEvents).values({ orderId, status: "CANCELLED", occurredAt: clock() });
      return { id: order.id, status: "CANCELLED" as const };
    });
    emitStatus(result.id, userId, result.status);
    return result;
  }

  async function advanceOrderStatus(orderId: string) {
    const next = {
      PLACED: "ACCEPTED",
      ACCEPTED: "PREPARING",
      PREPARING: "OUT_FOR_DELIVERY",
      OUT_FOR_DELIVERY: "DELIVERED",
    } as const;
    const result = await db.transaction(async (tx) => {
      const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
      if (!order) throw new DomainError("ORDER_NOT_FOUND", "Order not found");
      const status = next[order.status as keyof typeof next];
      if (!status) throw new DomainError("ORDER_STATUS_FINAL", "Order status is final");
      await tx.update(orders).set({ status, updatedAt: clock() }).where(eq(orders.id, orderId));
      await tx.insert(orderStatusEvents).values({ orderId, status, occurredAt: clock() });
      return { id: orderId, userId: order.userId, status };
    });
    emitStatus(result.id, result.userId, result.status);
    return { id: result.id, status: result.status };
  }

  async function advanceDueOrders() {
    const active = await db.select({ id: orders.id }).from(orders)
      .where(inArray(orders.status, ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY"]));
    const next = {
      PLACED: "ACCEPTED",
      ACCEPTED: "PREPARING",
      PREPARING: "OUT_FOR_DELIVERY",
      OUT_FOR_DELIVERY: "DELIVERED",
    } as const;
    let advanced = 0;
    const now = clock();
    for (const { id } of active) {
      const changes = await db.transaction(async (tx) => {
        const [order] = await tx.select().from(orders).where(eq(orders.id, id)).for("update");
        if (!order) return [];
        const events: Array<{ status: (typeof orders.$inferSelect)["status"]; occurredAt: Date }> = [];
        let status = order.status;
        let time = order.updatedAt;
        while (status in next && now.getTime() - time.getTime() >= statusIntervalMs) {
          time = new Date(time.getTime() + statusIntervalMs);
          status = next[status as keyof typeof next];
          events.push({ status, occurredAt: time });
        }
        if (events.length) {
          await tx.update(orders).set({ status, updatedAt: time }).where(eq(orders.id, id));
          await tx.insert(orderStatusEvents).values(events.map((event) => ({
            orderId: id,
            status: event.status,
            occurredAt: event.occurredAt,
          })));
        }
        return events.map((event) => ({ ...event, userId: order.userId }));
      });
      for (const event of changes) {
        emitStatus(id, event.userId, event.status);
        advanced++;
      }
    }
    return advanced;
  }

  return {
    searchDishes,
    getMenu,
    addToCart,
    setCartItemQuantity,
    viewCart,
    previewOrder,
    placeOrder,
    trackOrder,
    cancelOrder,
    advanceOrderStatus,
    advanceDueOrders,
    onStatusChange,
  };
}
