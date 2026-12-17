/**
 * Theme palettes and application logic.
 *
 * Each theme maps to existing CSS variable names (--bg-0..5, --t0..3, etc.).
 * applyTheme() sets CSS custom properties on :root, instantly updating all UI.
 */

export const DARK_THEMES = [
  "midnight", "obsidianRose", "aurora", "nordicFrost", "velvetNight", "blackCherry", "pineCoral",
] as const;
export const LIGHT_THEMES = [
  "porcelain", "crispLight", "siennaPaper", "wisteria", "mintLeaf", "rosewater", "lemonGrove",
] as const;

// Old installations and synced accounts can still use their original palette.
const LEGACY_THEMES = ["ocean", "ember", "deepTeal", "sageTerminal", "slateOcean"] as const;
type LegacyThemeId = typeof LEGACY_THEMES[number];
export type ThemeId = typeof DARK_THEMES[number] | typeof LIGHT_THEMES[number] | LegacyThemeId;
export type ThemeScheme = "dark" | "light";
export const DEFAULT_THEME = DARK_THEMES[0];
export const DEFAULT_LIGHT_THEME = LIGHT_THEMES[0];

export type ThemeSelection = ThemeId | "custom";
export type CustomTheme = PaletteSeed & { source: ThemeId; scheme: ThemeScheme };

export function isLegacyTheme(id: ThemeSelection): id is LegacyThemeId {
  return LEGACY_THEMES.some((old) => old === id);
}

export function themeScheme(id: ThemeSelection, custom?: CustomTheme | null): ThemeScheme {
  if (id === "custom" && custom) return custom.scheme;
  return LIGHT_THEMES.some((light) => light === id) ? "light" : "dark";
}

export type ThemePalette = {
  id: ThemeId;
  nameKey: string;
  descKey: string;
  colors: Record<string, string>;
  /** Swatch preview colors shown on theme cards */
  swatches: [string, string, string];
};

// ────────────────────────────────────────
// Ocean — Cyan/teal
// ────────────────────────────────────────
const ocean: ThemePalette = {
  id: "ocean",
  nameKey: "themeOcean",
  descKey: "themeOceanDesc",
  swatches: ["#112830", "#00d0fc", "#5ea5a8"],
  colors: {
    "--bg-0": "#112830",
    "--bg-1": "#182f37",
    "--bg-2": "#1f363e",
    "--bg-3": "#263d46",
    "--bg-4": "#2d444c",
    "--bg-5": "#334a52",
    "--bg-h": "#2a4149",
    "--bg-ub": "#0d2228",
    "--b1": "rgba(255,255,255,0.08)",
    "--b2": "rgba(255,255,255,0.13)",
    "--t0": "#f0f4f6",
    "--t1": "#d4dde2",
    "--t2": "#aebac0",
    "--t3": "#c0ccd4",
    "--primary": "#00d0fc",
    "--primary-s": "rgba(0,208,252,0.12)",
    "--primary-m": "rgba(0,208,252,0.24)",
    "--primary-h": "#33dafd",
    "--green": "#6fb07a",
    "--green-s": "rgba(111,176,122,0.10)",
    "--red": "#c46b5e",
    "--red-s": "rgba(196,107,94,0.10)",
    "--yellow": "#e8b040",
    "--teal": "#5ea5a8",
    "--secondary": "#5ea5a8",
    "--secondary-s": "rgba(94,165,168,0.10)",
    "--gradient": "linear-gradient(135deg, #112830 0%, #152e38 40%, #193440 100%)",
  },
};

