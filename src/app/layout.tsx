import type { Metadata } from "next";
import "./globals.css";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { UploadProvider } from "@/contexts/UploadContext";
import { DownloadProvider } from "@/contexts/DownloadContext";
import { NotificationProvider } from "@/contexts/NotificationContext";
import { RebuildProvider } from "@/contexts/RebuildContext";
import UploadPanelOverlay from "@/components/upload/UploadPanelOverlay";
import DownloadPanelOverlay from "@/components/download/DownloadPanelOverlay";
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

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ru">
      <body>
        <ThemeProvider>
          <RebuildProvider>
            <NotificationProvider>
              <UploadProvider>
                <DownloadProvider>
                  <RebuildIndicator />
                  {children}
                  <UploadPanelOverlay />
                  <DownloadPanelOverlay />
                </DownloadProvider>
              </UploadProvider>
            </NotificationProvider>
          </RebuildProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
