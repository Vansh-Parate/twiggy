import { useState, type FormEvent } from "react";
import { ApiError, city, diet, logIn, signUp, type Profile } from "./api.js";

export function AuthPage({ onAuthenticated }: { onAuthenticated: () => Promise<void> }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [selectedCity, setCity] = useState<Profile["city"]>("Bengaluru");
  const [selectedDiet, setDiet] = useState<Profile["diet"]>("nonveg");
  const [allergens, setAllergens] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  function clearField(field: string) {
    setFieldErrors((current) => ({ ...current, [field]: "" }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setFieldErrors({});
    try {
      if (mode === "login") await logIn(email, password);
      else await signUp(email, password, {
        city: selectedCity, diet: selectedDiet,
        allergens: allergens.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean),
      });
      await onAuthenticated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not continue. Please try again.");
      if (cause instanceof ApiError) {
        setFieldErrors(Object.fromEntries(cause.fields.map(({ field, message }) => [field, message])));
      }
    } finally {
      setBusy(false);
    }
  }

  return <main className="auth-layout">
    <div className="auth-intro">
      <div className="wordmark"><span className="brand-mark">t</span> twiggy</div>
      <p className="eyebrow">GOOD FOOD, SIMPLY ORDERED</p>
      <h1>Your next meal starts here.</h1>
      <p>Tell Genie what you feel like eating. Your diet, allergies, and budget stay part of every order.</p>
    </div>
    <section className="auth-card" aria-labelledby="auth-title">
      <div className="auth-tabs" role="tablist" aria-label="Account access">
        <button type="button" role="tab" aria-selected={mode === "login"}
          className={mode === "login" ? "active" : ""} onClick={() => { setMode("login"); setError(""); setFieldErrors({}); }}>Log in</button>
        <button type="button" role="tab" aria-selected={mode === "signup"}
          className={mode === "signup" ? "active" : ""} onClick={() => { setMode("signup"); setError(""); setFieldErrors({}); }}>Sign up</button>
      </div>
      <h2 id="auth-title">{mode === "login" ? "Welcome back" : "Create your account"}</h2>
      <p className="subtle">{mode === "login" ? "Continue to your cart and conversation." : "A few details help us find food that works for you."}</p>
      <form onSubmit={(event) => void submit(event)}>
        <label>Email address<input type="email" value={email} autoComplete="email" aria-label="Email address" required
          aria-invalid={Boolean(fieldErrors.email)} aria-describedby={fieldErrors.email ? "email-error" : undefined}
          onChange={(event) => { setEmail(event.target.value); clearField("email"); }} />
          {fieldErrors.email && <span id="email-error" className="field-error">{fieldErrors.email}</span>}</label>
        <label>Password<input type="password" value={password} aria-label="Password" minLength={mode === "signup" ? 10 : undefined}
          autoComplete={mode === "login" ? "current-password" : "new-password"} required
          aria-invalid={Boolean(fieldErrors.password)} aria-describedby={fieldErrors.password ? "password-error" : undefined}
          onChange={(event) => { setPassword(event.target.value); clearField("password"); }} />
          {fieldErrors.password && <span id="password-error" className="field-error">{fieldErrors.password}</span>}</label>
        {mode === "signup" && <div className="signup-details">
          <label>Delivery city<select value={selectedCity} aria-invalid={Boolean(fieldErrors["profile.city"])}
            onChange={(event) => { setCity(city.parse(event.target.value)); clearField("profile.city"); }}>
            {city.options.map((value) => <option key={value}>{value}</option>)}
          </select>{fieldErrors["profile.city"] && <span className="field-error">{fieldErrors["profile.city"]}</span>}</label>
          <label>Diet<select value={selectedDiet} aria-invalid={Boolean(fieldErrors["profile.diet"])}
            onChange={(event) => { setDiet(diet.parse(event.target.value)); clearField("profile.diet"); }}>
            <option value="nonveg">No restriction</option><option value="veg">Vegetarian</option>
            <option value="eggetarian">Eggetarian</option><option value="jain">Jain</option>
          </select>{fieldErrors["profile.diet"] && <span className="field-error">{fieldErrors["profile.diet"]}</span>}</label>
          <label>Allergies <span className="optional">optional</span>
            <input value={allergens} placeholder="e.g. peanut, dairy"
              aria-invalid={Boolean(fieldErrors["profile.allergens"])}
              onChange={(event) => { setAllergens(event.target.value); clearField("profile.allergens"); }} />
            {fieldErrors["profile.allergens"] && <span className="field-error">{fieldErrors["profile.allergens"]}</span>}
          </label>
        </div>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <button className="primary-button auth-submit" disabled={busy} type="submit">
          {busy ? "Please wait…" : mode === "login" ? "Log in" : "Create account"}
        </button>
      </form>
    </section>
  </main>;
}
