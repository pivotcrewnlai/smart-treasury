import { useEffect, useState } from "react";

type Mode = "system" | "light" | "dark";
const KEY = "st_theme";
const apply = (m: Mode) => { if (m === "system") document.documentElement.removeAttribute("data-theme"); else document.documentElement.dataset.theme = m; };
apply((localStorage.getItem(KEY) as Mode | null) ?? "system");

/** Cycles system, light, dark. The choice is remembered on this device. */
export function ThemeToggle() {
  const [mode, setMode] = useState<Mode>((localStorage.getItem(KEY) as Mode | null) ?? "system");
  useEffect(() => { apply(mode); localStorage.setItem(KEY, mode); }, [mode]);
  const next: Mode = mode === "system" ? "light" : mode === "light" ? "dark" : "system";
  return <button className="theme" onClick={() => setMode(next)} aria-label={`Theme: ${mode}. Switch to ${next}`}>{mode === "system" ? "Auto" : mode === "light" ? "Light" : "Dark"}</button>;
}
