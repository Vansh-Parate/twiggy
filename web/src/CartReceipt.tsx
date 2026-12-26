import { useRef } from "react";
import type { Cart } from "./api.js";

export const money = (amount: number) => new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", maximumFractionDigits: 0,
}).format(amount);

function Receipt({ cart, pending, needsSecondYes, busy, onConfirm }: {
  cart: Cart; pending: boolean; needsSecondYes: boolean; busy: boolean; onConfirm: () => void;
}) {
  const count = cart.items.reduce((sum, item) => sum + item.quantity, 0);
  return <div className="receipt-content">
    <div className="receipt-heading"><div><p className="eyebrow">YOUR ORDER</p><h2>Cart</h2></div>
      <span className="item-count">{count} {count === 1 ? "item" : "items"}</span></div>
    {cart.items.length === 0 ? <div className="empty-cart">
      <p>Your cart is empty.</p><span>Choose a dish in the chat and it will appear here.</span>
    </div> : <>
      <div className="receipt-items">{cart.items.map((item) => <div className="receipt-item" key={item.dishId}>
        <span className="quantity">{item.quantity} ×</span>
        <span className="item-name">{item.name}</span>
        <span className="item-price">{money(item.lineTotalRupees)}</span>
      </div>)}</div>
      <div className="receipt-eta"><span>Estimated arrival</span><strong>
        {cart.etaMinutes === null ? "Checking" : `${cart.etaMinutes} min`}
      </strong></div>
      <div className="receipt-total"><span>Total</span><strong>{money(cart.totalRupees)}</strong></div>
      <p className="receipt-note">{pending
        ? needsSecondYes ? "One more confirmation is needed for this order." : "Review the preview in chat before confirming."
        : "Ask Genie to preview your cart before ordering."}</p>
      <button type="button" className="primary-button confirm-button" disabled={!pending || busy} onClick={onConfirm}>
        {busy ? "Please wait…" : needsSecondYes ? "Confirm again" : "Confirm order"}
      </button>
    </>}
  </div>;
}

export function CartReceipt(props: {
  cart: Cart; pending: boolean; needsSecondYes: boolean; busy: boolean; onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const count = props.cart.items.reduce((sum, item) => sum + item.quantity, 0);
  return <>
    <aside className="desktop-receipt" aria-label="Cart receipt"><Receipt {...props} /></aside>
    <button type="button" className="mobile-cart-dock" onClick={() => dialog.current?.showModal()}
      aria-label={`Open cart, ${count} items, ${money(props.cart.totalRupees)}`}>
      <span><strong>Cart</strong><small>{count} {count === 1 ? "item" : "items"}</small></span>
      <span className="dock-total">{money(props.cart.totalRupees)} <span aria-hidden="true">↑</span></span>
    </button>
    <dialog ref={dialog} className="cart-dialog" aria-label="Cart receipt"
      onClick={(event) => { if (event.target === dialog.current) dialog.current?.close(); }}>
      <div className="cart-sheet">
        <div className="sheet-top"><span className="sheet-handle" aria-hidden="true" />
          <button type="button" className="sheet-close" onClick={() => dialog.current?.close()} aria-label="Close cart">Close</button>
        </div>
        <Receipt {...props} onConfirm={() => { dialog.current?.close(); props.onConfirm(); }} />
      </div>
    </dialog>
  </>;
}
