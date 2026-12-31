import { useEffect, useState } from "react";
import interLicense from "@fontsource-variable/inter/LICENSE?raw";

export type ThemePreference = "auto" | "light" | "dark";
export type ThemeSource = "home-assistant" | "system" | "override";
export interface ResolvedTheme {
  dark: boolean;
  source: ThemeSource;
  variables: Record<string, string>;
}
/** What Home Assistant's theme says here: whether it is light or dark (its page colour), and its
 * accent. Everything else is the Chill Division brand guide's (styles.css), so the dashboard looks
 * the same on every box. */
const CANVAS = "--primary-background-color";
const ACCENT = "--primary-color";
const sourceVariables = [CANVAS, ACCENT];
/** The variables the accent becomes; styles.css has the guide's own colours for when there is none. */
const accentVariables = [
  "--ha-native-primary",
  "--ha-native-primary-foreground",
  "--ha-native-primary-strong",
  "--ha-native-primary-band",
];
/** This browser's saved appearance: Light unless it chose Home Assistant (its theme, or the device's
 * appearance outside it) or Dark in Settings → Appearance. */
export function themePreference(value: string | null): ThemePreference {
  return value === "auto" || value === "dark" ? value : "light";
}
type Rgb = readonly [number, number, number];
const WHITE: Rgb = [255, 255, 255],
  INK: Rgb = [13, 13, 13],
  /** The page's grey in the light theme, and a card's in the dark one: where small text sits. */
  PAGE: Rgb = [245, 245, 242],
  CARD: Rgb = [22, 22, 21];
function parseColor(color: string): Rgb | null {
  const hex = color.trim().match(/^#([a-f\d]{3}|[a-f\d]{6})$/i)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
    return [0, 2, 4].map((offset) =>
      parseInt(full.slice(offset, offset + 2), 16),
    ) as unknown as Rgb;
  }
  const parts = /^rgba?\(/.test(color.trim()) ? color.match(/[\d.]+/g)?.map(Number) : undefined;
  return parts && parts.length >= 3 ? [parts[0], parts[1], parts[2]] : null;
}
const cssColor = (color: Rgb) =>
  `#${color.map((part) => Math.round(part).toString(16).padStart(2, "0")).join("")}`;
const luminance = (color: Rgb) => {
  const [r, g, b] = color.map((part) => {
    const c = part / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** WCAG's contrast between two colours, 1 to 21. */
export function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}
const mix = (color: Rgb, end: Rgb, share: number): Rgb =>
  color.map((part, index) => part + (end[index] - part) * share) as unknown as Rgb;
/** `color` moved toward `end` only as far as it takes to read at `ratio` on `ground`, starting at
 * `from` (0: as it is). */
function readable(color: Rgb, ground: Rgb, end: Rgb, ratio: number, from = 0): Rgb {
  let share = from;
  while (share < 1 && contrast(mix(color, end, share), ground) < ratio) share += 0.02;
  return mix(color, end, Math.min(1, share));
}
/** The theme's accent as this app uses it: the colour itself on buttons and what's current, the
 * text on it, a shade for small text and one for the band. The guide's own blue comes out as the
 * guide has it: #007eae gives #005f84 for small text. */
export function accentShades(accent: string, dark: boolean): Record<string, string> {
  const color = parseColor(accent);
  // A name or a wide-gamut colour is used as it is, with the guide's shades beside it.
  if (!color) return { "--ha-native-primary": accent };
  // Ink where it reads well enough, plain black for an accent halfway between.
  const text =
    contrast(WHITE, color) >= 4.5
      ? WHITE
      : contrast(INK, color) >= 4.5
        ? INK
        : ([0, 0, 0] as const);
  return {
    "--ha-native-primary": accent,
    "--ha-native-primary-foreground": cssColor(text),
    "--ha-native-primary-strong": cssColor(
      dark ? readable(color, CARD, WHITE, 5) : readable(color, PAGE, [0, 0, 0], 5, 0.243),
    ),
    // The band is black in the light theme and white in the dark one.
    "--ha-native-primary-band": cssColor(
      dark ? readable(color, WHITE, INK, 4.5) : readable(color, INK, WHITE, 5),
    ),
  };
}
export function resolveTheme(
  preference: ThemePreference,
  systemDark: boolean,
  inherited: Record<string, string>,
): ResolvedTheme {
  if (preference !== "auto")
    return { dark: preference === "dark", source: "override", variables: {} };
  if (!inherited[CANVAS] || !inherited[ACCENT])
    return { dark: systemDark, source: "system", variables: {} };
  const canvas = parseColor(inherited[CANVAS]);
  const dark = canvas ? luminance(canvas) < 0.2 : systemDark;
  return {
    dark,
    source: "home-assistant",
    variables: accentShades(inherited[ACCENT].trim(), dark),
  };
}
function parentTheme(): { values: Record<string, string>; documents: Document[] } {
  const values: Record<string, string> = {};
  const documents: Document[] = [];
  let current: Window = window;
  for (let depth = 0; depth < 5; depth++) {
    try {
      if (current.parent === current) break;
      const parent = current.parent;
      const doc = parent.document;
      documents.push(doc);
      const source =
        current.frameElement || doc.querySelector("home-assistant") || doc.documentElement;
      const styles = parent.getComputedStyle(source);
      for (const name of sourceVariables)
        if (!values[name]) values[name] = styles.getPropertyValue(name).trim();
      current = parent;
    } catch {
      break;
    } // Cross-origin frames deliberately fall back to the system palette.
  }
  return { values, documents };
}
export function useHaTheme() {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => {
    try {
      return themePreference(localStorage.getItem("irrigation-theme"));
    } catch {
      return themePreference(null);
    }
  });
  const [resolved, setResolved] = useState<ResolvedTheme>({
    dark: false,
    source: "system",
    variables: {},
  });
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const root = document.documentElement;
    if (!document.querySelector("script[data-font-license=Inter]")) {
      const license = document.createElement("script");
      license.type = "text/plain";
      license.dataset.fontLicense = "Inter";
      license.textContent = interLicense;
      document.head.append(license);
    }
    let last = "";
    const sync = () => {
      const next = resolveTheme(
        preference,
        media.matches,
        preference === "auto" ? parentTheme().values : {},
      );
      const signature = JSON.stringify(next);
      if (signature === last) return;
      last = signature;
      for (const name of accentVariables) root.style.removeProperty(name);
      for (const [name, value] of Object.entries(next.variables))
        root.style.setProperty(name, value);
      root.classList.toggle("dark", next.dark);
      root.dataset.themeSource = next.source;
      root.dataset.themePreference = preference;
      setResolved(next);
    };
    sync();
    media.addEventListener("change", sync);
    const observers =
      preference === "auto"
        ? parentTheme().documents.map((doc) => {
            const observer = new MutationObserver(sync);
            observer.observe(doc.documentElement, {
              attributes: true,
              attributeFilter: ["style", "class"],
              subtree: true,
            });
            return observer;
          })
        : [];
    // Theme styles inside HA shadow roots may not emit ancestor attribute mutations.
    const interval = preference === "auto" ? window.setInterval(sync, 1000) : undefined;
    return () => {
      media.removeEventListener("change", sync);
      observers.forEach((observer) => observer.disconnect());
      if (interval) clearInterval(interval);
    };
  }, [preference]);
  const setPreference = (value: ThemePreference) => {
    setPreferenceState(value);
    try {
      localStorage.setItem("irrigation-theme", value);
    } catch {
      /* Selection still applies in this tab. */
    }
  };
  return { preference, setPreference, dark: resolved.dark, source: resolved.source };
}
