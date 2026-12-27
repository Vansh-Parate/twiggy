import { z } from "zod";

const apiError = z.object({ error: z.object({
  code: z.string(), message: z.string(),
  fields: z.array(z.object({ field: z.string(), message: z.string() })).optional(),
}) });
export class ApiError extends Error {
  constructor(message: string, public readonly status: number,
    public readonly fields: { field: string; message: string }[] = []) { super(message); }
}
export const city = z.enum(["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"]);
export const diet = z.enum(["veg", "jain", "eggetarian", "nonveg"]);
export const profileSchema = z.object({
  city, diet, allergens: z.array(z.string()), address: z.string().nullable(),
  defaultBudgetRupees: z.number().int(),
});
export const cartSchema = z.object({
  restaurantName: z.string().nullable(),
  restaurantCuisine: z.string().nullable(),
  items: z.array(z.object({
    dishId: z.string(), name: z.string(), quantity: z.number().int(),
    unitPriceRupees: z.number().int(), lineTotalRupees: z.number().int(),
  })),
  totalRupees: z.number().int(), etaMinutes: z.number().int().nullable(),
});
export const genieStateSchema = z.object({
  history: z.array(z.object({ role: z.enum(["user", "assistant"]), text: z.string() })),
  pending_preview: z.boolean(), preview_total_rupees: z.number().nullable(),
  preview_expires_at: z.string().nullable(), needs_second_yes: z.boolean(),
  last_order_id: z.string().nullable(),
});
export const previewSchema = z.object({
  confirmation_id: z.string(), total_rupees: z.number(), expires_at: z.string(),
  items: z.array(z.object({ name: z.string(), quantity: z.number() })),
  destination_city: z.string(), delivery_address: z.string().nullable(),
});
export const orderSchema = z.object({ order_id: z.string(), status: z.string(), total_rupees: z.number(),
  estimated_delivery_at: z.string().nullable() });
export const recommendationSchema = z.object({
  id: z.string(), name: z.string(), cuisine: z.string(), rating: z.number(),
  eta_minutes: z.number().int(),
  dishes: z.array(z.object({ id: z.string(), name: z.string(), price_rupees: z.number().int() })),
});
export const statusSchema = z.object({
  id: z.string(), status: z.string(),
  estimatedDeliveryAt: z.string().nullable(),
  events: z.array(z.object({ status: z.string(), occurredAt: z.string() })),
});
export const groupSchema = z.object({
  id: z.uuid(), status: z.enum(["OPEN", "PLACED"]), version: z.number().int(),
  isHost: z.boolean(), memberCount: z.number().int(),
  restaurant: z.object({ id: z.string(), name: z.string(), cuisine: z.string() }),
  items: z.array(z.object({ dishId: z.string(), name: z.string(), quantity: z.number().int(),
    unitPriceRupees: z.number().int(), lineTotalRupees: z.number().int(),
    contributor: z.enum(["You", "Host", "Friend"]), canEdit: z.boolean() })),
  totalRupees: z.number().int(), orderId: z.uuid().nullable(),
});
export const groupMenuSchema = z.object({
  restaurant: z.object({ id: z.string(), name: z.string(), cuisine: z.string(), isOpen: z.boolean() }),
  dishes: z.array(z.object({ id: z.string(), name: z.string(), priceRupees: z.number().int(),
    vegType: z.enum(["veg", "egg", "nonveg"]), spiceLevel: z.number().int(),
    canAdd: z.boolean(), unsafeReasons: z.array(z.string()) })),
});
export const groupPreviewSchema = z.object({
  confirmationId: z.uuid(), expiresAt: z.string(), totalRupees: z.number().int(),
  items: z.array(z.object({ dishId: z.string(), name: z.string(), quantity: z.number().int(),
    unitPriceRupees: z.number().int() })),
  destination: z.object({ city: z.string(), address: z.string().nullable() }),
});

export type Profile = z.infer<typeof profileSchema>;
export type Cart = z.infer<typeof cartSchema>;
export type GenieState = z.infer<typeof genieStateSchema>;
export type Preview = z.infer<typeof previewSchema>;
export type Order = z.infer<typeof orderSchema>;
export type Recommendation = z.infer<typeof recommendationSchema>;
export type OrderStatus = z.infer<typeof statusSchema>;
export type Group = z.infer<typeof groupSchema>;
export type GroupMenu = z.infer<typeof groupMenuSchema>;
export type GroupPreview = z.infer<typeof groupPreviewSchema>;
export type ToolTrace = { tool: string; input: Record<string, unknown>; error: boolean; output?: unknown };

async function request<T extends z.ZodTypeAny>(path: string, schema: T, init?: RequestInit): Promise<z.infer<T>> {
  const response = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers },
  });
  const body: unknown = response.status === 204 ? null : await response.json();
  if (!response.ok) {
    const parsed = apiError.safeParse(body);
    throw new ApiError(parsed.success ? parsed.data.error.message : `Request failed (${response.status})`,
      response.status, parsed.success ? parsed.data.error.fields : undefined);
  }
  return schema.parse(body);
}

export const getProfile = () => request("/api/profile", profileSchema);
export const getCart = () => request("/api/cart", cartSchema);
export const getGenieState = () => request("/api/genie/state", genieStateSchema);
export const createGroup = () => request("/api/groups", z.object({ id: z.uuid(), inviteToken: z.string() }),
  { method: "POST" });
export const joinGroup = (inviteToken: string) => request("/api/groups/join", groupSchema,
  { method: "POST", body: JSON.stringify({ invite_token: inviteToken }) });