// ────────────────────────────────────────
// Aurora Borealis — Deep space blue + northern lights green
// ────────────────────────────────────────
const aurora: ThemePalette = {
  id: "aurora",
  nameKey: "themeAurora",
  descKey: "themeAuroraDesc",
  swatches: ["#080c16", "#22d3a0", "#7c6cf0"],
  colors: {
    "--bg-0": "#080c16",
    "--bg-1": "#0f1520",
    "--bg-2": "#172033",
    "--bg-3": "#1c2840",
    "--bg-4": "#21304d",
    "--bg-5": "#273858",
    "--bg-h": "#1c2840",
    "--bg-ub": "#060a12",
    "--b1": "rgba(255,255,255,0.06)",
    "--b2": "rgba(255,255,255,0.10)",
    "--t0": "#e0eaf0",
    "--t1": "#b0c3d0",
    "--t2": "#8aa4bb",
    "--t3": "#a0bccf",
    "--primary": "#22d3a0",
    "--primary-s": "rgba(34,211,160,0.10)",
    "--primary-m": "rgba(34,211,160,0.22)",
    "--primary-h": "#40e0b8",
    "--green": "#22d3a0",
    "--green-s": "rgba(34,211,160,0.10)",
    "--red": "#e06090",
    "--red-s": "rgba(224,96,144,0.10)",
    "--yellow": "#f0c040",
    "--teal": "#22d3a0",
    "--secondary": "#7c6cf0",
    "--secondary-s": "rgba(124,108,240,0.10)",
    "--gradient": "linear-gradient(135deg, #080c16 0%, #0c1525 40%, #101830 100%)",
  },
};

// ────────────────────────────────────────
// Midnight Ink — Neutral grey + blue accent (DEFAULT)
// ────────────────────────────────────────
const midnight: ThemePalette = {
  id: "midnight",
  nameKey: "themeMidnight",
  descKey: "themeMidnightDesc",
  swatches: ["#111111", "#3b82f6", "#f59e0b"],
  // Cards #35383f, a lighter blue-grey (user's pick, 2026-12-10): the old #191919 read as black on
  // phones, where blur is always off. The steps above it keep their spacing.
  colors: {
    "--bg-0": "#111111",
    "--bg-1": "#35383f",
    "--bg-2": "#3c3f46",
    "--bg-3": "#43464e",
    "--bg-4": "#4a4e56",
    "--bg-5": "#52565e",
    "--bg-h": "#43464e",
    "--bg-ub": "#0f0f0f",
    "--b1": "rgba(255,255,255,0.06)",
    "--b2": "rgba(255,255,255,0.10)",
    "--t0": "#e8e8e8",
    "--t1": "#c0c0c0",
    "--t2": "#a3a3a3",
    "--t3": "#adadad",
    "--primary": "#3b82f6",
    "--primary-s": "rgba(59,130,246,0.10)",
    "--primary-m": "rgba(59,130,246,0.22)",
    "--primary-h": "#5b9af7",
    "--green": "#22c55e",
    "--green-s": "rgba(34,197,94,0.10)",
    "--red": "#ef4444",
    "--red-s": "rgba(239,68,68,0.10)",
    "--yellow": "#f59e0b",
    "--teal": "#3b82f6",
    "--secondary": "#3b82f6",
    "--secondary-s": "rgba(59,130,246,0.08)",
    "--gradient": "linear-gradient(135deg, #111111 0%, #161616 40%, #1a1a1a 100%)",
  },
};

// ────────────────────────────────────────
// Warm Ember — Warm brown-black + orange accent
// ────────────────────────────────────────
const ember: ThemePalette = {
  id: "ember",
  nameKey: "themeEmber",
  descKey: "themeEmberDesc",
  swatches: ["#0f0c0a", "#e8863a", "#c07040"],
  colors: {
    "--bg-0": "#0f0c0a",
    "--bg-1": "#1a1513",
    "--bg-2": "#252019",
    "--bg-3": "#302820",
    "--bg-4": "#3a3028",
    "--bg-5": "#443830",
    "--bg-h": "#302820",
    "--bg-ub": "#0c0a08",
    "--b1": "rgba(255,255,255,0.06)",
    "--b2": "rgba(255,255,255,0.10)",
    "--t0": "#ede6df",
    "--t1": "#cec2b3",
    "--t2": "#a89c8c",
    "--t3": "#baaea0",
    "--primary": "#e8863a",
    "--primary-s": "rgba(232,134,58,0.10)",
    "--primary-m": "rgba(232,134,58,0.22)",
    "--primary-h": "#f09850",
    "--green": "#6fb07a",
    "--green-s": "rgba(111,176,122,0.10)",
    "--red": "#e85d5d",
    "--red-s": "rgba(232,93,93,0.10)",
    "--yellow": "#e8a030",
    "--teal": "#c07040",
    "--secondary": "#c07040",
    "--secondary-s": "rgba(192,112,64,0.10)",
    "--gradient": "linear-gradient(135deg, #0f0c0a 0%, #141110 40%, #1a1512 100%)",
  },
};

