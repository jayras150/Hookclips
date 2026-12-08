import Link from "next/link";
import {
  Crop,
  Download,
  Gauge,
  Scissors,
  Type,
  Wand2,
  type LucideIcon,
} from "lucide-react";

type Row = {
  icon: LucideIcon;
  title: string;
  copy: string;
  href?: string;
  cta?: string;
};

const rows: Row[] = [
  {
    icon: Scissors,
    title: "Precision cuts",
    copy: "Set start and end to the second, a minimum 0.5-second clip length is enforced for you.",
  },
  {
    icon: Wand2,
    title: "Looks & audio",
    copy: "Warm, cool, monochrome, or brighter, plus clearer voices and reduced noise.",
  },
  {
    icon: Type,
    title: "Titles & subtitles",
    copy: "Opening hook, main title, lower-third, or karaoke-style subtitles from an .srt file.",
  },
  {
    icon: Gauge,
    title: "Transitions & speed",
    copy: "Smooth fades to hard cuts, and playback speed anywhere from 0.5x to 2x.",
  },
  {
    icon: Crop,
    title: "Reframe 9:16 / 1:1 / 16:9",
    copy: "Change aspect ratio with smart framing, edge crop, or a blurred background. Your original file stays untouched.",
    href: "/dashboard",
    cta: "Try it in the dashboard",
  },
  {
    icon: Download,
    title: "Export everywhere",
    copy: "One render for Reels, TikTok, Shorts, YouTube, X, LinkedIn, Facebook, or a ProRes master.",
  },
];

export function Features() {
  return (
    <div className="border-t border-border">
      {rows.map((row, index) => (
        <div
          key={row.title}
          className="grid grid-cols-[2.5rem_1fr] gap-4 border-b border-border py-8 sm:grid-cols-[4rem_1fr] sm:gap-8"
        >
          <span className="index-num">0{index + 1}</span>
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2.5">
              <row.icon className="size-4 shrink-0 text-primary" aria-hidden="true" />
              <h3 className="font-heading text-lg font-semibold tracking-tight">
                {row.title}
              </h3>
            </div>
            <p className="max-w-xl text-sm text-muted-foreground">{row.copy}</p>
            {row.href && row.cta && (
              <Link
                href={row.href}
                className="inline-flex min-h-10 w-fit items-center font-mono text-[10px] uppercase tracking-[0.18em] text-primary underline-offset-4 hover:underline"
              >
                {row.cta}
              </Link>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}