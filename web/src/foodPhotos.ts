const photos: Record<string, string> = {
  "South Indian": "/food/south-indian.jpg",
  Chinese: "/food/chinese.jpg",
  Biryani: "/food/biryani.jpg",
  "Street Food": "/food/street-food.jpg",
  Healthy: "/food/healthy.jpg",
  Desserts: "/food/desserts.jpg",
  "North Indian": "/food/north-indian.jpg",
  Seafood: "/food/seafood.jpg",
};

export function foodPhoto(cuisine: string | null) {
  return cuisine ? photos[cuisine] ?? null : null;
}
