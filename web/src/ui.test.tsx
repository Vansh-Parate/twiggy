// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { AuthPage } from "./AuthPage.js";
import { CartReceipt } from "./CartReceipt.js";
import { ChatPage } from "./ChatPage.js";
import { OrderTracking } from "./OrderTracking.js";
import { RestaurantCards } from "./RestaurantCards.js";

afterEach(cleanup);

it("shows the receipt total and ETA, and enables confirmation only for a preview", () => {
  const onConfirm = vi.fn();
  const onChangeItem = vi.fn();
  const cart = { restaurantName: "Safe Kitchen", restaurantCuisine: "Biryani",
    items: [{ dishId: "D0001", name: "Veg Bowl", quantity: 2,
    unitPriceRupees: 120, lineTotalRupees: 240 }], totalRupees: 240, etaMinutes: 28 };
  const view = render(<CartReceipt cart={cart} pending={false} needsSecondYes={false}
    busy={false} onConfirm={onConfirm} onChangeItem={onChangeItem} />);
  const receipt = screen.getByRole("complementary", { name: "Cart receipt" });
  expect(within(receipt).getByText("Safe Kitchen")).toBeTruthy();
  expect(receipt.querySelector(".receipt-restaurant img")?.getAttribute("src")).toBe("/food/biryani.jpg");
  expect(within(receipt).getByText("Illustrative photo")).toBeTruthy();
  expect(view.container.querySelector(".cart-sheet .receipt-restaurant img")?.getAttribute("src"))
    .toBe("/food/biryani.jpg");
  expect(within(receipt).getByText("Veg Bowl")).toBeTruthy();
  expect(within(receipt).getByText("28 min")).toBeTruthy();
  fireEvent.click(within(receipt).getByRole("button", { name: "Add one more Veg Bowl" }));
  fireEvent.click(within(receipt).getByRole("button", { name: "Remove Veg Bowl" }));
  expect(onChangeItem).toHaveBeenNthCalledWith(1, cart.items[0], "increase");
  expect(onChangeItem).toHaveBeenNthCalledWith(2, cart.items[0], "remove");
  expect((within(receipt).getByRole("button", { name: "Confirm order" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole("button", { name: /open cart, 2 items/i })).toBeTruthy();
  view.rerender(<CartReceipt cart={cart} pending needsSecondYes busy={false}
    onConfirm={onConfirm} onChangeItem={onChangeItem} />);
  fireEvent.click(within(receipt).getByRole("button", { name: "Confirm again" }));
  expect(onConfirm).toHaveBeenCalledOnce();
});

it("reveals the required profile fields when switching to sign up", () => {
  render(<AuthPage onAuthenticated={async () => {}} />);
  fireEvent.click(screen.getByRole("tab", { name: "Sign up" }));
  expect(screen.getByLabelText("Delivery city")).toBeTruthy();
  expect(screen.getByLabelText("Diet")).toBeTruthy();
  expect(screen.getByText("Create your account")).toBeTruthy();
});

it("shows signup validation beside the fields", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: false, status: 400,
    json: async () => ({ error: { code: "INVALID_INPUT", message: "Please check the highlighted fields",
      fields: [{ field: "email", message: "Enter a valid email address" }] } }),
  }));
  try {
    render(<AuthPage onAuthenticated={async () => {}} />);
    fireEvent.click(screen.getByRole("tab", { name: "Sign up" }));
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "valid@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "long-enough-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText("Enter a valid email address")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: /Email address/ }).getAttribute("aria-invalid")).toBe("true");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("scrolls the conversation container to the newest message", () => {
  const cart = { restaurantName: null, restaurantCuisine: null,
    items: [], totalRupees: 0, etaMinutes: null };
  const state = { history: [{ role: "user" as const, text: "Paneer" }],
    pending_preview: false, preview_total_rupees: null, preview_expires_at: null,
    needs_second_yes: false, last_order_id: null };
  const oldHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => 800 });
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async (path: string) => ({
    ok: true, status: 200, json: async () => path === "/api/cart" ? cart : state,
  })));
  try {
    const view = render(<ChatPage profile={{ city: "Mumbai", diet: "veg", allergens: [],
      address: null, defaultBudgetRupees: 500 }} initialCart={cart} initialState={state} />);
    expect(view.container.querySelector(".conversation")?.scrollTop).toBe(800);
  } finally {
    if (oldHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", oldHeight);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
    vi.unstubAllGlobals();
  }
});

