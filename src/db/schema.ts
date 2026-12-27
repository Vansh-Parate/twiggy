import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const diet = pgEnum("diet", ["veg", "jain", "eggetarian", "nonveg"]);
export const vegType = pgEnum("veg_type", ["veg", "egg", "nonveg"]);
export const tokenKind = pgEnum("token_kind", ["session", "mcp"]);
export const orderStatus = pgEnum("order_status", [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
]);

export const restaurants = pgTable("restaurants", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  city: text("city").notNull(),
  cuisine: text("cuisine").notNull(),
  // Stored for dataset fidelity. Never select this in a tool response.
  description: text("description").notNull(),
  latitude: doublePrecision("latitude").notNull(),
  longitude: doublePrecision("longitude").notNull(),
  rating: real("rating").notNull(),
  openHours: text("open_hours").notNull(),
  isOpen: boolean("is_open").notNull(),
  priceBand: integer("price_band").notNull(),
}, (table) => [
  index("restaurants_city_idx").on(table.city),
]);

export const dishes = pgTable("dishes", {
  id: text("id").primaryKey(),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  name: text("name").notNull(),
  vegType: vegType("veg_type").notNull(),
  jainFriendly: boolean("jain_friendly").notNull(),
  spiceLevel: integer("spice_level").notNull(),
  allergens: text("allergens").array().notNull(),
  priceRupees: integer("price_rupees").notNull(),
  prepMinutes: integer("prep_minutes").notNull(),
  rating: real("rating").notNull(),
}, (table) => [
  index("dishes_restaurant_idx").on(table.restaurantId),
  check("dishes_spice_range", sql`${table.spiceLevel} between 0 and 5`),
  check("dishes_price_positive", sql`${table.priceRupees} > 0`),
  check("dishes_prep_positive", sql`${table.prepMinutes} > 0`),
]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").unique(),
  passwordHash: text("password_hash"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const profiles = pgTable("profiles", {
  userId: uuid("user_id").primaryKey().references(() => users.id),
  city: text("city").notNull(),
  address: text("address"),
  latitude: doublePrecision("latitude"),
  longitude: doublePrecision("longitude"),
  diet: diet("diet").notNull(),
  allergens: text("allergens").array().notNull().default(sql`'{}'::text[]`),
  defaultBudgetRupees: integer("default_budget_rupees").notNull().default(500),
}, (table) => [
  check("profiles_budget_nonnegative", sql`${table.defaultBudgetRupees} >= 0`),
  check("profiles_coordinates_together", sql`(${table.latitude} is null) = (${table.longitude} is null)`),
]);

export const authTokens = pgTable("auth_tokens", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  tokenHash: text("token_hash").notNull().unique(),
  kind: tokenKind("kind").notNull().default("mcp"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("auth_tokens_user_idx").on(table.userId),
]);

// One current cart per user. Orders retain immutable line items after checkout.
export const carts = pgTable("carts", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().unique().references(() => users.id),
  version: integer("version").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
  count: integer("count").notNull(),
});

export const cartItems = pgTable("cart_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  cartId: uuid("cart_id").notNull().references(() => carts.id, { onDelete: "cascade" }),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  quantity: integer("quantity").notNull(),
}, (table) => [
  uniqueIndex("cart_items_cart_dish_unique").on(table.cartId, table.dishId),
  check("cart_items_quantity_positive", sql`${table.quantity} > 0`),
]);

export const orders = pgTable("orders", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  status: orderStatus("status").notNull().default("PLACED"),
  totalRupees: integer("total_rupees").notNull(),
  destinationCity: text("destination_city").notNull(),
  deliveryAddress: text("delivery_address"),
  destinationLatitude: doublePrecision("destination_latitude").notNull(),
  destinationLongitude: doublePrecision("destination_longitude").notNull(),
  estimatedDeliveryAt: timestamp("estimated_delivery_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("orders_user_created_idx").on(table.userId, table.createdAt),
  check("orders_total_nonnegative", sql`${table.totalRupees} >= 0`),
]);

