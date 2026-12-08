import type { Metadata } from "next";
import Link from "next/link";

import { Navbar } from "@/components/site/navbar";
import { Footer } from "@/components/site/footer";

export const metadata: Metadata = {
  title: "Terms of Service | HookClip",
  description:
    "The terms that govern your use of HookClip's automated video editing service.",
};

export default function TermsPage() {
  return (
    <>
      <Navbar />
      <main className="flex flex-1 flex-col">
        <article className="mx-auto w-full max-w-3xl px-4 py-20 sm:py-28">
          <p className="kicker mb-6">Legal</p>
          <h1 className="font-heading text-4xl font-semibold tracking-tighter text-foreground sm:text-5xl">
            Terms of Service
          </h1>
          <p className="mt-4 border-t border-border pt-4 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            Effective date: December 7, 2026
          </p>

          <div className="mt-12 flex flex-col gap-10 text-base leading-7 text-muted-foreground [&_h2]:font-mono [&_h2]:text-[11px] [&_h2]:font-medium [&_h2]:uppercase [&_h2]:tracking-[0.18em] [&_h2]:text-primary [&_p]:mt-3 [&_strong]:text-foreground [&_ul]:mt-3 [&_ul]:flex [&_ul]:flex-col [&_ul]:gap-2 [&_li]:ml-5 [&_li]:list-disc">
            <section>
              <h2>1. Acceptance</h2>
              <p>
                These Terms of Service (&quot;Terms&quot;) form the agreement between
                you and HookClip (&quot;we&quot;, &quot;us&quot;). By creating an account
                or using the service at hookclip.pro, you agree to these Terms.
                If you do not agree, please do not use HookClip.
              </p>
            </section>

            <section>
              <h2>2. The service</h2>
              <p>
                HookClip automatically edits videos. You provide a YouTube URL or
                an uploaded video, select editing options, and the service renders
                short clips on GPU machines. The output is produced entirely by
                automated machine processes.
              </p>
              <p>
                Results vary depending on the source material and the options you
                choose. Cuts, captions, and framing may not always be what you
                intended. Output is provided &quot;as is&quot;, and you are
                responsible for reviewing it before you publish it.
              </p>
            </section>

            <section>
              <h2>3. Your account</h2>
              <p>
                You agree to provide accurate information when you sign up and to
                keep your login credentials secure. You are responsible for
                activity that happens under your account. Notify us immediately if
                you suspect unauthorized access.
              </p>
            </section>

            <section>
              <h2>4. Acceptable use</h2>
              <p>You agree not to use HookClip to:</p>
              <ul>
                <li>submit videos or other content that you do not have the rights to use;</li>
                <li>submit material that is illegal, infringing, or harmful, including content that sexualizes minors or threatens or harasses others;</li>
                <li>attempt to disrupt the service, bypass limits, or access other users&apos; jobs or media;</li>
                <li>consume GPU resources in an abusive way, such as by submitting jobs designed to overload the system or by automating access outside the application.</li>
              </ul>
              <p>
                We may suspend or remove jobs and accounts that violate these
                rules.
              </p>
            </section>

            <section>
              <h2>5. Your content</h2>
              <p>
                You keep all rights to the videos and other material you submit.
                HookClip claims no ownership of your content.
              </p>
              <p>
                You grant HookClip a limited, non-exclusive license to store,
                copy, and process your content solely as needed to render your
                output and provide the service to you. This license ends when
                your content is deleted from our storage under the retention
                policy described in our Privacy Policy.
              </p>
            </section>

            <section>
              <h2>6. HookClip intellectual property</h2>
              <p>
                The HookClip application, its design, software, and branding are
                owned by HookClip. These Terms do not grant you any right to use
                our name, logo, or software beyond what is needed to use the
                service.
              </p>
            </section>

            <section>
              <h2>7. GPU credits and payment</h2>
              <p>
                Rendering consumes GPU compute. Jobs may be counted against
                credits or a quota associated with your account. If any paid
                options exist, their price will be shown before you confirm a
                purchase.
              </p>
              <p>
                If a job fails because of a problem on our side, we may re-run it
                at no charge or credit the consumed compute back to your account.
                Contact support if a job fails repeatedly.
              </p>
            </section>

            <section>
              <h2>8. Availability and changes</h2>
              <p>
                We work to keep HookClip available but do not guarantee
                uninterrupted operation. We may modify, suspend, or discontinue
                any part of the service, including features and editing options,
                at any time. If a change would materially reduce a paid feature
                you rely on, we will tell you in advance where practical.
              </p>
            </section>

            <section>
              <h2>9. Disclaimers</h2>
              <p>
                The service is provided &quot;as is&quot; and &quot;as
                available&quot; without warranties of any kind, whether express or
                implied, including merchantability, fitness for a particular
                purpose, and non-infringement. We do not warrant that output will
                be accurate, complete, or suitable for a particular platform.
              </p>
            </section>

            <section>
              <h2>10. Limitation of liability</h2>
              <p>
                To the extent permitted by law, HookClip is not liable for any
                indirect, incidental, special, consequential, or punitive damages,
                or for loss of profits, data, or goodwill, arising from your use
                of the service. Our total liability for all claims is limited to
                the amount you paid to HookClip in the twelve months before the
                claim, or fifty US dollars (USD $50) if you have not paid
                anything.
              </p>
              <p>
                Nothing in these Terms limits liability that cannot be limited
                under applicable law.
              </p>
            </section>

            <section>
              <h2>11. Termination</h2>
              <p>
                You may stop using HookClip and delete your account at any time.
                We may suspend or terminate your access if you violate these
                Terms or if we discontinue the service. Sections 5, 6, 9, 10,
                and 12 survive termination.
              </p>
            </section>

            <section>
              <h2>12. Governing law</h2>
              <p>
                These Terms are governed by the laws of the operator&apos;s
                principal place of business, without regard to conflict-of-law
                rules. Any dispute will be brought in the courts with jurisdiction
                over that location, unless consumer law in your country of
                residence gives you additional rights.
              </p>
            </section>

            <section>
              <h2>13. Contact</h2>
              <p>
                Questions about these Terms can be sent to{" "}
                <a
                  href="mailto:support@hookclip.pro"
                  className="text-foreground underline underline-offset-4"
                >
                  support@hookclip.pro
                </a>
                . See also our{" "}
                <Link
                  href="/privacy"
                  className="text-foreground underline underline-offset-4"
                >
                  Privacy Policy
                </Link>
                .
              </p>
            </section>
          </div>
        </article>
      </main>
      <Footer />
    </>
  );
}
