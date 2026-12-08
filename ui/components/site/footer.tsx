import Link from "next/link";

import { CopyrightYear } from "@/components/site/copyright-year";

const columns = [
  {
    title: "Product",
    links: [
      { label: "Home", href: "/" },
      { label: "Dashboard", href: "/dashboard" },
    ],
  },
  {
    title: "Legal",
    links: [
      { label: "Privacy Policy", href: "/privacy" },
      { label: "Terms of Service", href: "/terms" },
    ],
  },
  {
    title: "Support",
    links: [{ label: "support@hookclip.pro", href: "mailto:support@hookclip.pro" }],
  },
] as const;

export function Footer() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto grid w-full max-w-6xl gap-10 px-4 py-16 md:grid-cols-[1.4fr_repeat(3,minmax(0,1fr))]">
        <div className="flex flex-col gap-4">
          <Link
            href="/"
            className="font-mono text-[11px] font-medium uppercase tracking-[0.25em] text-foreground"
          >
            HookClip
          </Link>
          <p className="max-w-xs text-sm text-muted-foreground">
            Automatic video editing on rented GPUs. Clips ready for Reels,
            TikTok, and Shorts.
          </p>
        </div>

        {columns.map((column) => (
          <nav
            key={column.title}
            aria-label={`${column.title} links`}
            className="flex flex-col gap-3"
          >
            <h3 className="font-mono text-[10px] font-medium uppercase tracking-[0.18em] text-muted-foreground">
              {column.title}
            </h3>
            <ul className="flex flex-col gap-2 text-sm">
              {column.links.map((link) =>
                link.href.startsWith("mailto:") ? (
                  <li key={link.href}>
                    <a
                      href={link.href}
                      className="inline-flex min-h-10 items-center text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {link.label}
                    </a>
                  </li>
                ) : (
                  <li key={link.href}>
                    <Link
                      href={link.href}
                      className="inline-flex min-h-10 items-center text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {link.label}
                    </Link>
                  </li>
                ),
              )}
            </ul>
          </nav>
        ))}
      </div>

      <div className="border-t border-border">
        <p className="mx-auto w-full max-w-6xl px-4 py-5 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
          © <CopyrightYear /> HookClip. All rights reserved.
        </p>
      </div>
    </footer>
  );
}