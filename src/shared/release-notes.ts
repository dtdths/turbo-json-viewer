/**
 * shared/release-notes — 发布说明的公共词汇（零依赖）。
 *
 * `RELEASE_VERSIONS` 是唯一版本清单；两种 locale 的 release 数据用
 * `Record<ReleaseVersion, ReleaseText>` 全覆盖（缺少新版本文案会编译失败）。
 * 真正的「版本是否可提示 + locale 懒加载」策略在 `view/about/release-catalog`。
 */
export const RELEASE_VERSIONS = ['0.3.0', '0.2.0', '0.1.0'] as const;

export type ReleaseVersion = (typeof RELEASE_VERSIONS)[number];

export interface ReleaseHighlight {
  readonly title: string;
  readonly detail: string;
}

export interface ReleaseText {
  readonly date: string;
  readonly summary: string;
  readonly highlights: readonly ReleaseHighlight[];
}

export interface ReleaseEntry extends ReleaseText {
  readonly version: ReleaseVersion;
}