// ────────────────────────────────────────
// Deep Teal — Improved contrast teal
// ────────────────────────────────────────
const deepTeal: ThemePalette = {
  id: "deepTeal",
  nameKey: "themeDeepTeal",
  descKey: "themeDeepTealDesc",
  swatches: ["#091416", "#20dbb0", "#50b4d0"],
  colors: {
    "--bg-0": "#091416",
    "--bg-1": "#0e1e22",
    "--bg-2": "#15292e",
    "--bg-3": "#1b3339",
    "--bg-4": "#223d44",
    "--bg-5": "#28474f",
    "--bg-h": "#1b3339",
    "--bg-ub": "#071012",
    "--b1": "rgba(255,255,255,0.06)",
    "--b2": "rgba(255,255,255,0.10)",
    "--t0": "#daf0ee",
    "--t1": "#b0d2cc",
    "--t2": "#88b2ae",
    "--t3": "#a8c8c4",
    "--primary": "#20dbb0",
    "--primary-s": "rgba(32,219,176,0.10)",
    "--primary-m": "rgba(32,219,176,0.22)",
    "--primary-h": "#40e8c0",
    "--green": "#20dbb0",
    "--green-s": "rgba(32,219,176,0.10)",
    "--red": "#f07068",
    "--red-s": "rgba(240,112,104,0.10)",
    "--yellow": "#e8c040",
    "--teal": "#50b4d0",
    "--secondary": "#50b4d0",
    "--secondary-s": "rgba(80,180,208,0.10)",
    "--gradient": "linear-gradient(135deg, #091416 0%, #0c1a1e 40%, #0e2024 100%)",
  },
};

// ────────────────────────────────────────
// Crisp Light — Clean daylight mode
// ────────────────────────────────────────
const crispLight: ThemePalette = {
  id: "crispLight",
  nameKey: "themeCrispLight",
  descKey: "themeCrispLightDesc",
  swatches: ["#F1F5F9", "#2563EB", "#F59E0B"],
  colors: {
    "--bg-0": "#F1F5F9",
    "--bg-1": "#FFFFFF",
    "--bg-2": "#E2E8F0",
    "--bg-3": "#DBEAFE",
    "--bg-4": "#D1D5DB",
    "--bg-5": "#CBD5E1",
    "--bg-h": "#DBEAFE",
    "--bg-ub": "#E2E8F0",
    "--b1": "rgba(0,0,0,0.08)",
    "--b2": "rgba(0,0,0,0.14)",
    "--t0": "#0F172A",
    "--t1": "#1e293b",
    "--t2": "#334155",
    "--t3": "#334155",
    "--primary": "#2563EB",
    "--primary-s": "rgba(37,99,235,0.08)",
    "--primary-m": "rgba(37,99,235,0.18)",
    "--primary-h": "#3B82F6",
    "--green": "#16A34A",
    "--green-s": "rgba(22,163,74,0.10)",
    "--red": "#DC2626",
    "--red-s": "rgba(220,38,38,0.10)",
    "--yellow": "#D97706",
    "--teal": "#2563EB",
    "--secondary": "#3B82F6",
    "--secondary-s": "rgba(59,130,246,0.08)",
    "--gradient": "linear-gradient(135deg, #F1F5F9 0%, #F8FAFC 40%, #F1F5F9 100%)",
  },
};