export const getGroup = (id: string) => request(`/api/groups/${encodeURIComponent(id)}`, groupSchema);
export const getGroupMenu = (id: string) => request(`/api/groups/${encodeURIComponent(id)}/menu`, groupMenuSchema);
export const setGroupItem = (id: string, dishId: string, quantity: number) => request(
  `/api/groups/${encodeURIComponent(id)}/items/${encodeURIComponent(dishId)}`, groupSchema,
  { method: "PUT", body: JSON.stringify({ quantity }) });
export const rotateGroupInvite = (id: string) => request(`/api/groups/${encodeURIComponent(id)}/invite`,
  z.object({ inviteToken: z.string() }), { method: "POST" });
export const revokeGroupInvite = (id: string) => request(`/api/groups/${encodeURIComponent(id)}/invite`,
  z.object({ revoked: z.boolean() }), { method: "DELETE" });
export const previewGroup = (id: string, maxTotal?: number) => request(
  `/api/groups/${encodeURIComponent(id)}/preview`, groupPreviewSchema,
  { method: "POST", body: JSON.stringify(maxTotal === undefined ? {} : { max_total: maxTotal }) });
export const placeGroup = (id: string, confirmationId: string, confirmHighValue: boolean) => request(
  `/api/groups/${encodeURIComponent(id)}/place`,
  z.object({ id: z.uuid(), status: z.string(), totalRupees: z.number().int(),
    estimatedDeliveryAt: z.string().nullable() }),
  { method: "POST", body: JSON.stringify({ confirmation_id: confirmationId,
    confirm_high_value: confirmHighValue }) });
export const getOrderStatus = (id: string) => request(`/api/orders/${encodeURIComponent(id)}`, statusSchema);
export const hasSafePastOrder = async () => {
  const dishes = await request("/api/search?previously_ordered=true",
    z.array(z.object({ canAdd: z.boolean() })));
  return dishes.some((dish) => dish.canAdd);
};
export const logIn = (email: string, password: string) => request("/api/auth/login", z.object({ userId: z.string() }), {
  method: "POST", body: JSON.stringify({ email, password }),
});
export const signUp = (email: string, password: string, profile: {
  city: Profile["city"]; diet: Profile["diet"]; allergens: string[];
}) => request("/api/auth/signup", z.object({ userId: z.string() }), {
  method: "POST", body: JSON.stringify({ email, password, profile }),
});
export const saveProfile = (profile: Partial<Profile>) => request("/api/profile", profileSchema, {
  method: "PUT", body: JSON.stringify(profile),
});
export const logOut = () => request("/api/auth/logout", z.null(), { method: "POST" });

export type StreamEvent =
  | { event: "ready" | "done" | "text_reset"; data: Record<string, never> }
  | { event: "tool_start"; data: { tool: string; input: Record<string, unknown> } }
  | { event: "tool_end"; data: { trace: ToolTrace } }
  | { event: "text_delta"; data: { text: string } }
  | { event: "state"; data: { cart: unknown; preview: Preview | null; order: Order | null;
    recommendations: Recommendation[] } }
  | { event: "error"; data: { code: string; message: string } };

const toolStartSchema = z.object({ tool: z.string(), input: z.record(z.string(), z.unknown()) });
const toolEndSchema = z.object({ trace: z.object({
  tool: z.string(), input: z.record(z.string(), z.unknown()), error: z.boolean(), output: z.unknown().optional(),
}) });
const streamStateSchema = z.object({ cart: z.unknown().nullable(),
  preview: previewSchema.nullable(), order: orderSchema.nullable(),
  recommendations: z.array(recommendationSchema).default([]) });

export function parseStreamEvent(block: string): StreamEvent | null {
  const lines = block.split("\n");
  const event = lines.find((line) => line.startsWith("event: "))?.slice(7);
  const data = lines.filter((line) => line.startsWith("data: ")).map((line) => line.slice(6)).join("\n");
  if (!event || !data) return null;
  const value: unknown = JSON.parse(data);
  switch (event) {
    case "ready": case "done": case "text_reset": return { event, data: {} };
    case "tool_start": return { event, data: toolStartSchema.parse(value) };
    case "tool_end": return { event, data: toolEndSchema.parse(value) };
    case "text_delta": return { event, data: z.object({ text: z.string() }).parse(value) };
    case "state": return { event, data: streamStateSchema.parse(value) };
    case "error": return { event, data: z.object({ code: z.string(), message: z.string() }).parse(value) };
    default: return null;
  }
}

export async function streamTurn(input: { event_id: string; message?: string;
  action?: "confirm" | "add_dish" | "cart_item"; dish_id?: string;
  change?: "increase" | "remove" },
  onEvent: (event: StreamEvent) => void) {
  const response = await fetch("/api/genie/stream", {
    method: "POST", credentials: "same-origin",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(input),
  });
  if (!response.ok || !response.body) {
    const body: unknown = await response.json().catch(() => null);
    const parsed = apiError.safeParse(body);
    throw new Error(parsed.success ? parsed.data.error.message : `Chat failed (${response.status})`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let done = false;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    buffer += decoder.decode(part.value, { stream: true });
    const blocks = buffer.split("\n\n");
    buffer = blocks.pop() ?? "";
    for (const block of blocks) {
      const event = parseStreamEvent(block);
      if (!event) continue;
      onEvent(event);
      if (event.event === "error") throw new Error(event.data.message);
      if (event.event === "done") done = true;
    }
  }
  if (!done) throw new Error("The chat connection ended before the reply completed");
}