export const orderItems = pgTable("order_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  orderId: uuid("order_id").notNull().references(() => orders.id),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  dishName: text("dish_name").notNull(),
  unitPriceRupees: integer("unit_price_rupees").notNull(),
  quantity: integer("quantity").notNull(),
}, (table) => [
  index("order_items_order_idx").on(table.orderId),
  check("order_items_price_nonnegative", sql`${table.unitPriceRupees} >= 0`),
  check("order_items_quantity_positive", sql`${table.quantity} > 0`),
]);

export const orderStatusEvents = pgTable("order_status_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  orderId: uuid("order_id").notNull().references(() => orders.id),
  status: orderStatus("status").notNull(),
  occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("order_status_events_order_time_idx").on(table.orderId, table.occurredAt),
]);

export const confirmations = pgTable("confirmations", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  cartId: uuid("cart_id").notNull().references(() => carts.id),
  cartVersion: integer("cart_version").notNull(),
  cartHash: text("cart_hash").notNull(),
  totalRupees: integer("total_rupees").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("confirmations_user_idx").on(table.userId),
  check("confirmations_total_nonnegative", sql`${table.totalRupees} >= 0`),
]);

// Genie stores conversation and consent state here. Commerce still flows through MCP.
export const genieState = pgTable("genie_state", {
  userId: uuid("user_id").primaryKey().references(() => users.id),
  history: jsonb("history").$type<Array<{ role: "user" | "assistant"; text: string }>>()
    .notNull().default(sql`'[]'::jsonb`),
  pendingConfirmationId: uuid("pending_confirmation_id"),
  previewTotalRupees: integer("preview_total_rupees"),
  spendingCeilingRupees: integer("spending_ceiling_rupees"),
  previewExpiresAt: timestamp("preview_expires_at", { withTimezone: true }),
  firstYesEventId: uuid("first_yes_event_id"),
  suggestedDishId: text("suggested_dish_id"),
  suggestedQuantity: integer("suggested_quantity"),
  lastOrderId: uuid("last_order_id"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Group drafts are separate from each participant's private cart. The host owns checkout.
export const groups = pgTable("groups", {
  id: uuid("id").primaryKey().defaultRandom(),
  hostUserId: uuid("host_user_id").notNull().references(() => users.id),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  inviteHash: text("invite_hash").unique(),
  inviteExpiresAt: timestamp("invite_expires_at", { withTimezone: true }),
  status: text("status").notNull().default("OPEN"),
  version: integer("version").notNull().default(1),
  orderId: uuid("order_id").references(() => orders.id),
  placedTotalRupees: integer("placed_total_rupees"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("groups_host_idx").on(table.hostUserId),
  check("groups_status_valid", sql`${table.status} in ('OPEN', 'PLACED')`),
]);

export const groupMembers = pgTable("group_members", {
  id: uuid("id").primaryKey().defaultRandom(),
  groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id),
}, (table) => [
  uniqueIndex("group_members_group_user_unique").on(table.groupId, table.userId),
]);

export const groupItems = pgTable("group_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  groupId: uuid("group_id").notNull().references(() => groups.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  quantity: integer("quantity").notNull(),
  placedUnitPriceRupees: integer("placed_unit_price_rupees"),
}, (table) => [
  uniqueIndex("group_items_group_user_dish_unique").on(table.groupId, table.userId, table.dishId),
  check("group_items_quantity_positive", sql`${table.quantity} > 0`),
]);

export const groupConfirmations = pgTable("group_confirmations", {
  id: uuid("id").primaryKey().defaultRandom(),
  groupId: uuid("group_id").notNull().references(() => groups.id),
  hostUserId: uuid("host_user_id").notNull().references(() => users.id),
  version: integer("version").notNull(),
  draftHash: text("draft_hash").notNull(),
  totalRupees: integer("total_rupees").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
}, (table) => [
  index("group_confirmations_group_idx").on(table.groupId),
  check("group_confirmations_total_nonnegative", sql`${table.totalRupees} >= 0`),
]);

export const genieEvents = pgTable("genie_events", {
  id: uuid("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("genie_events_user_idx").on(table.userId),
]);
