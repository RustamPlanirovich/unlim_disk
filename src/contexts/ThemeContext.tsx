"use client";

import React, { createContext, useContext, useState, useEffect, ReactNode } from "react";
import { generateMaterialPalette, extractDominantColor, ColorScheme } from "@/lib/theme/colorExtractor";
import { useThemeDetection, ThemeMode } from "@/hooks/useThemeDetection";
import { THEME_COLOR_STORAGE_KEY, THEME_MODE_STORAGE_KEY, THEME_VARS_CACHE_KEY } from "@/contexts/themeStorage";

interface ThemeContextType {
  colorScheme: ColorScheme | null;
  isDark: boolean;
  themeMode: ThemeMode;
  setThemeFromImage: (imageUrl: string) => Promise<void>;
  setThemeFromColor: (color: string) => void;
  setThemeMode: (mode: ThemeMode) => void;
  toggleDarkMode: () => void;
  resetTheme: () => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

const defaultLightScheme: ColorScheme = {
  primary: "#2563EB",
  onPrimary: "#FFFFFF",
  primaryContainer: "#D8E5FF",
  onPrimaryContainer: "#17356D",
  secondary: "#0F766E",
  onSecondary: "#FFFFFF",
  secondaryContainer: "#CCECE7",
  onSecondaryContainer: "#12413D",
  tertiary: "#B45309",
  onTertiary: "#FFFFFF",
  tertiaryContainer: "#FDE5BF",
  onTertiaryContainer: "#5F3307",
  error: "#DC2626",
  onError: "#FFFFFF",
  errorContainer: "#FEE2E2",
  onErrorContainer: "#7F1D1D",
  background: "#E7EBF0",
  onBackground: "#18202F",
  surface: "#E7EBF0",
  onSurface: "#18202F",
  surfaceVariant: "#DCE2E9",
  onSurfaceVariant: "#64748B",
  outline: "#64748B",
  outlineVariant: "#C9D2DD",
  shadow: "#000000",
  scrim: "#000000",
  inverseSurface: "#1E293B",
  inverseOnSurface: "#F8FAFC",
  inversePrimary: "#BFDBFE",
};

const defaultDarkScheme: ColorScheme = {
  primary: "#60A5FA",
  onPrimary: "#0F172A",
  primaryContainer: "#1E3A5F",
  onPrimaryContainer: "#DCEBFF",
  secondary: "#5EEAD4",
  onSecondary: "#10201F",
  secondaryContainer: "#173A38",
  onSecondaryContainer: "#C8FFF4",
  tertiary: "#FBBF24",
  onTertiary: "#241A05",
  tertiaryContainer: "#4A3711",
  onTertiaryContainer: "#FFE9A8",
  error: "#F87171",
  onError: "#2A0D0D",
  errorContainer: "#5A1B1B",
  onErrorContainer: "#FFE1E1",
  background: "#1F2630",
  onBackground: "#E5EDF7",
  surface: "#1F2630",
  onSurface: "#E5EDF7",
  surfaceVariant: "#19202A",
  onSurfaceVariant: "#9AA8BC",
  outline: "#7D8BA0",
  outlineVariant: "#343D4B",
  shadow: "#000000",
  scrim: "#000000",
  inverseSurface: "#E5EDF7",
  inverseOnSurface: "#1F2630",
  inversePrimary: "#2563EB",
};

function applyColorScheme(scheme: ColorScheme, isDark: boolean) {
  const root = document.documentElement;

  root.setAttribute("data-theme", isDark ? "dark" : "light");

  const vars: Record<string, string> = {};
  Object.entries(scheme).forEach(([key, value]) => {
    vars[`--md-sys-color-${key.replace(/([A-Z])/g, "-$1").toLowerCase()}`] = String(value);
  });
  vars["--neu-accent"] = scheme.primary;
  vars["--neu-accent-strong"] = isDark ? scheme.inversePrimary : scheme.primary;
  vars["--neu-accent-soft"] = scheme.primaryContainer;
  vars["--primary-accent"] = scheme.primary;
  vars["--primary-accent-hover"] = isDark ? scheme.inversePrimary : scheme.primary;

  for (const [name, value] of Object.entries(vars)) {
    root.style.setProperty(name, value);
  }

  // Remembered for the boot script in the root layout, which replays it before
  // the first paint of the next page load: this function only runs after
  // hydration, and without the cache a custom palette (or the dark one) showed
  // up a beat after everything else. Best effort — storage may be blocked.
  try {
    localStorage.setItem(THEME_VARS_CACHE_KEY, JSON.stringify({ dark: isDark, vars }));
  } catch {}
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [colorScheme, setColorScheme] = useState<ColorScheme | null>(null);
  const [isDark, setIsDark] = useState(false);
  const [themeMode, setThemeModeState] = useState<ThemeMode>("auto");
  const { systemPreference, timeBasedTheme } = useThemeDetection();

  useEffect(() => {
    const savedTheme = localStorage.getItem(THEME_COLOR_STORAGE_KEY);
    const storedMode = localStorage.getItem(THEME_MODE_STORAGE_KEY);
    const savedMode = (storedMode !== null && storedMode !== "" ? storedMode : "auto") as ThemeMode;

    setThemeModeState(savedMode);

    const effectiveTheme = savedMode === "auto"
      ? systemPreference
      : savedMode;

    setIsDark(effectiveTheme === "dark");

    if (savedTheme) {
      try {
        const scheme = generateMaterialPalette(savedTheme, effectiveTheme === "dark");
        setColorScheme(scheme);
        applyColorScheme(scheme, effectiveTheme === "dark");
      } catch (error) {
        console.error("Failed to load saved theme:", error);
        const defaultScheme = effectiveTheme === "dark" ? defaultDarkScheme : defaultLightScheme;
        setColorScheme(defaultScheme);
        applyColorScheme(defaultScheme, effectiveTheme === "dark");
      }
    } else {
      const defaultScheme = effectiveTheme === "dark" ? defaultDarkScheme : defaultLightScheme;
      setColorScheme(defaultScheme);
      applyColorScheme(defaultScheme, effectiveTheme === "dark");
    }
  }, [systemPreference]);

  const setThemeFromImage = async (imageUrl: string) => {
    try {
      const dominantColor = await extractDominantColor(imageUrl);
      const scheme = generateMaterialPalette(dominantColor, isDark);

      setColorScheme(scheme);
      applyColorScheme(scheme, isDark);

      localStorage.setItem(THEME_COLOR_STORAGE_KEY, dominantColor);
    } catch (error) {
      console.error("Failed to extract color from image:", error);
    }
  };

  const setThemeFromColor = (color: string) => {
    try {
      const scheme = generateMaterialPalette(color, isDark);

      setColorScheme(scheme);
      applyColorScheme(scheme, isDark);

      localStorage.setItem(THEME_COLOR_STORAGE_KEY, color);
    } catch (error) {
      console.error("Failed to generate theme from color:", error);
    }
  };

  const setThemeMode = (mode: ThemeMode) => {
    setThemeModeState(mode);
    localStorage.setItem(THEME_MODE_STORAGE_KEY, mode);

    const effectiveTheme = mode === "auto" ? systemPreference : mode;
    const newIsDark = effectiveTheme === "dark";
    setIsDark(newIsDark);

    const savedColor = localStorage.getItem(THEME_COLOR_STORAGE_KEY);
    const scheme = savedColor
      ? generateMaterialPalette(savedColor, newIsDark)
      : (newIsDark ? defaultDarkScheme : defaultLightScheme);

    setColorScheme(scheme);
    applyColorScheme(scheme, newIsDark);
  };

  const toggleDarkMode = () => {
    const newMode: ThemeMode = themeMode === "light" ? "dark" : themeMode === "dark" ? "auto" : "light";
    setThemeMode(newMode);
  };

  const resetTheme = () => {
    const defaultScheme = isDark ? defaultDarkScheme : defaultLightScheme;
    setColorScheme(defaultScheme);
    applyColorScheme(defaultScheme, isDark);

    localStorage.removeItem(THEME_COLOR_STORAGE_KEY);
  };

  return (
    <ThemeContext.Provider
      value={{
        colorScheme,
        isDark,
        themeMode,
        setThemeFromImage,
        setThemeFromColor,
        setThemeMode,
        toggleDarkMode,
        resetTheme,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (context === undefined) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return context;
}
