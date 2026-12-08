import type { Metadata } from "next";
import Link from "next/link";
import { Check } from "lucide-react";

import { Navbar } from "@/components/site/navbar";
import { Footer } from "@/components/site/footer";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "Pricing | HookClip" };

const tiers = [
  {
    name: "Free",
    price: "$0",
    cadence: "forever",
    blurb: "Try the pipeline on a handful of videos.",
    cta: "Start free",
    href: "/sign-up",
    highlighted: false,
    features: [
      "5 renders per month",
      "Up to 10 minutes of source footage",
      "720p output, watermarked",
      "Standard queue",
    ],
  },
  {
    name: "Pro",
    price: "$19",
    cadence: "per month",
    blurb: "For creators shipping daily shorts.",
    cta: "Upgrade",
    href: "/sign-up",
    highlighted: true,
    features: [
      "100 renders per month",
      "Up to 60 minutes of source footage",
      "1080p output, no watermark",
      "Priority GPU queue",
      "Auto captions and smart framing",
    ],
  },
  {
    name: "Studio",
    price: "$79",
    cadence: "per month",
    blurb: "For teams and agencies at volume.",
    cta: "Contact us",
    href: "mailto:support@hookclip.pro",
    highlighted: false,
    features: [
      "500 renders per month",
      "Up to 300 minutes of source footage",
      "4K output, no watermark",
      "Highest-throughput dedicated queue",
      "5 team seats",
      "Priority support",
    ],
  },
] as const;

const faqs = [
  {
    q: "What counts as a render?",
    a: "One source video processed into a finished clip set. Re-exports of the same project don't count twice within 24 hours.",
  },
  {
    q: "Can I change plans later?",
    a: "Yes. Upgrades apply immediately and downgrades take effect at the end of the current billing period.",
  },
  {
    q: "Do you keep my footage?",
    a: "Uploads are deleted after 30 days. You can delete a project and its renders at any time from the dashboard.",
  },
];

function TierCard({ tier }: { tier: (typeof tiers)[number] }) {
  return (
    <div className="flex h-full flex-col gap-6 p-6">
      <div className="flex flex-col gap-1">
        <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
          {tier.name}
        </p>
        <p className="text-sm text-muted-foreground">{tier.blurb}</p>
      </div>

      <div className="flex items-baseline gap-1">
        <span className="font-heading text-5xl font-semibold tracking-tight text-foreground">
          {tier.price}
        </span>
        <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
          / {tier.cadence}
        </span>
      </div>

      <ul className="flex flex-1 flex-col gap-2.5 text-sm">
        {tier.features.map((feature) => (
          <li key={feature} className="flex items-start gap-2">
            <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
            <span className="text-muted-foreground">{feature}</span>
          </li>
        ))}
      </ul>

      <Button
        asChild
        variant={tier.highlighted ? "default" : "outline"}
        size="lg"
        className="w-full"
      >
        <Link href={tier.href}>{tier.cta}</Link>
      </Button>
    </div>
  );
}

export default function PricingPage() {
  return (
    <>
      <Navbar />
      <main className="flex flex-1 flex-col">
        <section className="border-b border-border">
          <div className="mx-auto w-full max-w-6xl px-4 py-20 sm:py-28">
            <p className="kicker mb-6">Pricing</p>
            <h1 className="max-w-2xl font-heading text-5xl font-semibold leading-[0.95] tracking-tighter text-foreground sm:text-6xl">
              Pricing that scales with your output
            </h1>
            <p className="mt-6 max-w-xl text-muted-foreground">
              Every plan runs on the same GPU pipeline. Pick the throughput you
              need. Cancel anytime.
            </p>
          </div>
        </section>

        <section className="mx-auto w-full max-w-6xl px-4 py-16">
          <div className="grid divide-y divide-border border border-border md:grid-cols-3 md:divide-x md:divide-y-0">
            {tiers.map((tier) => (
              <div
                key={tier.name}
                className={
                  tier.highlighted
                    ? "bg-card ring-1 ring-inset ring-primary"
                    : "bg-background"
                }
              >
                <TierCard tier={tier} />
              </div>
            ))}
          </div>
        </section>

        <section className="mx-auto w-full max-w-3xl px-4 pb-24">
          <p className="kicker mb-6">FAQ</p>
          <h2 className="font-heading text-2xl font-semibold tracking-tight sm:text-3xl">
            Frequently asked
          </h2>
          <dl className="mt-8 flex flex-col border-t border-border">
            {faqs.map((faq) => (
              <div
                key={faq.q}
                className="flex flex-col gap-2 border-b border-border py-6"
              >
                <dt className="font-heading text-base font-semibold tracking-tight text-foreground">
                  {faq.q}
                </dt>
                <dd className="text-sm text-muted-foreground">{faq.a}</dd>
              </div>
            ))}
          </dl>
        </section>
      </main>
      <Footer />
    </>
  );
}