import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, Mic, Square, Volume2, VolumeX } from "lucide-react";
import { DesktopCartReceipt, MobileCartReceipt } from "./CartReceipt.js";
import { OrderTracking } from "./OrderTracking.js";
import { RestaurantCards } from "./RestaurantCards.js";
import { foodPhoto } from "./foodPhotos.js";
import {
  createGroup, getCart, getGenieState, hasSafePastOrder, statusSchema, streamTurn,
  type Cart, type GenieState, type OrderStatus, type Profile, type Recommendation, type ToolTrace,
} from "./api.js";

type TraceRow = ToolTrace & { running?: boolean };
type Message = { id: string; role: "user" | "assistant"; text: string;
  trace: TraceRow[]; recommendations: Recommendation[]; previewCart?: Cart };
type Recognition = { lang: string; interimResults: boolean; maxAlternatives: number;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null; start(): void; stop(): void };
type RecognitionWindow = Window & { SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition };

export function timePrompt(now: Date, budget: number) {
  const hour = Number(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata", hour: "2-digit", hourCycle: "h23",
  }).format(now));
  const meal = hour >= 5 && hour < 11 ? "breakfast"
    : hour >= 11 && hour < 16 ? "lunch"
      : hour >= 16 && hour < 19 ? "snack"
        : hour >= 19 ? "dinner" : "snack";
  return `Find a quick ${meal}${budget > 0 ? ` under ₹${budget}` : ""}`;
}

const toolLabel: Record<string, string> = {
  search_restaurants: "Searching restaurants", get_menu: "Checking menu",
  add_to_cart: "Updating cart", view_cart: "Reading cart",
  preview_order: "Checking order preview", place_order: "Placing order",
  track_order: "Tracking order", cancel_order: "Cancelling order",
};

function ToolRows({ rows }: { rows: TraceRow[] }) {
  return <div className="tool-rows" aria-label="Tool calls">{rows.map((row, index) => <details className="tool-row" key={`${row.tool}-${index}`}>
    <summary><span className={`tool-dot ${row.error ? "failed" : ""}`} aria-hidden="true" />
      <span>{toolLabel[row.tool] ?? row.tool}</span>
      <span className="tool-state">{row.running ? "Working" : row.error ? "Couldn't complete" : "Done"}</span>
      <ChevronDown className="tool-expand" size={14} aria-hidden="true" />
    </summary>
    <div className="tool-detail"><p>Input</p><pre>{JSON.stringify(row.input, null, 2)}</pre>
      {row.output !== undefined && <><p>Result</p><pre>{JSON.stringify(row.output, null, 2)}</pre></>}
    </div>
  </details>)}</div>;
}

