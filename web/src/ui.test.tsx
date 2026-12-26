// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { AuthPage } from "./AuthPage.js";
import { CartReceipt } from "./CartReceipt.js";
import { ChatPage } from "./ChatPage.js";

afterEach(cleanup);

it("shows the receipt total and ETA, and enables confirmation only for a preview", () => {
  const onConfirm = vi.fn();
  const cart = { items: [{ dishId: "D0001", name: "Veg Bowl", quantity: 2,
    unitPriceRupees: 120, lineTotalRupees: 240 }], totalRupees: 240, etaMinutes: 28 };
  const view = render(<CartReceipt cart={cart} pending={false} needsSecondYes={false}
    busy={false} onConfirm={onConfirm} />);
  const receipt = screen.getByRole("complementary", { name: "Cart receipt" });
  expect(within(receipt).getByText("Veg Bowl")).toBeTruthy();
  expect(within(receipt).getByText("28 min")).toBeTruthy();
  expect((within(receipt).getByRole("button", { name: "Confirm order" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole("button", { name: /open cart, 2 items/i })).toBeTruthy();
  view.rerender(<CartReceipt cart={cart} pending needsSecondYes busy={false} onConfirm={onConfirm} />);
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
  const cart = { items: [], totalRupees: 0, etaMinutes: null };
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
