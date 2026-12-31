import { describe, expect, it } from "vitest";
import { accentShades, contrast, resolveTheme, themePreference } from "./ha-theme";

describe("Home Assistant theme resolution", () => {
  it("defaults to light and retains a saved choice of Home Assistant, light or dark", () => {
    expect(themePreference(null)).toBe("light");
    expect(themePreference("auto")).toBe("auto");
    expect(themePreference("dark")).toBe("dark");
    expect(themePreference("light")).toBe("light");
    expect(themePreference("invalid")).toBe("light");
  });
  it("follows the system when no HA palette is available", () => {
    expect(resolveTheme("auto", true, {}).dark).toBe(true);
    expect(resolveTheme("auto", false, {}).dark).toBe(false);
    expect(resolveTheme("auto", true, {}).source).toBe("system");
  });
  it("takes the theme's accent and whether it is light or dark, and nothing else", () => {
    const result = resolveTheme("auto", false, {
      "--primary-background-color": "#111111",
      "--card-background-color": "#1c1c1c",
      "--primary-color": "#03a9f4",
      "--primary-text-color": "#e1e1e1",
    });
    expect(result.dark).toBe(true);
    expect(result.source).toBe("home-assistant");
    expect(result.variables["--ha-native-primary"]).toBe("#03a9f4");
    expect(Object.keys(result.variables).sort()).toEqual([
      "--ha-native-primary",
      "--ha-native-primary-band",
      "--ha-native-primary-foreground",
      "--ha-native-primary-strong",
    ]);
    const light = {
      "--primary-background-color": "#fafafa",
      "--primary-color": "#03a9f4",
    };
    expect(resolveTheme("auto", true, light).dark).toBe(false);
  });
  it("gives the guide's own shades for the guide's own blue", () => {
    expect(accentShades("#007eae", false)["--ha-native-primary-strong"]).toBe("#005f84");
    expect(accentShades("#007eae", false)["--ha-native-primary-foreground"]).toBe("#ffffff");
    expect(accentShades("#03a9f4", true)).toMatchObject({
      "--ha-native-primary-strong": "#03a9f4",
      "--ha-native-primary-foreground": "#0d0d0d",
    });
  });
  it("keeps any accent readable: small text, text on a button, and the band", () => {
    const rgb = (hex: string) =>
      [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as unknown as [
        number,
        number,
        number,
      ];
    for (const accent of ["#ffeb3b", "#ff9800", "#e91e63", "#4caf50", "#111111", "#f5f5f5"])
      for (const dark of [false, true]) {
        const shades = accentShades(accent, dark);
        const on = (name: string, ground: string) =>
          contrast(rgb(shades[`--ha-native-primary${name}`]), rgb(ground));
        expect(on("-strong", dark ? "#161615" : "#f5f5f2"), accent).toBeGreaterThanOrEqual(4.5);
        expect(on("-foreground", accent), accent).toBeGreaterThanOrEqual(4.5);
        expect(on("-band", dark ? "#ffffff" : "#0d0d0d"), accent).toBeGreaterThanOrEqual(4.4);
      }
  });
  it("leaves an accent it cannot read as it is", () => {
    expect(accentShades("teal", false)).toEqual({ "--ha-native-primary": "teal" });
  });
  it("explicit light or dark ignores inherited palette while preserving the preference", () => {
    const inherited = {
      "--primary-background-color": "rgb(17, 17, 17)",
      "--primary-color": "cyan",
    };
    expect(resolveTheme("light", true, inherited)).toEqual({
      dark: false,
      source: "override",
      variables: {},
    });
    expect(resolveTheme("dark", false, inherited)).toEqual({
      dark: true,
      source: "override",
      variables: {},
    });
  });
  it("does not treat unrelated embedded page CSS as a Home Assistant palette", () => {
    expect(resolveTheme("auto", false, { "--primary-color": "red" }).source).toBe("system");
  });
});
