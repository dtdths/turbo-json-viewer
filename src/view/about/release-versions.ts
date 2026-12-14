/**
 * view/about/release-versions — 已配置「更新说明」亮点的版本号集合（ADR-0033 §2.2）。
 *
 * 刻意与正文词条拆分：app/main 启动时只引入此极小清单做 O(1) 判断，
 * 真正需要弹出更新说明时才懒加载 about-modal 与双语 releases 文本。
 */
export const RELEASE_VERSIONS = ['0.2.0', '0.1.0'] as const;

export type ReleaseVersion = (typeof RELEASE_VERSIONS)[number];

const VERSION_SET: ReadonlySet<string> = new Set(RELEASE_VERSIONS);

export function hasReleaseNotes(version: string): version is ReleaseVersion {
  return VERSION_SET.has(version);
}