// ────────────────────────────────────────
// Velvet Night — Dracula-inspired dark purple
// ────────────────────────────────────────
const velvetNight: ThemePalette = {
  id: "velvetNight",
  nameKey: "themeVelvetNight",
  descKey: "themeVelvetNightDesc",
  swatches: ["#1A1829", "#A855F7", "#EC4899"],
  colors: {
    "--bg-0": "#1A1829",
    "--bg-1": "#221F36",
    "--bg-2": "#2D2942",
    "--bg-3": "#36324E",
    "--bg-4": "#3F3A5A",
    "--bg-5": "#484366",
    "--bg-h": "#36324E",
    "--bg-ub": "#15131F",
    "--b1": "rgba(255,255,255,0.06)",
    "--b2": "rgba(255,255,255,0.10)",
    "--t0": "#E2DDF0",
    "--t1": "#D4CEE5",
    "--t2": "#BFB8D2",
    "--t3": "#C8C0DC",
    "--primary": "#A855F7",
    "--primary-s": "rgba(168,85,247,0.10)",
    "--primary-m": "rgba(168,85,247,0.22)",
    "--primary-h": "#B97CF8",
    "--green": "#22c55e",
    "--green-s": "rgba(34,197,94,0.10)",
    "--red": "#EC4899",
    "--red-s": "rgba(236,72,153,0.10)",
    "--yellow": "#F59E0B",
    "--teal": "#A855F7",
    "--secondary": "#C084FC",
    "--secondary-s": "rgba(192,132,252,0.10)",
    "--gradient": "linear-gradient(135deg, #1A1829 0%, #1E1B30 40%, #221F36 100%)",
  },
};

// ────────────────────────────────────────
// Nordic Frost — Nord-inspired glacial theme
// ────────────────────────────────────────
const nordicFrost: ThemePalette = {
  id: "nordicFrost",
  nameKey: "themeNordicFrost",
  descKey: "themeNordicFrostDesc",
  swatches: ["#2E3440", "#88C0D0", "#A3BE8C"],
  colors: {
    "--bg-0": "#2E3440",
    "--bg-1": "#3B4252",
    "--bg-2": "#434C5E",
    "--bg-3": "#4C566A",
    "--bg-4": "#556170",
    "--bg-5": "#5E6C78",
    "--bg-h": "#4C566A",
    "--bg-ub": "#2A2F3A",
    "--b1": "rgba(255,255,255,0.06)",
    "--b2": "rgba(255,255,255,0.10)",
    "--t0": "#ECEFF4",
    "--t1": "#D8DEE9",
    "--t2": "#C4CBD6",
    "--t3": "#CDD4DE",
    "--primary": "#88C0D0",
    "--primary-s": "rgba(136,192,208,0.12)",
    "--primary-m": "rgba(136,192,208,0.24)",
    "--primary-h": "#9DD0DE",
    "--green": "#A3BE8C",
    "--green-s": "rgba(163,190,140,0.10)",
    "--red": "#BF616A",
    "--red-s": "rgba(191,97,106,0.10)",
    "--yellow": "#EBCB8B",
    "--teal": "#88C0D0",
    "--secondary": "#81A1C1",
    "--secondary-s": "rgba(129,161,193,0.10)",
    "--gradient": "linear-gradient(135deg, #2E3440 0%, #323845 40%, #363D4A 100%)",
  },
};

// ────────────────────────────────────────
// Obsidian Rose — Luxury dark with gold + rose accents
// ────────────────────────────────────────
const obsidianRose: ThemePalette = {
  id: "obsidianRose",
  nameKey: "themeObsidianRose",
  descKey: "themeObsidianRoseDesc",
  swatches: ["#110F14", "#D4A574", "#D46B8C"],
  colors: {
    "--bg-0": "#110F14",
    "--bg-1": "#1A171F",
    "--bg-2": "#23202A",
    "--bg-3": "#2C2834",
    "--bg-4": "#35303F",
    "--bg-5": "#3E384A",
    "--bg-h": "#2C2834",
    "--bg-ub": "#0D0B10",
    "--b1": "rgba(255,255,255,0.06)",
    "--b2": "rgba(255,255,255,0.10)",
    "--t0": "#EDE9F3",
    "--t1": "#D8D0E0",
    "--t2": "#B4ACC0",
    "--t3": "#BBB2C8",
    "--primary": "#D4A574",
    "--primary-s": "rgba(212,165,116,0.10)",
    "--primary-m": "rgba(212,165,116,0.22)",
    "--primary-h": "#E0B88A",
    "--green": "#22c55e",
    "--green-s": "rgba(34,197,94,0.10)",
    "--red": "#D46B8C",
    "--red-s": "rgba(212,107,140,0.10)",
    "--yellow": "#E8B89D",
    "--teal": "#D4A574",
    "--secondary": "#E8B89D",
    "--secondary-s": "rgba(232,184,157,0.08)",
    "--gradient": "linear-gradient(135deg, #110F14 0%, #151218 40%, #1A171F 100%)",
  },
};

