"use client";

import React, { createContext, useContext, useState, useEffect, ReactNode } from "react";
import { generateMaterialPalette, extractDominantColor, ColorScheme } from "@/lib/theme/colorExtractor";
import { useThemeDetection, ThemeMode } from "@/hooks/useThemeDetection";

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
  primary: "#6750A4",
  onPrimary: "#FFFFFF",
  primaryContainer: "#EADDFF",
  onPrimaryContainer: "#21005D",
  secondary: "#625B71",
  onSecondary: "#FFFFFF",
  secondaryContainer: "#E8DEF8",
  onSecondaryContainer: "#1D192B",
  tertiary: "#7D5260",
  onTertiary: "#FFFFFF",
  tertiaryContainer: "#FFD8E4",
  onTertiaryContainer: "#31111D",
  error: "#B3261E",
  onError: "#FFFFFF",
  errorContainer: "#F9DEDC",
  onErrorContainer: "#410E0B",
  background: "#FFFBFE",
  onBackground: "#1C1B1F",
  surface: "#FFFBFE",
  onSurface: "#1C1B1F",
  surfaceVariant: "#E7E0EC",
  onSurfaceVariant: "#49454F",
  outline: "#79747E",
  outlineVariant: "#CAC4D0",
  shadow: "#000000",
  scrim: "#000000",
  inverseSurface: "#313033",
  inverseOnSurface: "#F4EFF4",
  inversePrimary: "#D0BCFF",
};

const defaultDarkScheme: ColorScheme = {
  primary: "#D0BCFF",
  onPrimary: "#381E72",
  primaryContainer: "#4F378B",
  onPrimaryContainer: "#EADDFF",
  secondary: "#CCC2DC",
  onSecondary: "#332D41",
  secondaryContainer: "#4A4458",
  onSecondaryContainer: "#E8DEF8",
  tertiary: "#EFB8C8",
  onTertiary: "#492532",
  tertiaryContainer: "#633B48",
  onTertiaryContainer: "#FFD8E4",
  error: "#F2B8B5",
  onError: "#601410",
  errorContainer: "#8C1D18",
  onErrorContainer: "#F9DEDC",
  background: "#1C1B1F",
  onBackground: "#E6E1E5",
  surface: "#1C1B1F",
  onSurface: "#E6E1E5",
  surfaceVariant: "#49454F",
  onSurfaceVariant: "#CAC4D0",
  outline: "#938F99",
  outlineVariant: "#49454F",
  shadow: "#000000",
  scrim: "#000000",
  inverseSurface: "#E6E1E5",
  inverseOnSurface: "#313033",
  inversePrimary: "#6750A4",
};

function applyColorScheme(scheme: ColorScheme, isDark: boolean) {
  const root = document.documentElement;

  root.setAttribute("data-theme", isDark ? "dark" : "light");

  Object.entries(scheme).forEach(([key, value]) => {
    const cssVarName = `--md-sys-color-${key.replace(/([A-Z])/g, "-$1").toLowerCase()}`;
    root.style.setProperty(cssVarName, value);
  });
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [colorScheme, setColorScheme] = useState<ColorScheme | null>(null);
  const [isDark, setIsDark] = useState(false);
  const [themeMode, setThemeModeState] = useState<ThemeMode>("auto");
  const { systemPreference, timeBasedTheme } = useThemeDetection();

  useEffect(() => {
    const savedTheme = localStorage.getItem("theme-color");
    const savedMode = (localStorage.getItem("theme-mode") || "auto") as ThemeMode;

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

      localStorage.setItem("theme-color", dominantColor);
    } catch (error) {
      console.error("Failed to extract color from image:", error);
    }
  };

  const setThemeFromColor = (color: string) => {
    try {
      const scheme = generateMaterialPalette(color, isDark);

      setColorScheme(scheme);
      applyColorScheme(scheme, isDark);

      localStorage.setItem("theme-color", color);
    } catch (error) {
      console.error("Failed to generate theme from color:", error);
    }
  };

  const setThemeMode = (mode: ThemeMode) => {
    setThemeModeState(mode);
    localStorage.setItem("theme-mode", mode);

    const effectiveTheme = mode === "auto" ? systemPreference : mode;
    const newIsDark = effectiveTheme === "dark";
    setIsDark(newIsDark);

    const savedColor = localStorage.getItem("theme-color");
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

    localStorage.removeItem("theme-color");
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
