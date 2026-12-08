"use client";
import { useId, useSyncExternalStore } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { readThemePref, setThemePref, subscribeTheme, type ThemePref } from "@/ui/theme";

const options: { value: ThemePref; label: string; icon: typeof Sun }[] = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
];

/** Applies at once and is remembered in this browser; it isn't part of the workspace settings that Save writes. */
export function ThemeSwitcher() {
  const pref = useSyncExternalStore(subscribeTheme, readThemePref, () => "light" as const);
  const label = useId();
  return <div className="hub-theme-switch">
    <span id={label}>Appearance</span>
    <div role="radiogroup" aria-labelledby={label}>
      {options.map(({ value, label: text, icon: Icon }) => <button key={value} type="button" role="radio" aria-checked={pref === value} className={pref === value ? "is-active" : ""} title={value === "system" ? "Match your device" : `${text} theme`} onClick={() => setThemePref(value)}>
        <Icon size={14} aria-hidden="true" /><span>{text}</span>
      </button>)}
    </div>
  </div>;
}
