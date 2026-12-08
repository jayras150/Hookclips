import type { Metadata } from "next";
import { ClerkProvider } from "@clerk/nextjs";
import { Providers } from "./providers";
import { AppBackground } from "@/components/site/app-background";
import "./globals.css";

export const metadata: Metadata = {
  title: "HookClip",
  description:
    "Paste a link, pick a style, and export clips ready to post. HookClip trims, enhances, and exports automatically.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <ClerkProvider signInUrl="/sign-in" signUpUrl="/sign-up">
      <html lang="en" className="h-full antialiased" suppressHydrationWarning>
        <body className="min-h-full flex flex-col font-sans">
          <AppBackground />
          <Providers>{children}</Providers>
        </body>
      </html>
    </ClerkProvider>
  );
}