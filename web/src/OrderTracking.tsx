import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { OrderStatus } from "./api.js";

const steps = [
  { status: "PLACED", label: "Placed" },
  { status: "ACCEPTED", label: "Accepted" },
  { status: "PREPARING", label: "Preparing" },
  { status: "OUT_FOR_DELIVERY", label: "On the way" },
  { status: "DELIVERED", label: "Delivered" },
] as const;

export function OrderTracking({ orderId, order, error }: {
  orderId: string; order: OrderStatus | null; error: string;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  const status = order?.status;
  const cancelled = status === "CANCELLED";
  const delivered = status === "DELIVERED";
  const stage = steps.findIndex((step) => step.status === status);
  const completed = cancelled
    ? Math.max(0, ...(order?.events ?? []).map((event) => steps.findIndex((step) => step.status === event.status) + 1))
    : Math.max(0, stage + 1);
  const minutes = order?.estimatedDeliveryAt
    ? Math.ceil((new Date(order.estimatedDeliveryAt).getTime() - now) / 60_000) : null;
  const arrival = delivered ? "Delivered" : cancelled ? "Order cancelled"
    : minutes === null ? order ? "ETA unavailable" : "Checking ETA"
      : minutes <= 0 ? "Due soon" : `~${minutes} min left`;
  const title = cancelled ? "Order cancelled" : delivered ? "Order delivered"
    : status ? `Order ${steps[stage]?.label.toLowerCase() ?? "placed"}` : "Checking order";
  const timeline = <ol className="order-steps">{steps.map((step, index) => <li key={step.status}
    className={index < completed ? "complete" : ""}>
    <span className="step-mark" aria-hidden="true" />{step.label}
  </li>)}</ol>;

  return <section className={`order-tracking ${cancelled ? "order-cancelled" : ""}`}
    aria-label="Order tracking">
    <div className="order-tracking-top">
      <h2 aria-live="polite">{title}</h2>
      <div className="order-arrival"><strong>{arrival}</strong>
        {!delivered && !cancelled && <span>Estimated arrival</span>}
      </div>
    </div>
    {!cancelled && <div className="order-progress" role="progressbar" aria-label="Delivery progress"
      aria-valuemin={0} aria-valuemax={5} aria-valuenow={completed}
      aria-valuetext={status ? steps[stage]?.label ?? "Checking status" : "Checking status"}>
      <span style={{ width: `${completed * 20}%` }} />
    </div>}
    <details className="order-details"><summary>View full status <ChevronDown size={14} aria-hidden="true" /></summary>
      <p className="order-reference">Order #{orderId.slice(0, 8)} · Live updates</p>
      {timeline}
    </details>
    {error && <p className="tracking-note" role="status">{error}</p>}
  </section>;
}
