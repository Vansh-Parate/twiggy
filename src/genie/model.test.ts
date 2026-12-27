import { expect, it, vi } from "vitest";
import { convertArrayToReadableStream, MockLanguageModelV4 } from "ai/test";
import { ModelConfigurationError, narratorForModel, planWithModel, plannerForModel,
  type GeniePlan } from "./model.js";

it("explains missing model configuration before making a provider request", async () => {
  vi.stubEnv("AI_PROVIDER", "");
  vi.stubEnv("AI_MODEL", "");
  try {
    expect(() => planWithModel({
      message: "paneer", profile: { city: "Mumbai", diet: "veg", allergens: [], defaultBudgetRupees: 500 },
      cart: { items: [] }, history: [],
    })).toThrow(ModelConfigurationError);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("uses AI SDK structured output for a bounded food plan", async () => {
  const plan: GeniePlan = {
    action: "find_food", food: "Paneer", cuisine: null, restaurant: null, target: null,
    quantity: 2, maxEta: null, minSpice: null, maxSpice: null,
    question: null,
  };
  const model = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text: JSON.stringify(plan) }],
      finishReason: { unified: "stop", raw: undefined },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 20, text: 20, reasoning: undefined },
      },
      warnings: [],
    }),
  });
  let usage: { inputTokens: number | null; outputTokens: number | null } | null = null;
  const actual = await plannerForModel(model)({
    message: "Two paneer dishes under 900",
    profile: { city: "Bengaluru", diet: "veg", allergens: ["peanut"], defaultBudgetRupees: 500 },
    cart: { items: [] }, history: [],
  }, (value) => { usage = value; });
  expect(actual).toEqual(plan);
  expect(usage).toEqual({ inputTokens: 10, outputTokens: 20 });
  expect(model.doGenerateCalls).toHaveLength(1);
});

it("streams a generic card introduction with provider-reported usage", async () => {
  const model = new MockLanguageModelV4({
    doStream: async () => ({ stream: convertArrayToReadableStream([
      { type: "stream-start", warnings: [] },
      { type: "text-start", id: "intro" },
      { type: "text-delta", id: "intro", delta: "Here are " },
      { type: "text-delta", id: "intro", delta: "some options to explore." },
      { type: "text-end", id: "intro" },
      { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: {
        inputTokens: { total: 8, noCache: 8, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 7, text: 7, reasoning: undefined },
      } },
    ]) }),
  });
  const chunks: string[] = [];
  const result = await narratorForModel(model)((chunk) => chunks.push(chunk));
  expect(chunks).toEqual(["Here are ", "some options to explore."]);
  expect(result).toEqual({ text: "Here are some options to explore.",
    usage: { inputTokens: 8, outputTokens: 7 } });
});

it("rejects a streamed claim about an order before displaying that chunk", async () => {
  const model = new MockLanguageModelV4({
    doStream: async () => ({ stream: convertArrayToReadableStream([
      { type: "stream-start", warnings: [] },
      { type: "text-start", id: "intro" },
      { type: "text-delta", id: "intro", delta: "Your order is ready." },
      { type: "text-end", id: "intro" },
      { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: {
        inputTokens: { total: 8, noCache: 8, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 5, text: 5, reasoning: undefined },
      } },
    ]) }),
  });
  const chunks: string[] = [];
  await expect(narratorForModel(model)((chunk) => chunks.push(chunk)))
    .rejects.toThrow("Narration did not meet display rules");
  expect(chunks).toEqual([]);
});
