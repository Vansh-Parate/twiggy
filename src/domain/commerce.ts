import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { z } from "zod";
import { citySchema, destinationCoordinates } from "../db/city-coordinates.js";
import {
  cartItems,
  carts,
  confirmations,
  dishes,
  groupConfirmations,
  groupItems,
  groupMembers,
  groups,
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
  | "ORDER_STATUS_FINAL"
  | "GROUP_NOT_FOUND"
  | "GROUP_CLOSED"
  | "GROUP_NOT_HOST"
  | "GROUP_ITEM_NOT_FOUND"
  | "GROUP_RESTAURANT_CONFLICT"
  | "GROUP_CHANGED"
  | "INVITE_INVALID";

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
  previouslyOrdered: z.boolean().optional(),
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
    const previous = filters.previouslyOrdered ? await db.select({
      dishId: orderItems.dishId,
      quantity: sql<number>`sum(${orderItems.quantity})::int`,
    }).from(orderItems).innerJoin(orders, eq(orderItems.orderId, orders.id))
      .where(and(eq(orders.userId, userId), ne(orders.status, "CANCELLED")))
      .groupBy(orderItems.dishId) : [];
    const previousCount = new Map(previous.map((row) => [row.dishId, row.quantity]));
    const rows = await db.select({
      dish: dishes,
      restaurant: restaurants,
    }).from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(eq(restaurants.city, profile.city));
    return rows.flatMap(({ dish, restaurant }) => {
      const reasons = unsafeReasons(profile, dish, restaurant);
      if (reasons.length && !filters.showUnsafe) return [];
      if (filters.previouslyOrdered && !previousCount.has(dish.id)) return [];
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
    }).sort((a, b) => (filters.previouslyOrdered
      ? (previousCount.get(b.id) ?? 0) - (previousCount.get(a.id) ?? 0) : 0)
      || b.rating - a.rating || a.id.localeCompare(b.id));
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

  function newInvite() {
    const token = randomBytes(32).toString("base64url");
    return { token, hash: createHash("sha256").update(token).digest("hex") };
  }

  async function memberGroup(userId: string, groupId: string) {
    const [membership] = await db.select().from(groupMembers)
      .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)));
    if (!membership) throw new DomainError("GROUP_NOT_FOUND", "Group not found");
    const [group] = await db.select().from(groups).where(eq(groups.id, groupId));
    if (!group) throw new DomainError("GROUP_NOT_FOUND", "Group not found");
    return group;
  }

  async function viewGroup(userId: string, groupId: string) {
    const group = await memberGroup(userId, groupId);
    const restaurant = await getRestaurant(group.restaurantId);
    const items = await db.select({ item: groupItems, dish: dishes }).from(groupItems)
      .innerJoin(dishes, eq(groupItems.dishId, dishes.id))
      .where(eq(groupItems.groupId, groupId));
    const members = await db.select({ id: groupMembers.id }).from(groupMembers)
      .where(eq(groupMembers.groupId, groupId));
    return {
      id: group.id, status: group.status, version: group.version,
      isHost: group.hostUserId === userId,
      restaurant: { id: restaurant.id, name: restaurant.name, cuisine: restaurant.cuisine },
      memberCount: members.length,
      items: items.map(({ item, dish }) => ({
        dishId: dish.id, name: dish.name, quantity: item.quantity,
        unitPriceRupees: group.status === "PLACED" ? item.placedUnitPriceRupees ?? dish.priceRupees : dish.priceRupees,
        lineTotalRupees: (group.status === "PLACED" ? item.placedUnitPriceRupees ?? dish.priceRupees
          : dish.priceRupees) * item.quantity,
        contributor: item.userId === userId ? "You" : item.userId === group.hostUserId ? "Host" : "Friend",
        canEdit: item.userId === userId && group.status === "OPEN",
      })),
      totalRupees: group.status === "PLACED" && group.placedTotalRupees !== null
        ? group.placedTotalRupees
        : items.reduce((sum, { item, dish }) => sum + item.quantity * dish.priceRupees, 0),
      orderId: group.hostUserId === userId ? group.orderId : null,
    };
  }

  async function createGroup(userId: string) {
    const invite = newInvite();
    const id = await db.transaction(async (tx) => {
      const [cart] = await tx.select().from(carts).where(eq(carts.userId, userId)).for("update");
      if (!cart) throw new DomainError("CART_EMPTY", "Add a dish before starting a group");
      const checked = await checkedCart(tx, userId, cart.id);
      const restaurantId = checked.items[0]!.dish.restaurantId;
      const [restaurant] = await tx.select().from(restaurants).where(eq(restaurants.id, restaurantId));
      if (restaurant?.city !== checked.profile.city) {
        throw new DomainError("GROUP_RESTAURANT_CONFLICT", "Choose a restaurant in your delivery city");
      }
      const [group] = await tx.insert(groups).values({
        hostUserId: userId, restaurantId, inviteHash: invite.hash,
        inviteExpiresAt: new Date(clock().getTime() + 7 * 24 * 60 * 60_000),
      }).returning({ id: groups.id });
      if (!group) throw new Error("Group insert failed");
      await tx.insert(groupMembers).values({ groupId: group.id, userId });
      await tx.insert(groupItems).values(checked.items.map(({ dish, quantity }) => ({
        groupId: group.id, userId, dishId: dish.id, quantity,
      })));
      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
      await tx.update(carts).set({ version: cart.version + 1, updatedAt: clock() })
        .where(eq(carts.id, cart.id));
      return group.id;
    });
    return { id, inviteToken: invite.token };
  }

  async function joinGroup(userId: string, token: string) {
    const validToken = parseInput(z.string().min(20).max(200), token);
    const hash = createHash("sha256").update(validToken).digest("hex");
    const id = await db.transaction(async (tx) => {
      const [group] = await tx.select().from(groups).where(eq(groups.inviteHash, hash)).for("update");
      if (!group || group.status !== "OPEN" || !group.inviteExpiresAt
        || group.inviteExpiresAt <= clock()) {
        throw new DomainError("INVITE_INVALID", "Invite link is invalid or expired");
      }
      await getProfile(userId);
      await tx.insert(groupMembers).values({ groupId: group.id, userId })
        .onConflictDoNothing({ target: [groupMembers.groupId, groupMembers.userId] });
      return group.id;
    });
    return viewGroup(userId, id);
  }

  async function rotateGroupInvite(userId: string, groupId: string) {
    const invite = newInvite();
    await db.transaction(async (tx) => {
      const [group] = await tx.select().from(groups).where(eq(groups.id, groupId)).for("update");
      if (!group || group.hostUserId !== userId) throw new DomainError("GROUP_NOT_HOST", "Only the host can manage the invite");
      if (group.status !== "OPEN") throw new DomainError("GROUP_CLOSED", "Group is already placed");
      await tx.update(groups).set({ inviteHash: invite.hash,
        inviteExpiresAt: new Date(clock().getTime() + 7 * 24 * 60 * 60_000) })
        .where(eq(groups.id, groupId));
    });
    return { inviteToken: invite.token };
  }

  async function revokeGroupInvite(userId: string, groupId: string) {
    await db.transaction(async (tx) => {
      const [group] = await tx.select().from(groups).where(eq(groups.id, groupId)).for("update");
      if (!group || group.hostUserId !== userId) throw new DomainError("GROUP_NOT_HOST", "Only the host can manage the invite");
      if (group.status !== "OPEN") throw new DomainError("GROUP_CLOSED", "Group is already placed");
      await tx.update(groups).set({ inviteHash: null, inviteExpiresAt: null }).where(eq(groups.id, groupId));
    });
    return { revoked: true };
  }

  async function groupMenu(userId: string, groupId: string) {
    const group = await memberGroup(userId, groupId);
    return getMenu(userId, group.restaurantId);
  }

  async function setGroupItem(userId: string, groupId: string, dishId: string, quantity: number) {
    parseInput(z.number().int().min(0).max(50), quantity);
    await db.transaction(async (tx) => {
      const [group] = await tx.select().from(groups).where(eq(groups.id, groupId)).for("update");
      if (!group) throw new DomainError("GROUP_NOT_FOUND", "Group not found");
      const [member] = await tx.select().from(groupMembers).where(and(
        eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId),
      ));
      if (!member) throw new DomainError("GROUP_NOT_FOUND", "Group not found");
      if (group.status !== "OPEN") throw new DomainError("GROUP_CLOSED", "Group is already placed");
      const [existing] = await tx.select().from(groupItems).where(and(
        eq(groupItems.groupId, groupId), eq(groupItems.userId, userId), eq(groupItems.dishId, dishId),
      ));
      if (quantity === 0) {
        if (!existing) throw new DomainError("GROUP_ITEM_NOT_FOUND", "Your group item was not found");
        await tx.delete(groupItems).where(eq(groupItems.id, existing.id));
      } else {
        const [profile] = await tx.select().from(profiles).where(eq(profiles.userId, userId)).for("share");
        if (!profile) throw new DomainError("PROFILE_NOT_FOUND", "Profile not found");
        const [dish] = await tx.select().from(dishes).where(eq(dishes.id, dishId));
        if (!dish) throw new DomainError("DISH_NOT_FOUND", "Dish not found");
        if (dish.restaurantId !== group.restaurantId) {
          throw new DomainError("GROUP_RESTAURANT_CONFLICT", "Choose a dish from the group's restaurant");
        }
        const [restaurant] = await tx.select().from(restaurants)
          .where(eq(restaurants.id, group.restaurantId));
        if (!restaurant) throw new DomainError("RESTAURANT_NOT_FOUND", "Restaurant not found");
        await ensureDishAllowed(profile, dish, restaurant);
        if (existing) await tx.update(groupItems).set({ quantity }).where(eq(groupItems.id, existing.id));
        else await tx.insert(groupItems).values({ groupId, userId, dishId, quantity });
      }
      await tx.update(groups).set({ version: group.version + 1 }).where(eq(groups.id, groupId));
    });
    return viewGroup(userId, groupId);
  }

  async function checkedGroup(tx: Transaction, group: typeof groups.$inferSelect) {
    const [host] = await tx.select().from(profiles)
      .where(eq(profiles.userId, group.hostUserId)).for("share");
    if (!host) throw new DomainError("PROFILE_NOT_FOUND", "Host profile not found");
    const city = citySchema.safeParse(host.city);
    if (!city.success) throw new DomainError("INVALID_INPUT", "Host city is unsupported");
    const profile = { ...host, city: city.data };
    const [restaurant] = await tx.select().from(restaurants)
      .where(eq(restaurants.id, group.restaurantId)).for("share");
    if (!restaurant) throw new DomainError("RESTAURANT_NOT_FOUND", "Restaurant not found");
    ensureOpen(restaurant);
    if (restaurant.city !== profile.city) {
      throw new DomainError("GROUP_RESTAURANT_CONFLICT", "Restaurant is outside the host's delivery city");
    }
    const items = await tx.select({ item: groupItems, dish: dishes }).from(groupItems)
      .innerJoin(dishes, eq(groupItems.dishId, dishes.id))
      .where(eq(groupItems.groupId, group.id)).for("share");
    if (!items.length) throw new DomainError("CART_EMPTY", "Group order is empty");
    const memberProfiles = new Map<string, Profile>();
    for (const { item, dish } of items) {
      if (dish.restaurantId !== group.restaurantId) {
        throw new DomainError("GROUP_RESTAURANT_CONFLICT", "Group contains another restaurant's dish");
      }
      let memberProfile = memberProfiles.get(item.userId);
      if (!memberProfile) {
        const [found] = await tx.select().from(profiles)
          .where(eq(profiles.userId, item.userId)).for("share");
        if (!found) throw new DomainError("PROFILE_NOT_FOUND", "Member profile not found");
        memberProfile = found;
        memberProfiles.set(item.userId, found);
      }
      await ensureDishAllowed(memberProfile, dish, restaurant);
    }
    const destination = destinationCoordinates(profile);
    const travelMinutes = Math.ceil(haversineKm(
      { lat: restaurant.latitude, lng: restaurant.longitude }, destination,
    ) / speed * 60);
    return { profile, items, destination,
      totalRupees: items.reduce((sum, { item, dish }) => sum + item.quantity * dish.priceRupees, 0),
      etaMinutes: Math.max(...items.map(({ dish }) => dish.prepMinutes)) + travelMinutes };
  }

  function groupHash(group: typeof groups.$inferSelect, checked: Awaited<ReturnType<typeof checkedGroup>>) {
    return createHash("sha256").update(JSON.stringify({
      groupId: group.id, hostUserId: group.hostUserId, version: group.version,
      items: checked.items.map(({ item, dish }) => ({ userId: item.userId,
        dishId: dish.id, quantity: item.quantity, priceRupees: dish.priceRupees }))
        .sort((a, b) => `${a.userId}:${a.dishId}`.localeCompare(`${b.userId}:${b.dishId}`)),
      totalRupees: checked.totalRupees, city: checked.profile.city,
      address: checked.profile.address, destination: checked.destination,
    })).digest("hex");
  }

  async function previewGroup(userId: string, groupId: string, input: { maxTotal?: number }) {
    const { maxTotal } = parseInput(previewSchema, input);
    return db.transaction(async (tx) => {
      const [group] = await tx.select().from(groups).where(eq(groups.id, groupId)).for("update");
      if (!group || group.hostUserId !== userId) {
        throw new DomainError("GROUP_NOT_HOST", "Only the host can preview the group order");
      }
      if (group.status !== "OPEN") throw new DomainError("GROUP_CLOSED", "Group is already placed");
      const checked = await checkedGroup(tx, group);
      if (maxTotal !== undefined && checked.totalRupees > maxTotal) {
        throw new DomainError("MAX_TOTAL_EXCEEDED", "Group order exceeds the requested maximum");
      }
      const [confirmation] = await tx.insert(groupConfirmations).values({
        groupId, hostUserId: userId, version: group.version,
        draftHash: groupHash(group, checked), totalRupees: checked.totalRupees,
        expiresAt: new Date(clock().getTime() + 10 * 60_000),
      }).returning({ id: groupConfirmations.id, expiresAt: groupConfirmations.expiresAt });
      if (!confirmation) throw new Error("Group confirmation insert failed");
      return { confirmationId: confirmation.id, expiresAt: confirmation.expiresAt,
        totalRupees: checked.totalRupees,
        items: checked.items.map(({ item, dish }) => ({ dishId: dish.id,
          name: dish.name, quantity: item.quantity, unitPriceRupees: dish.priceRupees })),
        destination: { city: checked.profile.city, address: checked.profile.address,
          ...checked.destination } };
    });
  }

  async function placeGroup(userId: string, groupId: string,
    input: { confirmationId: string; confirmHighValue?: boolean }) {
    const { confirmationId, confirmHighValue } = parseInput(placeSchema, input);
    const result = await db.transaction(async (tx) => {
      const [confirmation] = await tx.select().from(groupConfirmations)
        .where(eq(groupConfirmations.id, confirmationId)).for("update");
      if (!confirmation || confirmation.hostUserId !== userId || confirmation.groupId !== groupId) {
        throw new DomainError("CONFIRMATION_INVALID", "Group confirmation not found");
      }
      if (confirmation.consumedAt) throw new DomainError("CONFIRMATION_USED", "Confirmation already used");
      if (confirmation.expiresAt <= clock()) {
        throw new DomainError("CONFIRMATION_EXPIRED", "Confirmation expired");
      }
      const [group] = await tx.select().from(groups).where(eq(groups.id, groupId)).for("update");
      if (!group || group.hostUserId !== userId || group.status !== "OPEN") {
        throw new DomainError("GROUP_CLOSED", "Group is already placed");
      }
      if (group.version !== confirmation.version) throw new DomainError("GROUP_CHANGED", "Group order changed");
      const checked = await checkedGroup(tx, group);
      if (checked.totalRupees !== confirmation.totalRupees
        || groupHash(group, checked) !== confirmation.draftHash) {
        throw new DomainError("GROUP_CHANGED", "Group order or destination changed");
      }
      if (checked.totalRupees > 2000 && confirmHighValue !== true) {
        throw new DomainError("HIGH_VALUE_CONFIRMATION_REQUIRED", "Ask the host to confirm this high-value order again");
      }
      await tx.update(groupConfirmations).set({ consumedAt: clock() })
        .where(eq(groupConfirmations.id, confirmationId));
      const placedAt = clock();
      const [order] = await tx.insert(orders).values({
        userId, totalRupees: checked.totalRupees,
        destinationCity: checked.profile.city, deliveryAddress: checked.profile.address,
        destinationLatitude: checked.destination.lat,
        destinationLongitude: checked.destination.lng,
        estimatedDeliveryAt: new Date(placedAt.getTime() + checked.etaMinutes * 60_000),
        createdAt: placedAt, updatedAt: placedAt,
      }).returning();
      if (!order) throw new Error("Group order insert failed");
      await tx.insert(orderItems).values(checked.items.map(({ item, dish }) => ({
        orderId: order.id, dishId: dish.id, dishName: dish.name,
        unitPriceRupees: dish.priceRupees, quantity: item.quantity,
      })));
      await tx.insert(orderStatusEvents).values({ orderId: order.id, status: "PLACED", occurredAt: placedAt });
      for (const { item, dish } of checked.items) {
        await tx.update(groupItems).set({ placedUnitPriceRupees: dish.priceRupees })
          .where(eq(groupItems.id, item.id));
      }
      await tx.update(groups).set({ status: "PLACED", orderId: order.id,
        placedTotalRupees: checked.totalRupees, inviteHash: null, inviteExpiresAt: null })
        .where(eq(groups.id, groupId));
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
    createGroup,
    joinGroup,
    viewGroup,
    groupMenu,
    setGroupItem,
    rotateGroupInvite,
    revokeGroupInvite,
    previewGroup,
    placeGroup,
    trackOrder,
    cancelOrder,
    advanceOrderStatus,
    advanceDueOrders,
    onStatusChange,
  };
}
