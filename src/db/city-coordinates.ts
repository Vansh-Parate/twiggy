import { z } from "zod";

export const cityCoordinates = {
  Bengaluru: { lat: 12.96194, lng: 77.59592 },
  Chennai: { lat: 13.06304, lng: 80.26685 },
  Delhi: { lat: 28.62273, lng: 77.2159 },
  Hyderabad: { lat: 17.38176, lng: 78.45808 },
  Mumbai: { lat: 19.0527, lng: 72.87125 },
  Pune: { lat: 18.51207, lng: 73.86963 },
} as const;

export const citySchema = z.enum(
  Object.keys(cityCoordinates) as [keyof typeof cityCoordinates, ...Array<keyof typeof cityCoordinates>],
);
export type City = z.infer<typeof citySchema>;

export function destinationCoordinates(profile: {
  city: City;
  latitude: number | null;
  longitude: number | null;
}) {
  if (profile.latitude !== null && profile.longitude !== null) {
    return { lat: profile.latitude, lng: profile.longitude };
  }
  return cityCoordinates[profile.city];
}
