import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Minus, Plus } from "lucide-react";
import { money } from "./CartReceipt.js";
import { OrderTracking } from "./OrderTracking.js";
import { foodPhoto } from "./foodPhotos.js";
import {
  getGroup, getGroupMenu, getOrderStatus, placeGroup, previewGroup, revokeGroupInvite,
  rotateGroupInvite, setGroupItem, statusSchema,
  type Group, type GroupMenu, type GroupPreview, type OrderStatus,
} from "./api.js";

export function GroupPage({ groupId, initialInviteToken, onBack }: {
  groupId: string; initialInviteToken: string | null; onBack: () => void;
}) {
  const [group, setGroup] = useState<Group | null>(null);
  const [menu, setMenu] = useState<GroupMenu | null>(null);
  const [inviteToken, setInviteToken] = useState(initialInviteToken);
  const [preview, setPreview] = useState<GroupPreview | null>(null);
  const [secondYes, setSecondYes] = useState(false);
  const [orderStatus, setOrderStatus] = useState<OrderStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const version = useRef<number | null>(null);

  function applyGroup(next: Group) {
    if (version.current !== null && version.current !== next.version) {
      setPreview(null);
      setSecondYes(false);
    }
    version.current = next.version;
    setGroup(next);
  }

  useEffect(() => {
    let active = true;
    void Promise.all([getGroup(groupId), getGroupMenu(groupId)]).then(([next, dishes]) => {
      if (!active) return;
      applyGroup(next);
      setMenu(dishes);
    }).catch((cause) => {
      if (active) setError(cause instanceof Error ? cause.message : "Could not open this group.");
    });
    const timer = window.setInterval(() => {
      void getGroup(groupId).then((next) => { if (active) applyGroup(next); }).catch(() => {});
    }, 3000);
    return () => { active = false; window.clearInterval(timer); };
  }, [groupId]);

  useEffect(() => {
    if (!group?.isHost || !group.orderId) return;
    const orderId = group.orderId;
    void getOrderStatus(orderId).then(setOrderStatus).catch(() => {});
    const source = new EventSource(`/api/orders/${encodeURIComponent(orderId)}/events`, { withCredentials: true });
    source.addEventListener("status", (event) => {
      const parsed = statusSchema.safeParse(JSON.parse((event as MessageEvent).data));
      if (parsed.success) setOrderStatus(parsed.data);
    });
    return () => source.close();
  }, [group?.isHost, group?.orderId]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The group could not be updated."); }
    finally { setBusy(false); }
  }

  const inviteLink = inviteToken
    ? `${window.location.origin}/?invite=${encodeURIComponent(inviteToken)}` : null;
  const photo = foodPhoto(group?.restaurant.cuisine ?? null);

  return <main className="group-page">
    <button type="button" className="text-button" onClick={onBack}><ArrowLeft size={16} aria-hidden="true" /> Back to chat</button>
    <div className="group-heading"><div><p className="eyebrow">ORDER TOGETHER</p><h1>Group order</h1>
      <p className="subtle">{group ? `${group.memberCount} ${group.memberCount === 1 ? "person" : "people"} · One restaurant · Host places the order`
        : "Opening your group…"}</p></div>
      {group?.status === "PLACED" && <span className="group-placed">Order placed</span>}
    </div>
    {error && <p className="group-error" role="alert">{error}</p>}
    {notice && <p className="group-notice" role="status">{notice}</p>}
    {group && <div className="group-layout">
      <section className="group-main" aria-label="Group menu">
        <div className="group-restaurant">
          {photo && <img src={photo} alt="" width="80" height="80" />}
          <div><p className="eyebrow">FROM</p><h2>{group.restaurant.name}</h2>
            <span className="subtle">{group.restaurant.cuisine}</span></div>
        </div>
        <h3>Menu</h3>
        {menu ? <ul className="group-menu">{menu.dishes.map((dish) => {
          const own = group.items.find((item) => item.dishId === dish.id && item.contributor === "You");
          return <li key={dish.id}>
            <div><strong>{dish.name}</strong><span>{money(dish.priceRupees)} · {dish.vegType} · Spice {dish.spiceLevel}/5</span>
              {!dish.canAdd && <small>{dish.unsafeReasons.join("; ")}</small>}</div>
            <button type="button" className="secondary-button" disabled={busy || group.status !== "OPEN" || !dish.canAdd || (own?.quantity ?? 0) >= 50}
              onClick={() => void run(async () => { applyGroup(await setGroupItem(groupId, dish.id, (own?.quantity ?? 0) + 1)); })}>
              Add{own ? ` (${own.quantity})` : ""}
            </button>
          </li>;
        })}</ul> : <p className="subtle">Loading menu…</p>}
      </section>
      <aside className="group-summary" aria-label="Group order summary">
        {group.isHost && group.status === "OPEN" && <div className="group-invite">
          <h2>Invite friends</h2><p>Anyone with the link can join after signing in. The link expires in 7 days.</p>
          {inviteLink && <input readOnly value={inviteLink} aria-label="Group invite link" onFocus={(event) => event.target.select()} />}
          <div className="group-actions">
            {inviteLink && <button type="button" className="secondary-button" disabled={busy}
              onClick={() => void run(async () => { await navigator.clipboard.writeText(inviteLink); setNotice("Link copied."); })}>Copy link</button>}
            <button type="button" className="secondary-button" disabled={busy}
              onClick={() => void run(async () => {
                const next = await rotateGroupInvite(groupId);
                setInviteToken(next.inviteToken);
                setNotice("New link ready. The old link no longer works.");
              })}>{inviteLink ? "Replace link" : "Create link"}</button>
            {inviteLink && <button type="button" className="text-button" disabled={busy}
              onClick={() => void run(async () => { await revokeGroupInvite(groupId); setInviteToken(null); setNotice("Invite link disabled."); })}>
              Disable link
            </button>}
          </div>
        </div>}
        <div className="group-receipt"><p className="eyebrow">SHARED ORDER</p><h2>Items</h2>
          {group.items.length === 0 ? <p className="subtle">No dishes yet.</p>
            : <ul>{group.items.map((item, index) => <li key={`${item.dishId}-${item.contributor}-${index}`}>
              <div><strong>{item.name}</strong><small>{item.contributor} · {item.quantity} × {money(item.unitPriceRupees)}</small></div>
              <span>{money(item.lineTotalRupees)}</span>
              {item.canEdit && <div className="group-quantity">
                <button type="button" disabled={busy} aria-label={`Remove one ${item.name}`}
                  onClick={() => void run(async () => { applyGroup(await setGroupItem(groupId, item.dishId, item.quantity - 1)); })}><Minus size={15} aria-hidden="true" /></button>
                <button type="button" disabled={busy || item.quantity >= 50} aria-label={`Add one ${item.name}`}
                  onClick={() => void run(async () => { applyGroup(await setGroupItem(groupId, item.dishId, item.quantity + 1)); })}><Plus size={15} aria-hidden="true" /></button>
              </div>}
            </li>)}</ul>}
          <div className="group-total"><span>Total</span><strong>{money(group.totalRupees)}</strong></div>
          {group.isHost && group.status === "OPEN" && <>
            {!preview ? <button type="button" className="primary-button" disabled={busy || group.items.length === 0}
              onClick={() => void run(async () => { setPreview(await previewGroup(groupId)); })}>Preview group order</button>
              : <div className="group-preview"><p>Delivering to {preview.destination.city}
                {preview.destination.address ? ` · ${preview.destination.address}` : ""}</p>
                <strong>{money(preview.totalRupees)}</strong>
                <small>Preview expires at {new Date(preview.expiresAt).toLocaleTimeString()}.</small>
                {secondYes && <p>Above ₹2,000. Please confirm this total once more.</p>}
                <button type="button" className="primary-button" disabled={busy}
                  onClick={() => void run(async () => {
                    if (preview.totalRupees > 2000 && !secondYes) { setSecondYes(true); return; }
                    try {
                      await placeGroup(groupId, preview.confirmationId, secondYes);
                      applyGroup(await getGroup(groupId));
                      setPreview(null);
                    } catch (cause) { setPreview(null); throw cause; }
                  })}>{secondYes ? "Confirm again" : "Place group order"}</button>
              </div>}
          </>}
          {!group.isHost && group.status === "OPEN" && <p className="subtle">The host will review and place the order.</p>}
          {group.status === "PLACED" && <p className="subtle">The host placed this order.</p>}
        </div>
        {group.isHost && group.orderId && <OrderTracking orderId={group.orderId} order={orderStatus} error="" />}
      </aside>
    </div>}
  </main>;
}
