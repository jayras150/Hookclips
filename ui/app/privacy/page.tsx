import type { Metadata } from "next";
import Link from "next/link";

import { Navbar } from "@/components/site/navbar";
import { Footer } from "@/components/site/footer";

export const metadata: Metadata = {
  title: "Privacy Policy | HookClip",
  description:
    "What HookClip collects, how videos are processed on rented GPU instances, and how long your media is stored.",
};

export default function PrivacyPage() {
  return (
    <>
      <Navbar />
      <main className="flex flex-1 flex-col">
        <article className="mx-auto w-full max-w-3xl px-4 py-20 sm:py-28">
          <p className="kicker mb-6">Legal</p>
          <h1 className="font-heading text-4xl font-semibold tracking-tighter text-foreground sm:text-5xl">
            Privacy Policy
          </h1>
          <p className="mt-4 border-t border-border pt-4 font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
            Effective date: December 7, 2026
          </p>

          <div className="mt-12 flex flex-col gap-10 text-base leading-7 text-muted-foreground [&_h2]:font-mono [&_h2]:text-[11px] [&_h2]:font-medium [&_h2]:uppercase [&_h2]:tracking-[0.18em] [&_h2]:text-primary [&_p]:mt-3 [&_strong]:text-foreground [&_ul]:mt-3 [&_ul]:flex [&_ul]:flex-col [&_ul]:gap-2 [&_li]:ml-5 [&_li]:list-disc">
            <section>
              <h2>1. Overview</h2>
              <p>
                HookClip (&quot;HookClip&quot;, &quot;we&quot;, &quot;us&quot;) is a small,
                independently operated service that automatically edits videos. You
                paste a YouTube link or upload a video, choose editing options such
                as trimming, aspect ratio, captions, and transitions, and HookClip
                renders short clips ready for Reels, TikTok, and Shorts on GPU
                machines we rent from third-party providers.
              </p>
              <p>
                This policy explains what information we collect, why we collect
                it, how long we keep it, and the choices you have. It applies to
                the website at hookclip.pro and the HookClip application.
              </p>
            </section>

            <section>
              <h2>2. Information we collect</h2>
              <ul>
                <li>
                  <strong className="text-foreground">Account data.</strong> When
                  you sign in, our authentication provider, Clerk, collects your
                  email address, name, and profile image (if you sign in with a
                  social provider that supplies one). We receive the identifiers
                  and basic profile fields needed to associate jobs with your
                  account.
                </li>
                <li>
                  <strong className="text-foreground">Video sources you submit.</strong>{" "}
                  The YouTube URLs you paste and the video files you upload. These
                  are the inputs you ask us to edit.
                </li>
                <li>
                  <strong className="text-foreground">Job metadata.</strong> The
                  editing options you select (trim points, aspect ratio, caption
                  settings, transitions, and similar options), the status of each
                  job, timestamps, and error messages produced while a job runs.
                </li>
                <li>
                  <strong className="text-foreground">Technical logs.</strong> When
                  you use the app, our infrastructure records standard request
                  data such as IP address, browser user agent, approximate
                  region, and timestamps. We use these logs to keep the service
                  running and to investigate abuse or failures.
                </li>
              </ul>
              <p>
                We do not sell personal information, and we do not use advertising
                or analytics trackers that follow you across other websites.
              </p>
            </section>

            <section>
              <h2>3. How we use information</h2>
              <p>We use the information above to:</p>
              <ul>
                <li>render your videos according to the options you selected;</li>
                <li>show your job history and let you download finished clips;</li>
                <li>operate, secure, and troubleshoot the service;</li>
                <li>
                  improve the quality and reliability of the editing pipeline, for
                  example by studying which steps fail most often.
                </li>
              </ul>
              <p>
                We do not use your videos to train machine-learning models, and we
                do not view your media except when you ask us to help with a
                specific job or when we must investigate a technical failure.
              </p>
            </section>

            <section>
              <h2>4. Processing and storage</h2>
              <p>
                Uploaded videos, downloaded source material, and rendered clips
                are stored in S3-compatible object storage. Rendering runs on GPU
                instances rented from third-party providers such as Vast.ai. Your
                media is transferred to those instances only for the duration of
                the render and is deleted from them afterwards.
              </p>
              <p>
                <strong className="text-foreground">Retention.</strong> Source
                videos and rendered outputs are automatically deleted{" "}
                <strong className="text-foreground">30 days</strong> after the job
                finishes. Job metadata (options, status, and timestamps) may be
                kept longer so that your job history remains useful, but it no
                longer refers to any stored media once the files expire. You can
                request earlier deletion at any time as described in section 7.
              </p>
            </section>

            <section>
              <h2>5. Third parties</h2>
              <p>
                We rely on a small number of service providers to run HookClip.
                Each of them processes data under its own privacy policy:
              </p>
              <ul>
                <li>
                  <strong className="text-foreground">Clerk</strong> provides
                  authentication and stores your account data.
                </li>
                <li>
                  <strong className="text-foreground">Vast.ai</strong> provides
                  GPU compute instances on which rendering is performed.
                </li>
                <li>
                  <strong className="text-foreground">Cloudflare</strong> provides
                  CDN, DNS, and web application firewall services and may process
                  requests before they reach our servers.
                </li>
              </ul>
              <p>
                We share only the information each provider needs to perform its
                function. We do not otherwise disclose your personal information
                unless required by law.
              </p>
            </section>

            <section>
              <h2>6. Cookies and sessions</h2>
              <p>
                HookClip uses cookies only to keep you signed in. These session
                cookies are set by Clerk and are required for the application to
                work. We do not use advertising cookies, cross-site tracking
                pixels, or third-party analytics cookies.
              </p>
            </section>

            <section>
              <h2>7. Your rights</h2>
              <p>
                You may request access to or a copy of the personal information we
                hold about you, or ask us to delete it, by emailing{" "}
                <a
                  href="mailto:support@hookclip.pro"
                  className="text-foreground underline underline-offset-4"
                >
                  support@hookclip.pro
                </a>
                . Deletion removes your jobs and any stored source or output
                media associated with your account. Some technical logs may be
                kept for a limited period for security purposes.
              </p>
            </section>

            <section>
              <h2>8. Security</h2>
              <p>
                Access to your media is restricted to your account, and data is
                encrypted in transit. HookClip is a small service, so we keep our
                infrastructure simple and audited rather than relying on complex
                internal tooling. No method of transmission or storage is
                completely secure, and we cannot guarantee absolute security.
              </p>
            </section>

            <section>
              <h2>9. Children</h2>
              <p>
                HookClip is not directed at children under 13, and we do not
                knowingly collect personal information from them. If you believe a
                child has created an account, please contact us and we will
                delete it.
              </p>
            </section>

            <section>
              <h2>10. Changes to this policy</h2>
              <p>
                We may update this policy as the service changes. When we do, we
                will revise the effective date at the top of this page. Material
                changes will be announced in the application.
              </p>
            </section>

            <section>
              <h2>11. Contact</h2>
              <p>
                Questions about this policy can be sent to{" "}
                <a
                  href="mailto:support@hookclip.pro"
                  className="text-foreground underline underline-offset-4"
                >
                  support@hookclip.pro
                </a>
                . See also our{" "}
                <Link
                  href="/terms"
                  className="text-foreground underline underline-offset-4"
                >
                  Terms of Service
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