// ────────────────────────────────────────
// Sage Terminal — Green-black terminal aesthetic, retro-futuristic
// ────────────────────────────────────────
const sageTerminal: ThemePalette = {
  id: "sageTerminal",
  nameKey: "themeSageTerminal",
  descKey: "themeSageTerminalDesc",
  swatches: ["#0A0F0A", "#4ADE80", "#FCD34D"],
  colors: {
    "--bg-0": "#0A0F0A",
    "--bg-1": "#111A11",
    "--bg-2": "#1A261A",
    "--bg-3": "#223022",
    "--bg-4": "#2A3A2A",
    "--bg-5": "#324432",
    "--bg-h": "#223022",
    "--bg-ub": "#080C08",
    "--b1": "rgba(255,255,255,0.06)",
    "--b2": "rgba(255,255,255,0.10)",
    "--t0": "#D0E8D0",
    "--t1": "#B4D3B4",
    "--t2": "#95B995",
    "--t3": "#A8C4A6",
    "--primary": "#4ADE80",
    "--primary-s": "rgba(74,222,128,0.10)",
    "--primary-m": "rgba(74,222,128,0.22)",
    "--primary-h": "#6BE898",
    "--green": "#4ADE80",
    "--green-s": "rgba(74,222,128,0.10)",
    "--red": "#F87171",
    "--red-s": "rgba(248,113,113,0.10)",
    "--yellow": "#FCD34D",
    "--teal": "#4ADE80",
    "--secondary": "#86EFAC",
    "--secondary-s": "rgba(134,239,172,0.08)",
    "--gradient": "linear-gradient(135deg, #0A0F0A 0%, #0D140D 40%, #111A11 100%)",
  },
};

// ────────────────────────────────────────
// Slate Ocean — Deep navy-grey, professional and timeless
// ────────────────────────────────────────
const slateOcean: ThemePalette = {
  id: "slateOcean",
  nameKey: "themeSlateOcean",
  descKey: "themeSlateOceanDesc",
  swatches: ["#0C1220", "#38BDF8", "#FB923C"],
  colors: {
    "--bg-0": "#0C1220",
    "--bg-1": "#131C2E",
    "--bg-2": "#1B2740",
    "--bg-3": "#23314D",
    "--bg-4": "#2B3B5A",
    "--bg-5": "#334567",
    "--bg-h": "#23314D",
    "--bg-ub": "#0A0F1A",
    "--b1": "rgba(255,255,255,0.06)",
    "--b2": "rgba(255,255,255,0.10)",
    "--t0": "#E3E8F0",
    "--t1": "#BFCBDA",
    "--t2": "#9DADC5",
    "--t3": "#AFBED4",
    "--primary": "#38BDF8",
    "--primary-s": "rgba(56,189,248,0.10)",
    "--primary-m": "rgba(56,189,248,0.22)",
    "--primary-h": "#5CCDF9",
    "--green": "#22c55e",
    "--green-s": "rgba(34,197,94,0.10)",
    "--red": "#ef4444",
    "--red-s": "rgba(239,68,68,0.10)",
    "--yellow": "#FB923C",
    "--teal": "#38BDF8",
    "--secondary": "#60A5FA",
    "--secondary-s": "rgba(96,165,250,0.08)",
    "--gradient": "linear-gradient(135deg, #0C1220 0%, #101828 40%, #131C2E 100%)",
  },
};

// The base, incoming bubble, text and accent are the approved palette samples.
// Derive the related surfaces consistently instead of keeping eight copies of each ramp.
type PaletteSeed = {
  base: string;
  bubble: string;
  text: string;
  primary: string;
  secondary: string;
};

function rgb(hex: string) {
  return [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16));
}

// Use the same sRGB swatch for rendering and contrast checks.
function mixHex(a: string, b: string, percent: number) {
  const target = rgb(b);
  return "#" + rgb(a).map((value, i) =>
    Math.round((value * percent + target[i] * (100 - percent)) / 100).toString(16).padStart(2, "0"),
  ).join("");
}

