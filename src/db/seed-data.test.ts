import { describe, expect, it } from "vitest";
import { cityCoordinates, destinationCoordinates } from "./city-coordinates.js";
import { loadSeedData, validateSeedData } from "./seed-data.js";

describe("catalog seed data", () => {
  it("loads the real dataset with unchanged ids and known edge cases", () => {
    const data = loadSeedData();
    expect(data.restaurants).toHaveLength(120);
    expect(data.dishes).toHaveLength(3000);
    expect(data.restaurants[0]?.id).toBe("R001");
    expect(data.dishes[0]?.id).toBe("D0001");
    expect(data.restaurants.filter((row) => !row.is_open)).toHaveLength(9);
    expect(data.restaurants.filter((row) => row.open_hours === "18:00-02:00")).toHaveLength(12);
    expect(data.dishes.filter((row) => row.spice_level === 0)).toHaveLength(430);
  });

  it("rejects duplicate ids and orphan dishes before seeding", () => {
    const data = loadSeedData();
    expect(() => validateSeedData([...data.restaurants, data.restaurants[0]], data.dishes))
      .toThrow("Duplicate restaurant id");
    expect(() => validateSeedData(data.restaurants, [...data.dishes, data.dishes[0]]))
      .toThrow("Duplicate dish id");
    expect(() => validateSeedData(data.restaurants, [
      { ...data.dishes[0], restaurant_id: "R999" },
    ])).toThrow("references missing restaurant");
  });
});

describe("city coordinate fallback", () => {
  it("uses the city default when no address coordinates exist", () => {
    expect(destinationCoordinates({
      city: "Mumbai",
      latitude: null,
      longitude: null,
    })).toEqual(cityCoordinates.Mumbai);
  });

  it("uses saved coordinates when both are present", () => {
    expect(destinationCoordinates({
      city: "Mumbai",
      latitude: 19.1,
      longitude: 72.9,
    })).toEqual({ lat: 19.1, lng: 72.9 });
  });
});
