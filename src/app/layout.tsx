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
  maximumScale: 1,
  userScalable: false,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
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