function mutedText(text: string, base: string) {
  return mixHex(text, base, 74);
}

function luminance(hex: string) {
  const [r, g, b] = rgb(hex).map((value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function foregroundOn(hex: string) {
  const value = luminance(hex);
  const blackContrast = (value + 0.05) / 0.05;
  const whiteContrast = 1.05 / (value + 0.05);
  return blackContrast >= whiteContrast ? "#000000" : "#ffffff";
}

function palette(id: ThemeId, { base, bubble, text, primary, secondary }: PaletteSeed, scheme = themeScheme(id)): ThemePalette {
  const light = scheme === "light";
  const nameKey = "theme" + id.charAt(0).toUpperCase() + id.slice(1);
  const mix = (a: string, b: string, percent: number) =>
    `color-mix(in srgb, ${a} ${percent}%, ${b})`;
  const green = light ? "#167045" : "#6ACF94";
  const red = light ? "#B6233D" : "#FF8591";
  return {
    id,
    nameKey,
    descKey: nameKey + "Desc",
    swatches: [base, primary, secondary],
    colors: {
      "--bg-0": base,
      "--bg-1": light ? mix(base, "#FFFFFF", 35) : mix(base, bubble, 50),
      "--bg-2": bubble,
      "--bg-3": mix(text, bubble, 5),
      "--bg-4": mix(text, bubble, 10),
      "--bg-5": mix(text, bubble, 16),
      "--bg-h": "var(--bg-3)",
      "--bg-ub": light ? bubble : mix(base, "#000000", 80),
      "--b1": text + "14",
      "--b2": text + "26",
      "--t0": text,
      "--t1": mix(text, base, 87),
      "--t2": mutedText(text, base),
      "--t3": mix(text, base, 77),
      "--primary": primary,
      "--primary-s": primary + "1A",
      "--primary-m": primary + "33",
      "--primary-h": mixHex(primary, text, 82),
      "--green": green,
      "--green-s": green + "1A",
      "--red": red,
      "--red-s": red + "1A",
      "--yellow": light ? "#885200" : "#F3C46B",
      "--teal": primary,
      "--secondary": secondary,
      "--secondary-s": secondary + "1A",
      "--gradient": `linear-gradient(135deg, ${base}, ${bubble})`,
    },
  };
}

export const THEMES: Record<ThemeId, ThemePalette> = {
  midnight, obsidianRose, aurora, nordicFrost, velvetNight,
  blackCherry: palette("blackCherry", {
    base: "#181217", bubble: "#322028", text: "#F7EAF0", primary: "#CA92A8", secondary: "#B67680",
  }),
  pineCoral: palette("pineCoral", {
    base: "#131D19", bubble: "#253122", text: "#F0F3EA", primary: "#F48067", secondary: "#A5C8D1",
  }),
  porcelain: palette("porcelain", {
    base: "#F6FBFC", bubble: "#E2F2F4", text: "#112C37", primary: "#006683", secondary: "#CC8230",
  }),
  crispLight,
  siennaPaper: palette("siennaPaper", {
    base: "#FFF8E9", bubble: "#F4E8D0", text: "#362D20", primary: "#93421D", secondary: "#064F6E",
  }),
  wisteria: palette("wisteria", {
    base: "#F9F6FF", bubble: "#EBE7F6", text: "#351931", primary: "#733F79", secondary: "#B32550",
  }),
  mintLeaf: palette("mintLeaf", {
    base: "#F2FBF6", bubble: "#DFF1E8", text: "#142F26", primary: "#236A4B", secondary: "#BB7125",
  }),
  rosewater: palette("rosewater", {
    base: "#FFF6F4", bubble: "#F9E6E4", text: "#3B222A", primary: "#9E4054", secondary: "#007B6C",
  }),
  lemonGrove: palette("lemonGrove", {
    base: "#FFFCEB", bubble: "#F5ECC2", text: "#253122", primary: "#60601E", secondary: "#CC7940",
  }),
  ocean, ember, deepTeal, sageTerminal, slateOcean,
};

export function isThemeId(value: string | null): value is ThemeId {
  return value !== null && Object.hasOwn(THEMES, value);
}

export const CUSTOM_COLORS = ["base", "bubble", "text", "primary", "secondary"] as const;

export function themeFromPreset(source: ThemeId): CustomTheme {
  const { colors } = THEMES[source];
  return {
    source, scheme: themeScheme(source),
    base: colors["--bg-0"], bubble: colors["--bg-2"], text: colors["--t0"],
    primary: colors["--primary"], secondary: colors["--secondary"],
  };
}

export function isHex(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

export function themeIssue(theme: CustomTheme) {
  if (!CUSTOM_COLORS.every((key) => isHex(theme[key]))) return "themeInvalidHex";
  // Check the weakest label as well as the main text on both chat surfaces.
  const text = luminance(theme.text) + 0.05;
  const muted = luminance(mutedText(theme.text, theme.base)) + 0.05;
  for (const color of [theme.base, theme.bubble]) {
    const surface = luminance(color) + 0.05;
    const contrast = theme.scheme === "light"
      ? surface / Math.max(text, muted)
      : Math.min(text, muted) / surface;
    if (contrast < 4.5) return "themeLowContrast";
  }
  const primary = luminance(theme.primary) + 0.05;
  const base = luminance(theme.base) + 0.05;
  if (Math.max(primary / base, base / primary) < 3) return "themeAccentContrast";
  return null;
}

// Never assign CSS from an unchecked local or synced preference.
export function readCustomTheme(value: unknown): CustomTheme | null {
  if (!value || typeof value !== "object") return null;
  const { source, scheme, base, bubble, text, primary, secondary } = value as Record<string, unknown>;
  if (typeof source !== "string" || !isThemeId(source) || (scheme !== "light" && scheme !== "dark") ||
      !isHex(base) || !isHex(bubble) || !isHex(text) || !isHex(primary) || !isHex(secondary)) return null;
  const theme: CustomTheme = { source, scheme, base, bubble, text, primary, secondary };
  return themeIssue(theme) ? null : theme;
}

export function sameCustomTheme(a: CustomTheme, b: CustomTheme) {
  return a.source === b.source && a.scheme === b.scheme &&
    CUSTOM_COLORS.every((k) => a[k].toLowerCase() === b[k].toLowerCase());
}

export function customPalette(theme: CustomTheme): ThemePalette {
  // Hand-tuned palettes contain more shades than the five editable colors.
  if (sameCustomTheme(themeFromPreset(theme.source), theme)) {
    return THEMES[theme.source];
  }
  return palette(theme.source, theme, theme.scheme);
}

export function applySwatches(node: HTMLElement | null, theme: ThemePalette): void {
  if (!node) return;
  const [base, primary, accent] = theme.swatches;
  node.style.setProperty("--swatch-base", base);
  node.style.setProperty("--swatch-primary", primary);
  node.style.setProperty("--swatch-accent", accent);
}

let transitionTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Applies theme CSS variables to :root. Uses a temporary "theme-transitioning"
 * class for smooth 400ms transition, removed after to avoid affecting hover/focus.
 */
export function applyTheme(id: ThemeSelection, custom?: CustomTheme | null): void {
  const theme = id === "custom" ? custom && customPalette(custom) : THEMES[id];
  if (!theme) return;

  const root = document.documentElement;

  if (root.dataset.theme && root.dataset.theme !== id) {
    clearTimeout(transitionTimer);
    root.classList.add("theme-transitioning");
    transitionTimer = setTimeout(() => root.classList.remove("theme-transitioning"), 400);
  }
  root.dataset.theme = id;
  root.dataset.scheme = themeScheme(id, custom);
  root.toggleAttribute("data-custom-colors", id === "custom" && theme !== THEMES[theme.id]);
  applyPalette(root, theme);
}

export function applyPalette(root: HTMLElement, theme: ThemePalette) {
  root.style.setProperty("--t-on-primary", foregroundOn(theme.colors["--primary"]));
  root.style.setProperty("--t-on-primary-h", foregroundOn(theme.colors["--primary-h"]));
  for (const [key, value] of Object.entries(theme.colors)) {
    root.style.setProperty(key, value);
  }
}
