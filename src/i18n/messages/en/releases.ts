/**
 * i18n/messages/en/releases — 版本更新说明（英文，懒加载，ADR-0033 §2.4）。
 *
 * 每次发新版若需弹窗提示，在数组顶部新增一条，并同步更新：
 *   1. `src/view/about/release-versions.ts`
 *   2. `src/i18n/messages/zh-CN/releases.ts`
 */
import type { ReleaseVersion } from '../../../view/about/release-versions';

export interface ReleaseHighlight {
  readonly title: string;
  readonly detail: string;
}

export interface ReleaseEntry {
  readonly version: ReleaseVersion;
  readonly date: string;
  readonly summary: string;
  readonly highlights: readonly ReleaseHighlight[];
}

export const releases: readonly ReleaseEntry[] = [
  {
    version: '0.2.0',
    date: '2026-12-14',
    summary: 'Added interactive onboarding tour, About dialog with feedback links, and automatic release notes.',
    highlights: [
      {
        title: 'Interactive onboarding tour & sample JSON',
        detail: 'Take a 5-step spotlight tour or load the built-in sample JSON on first launch, and replay anytime from the ? button in the Activity Bar.',
      },
      {
        title: 'About dialog, issue feedback & release notes',
        detail: 'Click the i button in the Activity Bar for GitHub Issues feedback, author/repo links, and release history; future upgrades automatically highlight what is new.',
      },
    ],
  },
  {
    version: '0.1.0',
    date: '2026-12-14',
    summary: 'Initial release of Turbo JSON Viewer — built for huge local JSON files.',
    highlights: [
      {
        title: 'Worker-resident lossless parsing',
        detail: 'Open 50 MB+ JSON smoothly with fixed-height virtualization, exact 64-bit integers, and automatic truncation repair.',
      },
      {
        title: 'Tree & Raw bidirectional sync',
        detail: 'Switch between Tree and Raw source text anytime, jump accurately in both directions, and inspect fidelity notices.',
      },
      {
        title: 'Full-text, regex & path search (⌘K)',
        detail: 'Search keys, values, and canonical path suffixes across collapsed subtrees with whole-word matching and per-hit hiding.',
      },
      {
        title: 'JS expression filtering & scratch edits',
        detail: 'Filter or project with JS expressions, copy in 4 formats, sort object keys, and press F2 for non-destructive subtree edits.',
      },
      {
        title: 'Multi-tab workspace & webpage selection intake',
        detail: 'Paste or drop directly in-view, work across up to 8 tabs, or right-click selected JSON on any webpage to open instantly.',
      },
    ],
  },
];
