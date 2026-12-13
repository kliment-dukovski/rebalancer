import type { Metadata } from "next";
import "./globals.css";
import "./dashboard.css";
import { Providers } from "./components/providers";

export const metadata: Metadata = {
  title: "Rebalancer · Portfolio in balance",
  description:
    "Manage a 50/50 WSOL and USDC position on your local Solana simulation.",
  icons: {
    icon: "/icon.svg",
    shortcut: "/icon.svg",
    apple: "/icon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
