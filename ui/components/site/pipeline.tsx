import { Cpu, Play, SlidersHorizontal, UploadCloud } from "lucide-react";

const steps = [
  {
    icon: UploadCloud,
    title: "Drop in your video",
    copy: "Paste a public link or upload straight from your device.",
  },
  {
    icon: SlidersHorizontal,
    title: "Pick your style",
    copy: "Choose cuts, captions, looks, and aspect ratio, all validated server-side.",
  },
  {
    icon: Cpu,
    title: "GPU renders it",
    copy: "HookClip's GPU workers cut, reframe, clean audio, and burn in titles.",
  },
  {
    icon: Play,
    title: "Download & post",
    copy: "Clips ready for Reels, Shorts, TikTok, and everywhere else.",
  },
];

export function Pipeline() {
  return (
    <ol className="grid gap-px border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
      {steps.map((step, index) => (
        <li
          key={step.title}
          className="flex flex-col gap-3 bg-background p-6"
        >
          <div className="flex items-center justify-between">
            <span className="index-num">0{index + 1}</span>
            <step.icon className="size-4 text-primary" aria-hidden="true" />
          </div>
          <h3 className="font-heading text-base font-semibold tracking-tight">
            {step.title}
          </h3>
          <p className="text-sm text-muted-foreground">{step.copy}</p>
        </li>
      ))}
    </ol>
  );
}