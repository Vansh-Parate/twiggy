// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { AuthPage } from "./AuthPage.js";
import { App } from "./App.js";
import { CartReceipt } from "./CartReceipt.js";
import { ChatPage, timePrompt } from "./ChatPage.js";
import { GroupPage } from "./GroupPage.js";
import { OrderTracking } from "./OrderTracking.js";
import { RestaurantCards } from "./RestaurantCards.js";

afterEach(cleanup);

it("shows the receipt total and ETA, and enables confirmation only for a preview", () => {
  const onConfirm = vi.fn();
  const onChangeItem = vi.fn();
  const onStartGroup = vi.fn();
  const cart = { restaurantName: "Safe Kitchen", restaurantCuisine: "Biryani",
    items: [{ dishId: "D0001", name: "Veg Bowl", quantity: 2,
    unitPriceRupees: 120, lineTotalRupees: 240 }], totalRupees: 240, etaMinutes: 28 };
  const view = render(<CartReceipt cart={cart} pending={false} needsSecondYes={false}
    busy={false} onConfirm={onConfirm} onChangeItem={onChangeItem} onStartGroup={onStartGroup} />);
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
  fireEvent.click(within(receipt).getByRole("button", { name: "Start group order" }));
  expect(onStartGroup).toHaveBeenCalledOnce();
  expect(onChangeItem).toHaveBeenNthCalledWith(1, cart.items[0], "increase");
  expect(onChangeItem).toHaveBeenNthCalledWith(2, cart.items[0], "remove");
  expect((within(receipt).getByRole("button", { name: "Confirm order" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole("button", { name: /open cart, 2 items/i })).toBeTruthy();
  view.rerender(<CartReceipt cart={cart} pending needsSecondYes busy={false}
    onConfirm={onConfirm} onChangeItem={onChangeItem} onStartGroup={onStartGroup} />);
  fireEvent.click(within(receipt).getByRole("button", { name: "Confirm again" }));
  expect(onConfirm).toHaveBeenCalledOnce();
});

it("reveals the required profile fields when switching to sign up", () => {
  render(<AuthPage onAuthenticated={async () => {}} />);
  fireEvent.click(screen.getByRole("tab", { name: "Sign up" }));
  expect(screen.getByRole("combobox", { name: "Delivery city" })).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Diet" })).toBeTruthy();
  expect(screen.getByText("Create your account")).toBeTruthy();
});

it("opens the styled city list and changes the selected value", async () => {
  const oldScroll = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  try {
    render(<AuthPage onAuthenticated={async () => {}} />);
    fireEvent.click(screen.getByRole("tab", { name: "Sign up" }));
    const city = screen.getByRole("combobox", { name: "Delivery city" });
    fireEvent.pointerDown(city, { button: 0, ctrlKey: false, pointerType: "mouse" });
    const option = await screen.findByRole("option", { name: "Mumbai" });
    fireEvent.click(option);
    expect(city.textContent).toContain("Mumbai");
  } finally {
    if (oldScroll) HTMLElement.prototype.scrollIntoView = oldScroll;
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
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
      address: null, defaultBudgetRupees: 500 }} initialCart={cart} initialState={state} onGroupCreated={() => {}} />);
    expect(view.container.querySelector(".conversation")?.scrollTop).toBe(800);
  } finally {
    if (oldHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", oldHeight);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
    vi.unstubAllGlobals();
  }
});

it("keeps a voice transcript editable until Send and reads only the completed reply", async () => {
  const cart = { restaurantName: null, restaurantCuisine: null,
    items: [], totalRupees: 0, etaMinutes: null };
  const state = { history: [], pending_preview: false, preview_total_rupees: null,
    preview_expires_at: null, needs_second_yes: false, last_order_id: null };
  let listener: { results: ArrayLike<ArrayLike<{ transcript: string }>> } | null = null;
  class MockRecognition {
    lang = ""; interimResults = false; maxAlternatives = 0;
    onresult: ((event: typeof listener) => void) | null = null;
    onerror = null; onend: (() => void) | null = null;
    start() { listener = { results: [[{ transcript: "paneer chahiye" }]] }; }
    stop() { this.onend?.(); }
    emit() { this.onresult?.(listener); }
  }
  let microphone: MockRecognition;
  vi.stubGlobal("SpeechRecognition", class extends MockRecognition { constructor() { super(); microphone = this; } });
  const speak = vi.fn();
  const cancel = vi.fn();
  vi.stubGlobal("speechSynthesis", { speak, cancel, getVoices: () => [] });
  vi.stubGlobal("SpeechSynthesisUtterance", class { lang = ""; constructor(public text: string) {} });
  const fetchMock = vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/api/cart") return { ok: true, json: async () => cart };
    if (path === "/api/genie/state") return { ok: true, json: async () => state };
    if (path === "/api/search?previously_ordered=true") return { ok: true, json: async () => [] };
    if (path === "/api/genie/stream") {
      expect(JSON.parse(String(init?.body))).toMatchObject({ message: "paneer chahiye" });
      return { ok: true, body: new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode("event: text_delta\ndata: {\"text\":\"Checking options\"}\n\n"));
        controller.enqueue(new TextEncoder().encode("event: done\ndata: {}\n\n"));
        controller.close();
      } }) };
    }
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  try {
    render(<ChatPage profile={{ city: "Mumbai", diet: "veg", allergens: [],
      address: null, defaultBudgetRupees: 500 }} initialCart={cart} initialState={state} onGroupCreated={() => {}} />);
    expect(screen.queryByLabelText("Speech language")).toBeNull();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Audio options" }),
      { button: 0, ctrlKey: false, pointerType: "mouse" });
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "Read replies aloud" }));
    fireEvent.click(screen.getByRole("button", { name: "Speak order" }));
    act(() => microphone!.emit());
    expect((screen.getByLabelText("Message Genie") as HTMLTextAreaElement).value).toBe("paneer chahiye");
    expect(fetchMock.mock.calls.some(([path]) => path === "/api/genie/stream")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Checking options")).toBeTruthy();
    expect(speak).toHaveBeenCalledOnce();
    expect(speak.mock.calls[0]![0].text).toBe("Checking options");
  } finally { vi.unstubAllGlobals(); }
});

