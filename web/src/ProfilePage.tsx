import { useState, type FormEvent } from "react";
import { city, diet, saveProfile, type Profile } from "./api.js";
import { ArrowLeft } from "lucide-react";
import { ChoiceSelect } from "./ChoiceSelect.js";

const dietOptions = [
  { value: "nonveg", label: "No restriction" }, { value: "veg", label: "Vegetarian" },
  { value: "eggetarian", label: "Eggetarian" }, { value: "jain", label: "Jain" },
];

export function ProfilePage({ profile, onSaved, onBack, onLogout }: {
  profile: Profile; onSaved: (profile: Profile) => void; onBack: () => void; onLogout: () => void;
}) {
  const [selectedCity, setCity] = useState(profile.city);
  const [selectedDiet, setDiet] = useState(profile.diet);
  const [address, setAddress] = useState(profile.address ?? "");
  const [allergens, setAllergens] = useState(profile.allergens.join(", "));
  const [budget, setBudget] = useState(String(profile.defaultBudgetRupees));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const updated = await saveProfile({
        city: selectedCity, diet: selectedDiet, address: address.trim() || null,
        allergens: allergens.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean),
        defaultBudgetRupees: Number(budget),
      });
      onSaved(updated);
      setNotice("Profile saved. Your next search will use these preferences.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save your profile.");
    } finally {
      setBusy(false);
    }
  }

  return <main className="profile-page">
    <button type="button" className="text-button back-button" onClick={onBack}><ArrowLeft size={16} aria-hidden="true" /> Back to chat</button>
    <div className="page-heading"><p className="eyebrow">YOUR DETAILS</p><h1>Profile</h1>
      <p>Your preferences guide every search and cart check.</p></div>
    <form className="profile-form" onSubmit={(event) => void submit(event)}>
      <div className="form-row">
        <ChoiceSelect label="Delivery city" value={selectedCity}
          options={city.options.map((value) => ({ value, label: value }))}
          onChange={(value) => setCity(city.parse(value))} />
        <ChoiceSelect label="Diet" value={selectedDiet} options={dietOptions}
          onChange={(value) => setDiet(diet.parse(value))} />
      </div>
      <label>Delivery address <span className="optional">optional</span>
        <input value={address} placeholder="Flat, street, landmark" autoComplete="street-address"
          onChange={(event) => setAddress(event.target.value)} />
      </label>
      <label>Allergies <span className="optional">separate with commas</span>
        <input value={allergens} placeholder="peanut, dairy" onChange={(event) => setAllergens(event.target.value)} />
      </label>
      <label>Default budget <span className="optional">₹ per order</span>
        <input type="number" min="0" step="1" value={budget} required onChange={(event) => setBudget(event.target.value)} />
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="form-success" role="status">{notice}</p>}
      <div className="profile-actions"><button type="submit" className="primary-button" disabled={busy}>
        {busy ? "Saving…" : "Save changes"}
      </button></div>
    </form>
    <button type="button" className="text-button profile-logout" onClick={onLogout}>Log out</button>
  </main>;
}
