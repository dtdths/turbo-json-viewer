/**
 * i18n/messages/en/releases — 版本更新说明（英文，懒加载，ADR-0033 §2.4）。
 *
 *   每次发新版若需弹窗提示，在 `src/shared/release-notes.ts` 的 RELEASE_VERSIONS 顶部加一项，
  并在 en / zh-CN 两个 `releases` 对象里补同名 key（Record 类型会强制补齐）。
 */
import type { ReleaseText, ReleaseVersion } from '../../../shared/release-notes';

export const releases = {
  '0.3.0': {
    date: '2026-12-23',
    summary:
      'Node Inspector with path breadcrumbs and local value recognition, embedded JSON unpacking, NDJSON import/export, and expression upgrades.',
    highlights: [
      {
        title: 'Node Inspector, breadcrumbs & local recognition',
        detail:
          'Read full scalar values or bounded container summaries in the right rail, click ancestor breadcrumbs to jump, and recognize timestamps, colors, JWTs, Base64 text, embedded JSON, and http(s) links locally with an optional confirmation before opening links.',
      },
      {
        title: 'Unpack embedded escaped JSON',
        detail:
          'Open JSON objects or arrays embedded in escaped strings (including Base64) as independent document tabs from the Inspector, the row menu, or an explicit import-layer prompt; top-level JSON strings stay untouched.',
      },
      {
        title: 'NDJSON / JSONL import & export',
        detail:
          'Import line-delimited records with exact line/column errors and last-line truncation repair, read the original lines safely, and export as .ndjson by default or as a standard JSON array.',
      },
      {
        title: 'More expression methods & materialized results',
        detail:
          'Use Object.keys/values/entries/fromEntries, flatMap, toSorted, toReversed, findLast, and findLastIndex in read-only expressions, then open any result as an independent document tab.',
      },
    ],
  },
  '0.2.0': {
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
  '0.1.0': {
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
} as const satisfies Readonly<Record<ReleaseVersion, ReleaseText>>;
