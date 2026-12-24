import type { createCommerceService } from "./domain/commerce.js";

export function startOrderSimulator(
  commerce: ReturnType<typeof createCommerceService>,
  options: { pollMs?: number; onError?: (error: unknown) => void } = {},
) {
  const pollMs = options.pollMs ?? Number(process.env.ORDER_SIMULATOR_POLL_MS ?? 5000);
  if (!Number.isInteger(pollMs) || pollMs <= 0) {
    throw new Error("ORDER_SIMULATOR_POLL_MS must be a positive integer");
  }
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      await commerce.advanceDueOrders();
    } catch (error) {
      (options.onError ?? console.error)(error);
    } finally {
      running = false;
    }
  }
  void tick(); // Recover missed transitions immediately after startup.
  const timer = setInterval(() => void tick(), pollMs);
  timer.unref();
  return () => clearInterval(timer);
}
