"use client";

import Link from "next/link";
import Image from "next/image";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { useAuth, UserButton } from "@clerk/nextjs";
import { useTheme } from "next-themes";
import {
  CreditCard,
  Film,
  House,
  SquarePen,
  type LucideIcon,
} from "lucide-react";

import { AnimatedThemeToggler } from "@/components/ui/animated-theme-toggler";
import { Button } from "@/components/ui/button";
import { PanelIcon } from "@/components/ui/panel-icon";
import { cn } from "@/lib/utils";

const TABS: { label: string; href: string; icon: LucideIcon }[] = [
  { label: "Editor", href: "/dashboard", icon: SquarePen },
  { label: "Clips", href: "/dashboard#clips", icon: Film },
  { label: "Pricing", href: "/pricing", icon: CreditCard },
  { label: "Home", href: "/", icon: House },
];

/** The hash never reaches the server, so tabs that point at one follow it client-side. */
function useHash() {
  const [hash, setHash] = useState("");
  useEffect(() => {
    const sync = () => setHash(window.location.hash);
    sync();
    window.addEventListener("hashchange", sync);
    // Removing the hash (Editor) uses replaceState, which fires no hashchange.
    window.addEventListener("hookclip:tab", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("hookclip:tab", sync);
    };
  }, []);
  return hash;
}

function isActive(href: string, pathname: string, hash: string) {
  const [path, tabHash] = href.split("#");
  if (tabHash) return pathname === path && hash === `#${tabHash}`;
  // The plain dashboard tab is not active while the Clips hash is selected.
  return pathname === path && !(path === "/dashboard" && hash === "#clips");
}

function TabLink({
  tab,
  active,
  onSelect,
  wrapped,
}: {
  tab: (typeof TABS)[number];
  active: boolean;
  onSelect?: () => void;
  wrapped?: boolean;
}) {
  const Icon = tab.icon;
  const pathname = usePathname();

  return (
    <Link
      href={tab.href}
      onClick={(event) => {
        // Same-page tab links only change the hash; Next never remounts the
        // dashboard, so update it ourselves and let the page follow the event.
        const [path, hash] = tab.href.split("#");
        if (path === pathname) {
          event.preventDefault();
          if (hash) window.location.hash = hash;
          else history.replaceState(null, "", path);
          window.dispatchEvent(new Event("hookclip:tab"));
        }
        onSelect?.();
      }}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group relative flex min-h-10 items-center gap-1.5 px-3 font-mono text-[10px] uppercase tracking-[0.18em] transition-colors",
        wrapped && "border-b border-transparent py-2",
        active
          ? "text-foreground"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
      <span>{tab.label}</span>
      {active && (
        <span
          aria-hidden="true"
          className="absolute inset-x-0 -bottom-px h-px bg-foreground"
        />
      )}
    </Link>
  );
}

export function Navbar() {
  const { isLoaded, isSignedIn } = useAuth();
  const { resolvedTheme, setTheme } = useTheme();
  const pathname = usePathname();
  const hash = useHash();
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <header className="sticky top-0 z-50 border-b border-border bg-background">
      <nav
        aria-label="Main navigation"
        className="mx-auto flex h-14 w-full max-w-6xl items-center gap-4 px-4"
      >
        <Link
          href="/"
          className="flex items-center gap-2 font-mono text-[11px] font-medium uppercase tracking-[0.25em] text-foreground"
        >
          <Image
            src="/HOOKCLIP.png"
            alt=""
            width={20}
            height={20}
            priority
            className="size-5 rounded-sm object-cover"
          />
          HookClip
        </Link>

        <div className="hidden items-center gap-1 sm:flex">
          {TABS.map((tab) => (
            <TabLink
              key={tab.href}
              tab={tab}
              active={isActive(tab.href, pathname, hash)}
            />
          ))}
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Open menu"
            aria-expanded={menuOpen}
            aria-controls="mobile-menu"
            onClick={() => setMenuOpen((open) => !open)}
            className="sm:hidden"
          >
            <PanelIcon className="size-4" />
          </Button>

          <AnimatedThemeToggler
            aria-label="Toggle theme"
            theme={resolvedTheme === "light" ? "light" : "dark"}
            onThemeChange={setTheme}
            className="inline-flex size-8 items-center justify-center text-muted-foreground transition-colors hover:text-foreground [&_svg]:size-4"
          />

          {isLoaded && !isSignedIn && (
            <Link
              href="/sign-in"
              className="inline-flex min-h-10 items-center px-3 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground transition-colors hover:text-foreground"
            >
              Sign in
            </Link>
          )}

          {isLoaded && isSignedIn && (
            <UserButton
              userProfileMode="navigation"
              userProfileUrl="/user-profile"
            />
          )}
        </div>
      </nav>

      {menuOpen && (
        <div
          id="mobile-menu"
          className="border-t border-border bg-background sm:hidden"
        >
          <div className="mx-auto flex w-full max-w-6xl flex-col px-4 py-2">
            {TABS.map((tab) => (
              <TabLink
                key={tab.href}
                tab={tab}
                active={isActive(tab.href, pathname, hash)}
                onSelect={() => setMenuOpen(false)}
                wrapped
              />
            ))}
          </div>
        </div>
      )}
    </header>
  );
}