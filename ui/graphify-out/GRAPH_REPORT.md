# Graph Report - ui  (2026-12-08)

## Corpus Check
- 65 files · ~22,100 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 2 file(s) not represented in the graph (top: (none) 1, .ico 1)

## Summary
- 379 nodes · 775 edges · 13 communities (12 shown, 1 thin omitted)
- Extraction: 99% EXTRACTED · 1% INFERRED · 0% AMBIGUOUS · INFERRED: 8 edges (avg confidence: 0.91)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- api.ts
- select.tsx
- navbar.tsx
- package.json
- dashboard/page.tsx
- components.json
- react
- compilerOptions
- navbar.tsx
- README.md
- dependencies
- Dashboard Total Relayout — Magic UI + English
- AGENTS.md

## God Nodes (most connected - your core abstractions)
1. `react` - 36 edges
2. `DashboardPage()` - 31 edges
3. `Button()` - 18 edges
4. `lucide-react` - 18 edges
5. `Navbar()` - 17 edges
6. `compilerOptions` - 17 edges
7. `JobCard()` - 16 edges
8. `Dashboard Total Relayout — Magic UI + English` - 16 edges
9. `next` - 14 edges
10. `apiFetch()` - 13 edges

## Surprising Connections (you probably didn't know these)
- `Phase 5 — Harmonize dashboard/clips card borders (Agent: styling cards)` --references--> `ProjectCard()`  [INFERRED]
  PLAN.md → components/clips/clips-tab.tsx
- `Phase 2 — Task C + D: Move renders into Clips tab; delete; processing beam` --references--> `RendersFeed()`  [INFERRED]
  PLAN.md → components/clips/renders-feed.tsx
- `Verification Log` --references--> `onReset()`  [INFERRED]
  PLAN.md → app/dashboard/page.tsx
- `Phase 2 — Task C + D: Move renders into Clips tab; delete; processing beam` --references--> `JobCard()`  [INFERRED]
  PLAN.md → components/clips/job-card.tsx
- `Phase 5 — Harmonize dashboard/clips card borders (Agent: styling cards)` --references--> `FieldGroup()`  [INFERRED]
  PLAN.md → components/dashboard/form-fields.tsx

## Import Cycles
- None detected.

## Communities (13 total, 1 thin omitted)

### Community 0 - "api.ts"
Cohesion: 0.12
Nodes (21): ClipCard(), onDownload(), ClipPlayer(), JobCard(), onDeleteJob(), onDownload(), onRetry(), ApiError (+13 more)

### Community 1 - "select.tsx"
Cohesion: 0.13
Nodes (9): TextField(), Input(), Label(), SelectContent(), SelectScrollDownButton(), SelectScrollUpButton(), radix-ui@^1.8.3, cn (+1 more)

### Community 2 - "navbar.tsx"
Cohesion: 0.08
Nodes (37): Home(), stats, faqs, metadata, PricingPage(), TierCard(), tiers, metadata (+29 more)

### Community 3 - "package.json"
Cohesion: 0.07
Nodes (34): RainbowButton, RainbowButtonProps, rainbowButtonVariants, eslintConfig, allowScripts, class-variance-authority@^0.7.1, devDependencies, eslint@^10 (+26 more)

### Community 4 - "dashboard/page.tsx"
Cohesion: 0.05
Nodes (47): ASPECT_OPTIONS, AUDIO_OPTIONS, CAPTIONS_OPTIONS, DashboardPage(), onReset(), onSubmit(), selectTab(), setUploadStatusLine() (+39 more)

### Community 5 - "components.json"
Cohesion: 0.09
Nodes (22): aliases, components, hooks, lib, ui, utils, iconLibrary, menuAccent (+14 more)

### Community 6 - "react"
Cohesion: 0.08
Nodes (34): ClipsTab(), ProjectCard(), statusBadge, ProcessingBeam(), RendersFeed(), StatTiles(), AnimatedBeam(), AnimatedBeamProps (+26 more)

### Community 7 - "compilerOptions"
Cohesion: 0.10
Nodes (19): compilerOptions, allowImportingTsExtensions, allowJs, esModuleInterop, incremental, isolatedModules, jsx, lib (+11 more)

### Community 8 - "navbar.tsx"
Cohesion: 0.22
Nodes (11): AnimatedThemeToggler(), AnimatedThemeTogglerProps, emptySubscribe(), getThemeTransitionClipPaths(), point(), toX(), toY(), polygonCollapsed() (+3 more)

### Community 9 - "README.md"
Cohesion: 0.50
Nodes (3): Deploy on Vercel, Getting Started, Learn More

### Community 10 - "dependencies"
Cohesion: 0.09
Nodes (22): metadata, RootLayout(), Providers(), AppBackground(), BentoCard(), BentoCardProps, BentoGridProps, Toaster() (+14 more)

### Community 11 - "Dashboard Total Relayout — Magic UI + English"
Cohesion: 0.09
Nodes (21): FieldGroup(), Checklist, Checklist, Checklist, Dashboard Total Relayout — Magic UI + English, Phase 3 — Horizontal editor layout + official BorderBeam, Phase 4 — App-wide InteractiveGridPattern background, Phase 5 — Card density/compactness (padding, gap, min-h internal) (+13 more)

## Knowledge Gaps
- **1 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `react` connect `react` to `api.ts`, `select.tsx`, `navbar.tsx`, `package.json`, `dashboard/page.tsx`, `navbar.tsx`, `dependencies`?**
  _High betweenness centrality (0.161) - this node is a cross-community bridge._
- **Should `api.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.11724137931034483 - nodes in this community are weakly interconnected._
- **Why does `Dashboard Total Relayout — Magic UI + English` connect `Dashboard Total Relayout — Magic UI + English` to `api.ts`?**
  _High betweenness centrality (0.081) - this node is a cross-community bridge._
- **Should `select.tsx` be split into smaller, more focused modules?**
  _Cohesion score 0.12987012987012986 - nodes in this community are weakly interconnected._
- **Why does `lucide-react` connect `api.ts` to `select.tsx`, `navbar.tsx`, `package.json`, `dashboard/page.tsx`, `react`, `navbar.tsx`, `dependencies`?**
  _High betweenness centrality (0.077) - this node is a cross-community bridge._
- **Should `navbar.tsx` be split into smaller, more focused modules?**
  _Cohesion score 0.07547169811320754 - nodes in this community are weakly interconnected._
- **Should `package.json` be split into smaller, more focused modules?**
  _Cohesion score 0.06827880512091039 - nodes in this community are weakly interconnected._