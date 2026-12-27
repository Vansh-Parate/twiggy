import { Moon, Sun } from "lucide-react";

export function ThemeToggle({ theme, onToggle }: {
  theme: "light" | "dark"; onToggle: () => void;
}) {
  return <button type="button" className="theme-toggle" onClick={onToggle}
    aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`}
    title={`Switch to ${theme === "light" ? "dark" : "light"} theme`}>
    {theme === "light" ? <Moon size={18} aria-hidden="true" /> : <Sun size={18} aria-hidden="true" />}
  </button>;
}
