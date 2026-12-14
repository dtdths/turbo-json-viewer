/**
 * view/about/about-config — 关于弹窗的静态配置与赞助预留位（ADR-0033 §2.3）。
 *
 * 后续开放赞助时，只需向 `DEFAULT_ABOUT_CONFIG.sponsor` 填入外链或本地打包的
 * 二维码图片路径（如 `./icons/sponsor-wechat.png`，严禁外网图片 URL），
 * UI 会在非空时自动展示赞助区块。
 */
export interface SponsorLink {
  readonly label: string;
  readonly url: string;
}

export interface SponsorQrCode {
  readonly label: string;
  /** 本地静态打包路径（严守无外网图片请求） */
  readonly imageSrc: string;
  readonly alt: string;
}

export interface SponsorConfig {
  readonly links: readonly SponsorLink[];
  readonly qrCodes: readonly SponsorQrCode[];
}

export interface AboutConfig {
  readonly authorName: string;
  readonly authorUrl: string;
  readonly repoUrl: string;
  readonly issuesUrl: string;
  readonly sponsor: SponsorConfig;
}

export const DEFAULT_ABOUT_CONFIG: AboutConfig = {
  authorName: 'dtdths',
  authorUrl: 'https://github.com/dtdths',
  repoUrl: 'https://github.com/dtdths/turbo-json-viewer',
  issuesUrl: 'https://github.com/dtdths/turbo-json-viewer/issues',
  sponsor: {
    links: [],
    qrCodes: [],
  },
};

export function hasSponsorContent(sponsor: SponsorConfig): boolean {
  return sponsor.links.length > 0 || sponsor.qrCodes.length > 0;
}