it("shows an order countdown and the current delivery stage", () => {
  const eta = new Date(Date.now() + 7 * 60_000).toISOString();
  const order = { id: "12345678-aaaa-4aaa-aaaa-aaaaaaaaaaaa", status: "PREPARING",
    estimatedDeliveryAt: eta, events: [
      { status: "PLACED", occurredAt: new Date().toISOString() },
      { status: "ACCEPTED", occurredAt: new Date().toISOString() },
      { status: "PREPARING", occurredAt: new Date().toISOString() },
    ] };
  const view = render(<OrderTracking orderId={order.id} order={order} error="" />);
  const tracking = screen.getByRole("region", { name: "Order tracking" });
  expect(within(tracking).getByRole("heading", { name: "Order preparing" })).toBeTruthy();
  expect(within(tracking).getByText("~7 min left")).toBeTruthy();
  expect(within(tracking).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("3");
  const details = tracking.querySelector(".order-details") as HTMLDetailsElement;
  expect(details.open).toBe(false);
  fireEvent.click(within(tracking).getByText("View full status"));
  expect(details.open).toBe(true);
  expect(within(details).getByText("Order #12345678 · Live updates")).toBeTruthy();
  expect(within(details).getByText("Preparing")).toBeTruthy();
  view.rerender(<OrderTracking orderId={order.id} order={{ ...order, status: "DELIVERED" }} error="" />);
  expect(within(tracking).getByRole("heading", { name: "Order delivered" })).toBeTruthy();
  expect(within(tracking).queryByText("~7 min left")).toBeNull();
  view.rerender(<OrderTracking orderId={order.id} order={{ ...order, status: "CANCELLED" }} error="" />);
  expect(within(tracking).getByRole("heading", { name: "Order cancelled" })).toBeTruthy();
  expect(within(tracking).queryByRole("progressbar")).toBeNull();
});

it("restores compact tracking above chat from the saved order id and live status stream", () => {
  const orderId = "12345678-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  const cart = { restaurantName: null, restaurantCuisine: null,
    items: [], totalRupees: 0, etaMinutes: null };
  const state = { history: [], pending_preview: false, preview_total_rupees: null,
    preview_expires_at: null, needs_second_yes: false, last_order_id: orderId };
  let source: MockEventSource;
  class MockEventSource {
    private listeners = new Map<string, (event: MessageEvent) => void>();
    constructor() { source = this; }
    addEventListener(name: string, listener: (event: MessageEvent) => void) {
      this.listeners.set(name, listener);
    }
    emit(name: string, data: unknown) {
      this.listeners.get(name)?.(new MessageEvent(name, { data: JSON.stringify(data) }));
    }
    close() {}
  }
  vi.stubGlobal("EventSource", MockEventSource);
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async (path: string) => ({
    ok: true, status: 200, json: async () => path === "/api/cart" ? cart : state,
  })));
  try {
    const view = render(<ChatPage profile={{ city: "Mumbai", diet: "veg", allergens: [],
      address: null, defaultBudgetRupees: 500 }} initialCart={cart} initialState={state} />);
    const tracking = view.container.querySelector(".chat-panel > .order-tracking");
    expect(tracking).toBeTruthy();
    expect(screen.getAllByRole("region", { name: "Order tracking" })).toHaveLength(1);
    expect(within(tracking as HTMLElement).getByRole("heading", { name: "Checking order" })).toBeTruthy();
    act(() => source!.emit("status", { id: orderId, status: "OUT_FOR_DELIVERY",
      estimatedDeliveryAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      events: [{ status: "OUT_FOR_DELIVERY", occurredAt: new Date().toISOString() }] }));
    expect(within(tracking as HTMLElement).getByRole("heading", { name: "Order on the way" })).toBeTruthy();
    expect(within(tracking as HTMLElement).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("4");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("shows illustrative restaurant imagery and lets the user add a listed dish", () => {
  const onAdd = vi.fn();
  const dish = { id: "D0001", name: "Mysore Masala Dosa", price_rupees: 343 };
  render(<RestaurantCards restaurants={[{ id: "R001", name: "Chaat Hub 1",
    cuisine: "South Indian", rating: 4.7, eta_minutes: 32, dishes: [dish] }]}
    busy={false} onAdd={onAdd} />);
  expect(screen.getByRole("img", { name: "Illustrative South Indian food" })
    .getAttribute("src")).toBe("/food/south-indian.jpg");
  expect(screen.getByText("Illustrative photo")).toBeTruthy();
  expect(screen.getByText(/32 min/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add Mysore Masala Dosa from Chaat Hub 1" }));
  expect(onAdd).toHaveBeenCalledWith(dish);
});
