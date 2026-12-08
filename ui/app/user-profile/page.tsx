import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { UserProfile } from "@clerk/nextjs";

import { Button } from "@/components/ui/button";
import { ShineBorder } from "@/components/ui/shine-border";

export const metadata: Metadata = { title: "Account settings — HookClip" };

export default function UserProfilePage() {
  return (
    <main className="flex min-h-svh flex-1 flex-col items-center justify-center gap-4 p-4">
      <Button asChild variant="ghost" size="sm" className="self-start sm:self-auto">
        <Link href="/dashboard">
          <ArrowLeft />
          Back to dashboard
        </Link>
      </Button>
      <ShineBorder className="w-full max-w-3xl">
        <UserProfile routing="hash" apiKeysProps={{ hide: true }} />
      </ShineBorder>
    </main>
  );
}
