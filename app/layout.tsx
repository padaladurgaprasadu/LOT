import type { Metadata, Viewport } from "next";
import { SecurityGuard } from "@/components/SecurityGuard";
import { PwaRegistrar } from "@/components/PwaRegistrar";
import "katex/dist/katex.min.css";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://lot-ai.vercel.app"),
  title: "LOT AI — Monochrome AI Workspace & Coding Platform",
  description:
    "LOT AI is a fast, distraction-free AI workspace for research, reasoning, and agentic coding.",
  manifest: "/manifest.json",
  openGraph: {
    title: "LOT AI — Monochrome AI Workspace & Coding Platform",
    description:
      "LOT AI is a fast, distraction-free AI workspace for research, reasoning, and agentic coding.",
    url: "https://lot-ai.vercel.app",
    siteName: "LOT AI",
    type: "website",
  },
  verification: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION
    ? { google: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION }
    : undefined,
  icons: {
    icon: "/favicon.png",
    shortcut: "/favicon.png",
    apple: "/favicon.png",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#000000",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="dark bg-black text-white antialiased">
      <body className="h-[100dvh] w-full bg-black text-white antialiased selection:bg-zinc-800 selection:text-white select-none overflow-hidden touch-manipulation">
        <PwaRegistrar />
        <SecurityGuard>{children}</SecurityGuard>
      </body>
    </html>
  );
}
