/**
 * tests/unit/view/release-catalog — 版本与更新说明的关系、locale 懒加载与版本来源守护
 * （候选 05 / ADR-0008 修订 2026-12-21）。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  RELEASE_VERSIONS,
  createReleaseCatalog,
  hasReleaseNotes,
} from '../../../src/view/about/release-catalog';
import type { ReleaseEntry } from '../../../src/shared/release-notes';
import { releases as enReleases } from '../../../src/i18n/messages/en/releases';
import { releases as zhReleases } from '../../../src/i18n/messages/zh-CN/releases';

const ROOT = path.resolve(import.meta.dirname, '../../..');

describe('view/about/release-catalog', () => {
  it('currentVersion 由装配注入；版本可用性只看唯一清单', () => {
    const catalog = createReleaseCatalog('9.9.9');
    expect(catalog.currentVersion).toBe('9.9.9');
    for (const version of RELEASE_VERSIONS) expect(catalog.hasReleaseNotes(version)).toBe(true);
    expect(catalog.hasReleaseNotes('0.2.1-hotfix')).toBe(false);
    expect(hasReleaseNotes('0.2.0')).toBe(true);
    expect(hasReleaseNotes('')).toBe(false);
  });

  it('默认 loader 按 locale 懒加载，并按版本清单顺序组成 entries；未知 locale 回落英文', async () => {
    const catalog = createReleaseCatalog('0.2.0');
    const en = await catalog.loadReleases('en-US');
    const zh = await catalog.loadReleases('zh-CN');
    expect(en.map((entry) => entry.version)).toEqual([...RELEASE_VERSIONS]);
    expect(zh.map((entry) => entry.version)).toEqual([...RELEASE_VERSIONS]);

    for (const version of RELEASE_VERSIONS) {
      const enEntry = en.find((entry) => entry.version === version)!;
      const zhEntry = zh.find((entry) => entry.version === version)!;
      expect(enEntry.date).toBe(enReleases[version].date);
      expect(zhEntry.date).toBe(zhReleases[version].date);
      expect(enEntry.summary).toBe(enReleases[version].summary);
      expect(zhEntry.summary).toBe(zhReleases[version].summary);
      expect(enEntry.highlights).toEqual(enReleases[version].highlights);
      expect(zhEntry.highlights).toEqual(zhReleases[version].highlights);
    }
    expect(en[0]!.summary).not.toBe(zh[0]!.summary);

    const fallback = await catalog.loadReleases('fr-FR');
    expect(fallback).toEqual(en);
  });

  it('可注入测试 loader（about modal 单测走这条口）', async () => {
    const entries: ReleaseEntry[] = [
      {
        version: '0.2.0',
        date: '2026-12-14',
        summary: 'injected',
        highlights: [],
      },
    ];
    const load = async (): Promise<readonly ReleaseEntry[]> => entries;
    const catalog = createReleaseCatalog('0.2.0', { loadReleases: load });
    expect(await catalog.loadReleases('en-US')).toBe(entries);
  });

  it('manifest / package 同版本，页面 brand 只留构建期占位符（版本来源一条线）', () => {
    const manifest = JSON.parse(
      readFileSync(path.join(ROOT, 'src/app/manifest.json'), 'utf8'),
    ) as { version: string };
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      version: string;
    };
    expect(manifest.version).toBe(pkg.version);
    expect(readFileSync(path.join(ROOT, 'src/app/page.html'), 'utf8')).toContain(
      '{{TJV_VERSION}}',
    );
  });
});
