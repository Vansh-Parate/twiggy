import { money } from "./CartReceipt.js";
import type { Recommendation } from "./api.js";
import { foodPhoto } from "./foodPhotos.js";
import { Plus } from "lucide-react";

export function RestaurantCards({ restaurants, busy, onAdd }: {
  restaurants: Recommendation[]; busy: boolean;
  onAdd: (dish: Recommendation["dishes"][number]) => void;
}) {
  return <div className="restaurant-cards" role="list" aria-label="Available restaurants" tabIndex={0}>
    {restaurants.map((restaurant) => <article className="restaurant-card" role="listitem" key={restaurant.id}>
      <div className="restaurant-photo">
        <img src={foodPhoto(restaurant.cuisine) ?? "/food/healthy.jpg"}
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
            <Plus size={14} aria-hidden="true" /> Add
          </button>
        </li>)}</ul>
      </div>
    </article>)}
  </div>;
}
