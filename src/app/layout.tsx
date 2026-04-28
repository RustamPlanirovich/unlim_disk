import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { UploadProvider } from "@/contexts/UploadContext";
import { DownloadProvider } from "@/contexts/DownloadContext";
import { NotificationProvider } from "@/contexts/NotificationContext";
import UploadPanelOverlay from "@/components/upload/UploadPanelOverlay";
import DownloadPanelOverlay from "@/components/download/DownloadPanelOverlay";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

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
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable}`}>
      <body>
        <ThemeProvider>
          <NotificationProvider>
            <UploadProvider>
              <DownloadProvider>
                {children}
                <UploadPanelOverlay />
                <DownloadPanelOverlay />
              </DownloadProvider>
            </UploadProvider>
          </NotificationProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}

