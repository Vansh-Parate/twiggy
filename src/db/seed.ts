import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { pathToFileURL } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { Pool } from "pg";
import { dishes, restaurants } from "./schema.js";
import { loadSeedData } from "./seed-data.js";

if (existsSync(".env")) loadEnvFile(".env");

const batchSize = 100;

export async function seedCatalog(connectionString: string, searchPath?: string) {
  // Parse and validate before opening a transaction or changing the database.
  const data = loadSeedData();
  const pool = new Pool({ connectionString,
    ...(searchPath ? { options: `-c search_path=${searchPath}` } : {}) });
  const db = drizzle({ client: pool });

  try {
    await db.transaction(async (tx) => {
      for (let start = 0; start < data.restaurants.length; start += batchSize) {
        const rows = data.restaurants.slice(start, start + batchSize).map((row) => ({
          id: row.id,
          name: row.name,
          city: row.city,
          cuisine: row.cuisine,
          description: row.description,
          latitude: row.lat,
          longitude: row.lng,
          rating: row.rating,
          openHours: row.open_hours,
          isOpen: row.is_open,
          priceBand: row.price_band,
        }));
        await tx.insert(restaurants).values(rows).onConflictDoUpdate({
          target: restaurants.id,
          set: {
            name: sql`excluded.name`,
            city: sql`excluded.city`,
            cuisine: sql`excluded.cuisine`,
            description: sql`excluded.description`,
            latitude: sql`excluded.latitude`,
            longitude: sql`excluded.longitude`,
            rating: sql`excluded.rating`,
            openHours: sql`excluded.open_hours`,
            isOpen: sql`excluded.is_open`,
            priceBand: sql`excluded.price_band`,
          },
        });
      }

      for (let start = 0; start < data.dishes.length; start += batchSize) {
        const rows = data.dishes.slice(start, start + batchSize).map((row) => ({
          id: row.id,
          restaurantId: row.restaurant_id,
          name: row.name,
          vegType: row.veg_type,
          jainFriendly: row.jain_friendly,
          spiceLevel: row.spice_level,
          allergens: row.allergens,
          priceRupees: row.price,
          prepMinutes: row.prep_minutes,
          rating: row.rating,
        }));
        await tx.insert(dishes).values(rows).onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurantId: sql`excluded.restaurant_id`,
            name: sql`excluded.name`,
            vegType: sql`excluded.veg_type`,
            jainFriendly: sql`excluded.jain_friendly`,
            spiceLevel: sql`excluded.spice_level`,
            allergens: sql`excluded.allergens`,
            priceRupees: sql`excluded.price_rupees`,
            prepMinutes: sql`excluded.prep_minutes`,
            rating: sql`excluded.rating`,
          },
        });
      }
    });
  } finally {
    await pool.end();
  }
  return { restaurants: data.restaurants.length, dishes: data.dishes.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error("DATABASE_URL is required to seed the catalog");
    process.exitCode = 1;
  } else {
    seedCatalog(connectionString)
      .then((counts) => console.log(`Seeded ${counts.restaurants} restaurants and ${counts.dishes} dishes`))
      .catch((error: unknown) => {
        console.error(error);
        process.exitCode = 1;
      });
  }
}
