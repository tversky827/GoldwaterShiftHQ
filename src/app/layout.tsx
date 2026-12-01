import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { ServiceWorker } from "@/components/nav-link";
import localFont from "next/font/local";
import "./globals.css";

/* DM Sans (brand typeface; SIL Open Font License, see fonts/DM-Sans-OFL.txt), self-hosted. */
const dmSans = localFont({ src: "./fonts/dm-sans-latin-wght.woff2", weight: "100 1000", variable: "--font-dm-sans", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Shift HQ", template: "%s · Shift HQ" },
  description: "Workforce scheduling for skilled nursing facilities.",
  applicationName: "Shift HQ",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Shift HQ", statusBarStyle: "default" },
  icons: { icon: [{ url: "/icons/favicon.svg", type: "image/svg+xml" }, { url: "/icons/favicon-32.png", sizes: "32x32", type: "image/png" }], apple: "/icons/apple-touch-icon.png" },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#f4f5f8",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={dmSans.variable}>
      <body className="min-h-dvh">
        {children}
        <ServiceWorker />
      </body>
    </html>
  );
}
