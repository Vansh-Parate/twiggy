import { money } from "./CartReceipt.js";
import type { Recommendation } from "./api.js";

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

export function RestaurantCards({ restaurants, busy, onAdd }: {
  restaurants: Recommendation[]; busy: boolean;
  onAdd: (dish: Recommendation["dishes"][number]) => void;
}) {
  return <div className="restaurant-cards" role="list" aria-label="Available restaurants" tabIndex={0}>
    {restaurants.map((restaurant) => <article className="restaurant-card" role="listitem" key={restaurant.id}>
      <div className="restaurant-photo">
        <img src={photos[restaurant.cuisine] ?? photos.Healthy}
          alt={`Illustrative ${restaurant.cuisine} food`} loading="lazy" width="360" height="240" />
        <span>Illustrative photo</span>
      </div>
      <div className="restaurant-card-body">
        <h3>{restaurant.name}</h3>
        <p className="restaurant-meta">{restaurant.cuisine} · {restaurant.rating.toFixed(1)} rating · {restaurant.eta_minutes} min</p>
        <ul className="dish-picks">{restaurant.dishes.map((dish) => <li key={dish.id}>
          <span><strong>{dish.name}</strong><small>{money(dish.price_rupees)}</small></span>
          <button type="button" className="dish-add" disabled={busy}
            onClick={() => onAdd(dish)} aria-label={`Add ${dish.name} from ${restaurant.name}`}>
            Add
          </button>
        </li>)}</ul>
      </div>
    </article>)}
  </div>;
}
