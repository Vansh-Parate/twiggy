import { useEffect, useState } from "react";
import { AuthPage } from "./AuthPage.js";
import { ChatPage } from "./ChatPage.js";
import { ProfilePage } from "./ProfilePage.js";
import { ApiError, getCart, getGenieState, getProfile, logOut,
  type Cart, type GenieState, type Profile } from "./api.js";

type Account = { profile: Profile; cart: Cart; genie: GenieState };

export function App() {
  const [account, setAccount] = useState<Account | null>(null);
  const [view, setView] = useState<"chat" | "profile">("chat");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");

  async function loadAccount() {
    setLoading(true);
    setLoadError("");
    try {
      const profile = await getProfile();
      const [cart, genie] = await Promise.all([getCart(), getGenieState()]);
      setAccount({ profile, cart, genie });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) setAccount(null);
      else setLoadError("Could not reach Twiggy. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void loadAccount(); }, []);

  async function signOut() {
    setActionError("");
    try {
      await logOut();
      setAccount(null);
      setView("chat");
    } catch {
      setActionError("Could not log out. Check your connection and try again.");
    }
  }

  if (loading) return <div className="boot-state" role="status">Opening Twiggy…</div>;
  if (loadError) return <div className="boot-state" role="alert">
    <p>{loadError}</p><button type="button" className="secondary-button" onClick={() => void loadAccount()}>Try again</button>
  </div>;
  if (!account) return <AuthPage onAuthenticated={loadAccount} />;

  return <div className={`app-frame ${view === "chat" ? "chat-frame" : ""}`}>
    <header className="site-header">
      <button type="button" className="wordmark wordmark-button" onClick={() => setView("chat")}
        aria-label="Twiggy chat"><span className="brand-mark">t</span> twiggy</button>
      <div className="header-actions">
        <span className="header-location">Delivering to <strong>{account.profile.city}</strong></span>
        <button type="button" className={`header-link ${view === "profile" ? "selected" : ""}`}
          onClick={() => setView(view === "profile" ? "chat" : "profile")}>Profile</button>
        <button type="button" className="header-link logout-link" onClick={() => void signOut()}>Log out</button>
      </div>
    </header>
    {actionError && <p className="account-error" role="alert">{actionError}</p>}
    {view === "profile"
      ? <ProfilePage profile={account.profile} onBack={() => setView("chat")} onLogout={() => void signOut()}
        onSaved={(profile) => setAccount((current) => current && { ...current, profile })} />
      : <ChatPage profile={account.profile} initialCart={account.cart} initialState={account.genie} />}
  </div>;
}
