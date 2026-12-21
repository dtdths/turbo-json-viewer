/**
 * view/about/release-catalog — 版本与更新说明的关系 + locale 懒加载（候选 05 / ADR-0008 修订）。
 *
 * 不依赖 DOM：`currentVersion` 由装配处注入（manifest / 构建注入的品牌文本）；
 * 版本可用性只看 `shared/release-notes` 的唯一清单；正文仍按 locale 动态 import，
 * 不进入首屏 page.js。
 */
import {
  RELEASE_VERSIONS,
  type ReleaseEntry,
  type ReleaseText,
  type ReleaseVersion,
} from '../../shared/release-notes';

export { RELEASE_VERSIONS, type ReleaseVersion };

const VERSION_SET: ReadonlySet<string> = new Set(RELEASE_VERSIONS);

/** 该版本是否配置了可展示的更新说明（同步判断，不加载正文）。 */
export function hasReleaseNotes(version: string): version is ReleaseVersion {
  return VERSION_SET.has(version);
}

export interface ReleaseCatalog {
  /** 当前扩展版本；装配时注入（不在 catalog 里读 DOM / manifest）。 */
  readonly currentVersion: string;
  hasReleaseNotes(version: string): version is ReleaseVersion;
  /** 按 locale 懒加载发布说明（未知 locale 回退英文，返回按版本清单排序）。 */
  loadReleases(locale: string): Promise<readonly ReleaseEntry[]>;
}

export interface ReleaseCatalogOptions {
  /** 测试 / 其他入口注入；缺省按 locale 动态 import i18n 数据。 */
  loadReleases?: (locale: string) => Promise<readonly ReleaseEntry[]>;
}

export function createReleaseCatalog(
  currentVersion: string,
  options: ReleaseCatalogOptions = {},
): ReleaseCatalog {
  return {
    currentVersion,
    hasReleaseNotes,
    loadReleases: options.loadReleases ?? loadLocaleReleases,
  };
}

async function loadLocaleReleases(locale: string): Promise<readonly ReleaseEntry[]> {
  const table: Readonly<Record<ReleaseVersion, ReleaseText>> =
    locale === 'zh-CN'
      ? (await import('../../i18n/messages/zh-CN/releases')).releases
      : (await import('../../i18n/messages/en/releases')).releases;
  return RELEASE_VERSIONS.map((version) => ({ version, ...table[version] }));
}
