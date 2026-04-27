import {
  argbFromRgb,
  themeFromSourceColor,
  applyTheme,
  Hct,
  hexFromArgb,
} from "@material/material-color-utilities";

interface ColorScheme {
  primary: string;
  onPrimary: string;
  primaryContainer: string;
  onPrimaryContainer: string;
  secondary: string;
  onSecondary: string;
  secondaryContainer: string;
  onSecondaryContainer: string;
  tertiary: string;
  onTertiary: string;
  tertiaryContainer: string;
  onTertiaryContainer: string;
  error: string;
  onError: string;
  errorContainer: string;
  onErrorContainer: string;
  background: string;
  onBackground: string;
  surface: string;
  onSurface: string;
  surfaceVariant: string;
  onSurfaceVariant: string;
  outline: string;
  outlineVariant: string;
  shadow: string;
  scrim: string;
  inverseSurface: string;
  inverseOnSurface: string;
  inversePrimary: string;
}

const colorCache = new Map<string, { light: ColorScheme; dark: ColorScheme }>();

export async function extractDominantColor(imageUrl: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "Anonymous";

    img.onload = () => {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");

      if (!ctx) {
        reject(new Error("Failed to get canvas context"));
        return;
      }

      canvas.width = img.width;
      canvas.height = img.height;
      ctx.drawImage(img, 0, 0);

      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const pixels = imageData.data;

      const colorCounts = new Map<string, number>();

      for (let i = 0; i < pixels.length; i += 4) {
        const r = pixels[i];
        const g = pixels[i + 1];
        const b = pixels[i + 2];
        const a = pixels[i + 3];

        if (r === undefined || g === undefined || b === undefined || a === undefined) continue;
        if (a < 128) continue;

        const brightness = (r * 299 + g * 587 + b * 114) / 1000;
        if (brightness < 30 || brightness > 225) continue;

        const colorKey = `${Math.floor(r / 10)},${Math.floor(g / 10)},${Math.floor(b / 10)}`;
        colorCounts.set(colorKey, (colorCounts.get(colorKey) || 0) + 1);
      }

      let dominantColor = "";
      let maxCount = 0;

      colorCounts.forEach((count, color) => {
        if (count > maxCount) {
          maxCount = count;
          dominantColor = color;
        }
      });

      if (!dominantColor) {
        resolve("#6750A4");
        return;
      }

      const [r, g, b] = dominantColor.split(",").map((v) => parseInt(v) * 10);
      if (r === undefined || g === undefined || b === undefined) {
        resolve("#6750A4");
        return;
      }
      const hex = `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;

      resolve(hex);
    };

    img.onerror = () => {
      resolve("#6750A4");
    };

    img.src = imageUrl;
  });
}

function argbToHex(argb: number): string {
  return hexFromArgb(argb);
}

export function generateMaterialPalette(
  sourceColor: string,
  isDark: boolean = false
): ColorScheme {
  const cacheKey = `${sourceColor}-${isDark ? "dark" : "light"}`;

  const cached = colorCache.get(sourceColor);
  if (cached) {
    return isDark ? cached.dark : cached.light;
  }

  const rgb = sourceColor.match(/[A-Za-z0-9]{2}/g);
  if (!rgb || rgb.length !== 3) {
    throw new Error("Invalid color format");
  }

  const [r, g, b] = rgb.map((hex) => parseInt(hex, 16));
  if (r === undefined || g === undefined || b === undefined) {
    throw new Error("Invalid color format");
  }
  const argb = argbFromRgb(r, g, b);

  const theme = themeFromSourceColor(argb);

  const lightScheme: ColorScheme = {
    primary: argbToHex(theme.schemes.light.primary),
    onPrimary: argbToHex(theme.schemes.light.onPrimary),
    primaryContainer: argbToHex(theme.schemes.light.primaryContainer),
    onPrimaryContainer: argbToHex(theme.schemes.light.onPrimaryContainer),
    secondary: argbToHex(theme.schemes.light.secondary),
    onSecondary: argbToHex(theme.schemes.light.onSecondary),
    secondaryContainer: argbToHex(theme.schemes.light.secondaryContainer),
    onSecondaryContainer: argbToHex(theme.schemes.light.onSecondaryContainer),
    tertiary: argbToHex(theme.schemes.light.tertiary),
    onTertiary: argbToHex(theme.schemes.light.onTertiary),
    tertiaryContainer: argbToHex(theme.schemes.light.tertiaryContainer),
    onTertiaryContainer: argbToHex(theme.schemes.light.onTertiaryContainer),
    error: argbToHex(theme.schemes.light.error),
    onError: argbToHex(theme.schemes.light.onError),
    errorContainer: argbToHex(theme.schemes.light.errorContainer),
    onErrorContainer: argbToHex(theme.schemes.light.onErrorContainer),
    background: argbToHex(theme.schemes.light.background),
    onBackground: argbToHex(theme.schemes.light.onBackground),
    surface: argbToHex(theme.schemes.light.surface),
    onSurface: argbToHex(theme.schemes.light.onSurface),
    surfaceVariant: argbToHex(theme.schemes.light.surfaceVariant),
    onSurfaceVariant: argbToHex(theme.schemes.light.onSurfaceVariant),
    outline: argbToHex(theme.schemes.light.outline),
    outlineVariant: argbToHex(theme.schemes.light.outlineVariant),
    shadow: argbToHex(theme.schemes.light.shadow),
    scrim: argbToHex(theme.schemes.light.scrim),
    inverseSurface: argbToHex(theme.schemes.light.inverseSurface),
    inverseOnSurface: argbToHex(theme.schemes.light.inverseOnSurface),
    inversePrimary: argbToHex(theme.schemes.light.inversePrimary),
  };

  const darkScheme: ColorScheme = {
    primary: argbToHex(theme.schemes.dark.primary),
    onPrimary: argbToHex(theme.schemes.dark.onPrimary),
    primaryContainer: argbToHex(theme.schemes.dark.primaryContainer),
    onPrimaryContainer: argbToHex(theme.schemes.dark.onPrimaryContainer),
    secondary: argbToHex(theme.schemes.dark.secondary),
    onSecondary: argbToHex(theme.schemes.dark.onSecondary),
    secondaryContainer: argbToHex(theme.schemes.dark.secondaryContainer),
    onSecondaryContainer: argbToHex(theme.schemes.dark.onSecondaryContainer),
    tertiary: argbToHex(theme.schemes.dark.tertiary),
    onTertiary: argbToHex(theme.schemes.dark.onTertiary),
    tertiaryContainer: argbToHex(theme.schemes.dark.tertiaryContainer),
    onTertiaryContainer: argbToHex(theme.schemes.dark.onTertiaryContainer),
    error: argbToHex(theme.schemes.dark.error),
    onError: argbToHex(theme.schemes.dark.onError),
    errorContainer: argbToHex(theme.schemes.dark.errorContainer),
    onErrorContainer: argbToHex(theme.schemes.dark.onErrorContainer),
    background: argbToHex(theme.schemes.dark.background),
    onBackground: argbToHex(theme.schemes.dark.onBackground),
    surface: argbToHex(theme.schemes.dark.surface),
    onSurface: argbToHex(theme.schemes.dark.onSurface),
    surfaceVariant: argbToHex(theme.schemes.dark.surfaceVariant),
    onSurfaceVariant: argbToHex(theme.schemes.dark.onSurfaceVariant),
    outline: argbToHex(theme.schemes.dark.outline),
    outlineVariant: argbToHex(theme.schemes.dark.outlineVariant),
    shadow: argbToHex(theme.schemes.dark.shadow),
    scrim: argbToHex(theme.schemes.dark.scrim),
    inverseSurface: argbToHex(theme.schemes.dark.inverseSurface),
    inverseOnSurface: argbToHex(theme.schemes.dark.inverseOnSurface),
    inversePrimary: argbToHex(theme.schemes.dark.inversePrimary),
  };

  colorCache.set(sourceColor, { light: lightScheme, dark: darkScheme });

  return isDark ? darkScheme : lightScheme;
}

export function clearColorCache(): void {
  colorCache.clear();
}

export type { ColorScheme };
