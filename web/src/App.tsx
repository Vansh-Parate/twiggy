import { useEffect, useLayoutEffect, useState } from "react";
import { ArrowRight, UsersRound } from "lucide-react";
import { AuthPage } from "./AuthPage.js";
import { ChatPage } from "./ChatPage.js";
import { GroupPage } from "./GroupPage.js";
import { ProfilePage } from "./ProfilePage.js";
import { ThemeToggle } from "./ThemeToggle.js";
import { ApiError, getCart, getGenieState, getProfile, joinGroup, logOut,
  type Cart, type GenieState, type Profile } from "./api.js";

type Account = { profile: Profile; cart: Cart; genie: GenieState };

export function App() {
  const [account, setAccount] = useState<Account | null>(null);
  const [groupId, setGroupId] = useState(new URLSearchParams(window.location.search).get("group"));
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [joining, setJoining] = useState(Boolean(new URLSearchParams(window.location.search).get("invite")));
  const [joinError, setJoinError] = useState("");
  const [view, setView] = useState<"chat" | "profile" | "group" | "group-intro">(groupId ? "group" : "chat");
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    try { return localStorage.getItem("twiggy-theme") === "light" ? "light" : "dark"; }
    catch { return "dark"; }
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "dark" ? "#0e1310" : "#fafaf7");
    try { localStorage.setItem("twiggy-theme", theme); } catch { /* Storage may be disabled. */ }
  }, [theme]);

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
  useEffect(() => {
    if (!account) return;
    const token = new URLSearchParams(window.location.search).get("invite");
    if (!token) { setJoining(false); return; }
    let active = true;
    void joinGroup(token).then((group) => {
      if (!active) return;
      window.history.replaceState(null, "", `/?group=${encodeURIComponent(group.id)}`);
      setGroupId(group.id);
      setInviteToken(null);
      setView("group");
      setJoining(false);
    }).catch((cause) => {
      if (!active) return;
      setJoinError(cause instanceof Error ? cause.message : "Could not join this group.");
      setJoining(false);
    });
    return () => { active = false; };
  }, [account]);
  useEffect(() => {
    const onPop = () => {
      const id = new URLSearchParams(window.location.search).get("group");
      setGroupId(id);
      setInviteToken(null);
      setView(id ? "group" : "chat");
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  async function signOut() {
    setActionError("");
    try {
      await logOut();
      setAccount(null);
      setView("chat");
      setGroupId(null);
      setInviteToken(null);
      window.history.replaceState(null, "", "/");
    } catch {
      setActionError("Could not log out. Check your connection and try again.");
    }
  }

  if (loading) return <div className="boot-state" role="status">Opening Twiggy…</div>;
  if (loadError) return <div className="boot-state" role="alert">
    <p>{loadError}</p><button type="button" className="secondary-button" onClick={() => void loadAccount()}>Try again</button>
  </div>;
  if (!account) return <AuthPage onAuthenticated={loadAccount} theme={theme}
    onThemeToggle={() => setTheme(theme === "light" ? "dark" : "light")} />;
  if (joining) return <div className="boot-state" role="status">Joining group order…</div>;
  if (joinError) return <div className="boot-state" role="alert"><p>{joinError}</p>
    <button type="button" className="secondary-button" onClick={() => {
      window.history.replaceState(null, "", "/"); setJoinError(""); setView("chat");
    }}>Go to chat</button></div>;

  return <div className={`app-frame ${view === "chat" ? "chat-frame" : ""}`}>
    <header className="site-header">
      <button type="button" className="wordmark wordmark-button" onClick={() => setView("chat")}
        aria-label="Twiggy chat"><span className="brand-mark"><img src="/logo.png" alt="" /></span> twiggy</button>
      <div className="header-actions">
        <span className="header-location">Delivering to <strong>{account.profile.city}</strong></span>
        <button type="button" className={`header-link ${view === "group" || view === "group-intro" ? "selected" : ""}`}
          onClick={() => setView(groupId ? "group" : "group-intro")}>Group order</button>
        <button type="button" className={`header-link ${view === "profile" ? "selected" : ""}`}
          onClick={() => setView(view === "profile" ? "chat" : "profile")}>Profile</button>
        <ThemeToggle theme={theme} onToggle={() => setTheme(theme === "light" ? "dark" : "light")} />
        <button type="button" className="header-link logout-link" onClick={() => void signOut()}>Log out</button>
      </div>
    </header>
    {actionError && <p className="account-error" role="alert">{actionError}</p>}
    {view === "profile"
      ? <ProfilePage profile={account.profile} onBack={() => setView("chat")} onLogout={() => void signOut()}
        onSaved={(profile) => setAccount((current) => current && { ...current, profile })} />
      : view === "group" && groupId
        ? <GroupPage key={groupId} groupId={groupId} initialInviteToken={inviteToken}
          onBack={() => setView("chat")} />
        : view === "group-intro"
          ? <main className="group-intro"><div className="group-intro-icon"><UsersRound size={26} aria-hidden="true" /></div>
            <p className="eyebrow">ORDER TOGETHER</p><h1>Start with a dish.</h1>
            <p>Choose a dish in chat, then open your cart and select <strong>Start group order</strong>.
              We’ll make a shareable link for friends to add their own items from the same restaurant.</p>
            <button type="button" className="primary-button" onClick={() => setView("chat")}>
              Browse dishes <ArrowRight size={17} aria-hidden="true" />
            </button>
          </main>
        : <ChatPage profile={account.profile} initialCart={account.cart} initialState={account.genie}
          onGroupCreated={(id, token) => {
            window.history.pushState(null, "", `/?group=${encodeURIComponent(id)}`);
            setGroupId(id); setInviteToken(token); setView("group");
            setAccount((current) => current && { ...current,
              cart: { restaurantName: null, restaurantCuisine: null, items: [], totalRupees: 0, etaMinutes: null },
              genie: { ...current.genie, pending_preview: false } });
          }} />}
  </div>;
}
