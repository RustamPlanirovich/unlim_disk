"use client";

import { useState, useEffect } from "react";

export type ThemeMode = "auto" | "light" | "dark";

export function useThemeDetection() {
  const [systemPreference, setSystemPreference] = useState<"light" | "dark">(() => {
    if (typeof window !== "undefined") {
      return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    return "dark";
  });
  const [timeBasedTheme, setTimeBasedTheme] = useState<"light" | "dark">("dark");

  useEffect(() => {
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");

    const updateSystemPreference = () => {
      setSystemPreference(mediaQuery.matches ? "dark" : "light");
    };

    updateSystemPreference();

    const listener = (e: MediaQueryListEvent) => {
      setSystemPreference(e.matches ? "dark" : "light");
    };

    mediaQuery.addEventListener("change", listener);

    return () => {
      mediaQuery.removeEventListener("change", listener);
    };
  }, []);

  useEffect(() => {
    const updateTimeBasedTheme = () => {
      const hour = new Date().getHours();

      if (hour >= 6 && hour < 18) {
        setTimeBasedTheme("light");
      } else {
        setTimeBasedTheme("dark");
      }
    };

    updateTimeBasedTheme();

    const interval = setInterval(updateTimeBasedTheme, 60000);

    return () => {
      clearInterval(interval);
    };
  }, []);

  return {
    systemPreference,
    timeBasedTheme,
  };
}
