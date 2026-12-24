import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { citySchema } from "./city-coordinates.js";

const restaurantSchema = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  city: citySchema,
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  rating: z.number().min(0).max(5),
  open_hours: z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});

const dishSchema = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  veg_type: z.enum(["veg", "egg", "nonveg"]),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string().min(1)),
  price: z.number().int().positive(),
  prep_minutes: z.number().int().positive(),
  rating: z.number().min(0).max(5),
});

export const restaurantRowsSchema = z.array(restaurantSchema);
export const dishRowsSchema = z.array(dishSchema);
export type RestaurantSeed = z.infer<typeof restaurantSchema>;
export type DishSeed = z.infer<typeof dishSchema>;

export function validateSeedData(restaurants: unknown, dishes: unknown) {
  const restaurantRows = restaurantRowsSchema.parse(restaurants);
  const dishRows = dishRowsSchema.parse(dishes);
  const restaurantIds = new Set(restaurantRows.map((row) => row.id));
  const dishIds = new Set(dishRows.map((row) => row.id));

  if (restaurantIds.size !== restaurantRows.length) {
    throw new Error("Duplicate restaurant id in seed data");
  }
  if (dishIds.size !== dishRows.length) {
    throw new Error("Duplicate dish id in seed data");
  }
  for (const dish of dishRows) {
    if (!restaurantIds.has(dish.restaurant_id)) {
      throw new Error(`Dish ${dish.id} references missing restaurant ${dish.restaurant_id}`);
    }
    if (dish.jain_friendly && dish.veg_type !== "veg") {
      throw new Error(`Dish ${dish.id} is Jain-friendly but is not vegetarian`);
    }
  }
  return { restaurants: restaurantRows, dishes: dishRows };
}

export function loadSeedData() {
  const root = new URL("../../data/twiggy_genie_v1/", import.meta.url);
  const restaurants = JSON.parse(
    readFileSync(fileURLToPath(new URL("restaurants.json", root)), "utf8"),
  ) as unknown;
  const dishes = JSON.parse(
    readFileSync(fileURLToPath(new URL("dishes.json", root)), "utf8"),
  ) as unknown;
  return validateSeedData(restaurants, dishes);
}
