import test from "node:test";
import assert from "node:assert/strict";
import { readThemePref, resolveTheme, themeBootScript, THEME_KEY } from "../src/ui/theme";

test("theme preference defaults to light and resolves explicit choices", () => {
  assert.equal(readThemePref(), "light", "no storage available means the light default");
  assert.equal(resolveTheme("light"), "light");
  assert.equal(resolveTheme("dark"), "dark");
  assert.equal(resolveTheme("system"), "light", "without a device preference, System falls back to light");
});

test("the boot script applies a saved preference before paint", () => {
  const run = (saved: string | null, deviceDark: boolean) => {
    const root = { dataset: {} as Record<string, string> };
    new Function("localStorage", "matchMedia", "document", themeBootScript)(
      { getItem: (k: string) => (k === THEME_KEY ? saved : null) },
      () => ({ matches: deviceDark }),
      { documentElement: root },
    );
    return root.dataset.theme;
  };
  assert.equal(run(null, true), "light", "nothing saved keeps the light default");
  assert.equal(run("dark", false), "dark");
  assert.equal(run("light", true), "light");
  assert.equal(run("system", true), "dark");
  assert.equal(run("system", false), "light");
});