it("uses India local time and the saved budget for the meal prompt", () => {
  expect(timePrompt(new Date("2026-12-27T07:30:00Z"), 500))
    .toBe("Find a quick lunch under ₹500");
  expect(timePrompt(new Date("2026-12-27T20:00:00Z"), 0))
    .toBe("Find a quick snack");
});

it("shows a usual prompt only when this user has a safe past choice", async () => {
  const cart = { restaurantName: null, restaurantCuisine: null,
    items: [], totalRupees: 0, etaMinutes: null };
  const state = { history: [], pending_preview: false, preview_total_rupees: null,
    preview_expires_at: null, needs_second_yes: false, last_order_id: null };
  let pastChoices = [{ canAdd: true }];
  const fetchMock = vi.fn().mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/api/cart") return { ok: true, status: 200, json: async () => cart };
    if (path === "/api/genie/state") return { ok: true, status: 200, json: async () => state };
    if (path === "/api/search?previously_ordered=true") return {
      ok: true, status: 200, json: async () => pastChoices,
    };
    if (path === "/api/genie/stream") {
      expect(JSON.parse(String(init?.body)).message).toBe("Order my usual");
      return { ok: true, body: new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode("event: text_delta\ndata: {\"text\":\"Would you like your usual?\"}\n\nevent: done\ndata: {}\n\n"));
        controller.close();
      } }) };
    }
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  try {
    render(<ChatPage profile={{ city: "Mumbai", diet: "veg", allergens: [],
      address: null, defaultBudgetRupees: 500 }} initialCart={cart} initialState={state} onGroupCreated={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Order my usual" }));
    expect(await screen.findByText("Would you like your usual?")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith("/api/genie/stream", expect.any(Object));
    cleanup();
    pastChoices = [];
    render(<ChatPage profile={{ city: "Mumbai", diet: "veg", allergens: [],
      address: null, defaultBudgetRupees: 500 }} initialCart={cart} initialState={state} onGroupCreated={() => {}} />);
    expect(await screen.findByRole("button", { name: "Browse restaurants" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Order my usual" })).toBeNull();
  } finally {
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
      address: null, defaultBudgetRupees: 500 }} initialCart={cart} initialState={state} onGroupCreated={() => {}} />);
    const tracking = view.container.querySelector(".chat-panel > .order-tracking");
    expect(tracking).toBeTruthy();
    expect(screen.getAllByRole("region", { name: "Order tracking" })).toHaveLength(1);
    expect(within(tracking as HTMLElement).getByRole("heading", { name: "Checking order" })).toBeTruthy();
    const occurredAt = new Date().toISOString();
    const update = { id: orderId, status: "OUT_FOR_DELIVERY",
      estimatedDeliveryAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      events: [{ status: "OUT_FOR_DELIVERY", occurredAt }] };
    act(() => source!.emit("status", update));
    expect(within(tracking as HTMLElement).getByRole("heading", { name: "Order on the way" })).toBeTruthy();
    expect(within(tracking as HTMLElement).getByRole("progressbar").getAttribute("aria-valuenow")).toBe("4");
    expect(view.container.querySelector(".conversation")?.textContent).not.toContain("Your order is on the way.");
    act(() => source!.emit("status", update));
    expect(view.container.querySelector(".conversation")?.textContent).not.toContain("Your order is on the way.");
    act(() => source!.emit("status", { ...update, status: "DELIVERED",
      events: [...update.events, { status: "DELIVERED", occurredAt: new Date(Date.now() + 1000).toISOString() }] }));
    expect(within(tracking as HTMLElement).getByRole("heading", { name: "Order delivered" })).toBeTruthy();
    expect(view.container.querySelector(".conversation")?.textContent).not.toContain("Your order was delivered.");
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

it("shows an illustrative photo for a direct order preview and keeps the mobile cart in the chat layout", async () => {
  const cart = { restaurantName: "Dosa Cafe 8", restaurantCuisine: "South Indian",
    items: [{ dishId: "D0010", name: "Chicken Kathi Roll (Combo)", quantity: 1,
      unitPriceRupees: 171, lineTotalRupees: 171 }], totalRupees: 171, etaMinutes: 30 };
  const state = { history: [], pending_preview: false, preview_total_rupees: null,
    preview_expires_at: null, needs_second_yes: false, last_order_id: null };
  const preview = { confirmation_id: "12345678-aaaa-4aaa-aaaa-aaaaaaaaaaaa",
    total_rupees: 171, expires_at: new Date(Date.now() + 600_000).toISOString(),
    items: [{ name: cart.items[0]!.name, quantity: 1 }], destination_city: "Mumbai",
    delivery_address: null };
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async (path: string) => {
    if (path === "/api/cart") return { ok: true, json: async () => cart };
    if (path === "/api/genie/state") return { ok: true, json: async () => state };
    if (path === "/api/search?previously_ordered=true") return { ok: true, json: async () => [] };
    if (path === "/api/genie/stream") return { ok: true, body: new ReadableStream({ start(controller) {
      controller.enqueue(new TextEncoder().encode(`event: text_delta\ndata: {"text":"Preview ready"}\n\n`));
      controller.enqueue(new TextEncoder().encode(`event: state\ndata: ${JSON.stringify({ cart: null,
        preview, order: null, recommendations: [] })}\n\n`));
      controller.enqueue(new TextEncoder().encode("event: done\ndata: {}\n\n"));
      controller.close();
    } }) };
    throw new Error(`Unexpected request: ${path}`);
  }));
  try {
    const view = render(<ChatPage profile={{ city: "Mumbai", diet: "nonveg", allergens: [],
      address: null, defaultBudgetRupees: 500 }} initialCart={cart} initialState={state}
      onGroupCreated={() => {}} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Message Genie" }),
      { target: { value: "Find a quick dinner under ₹500" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("img", { name: "Illustrative South Indian food" }))
      .toHaveProperty("src", expect.stringContaining("/food/south-indian.jpg"));
    expect(screen.getByText("Illustrative cuisine photo")).toBeTruthy();
    const dock = view.container.querySelector(".mobile-cart-dock");
    const composer = view.container.querySelector(".composer");
    expect(view.container.querySelector(".chat-panel")?.contains(dock)).toBe(true);
    if (!dock || !composer) throw new Error("Cart dock or composer is missing");
    expect(dock.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  } finally { vi.unstubAllGlobals(); }
});

it("shows a host's invite and requires another click above ₹2,000", async () => {
  const id = "12345678-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  const confirmationId = "12345678-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
  const group = { id, status: "OPEN", version: 1, isHost: true, memberCount: 2,
    restaurant: { id: "R001", name: "Safe Kitchen", cuisine: "Indian" },
    items: [{ dishId: "D0006", name: "Large meal", quantity: 1,
      unitPriceRupees: 2101, lineTotalRupees: 2101, contributor: "You", canEdit: true }],
    totalRupees: 2101, orderId: null };
  const menu = { restaurant: { id: "R001", name: "Safe Kitchen", cuisine: "Indian", isOpen: true },
    dishes: [{ id: "D0003", name: "Peanut dish", priceRupees: 120,
      vegType: "veg", spiceLevel: 2, canAdd: false, unsafeReasons: ["Contains your allergen: peanut"] }] };
  const fetchMock = vi.fn().mockImplementation(async (path: string) => ({
    ok: true, status: 200, json: async () => path.endsWith("/menu") ? menu
      : path.endsWith("/preview") ? { confirmationId, expiresAt: new Date(Date.now() + 600_000).toISOString(),
        totalRupees: 2101, items: [], destination: { city: "Bengaluru", address: null } } : group,
  }));
  vi.stubGlobal("fetch", fetchMock);
  try {
    render(<GroupPage groupId={id} initialInviteToken="private-invite-token" onBack={() => {}} />);
    expect(await screen.findByText("Safe Kitchen")).toBeTruthy();
    expect(screen.getByLabelText("Group invite link")).toBeTruthy();
    expect(screen.getByText("Contains your allergen: peanut")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Preview group order" }));
    expect(await screen.findByRole("button", { name: "Place group order" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Place group order" }));
    expect(screen.getByRole("button", { name: "Confirm again" })).toBeTruthy();
    expect(fetchMock.mock.calls.some(([path]) => String(path).endsWith("/place"))).toBe(false);
  } finally { vi.unstubAllGlobals(); }
});

it("shows group ordering before a group exists and remembers the dark theme", async () => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value); },
    removeItem: (key: string) => { stored.delete(key); },
  });
  window.history.replaceState(null, "", "/");
  const profile = { city: "Bengaluru", diet: "veg", allergens: [], address: null, defaultBudgetRupees: 500 };
  const cart = { restaurantName: null, restaurantCuisine: null, items: [], totalRupees: 0, etaMinutes: null };
  let state = { history: [] as Array<{ role: "user" | "assistant"; text: string }>, pending_preview: false, preview_total_rupees: null,
    preview_expires_at: null, needs_second_yes: false, last_order_id: null };
  const fetchMock = vi.fn().mockImplementation(async (path: string) => {
    if (path === "/api/profile") return { ok: true, status: 200, json: async () => profile };
    if (path === "/api/cart") return { ok: true, status: 200, json: async () => cart };
    if (path === "/api/genie/state") return { ok: true, status: 200, json: async () => state };
    if (path === "/api/search?previously_ordered=true") return {
      ok: true, status: 200, json: async () => [],
    };
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  try {
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Group order" }));
    expect(screen.getByRole("heading", { name: "Start with a dish." })).toBeTruthy();
    expect(fetchMock.mock.calls.some(([path]) => path === "/api/groups")).toBe(false);
    state = { ...state, history: [{ role: "user", text: "paneer" },
      { role: "assistant", text: "A saved reply" }] };
    fireEvent.click(screen.getByRole("button", { name: "Browse dishes" }));
    expect(await screen.findAllByText("Add a dish, then start a group order here.")).toHaveLength(2);
    expect(await screen.findByText("A saved reply")).toBeTruthy();
    expect(document.documentElement.dataset.theme).toBe("dark");
    fireEvent.click(screen.getByRole("button", { name: "Switch to light theme" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(stored.get("twiggy-theme")).toBe("light");
    cleanup();
    render(<App />);
    expect(await screen.findByRole("button", { name: "Switch to dark theme" })).toBeTruthy();
  } finally {
    cleanup();
    document.documentElement.dataset.theme = "light";
    vi.unstubAllGlobals();
  }
});

it("opens a shared link for a signed-in friend", async () => {
  const id = "12345678-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  const group = { id, status: "OPEN", version: 1, isHost: false, memberCount: 2,
    restaurant: { id: "R001", name: "Safe Kitchen", cuisine: "Indian" },
    items: [], totalRupees: 0, orderId: null };
  const menu = { restaurant: { ...group.restaurant, isOpen: true }, dishes: [] };
  const profile = { city: "Bengaluru", diet: "veg", allergens: [], address: null, defaultBudgetRupees: 500 };
  const cart = { restaurantName: null, restaurantCuisine: null, items: [], totalRupees: 0, etaMinutes: null };
  const state = { history: [], pending_preview: false, preview_total_rupees: null,
    preview_expires_at: null, needs_second_yes: false, last_order_id: null };
  window.history.replaceState(null, "", "/?invite=secret-link");
  const fetchMock = vi.fn().mockImplementation(async (path: string, init?: RequestInit) => ({
    ok: true, status: 200, json: async () => path === "/api/profile" ? profile
      : path === "/api/cart" ? cart : path === "/api/genie/state" ? state
        : path === "/api/groups/join" ? (JSON.parse(String(init?.body)).invite_token === "secret-link" ? group : null)
          : path.endsWith("/menu") ? menu : group,
  }));
  vi.stubGlobal("fetch", fetchMock);
  try {
    render(<App />);
    expect(await screen.findByRole("heading", { name: "Group order" })).toBeTruthy();
    expect(await screen.findByText("Safe Kitchen")).toBeTruthy();
    expect(window.location.search).toBe(`?group=${id}`);
    expect(screen.queryByText("Invite friends")).toBeNull();
  } finally {
    cleanup();
    window.history.replaceState(null, "", "/");
    vi.unstubAllGlobals();
  }
});
