import type { Metadata, Viewport } from "next";
import "@fontsource/orbitron/700.css";
import "@fontsource/orbitron/900.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Videoke Night",
  description: "YouTube karaoke on your TV, with phones as the remote.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#120a24",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
