/**
 * localStorage keys shared by ThemeProvider and the pre-paint boot script in
 * the root layout.
 *
 * Kept out of ThemeContext on purpose: that module is "use client", and a
 * server component importing a plain value from it gets a client reference
 * instead of the string — the boot script would then read a key nobody writes.
 */

/** "auto" | "light" | "dark"; missing means "auto". */
export const THEME_MODE_STORAGE_KEY = "theme-mode";

/** The seed colour of a custom palette; missing means the default palette. */
export const THEME_COLOR_STORAGE_KEY = "theme-color";

/**
 * The CSS variables ThemeProvider last applied, with the light/dark choice they
 * were computed for: `{ dark: boolean, vars: Record<string, string> }`. Replayed
 * by the boot script so a custom palette is in place before the first paint.
 */
export const THEME_VARS_CACHE_KEY = "theme-applied-vars";
