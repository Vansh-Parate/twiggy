import { expect, it } from "vitest";
import { MockLanguageModelV4 } from "ai/test";
import { plannerForModel, type GeniePlan } from "./model.js";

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
  const actual = await plannerForModel(model)({
    message: "Two paneer dishes under 900",
    profile: { city: "Bengaluru", diet: "veg", allergens: ["peanut"], defaultBudgetRupees: 500 },
    cart: { items: [] }, history: [],
  });
  expect(actual).toEqual(plan);
  expect(model.doGenerateCalls).toHaveLength(1);
});
