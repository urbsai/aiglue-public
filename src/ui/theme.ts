/** Light, dark, or follow the device. Kept per browser, like the sidebar preference. */
export const THEME_KEY = "aiglue.theme.v1";
export const themes = ["light", "dark", "system"] as const;
export type ThemePref = typeof themes[number];
const DARK_QUERY = "(prefers-color-scheme: dark)";

export function readThemePref(): ThemePref {
  try { const v = localStorage.getItem(THEME_KEY); return themes.includes(v as ThemePref) ? v as ThemePref : "light"; } catch { return "light"; }
}
export function resolveTheme(pref: ThemePref): "light" | "dark" {
  if (pref !== "system") return pref;
  return typeof matchMedia === "function" && matchMedia(DARK_QUERY).matches ? "dark" : "light";
}
export function applyTheme(pref: ThemePref) {
  if (typeof document !== "undefined") document.documentElement.dataset.theme = resolveTheme(pref);
}

const listeners = new Set<() => void>();
export function setThemePref(pref: ThemePref) {
  try { localStorage.setItem(THEME_KEY, pref); } catch { /* the choice lasts for this visit only */ }
  applyTheme(pref);
  listeners.forEach(l => l());
}
/** For useSyncExternalStore: changes to the preference, and to the device theme while following it. */
export function subscribeTheme(change: () => void) {
  const onDevice = () => { if (readThemePref() === "system") applyTheme("system"); change(); };
  const query = typeof matchMedia === "function" ? matchMedia(DARK_QUERY) : null;
  listeners.add(change); query?.addEventListener("change", onDevice);
  return () => { listeners.delete(change); query?.removeEventListener("change", onDevice); };
}

/** Runs in <head> before the page paints, so a dark preference never flashes light first. */
export const themeBootScript = `(function(){try{var p=localStorage.getItem(${JSON.stringify(THEME_KEY)});var d=p==="dark"||(p==="system"&&matchMedia(${JSON.stringify(DARK_QUERY)}).matches);document.documentElement.dataset.theme=d?"dark":"light"}catch(e){}})()`;
