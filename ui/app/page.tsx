import Link from "next/link";

import { Navbar } from "@/components/site/navbar";
import { Features } from "@/components/site/features";
import { Pipeline } from "@/components/site/pipeline";
import { Footer } from "@/components/site/footer";
import { Button } from "@/components/ui/button";

const stats = [
  { value: "4", label: "Step pipeline" },
  { value: "0.5s", label: "Min clip length" },
  { value: "9:16", label: "Reframe targets" },
  { value: "30d", label: "Media retention" },
];

export default function Home() {
  return (
    <>
      <Navbar />
      <main className="flex flex-1 flex-col">
        <section className="border-b border-border">
          <div className="mx-auto w-full max-w-6xl px-4 py-20 sm:py-28">
            <p className="kicker mb-6">Automated video editing</p>
            <h1 className="max-w-3xl font-heading text-5xl font-semibold leading-[0.95] tracking-tighter text-foreground sm:text-7xl">
              Videos edited for you, automatically
            </h1>
            <p className="mt-6 max-w-xl text-base text-muted-foreground">
              Paste a link or drop in your footage, pick a style, and
              HookClip&apos;s GPU render farm cuts, captions, and reframes
              clips ready for Reels, TikTok, and Shorts. No timeline, no
              FFmpeg, no editor.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Button asChild size="lg">
                <Link href="/sign-up">Start editing free</Link>
              </Button>
              <Button asChild variant="outline" size="lg">
                <Link href="/dashboard">Open dashboard</Link>
              </Button>
            </div>

            <dl className="mt-16 grid grid-cols-2 gap-px border-t border-border pt-8 sm:grid-cols-4">
              {stats.map((stat) => (
                <div
                  key={stat.label}
                  className="flex flex-col gap-1 pr-4 sm:border-l sm:border-border sm:pl-6 sm:first:border-l-0 sm:first:pl-0"
                >
                  <dt className="font-heading text-3xl font-semibold tracking-tight text-foreground">
                    {stat.value}
                  </dt>
                  <dd className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                    {stat.label}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section className="border-b border-border">
          <div className="mx-auto w-full max-w-6xl px-4 py-20 sm:py-28">
            <p className="kicker mb-6">01 / How it works</p>
            <h2 className="mb-3 font-heading text-3xl font-semibold tracking-tight sm:text-4xl">
              From raw footage to post-ready clips
            </h2>
            <p className="mb-10 max-w-xl text-muted-foreground">
              A four-step pipeline, all validated server-side.
            </p>
            <Pipeline />
          </div>
        </section>

        <section id="features" className="mx-auto w-full max-w-6xl px-4 py-20 sm:py-28">
          <div className="mb-10">
            <p className="kicker mb-6">02 / Capabilities</p>
            <h2 className="font-heading text-3xl font-semibold tracking-tight sm:text-4xl">
              Everything you need to ship shorts
            </h2>
            <p className="mt-3 max-w-xl text-muted-foreground">
              Every option is validated server-side. No free-form FFmpeg
              syntax, no surprises.
            </p>
          </div>
          <Features />
        </section>
      </main>
      <Footer />
    </>
  );
}