export function ChatPage({ profile, initialCart, initialState, onGroupCreated }: {
  profile: Profile; initialCart: Cart; initialState: GenieState;
  onGroupCreated: (id: string, inviteToken: string) => void;
}) {
  const [cart, setCart] = useState(initialCart);
  const [messages, setMessages] = useState<Message[]>(initialState.history.map((entry) => ({
    id: crypto.randomUUID(), ...entry, trace: [], recommendations: [],
  })));
  const [pending, setPending] = useState(initialState.pending_preview);
  const [needsSecondYes, setNeedsSecondYes] = useState(initialState.needs_second_yes);
  const [orderId, setOrderId] = useState(initialState.last_order_id);
  const [orderStatus, setOrderStatus] = useState<OrderStatus | null>(null);
  const [trackingError, setTrackingError] = useState("");
  const [draft, setDraft] = useState("");
  const [hasUsual, setHasUsual] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [listening, setListening] = useState(false);
  const [readReplies, setReadReplies] = useState(false);
  const [speechStatus, setSpeechStatus] = useState("");
  const recognition = useRef<Recognition | null>(null);
  const turnStarted = useRef(false);
  const canListen = typeof window !== "undefined" && Boolean((window as RecognitionWindow).SpeechRecognition
    || (window as RecognitionWindow).webkitSpeechRecognition);
  const canSpeak = typeof window !== "undefined" && "speechSynthesis" in window;
  const conversation = useRef<HTMLDivElement>(null);
  const mealPrompt = timePrompt(new Date(), profile.defaultBudgetRupees);

  useEffect(() => {
    void Promise.all([getCart(), getGenieState()]).then(([freshCart, state]) => {
      setCart(freshCart); setPending(state.pending_preview && freshCart.items.length > 0);
      setNeedsSecondYes(state.needs_second_yes); setOrderId(state.last_order_id);
      if (!turnStarted.current) setMessages(state.history.map((entry) => ({
        id: crypto.randomUUID(), ...entry, trace: [], recommendations: [],
      })));
    }).catch(() => setError("Could not refresh the cart. Try reloading the page."));
    void hasSafePastOrder().then(setHasUsual).catch(() => {});
  }, []);
  useLayoutEffect(() => {
    if (conversation.current) conversation.current.scrollTop = conversation.current.scrollHeight;
  }, [messages, orderId]);
  useEffect(() => {
    if (!orderId) return;
    const source = new EventSource(`/api/orders/${encodeURIComponent(orderId)}/events`, { withCredentials: true });
    source.addEventListener("status", (event) => {
      const parsed = statusSchema.safeParse(JSON.parse((event as MessageEvent).data));
      if (parsed.success) {
        setOrderStatus(parsed.data);
        setTrackingError("");
      }
    });
    source.addEventListener("error", () => setTrackingError("Reconnecting to order updates…"));
    return () => source.close();
  }, [orderId]);
  useEffect(() => () => {
    recognition.current?.stop();
    window.speechSynthesis?.cancel();
  }, [canSpeak]);

  function toggleListening() {
    if (recognition.current) { recognition.current.stop(); return; }
    const SpeechRecognition = (window as RecognitionWindow).SpeechRecognition
      ?? (window as RecognitionWindow).webkitSpeechRecognition;
    if (!SpeechRecognition) return;
    if (canSpeak) window.speechSynthesis.cancel();
    const next = new SpeechRecognition();
    next.lang = "en-IN";
    next.interimResults = false;
    next.maxAlternatives = 1;
    next.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript.trim();
      if (transcript) setDraft((current) => [current.trim(), transcript].filter(Boolean).join(" "));
      setSpeechStatus("Review the transcript, then press Send.");
    };
    next.onerror = (event) => setSpeechStatus(event.error === "not-allowed"
      ? "Microphone access was blocked. You can still type your order."
      : `Could not hear that (${event.error}). Try again or type your order.`);
    next.onend = () => { recognition.current = null; setListening(false); };
    recognition.current = next;
    try { next.start(); setListening(true); setSpeechStatus("Listening…"); }
    catch { recognition.current = null; setListening(false); setSpeechStatus("Microphone unavailable. Type your order instead."); }
  }

  function speak(text: string) {
    if (!canSpeak || !text.trim()) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = /[\u0900-\u097f]/.test(text) ? "hi-IN" : "en-IN";
    const voice = window.speechSynthesis.getVoices().find((item) => item.lang === utterance.lang);
    if (voice) utterance.voice = voice;
    window.speechSynthesis.speak(utterance);
  }

  function updateAssistant(id: string, change: (message: Message) => Message) {
    setMessages((current) => current.map((message) => message.id === id ? change(message) : message));
  }

  async function runTurn(input: { event_id: string; message?: string;
    action?: "confirm" | "add_dish" | "cart_item"; dish_id?: string;
    change?: "increase" | "remove" }, label: string) {
    if (busy) return;
    turnStarted.current = true;
    const assistantId = crypto.randomUUID();
    setMessages((current) => [...current,
      { id: crypto.randomUUID(), role: "user", text: label, trace: [], recommendations: [] },
      { id: assistantId, role: "assistant", text: "", trace: [], recommendations: [] },
    ]);
    setBusy(true);
    setError("");
    recognition.current?.stop();
    if (canSpeak) window.speechSynthesis.cancel();
    if (input.message || input.action === "cart_item" || input.action === "add_dish") setPending(false);
    try {
      let completedText = "";
      await streamTurn(input, (event) => {
        if (event.event === "tool_start") {
          updateAssistant(assistantId, (message) => ({ ...message, trace: [...message.trace,
            { tool: event.data.tool, input: event.data.input, error: false, running: true }] }));
        }
        if (event.event === "tool_end") {
          updateAssistant(assistantId, (message) => {
            const rows = [...message.trace];
            const index = rows.findLastIndex((row) => row.tool === event.data.trace.tool && row.running);
            if (index >= 0) rows[index] = event.data.trace;
            return { ...message, trace: rows };
          });
          if (["add_to_cart", "place_order"].includes(event.data.trace.tool)) {
            void getCart().then(setCart).catch(() => {});
          }
        }
        if (event.event === "text_delta") {
          completedText += event.data.text;
          updateAssistant(assistantId, (message) => ({ ...message, text: message.text + event.data.text }));
        }
        if (event.event === "text_reset") {
          completedText = "";
          updateAssistant(assistantId, (message) => ({ ...message, text: "" }));
        }
        if (event.event === "state") {
          updateAssistant(assistantId, (message) => ({ ...message,
            recommendations: event.data.recommendations }));
          if (event.data.order) {
            setOrderId(event.data.order.order_id);
            setTrackingError("");
            setOrderStatus({ id: event.data.order.order_id, status: event.data.order.status,
              estimatedDeliveryAt: event.data.order.estimated_delivery_at, events: [] });
            void hasSafePastOrder().then(setHasUsual).catch(() => {});
          }
          void getCart().then((freshCart) => {
            setCart(freshCart);
            if (event.data.preview && freshCart.items.length > 0) {
              updateAssistant(assistantId, (message) => ({ ...message, previewCart: freshCart }));
            }
          }).catch(() => {});
        }
      });
      if (readReplies) speak(completedText);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "The reply stopped. Please try again.";
      setError(message);
      updateAssistant(assistantId, (entry) => ({ ...entry, text: entry.text || "I couldn't finish that request." }));
    } finally {
      try {
        const [freshCart, state] = await Promise.all([getCart(), getGenieState()]);
        setCart(freshCart);
        setPending(state.pending_preview && freshCart.items.length > 0);
        setNeedsSecondYes(state.needs_second_yes);
        setOrderId(state.last_order_id);
      } catch { setError((current) => current || "Could not refresh the cart."); }
      setBusy(false);
    }
  }

  function sendText(text: string) {
    if (!text || busy) return;
    setDraft("");
    void runTurn({ event_id: crypto.randomUUID(), message: text }, text);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    sendText(draft.trim());
  }
  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }
  async function startGroup() {
    if (busy || cart.items.length === 0) return;
    setBusy(true);
    setError("");
    try {
      const created = await createGroup();
      onGroupCreated(created.id, created.inviteToken);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not start the group order.");
    } finally {
      setBusy(false);
    }
  }

  return <main className="workspace">
    <section className="chat-panel" aria-label="Genie chat">
      <div className="chat-heading"><div><p className="eyebrow">ORDER WITH GENIE</p><h1>Your table</h1></div>
        <span className="city-label">Delivering to <strong>{profile.city}</strong></span></div>
      {orderId && <OrderTracking orderId={orderId} order={orderStatus} error={trackingError} />}
      <div ref={conversation} className="conversation" aria-live="polite" aria-relevant="additions text">
        {messages.length === 0 && <div className="empty-chat">
          <p>Start with a dish, cuisine, or craving.</p>
          <span>Try “paneer under ₹400” or “a mild Jain lunch”.</span>
        </div>}
        {messages.map((message) => <article key={message.id}
          className={`message ${message.role === "user" ? "user-message" : "assistant-message"}
            ${message.recommendations.length ? "message-with-cards" : ""}`}>
          <p className="message-label">{message.role === "user" ? "You" : "Genie"}</p>
          {message.trace.length > 0 && <ToolRows rows={message.trace} />}
          {message.text ? <p className="message-text">{message.text}</p>
            : <p className="message-waiting">{busy ? "Working on your order…" : "Reply unavailable."}</p>}
          {message.previewCart && <div className="preview-photo-card">
            {foodPhoto(message.previewCart.restaurantCuisine) && <img
              src={foodPhoto(message.previewCart.restaurantCuisine)!}
              alt={`Illustrative ${message.previewCart.restaurantCuisine} food`}
              loading="lazy" width="84" height="84" />}
            <div><strong>{message.previewCart.restaurantName}</strong>
              <span>{message.previewCart.items.map((item) => `${item.quantity} × ${item.name}`).join(", ")}</span>
              <small>Illustrative cuisine photo</small></div>
          </div>}
          {message.recommendations.length > 0 && <RestaurantCards restaurants={message.recommendations}
            busy={busy} onAdd={(dish) => void runTurn({ event_id: crypto.randomUUID(),
              action: "add_dish", dish_id: dish.id }, `Add ${dish.name}`)} />}
        </article>)}
      </div>
      {error && <div className="chat-error" role="alert">{error}</div>}
      {!pending && cart.items.length === 0 && <div className="prompt-row" aria-label="Suggested prompts">
        <button type="button" disabled={busy}
          onClick={() => sendText(mealPrompt)}>
          {mealPrompt}
        </button>
        <button type="button" disabled={busy}
          onClick={() => sendText(hasUsual ? "Order my usual" : "Show available restaurants")}>
          {hasUsual ? "Order my usual" : "Browse restaurants"}
        </button>
      </div>}
      <MobileCartReceipt cart={cart} pending={pending} needsSecondYes={needsSecondYes} busy={busy}
        onConfirm={() => void runTurn({ event_id: crypto.randomUUID(), action: "confirm" }, "Confirm order")}
        onStartGroup={() => void startGroup()}
        onChangeItem={(item, change) => void runTurn({ event_id: crypto.randomUUID(),
          action: "cart_item", dish_id: item.dishId, change },
          `${change === "increase" ? "Add one more" : "Remove"} ${item.name}`)} />
      <form className="composer" onSubmit={submit}>
        <label htmlFor="chat-input" className="sr-only">Message Genie</label>
        <textarea id="chat-input" rows={1} value={draft} onChange={(event) => setDraft(event.target.value)}
          onKeyDown={handleKey} placeholder="What would you like to eat?" disabled={busy} />
        <button type="button" className="voice-button" onClick={toggleListening}
          disabled={busy || !canListen} aria-pressed={listening}
          aria-label={listening ? "Stop listening" : "Speak order"} title={canListen ? "Speak order" : "Voice input is not supported in this browser"}>
          {listening ? <Square size={17} aria-hidden="true" /> : <Mic size={19} aria-hidden="true" />}
        </button>
        <button type="submit" className="primary-button send-button" disabled={busy || !draft.trim()}>
          {busy ? "Working" : "Send"}
        </button>
      </form>
      <div className="speech-options">
        <DropdownMenu.Root>
          <DropdownMenu.Trigger className="audio-trigger" aria-label="Audio options">
            {readReplies ? <Volume2 size={15} aria-hidden="true" /> : <VolumeX size={15} aria-hidden="true" />}
            Audio options <ChevronDown size={14} aria-hidden="true" />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="audio-menu" align="start" sideOffset={6} collisionPadding={10}>
              <DropdownMenu.CheckboxItem className="audio-menu-item" checked={readReplies}
                disabled={!canSpeak} onCheckedChange={(checked) => {
                  if (!checked) window.speechSynthesis.cancel();
                  setReadReplies(checked);
                }}>
                <Volume2 size={16} aria-hidden="true" /> Read replies aloud
                <DropdownMenu.ItemIndicator><Check size={15} aria-hidden="true" /></DropdownMenu.ItemIndicator>
              </DropdownMenu.CheckboxItem>
              <DropdownMenu.Item className="audio-menu-item" disabled={!canSpeak}
                onSelect={() => window.speechSynthesis.cancel()}>
                <Square size={14} aria-hidden="true" /> Stop speech
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        <span>Type English or Hinglish</span>
      </div>
      <p className="composer-note" role="status">{speechStatus || (canListen
        ? "Voice stays editable until Send. Your browser may process speech on its servers."
        : "Voice input is unavailable here; type your order instead.")}</p>
    </section>
    <DesktopCartReceipt cart={cart} pending={pending} needsSecondYes={needsSecondYes} busy={busy}
      onConfirm={() => void runTurn({ event_id: crypto.randomUUID(), action: "confirm" }, "Confirm order")}
      onStartGroup={() => void startGroup()}
      onChangeItem={(item, change) => void runTurn({ event_id: crypto.randomUUID(),
        action: "cart_item", dish_id: item.dishId, change },
        `${change === "increase" ? "Add one more" : "Remove"} ${item.name}`)} />
  </main>;
}
