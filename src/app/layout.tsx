import type { Metadata } from "next";
import "./globals.css";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { THEME_MODE_STORAGE_KEY, THEME_VARS_CACHE_KEY } from "@/contexts/themeStorage";
import { UploadProvider } from "@/contexts/UploadContext";
import { NotificationProvider } from "@/contexts/NotificationContext";
import { RebuildProvider } from "@/contexts/RebuildContext";
import UploadPanelOverlay from "@/components/upload/UploadPanelOverlay";
import RebuildIndicator from "@/components/RebuildIndicator";

export const metadata: Metadata = {
  title: "Unlimited Drive | Telegram Cloud",
  description: "Your unlimited personal cloud storage powered by Telegram.",
};

export const viewport = {
  width: "device-width",
  initialScale: 1,
  // Pinch-zoom stays available: blocking it fails WCAG 1.4.4 and hurts anyone
  // reading small cover text on a phone.
  maximumScale: 5,
  userScalable: true,
};

/**
 * Applies the saved theme before the first paint.
 *
 * ThemeProvider only learns the theme in an effect, after hydration, so a
 * dark-mode user saw the whole page painted light first and then flip. This
 * runs while the HTML is still being parsed and makes the same decision the
 * provider will make a moment later: `theme-mode` from localStorage ("auto"
 * when missing), with "auto" meaning prefers-color-scheme, written to the
 * `data-theme` attribute the stylesheet keys on. The palette variables the
 * provider last applied are cached under THEME_VARS_CACHE_KEY and replayed when
 * they were computed for the same light/dark choice, so a custom colour does
 * not flash either.
 *
 * Every storage access is guarded: a blocked or private-mode localStorage
 * throws, and a throw here would only cost the early paint, never the page.
 * The key names come from themeStorage, the same module ThemeContext reads.
 */
const themeBootScript = `(function(){try{
var mode="auto";
try{mode=localStorage.getItem(${JSON.stringify(THEME_MODE_STORAGE_KEY)})||"auto";}catch(e){}
var dark=mode==="auto"?window.matchMedia("(prefers-color-scheme: dark)").matches:mode==="dark";
var root=document.documentElement;
root.setAttribute("data-theme",dark?"dark":"light");
var cached=null;
try{cached=JSON.parse(localStorage.getItem(${JSON.stringify(THEME_VARS_CACHE_KEY)})||"null");}catch(e){}
if(cached&&cached.dark===dark&&cached.vars&&typeof cached.vars==="object"){
for(var k in cached.vars){if(k.indexOf("--")===0&&typeof cached.vars[k]==="string")root.style.setProperty(k,cached.vars[k]);}
}
}catch(e){}})();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // The boot script sets `data-theme` and inline colour variables on <html>
    // before React hydrates, so the server-rendered attributes legitimately
    // differ from the live ones on this one element.
    <html lang="ru" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
      </head>
      <body>
        <ThemeProvider>
          <RebuildProvider>
            <NotificationProvider>
              <UploadProvider>
                <RebuildIndicator />
                {children}
                <UploadPanelOverlay />
              </UploadProvider>
            </NotificationProvider>
          </RebuildProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
