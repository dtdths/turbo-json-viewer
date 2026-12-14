/**
 * view/about/about-modal — 「关于」与「更新日志」双标签居中弹窗（ADR-0033）。
 *
 * 特点：
 * - 懒加载模块，不进入首屏 page.js；
 * - 与 `.modal` 同源视觉语言，零 innerHTML（全部用 createElement / textContent）；
 * - 顶部双分段 Tab（「关于」/「更新日志」），支持升级自动弹出时高亮新版本；
 * - 切换语言时调用 `relabel()` 实时刷新文案与发布说明。
 */
import { currentLocale, t } from '../../i18n';
import type { ReleaseEntry } from '../../i18n/messages/en/releases';
import {
  DEFAULT_ABOUT_CONFIG,
  hasSponsorContent,
  type AboutConfig,
} from './about-config';

export type AboutTab = 'about' | 'changelog';

export interface AboutOpenOptions {
  tab?: AboutTab;
  /** 升级弹窗时传入当前版本号，在对应版本卡片展示 NEW 徽标与专属标题 */
  highlightVersion?: string;
}

export interface AboutModalOptions {
  version: string;
  config?: AboutConfig;
  /** 可注入测试用的发布说明加载器；缺省按当前语言懒加载 */
  loadReleases?: (locale: string) => Promise<readonly ReleaseEntry[]>;
  onClose?: () => void;
}

export interface AboutModalController {
  open(options?: AboutOpenOptions): Promise<void>;
  close(): void;
  isOpen(): boolean;
  relabel(): Promise<void>;
  destroy(): void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(
  viewBox: string,
  paths: readonly { tag: 'path' | 'circle' | 'rect'; attrs: Record<string, string> }[],
): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  for (const item of paths) {
    const node = document.createElementNS(SVG_NS, item.tag);
    for (const [k, v] of Object.entries(item.attrs)) node.setAttribute(k, v);
    svg.appendChild(node);
  }
  return svg;
}

function externalLinkIcon(): SVGSVGElement {
  return svgEl('0 0 16 16', [
    {
      tag: 'path',
      attrs: {
        d: 'M6.2 3.4H3.8a1.2 1.2 0 0 0-1.2 1.2v7.6a1.2 1.2 0 0 0 1.2 1.2h7.6a1.2 1.2 0 0 0 1.2-1.2V9.8M9.4 2.6h4v4M7.2 8.8l6.2-6.2',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '1.3',
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      },
    },
  ]);
}

function closeIcon(): SVGSVGElement {
  return svgEl('0 0 16 16', [
    {
      tag: 'path',
      attrs: {
        d: 'm4.6 4.6 6.8 6.8M11.4 4.6l-6.8 6.8',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': '1.35',
        'stroke-linecap': 'round',
      },
    },
  ]);
}

async function defaultLoadReleases(locale: string): Promise<readonly ReleaseEntry[]> {
  if (locale === 'zh-CN') {
    const mod = await import('../../i18n/messages/zh-CN/releases');
    return mod.releases;
  }
  const mod = await import('../../i18n/messages/en/releases');
  return mod.releases;
}

function externalAnchor(label: string, href: string, extraClass = ''): HTMLAnchorElement {
  const a = document.createElement('a');
  a.className = extraClass ? `about-link ${extraClass}` : 'about-link';
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  const span = document.createElement('span');
  span.textContent = label;
  a.append(span, externalLinkIcon());
  return a;
}

export function createAboutModal(opts: AboutModalOptions): AboutModalController {
  const config = opts.config ?? DEFAULT_ABOUT_CONFIG;
  const loadReleases = opts.loadReleases ?? defaultLoadReleases;

  let opened = false;
  let activeTab: AboutTab = 'about';
  let highlightVersion: string | undefined;
  let releasesCache: readonly ReleaseEntry[] = [];
  let cachedLocale = '';
  let lastFocused: HTMLElement | null = null;
  let destroyed = false;

  const root = document.createElement('div');
  root.className = 'modal about-modal';
  root.id = 'aboutModal';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.hidden = true;

  const backdrop = document.createElement('div');
  backdrop.className = 'modal__backdrop';
  backdrop.addEventListener('click', () => close());

  const panel = document.createElement('div');
  panel.className = 'modal__panel about-modal__panel';
  panel.tabIndex = -1;

  // Header: title + tab switcher + close
  const head = document.createElement('header');
  head.className = 'modal__head about-modal__head';

  const title = document.createElement('h2');
  title.className = 'modal__title about-modal__title';
  title.id = 'aboutModalTitle';
  root.setAttribute('aria-labelledby', title.id);

  const versionTag = document.createElement('span');
  versionTag.className = 'modal__kind about-modal__ver';
  versionTag.textContent = `v${opts.version}`;

  const tabs = document.createElement('div');
  tabs.className = 'segmented about-modal__tabs';
  tabs.setAttribute('role', 'tablist');

  const tabAboutBtn = document.createElement('button');
  tabAboutBtn.type = 'button';
  tabAboutBtn.className = 'segmented__btn';
  tabAboutBtn.setAttribute('role', 'tab');
  tabAboutBtn.dataset.aboutTab = 'about';

  const tabChangelogBtn = document.createElement('button');
  tabChangelogBtn.type = 'button';
  tabChangelogBtn.className = 'segmented__btn';
  tabChangelogBtn.setAttribute('role', 'tab');
  tabChangelogBtn.dataset.aboutTab = 'changelog';

  tabs.append(tabAboutBtn, tabChangelogBtn);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'iconbtn modal__close';
  closeBtn.appendChild(closeIcon());
  closeBtn.addEventListener('click', () => close());

  head.append(title, versionTag, tabs, closeBtn);

  // Body
  const body = document.createElement('div');
  body.className = 'about-modal__body';

  // Footer
  const foot = document.createElement('footer');
  foot.className = 'modal__foot about-modal__foot';

  const footSpacer = document.createElement('span');
  footSpacer.className = 'modal__spacer';

  const gotItBtn = document.createElement('button');
  gotItBtn.type = 'button';
  gotItBtn.className = 'btn btn--primary';
  gotItBtn.addEventListener('click', () => close());

  foot.append(footSpacer, gotItBtn);
  panel.append(head, body, foot);
  root.append(backdrop, panel);

  tabAboutBtn.addEventListener('click', () => {
    if (activeTab === 'about') return;
    activeTab = 'about';
    render();
  });

  tabChangelogBtn.addEventListener('click', () => {
    if (activeTab === 'changelog') return;
    activeTab = 'changelog';
    void ensureReleases().then(() => {
      if (opened) render();
    });
  });

  const onKeyDown = (e: KeyboardEvent): void => {
    if (!opened) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  async function ensureReleases(force = false): Promise<void> {
    const locale = currentLocale();
    if (!force && cachedLocale === locale && releasesCache.length > 0) return;
    releasesCache = await loadReleases(locale);
    cachedLocale = locale;
  }

  function renderAboutPane(): HTMLElement {
    const pane = document.createElement('div');
    pane.className = 'about-pane';
    pane.setAttribute('role', 'tabpanel');

    // Hero card
    const hero = document.createElement('div');
    hero.className = 'about-hero';
    const heroName = document.createElement('div');
    heroName.className = 'about-hero__name';
    heroName.textContent = 'Turbo JSON Viewer';
    const heroTagline = document.createElement('p');
    heroTagline.className = 'about-hero__tagline';
    heroTagline.textContent = t('view.about.tagline');
    const thanks = document.createElement('p');
    thanks.className = 'about-hero__thanks';
    thanks.textContent = t('view.about.thanks');
    hero.append(heroName, heroTagline, thanks);

    // Author row
    const authorSec = document.createElement('section');
    authorSec.className = 'about-section';
    const authorHead = document.createElement('div');
    authorHead.className = 'about-section__label';
    authorHead.textContent = t('view.about.authorLabel');
    const authorCard = document.createElement('div');
    authorCard.className = 'about-author';
    authorCard.appendChild(externalAnchor(config.authorName, config.authorUrl, 'about-link--inline'));
    authorSec.append(authorHead, authorCard);

    // Links & Feedback
    const linksSec = document.createElement('section');
    linksSec.className = 'about-section';
    const linksHead = document.createElement('div');
    linksHead.className = 'about-section__label';
    linksHead.textContent = t('view.about.linksLabel');
    const linksGrid = document.createElement('div');
    linksGrid.className = 'about-links';
    linksGrid.append(
      externalAnchor(t('view.about.feedback'), config.issuesUrl, 'about-link--primary'),
      externalAnchor(t('view.about.repo'), config.repoUrl),
    );
    linksSec.append(linksHead, linksGrid);

    pane.append(hero, authorSec, linksSec);

    // Sponsor section (config-driven: hidden when empty)
    if (hasSponsorContent(config.sponsor)) {
      const sponsorSec = document.createElement('section');
      sponsorSec.className = 'about-section about-sponsor';
      const sponsorHead = document.createElement('div');
      sponsorHead.className = 'about-section__label';
      sponsorHead.textContent = t('view.about.sponsorLabel');
      const sponsorNote = document.createElement('p');
      sponsorNote.className = 'about-sponsor__note';
      sponsorNote.textContent = t('view.about.sponsorNote');
      sponsorSec.append(sponsorHead, sponsorNote);

      if (config.sponsor.links.length > 0) {
        const sLinks = document.createElement('div');
        sLinks.className = 'about-links';
        for (const item of config.sponsor.links) {
          sLinks.appendChild(externalAnchor(item.label, item.url));
        }
        sponsorSec.appendChild(sLinks);
      }

      if (config.sponsor.qrCodes.length > 0) {
        const qrGrid = document.createElement('div');
        qrGrid.className = 'about-qr-grid';
        for (const qr of config.sponsor.qrCodes) {
          const card = document.createElement('figure');
          card.className = 'about-qr';
          const img = document.createElement('img');
          img.className = 'about-qr__img';
          img.src = qr.imageSrc;
          img.alt = qr.alt;
          const cap = document.createElement('figcaption');
          cap.className = 'about-qr__label';
          cap.textContent = qr.label;
          card.append(img, cap);
          qrGrid.appendChild(card);
        }
        sponsorSec.appendChild(qrGrid);
      }

      pane.appendChild(sponsorSec);
    }

    return pane;
  }

  function renderChangelogPane(): HTMLElement {
    const pane = document.createElement('div');
    pane.className = 'changelog-pane';
    pane.setAttribute('role', 'tabpanel');

    for (const entry of releasesCache) {
      const isHighlighted = highlightVersion !== undefined && entry.version === highlightVersion;
      const card = document.createElement('article');
      card.className = isHighlighted ? 'release-card is-highlighted' : 'release-card';
      card.dataset.version = entry.version;

      const cardHead = document.createElement('header');
      cardHead.className = 'release-card__head';

      const ver = document.createElement('span');
      ver.className = 'release-card__ver';
      ver.textContent = `v${entry.version}`;
      cardHead.appendChild(ver);

      if (isHighlighted) {
        const badge = document.createElement('span');
        badge.className = 'release-card__badge';
        badge.textContent = t('view.about.newBadge');
        cardHead.appendChild(badge);
      }

      const date = document.createElement('span');
      date.className = 'release-card__date';
      date.textContent = entry.date;
      cardHead.appendChild(date);

      const summary = document.createElement('p');
      summary.className = 'release-card__summary';
      summary.textContent = entry.summary;

      const list = document.createElement('ul');
      list.className = 'release-card__list';
      for (const h of entry.highlights) {
        const li = document.createElement('li');
        li.className = 'release-card__item';
        const strong = document.createElement('strong');
        strong.className = 'release-card__item-title';
        strong.textContent = h.title;
        const desc = document.createElement('span');
        desc.className = 'release-card__item-detail';
        desc.textContent = h.detail;
        li.append(strong, desc);
        list.appendChild(li);
      }

      card.append(cardHead, summary, list);
      pane.appendChild(card);
    }

    return pane;
  }

  function render(): void {
    const isWhatsNewMode = activeTab === 'changelog' && highlightVersion !== undefined;
    title.textContent = isWhatsNewMode
      ? t('view.about.whatsNewTitle', { version: highlightVersion! })
      : t('view.about.dialogLabel');
    root.setAttribute('aria-label', title.textContent);
    closeBtn.setAttribute('aria-label', t('view.about.close'));
    tabAboutBtn.textContent = t('view.about.tabAbout');
    tabChangelogBtn.textContent = t('view.about.tabChangelog');
    gotItBtn.textContent = t('view.about.footerGotIt');

    tabAboutBtn.classList.toggle('is-active', activeTab === 'about');
    tabAboutBtn.setAttribute('aria-selected', activeTab === 'about' ? 'true' : 'false');
    tabChangelogBtn.classList.toggle('is-active', activeTab === 'changelog');
    tabChangelogBtn.setAttribute('aria-selected', activeTab === 'changelog' ? 'true' : 'false');

    body.replaceChildren(activeTab === 'about' ? renderAboutPane() : renderChangelogPane());
    body.scrollTop = 0;
  }

  async function open(options: AboutOpenOptions = {}): Promise<void> {
    if (destroyed) return;
    if (!root.isConnected) document.body.appendChild(root);
    if (!opened) {
      lastFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      document.addEventListener('keydown', onKeyDown, true);
    }
    activeTab = options.tab ?? 'about';
    highlightVersion = options.highlightVersion;
    if (activeTab === 'changelog') {
      await ensureReleases();
    }
    opened = true;
    root.hidden = false;
    render();
    panel.focus();
  }

  function close(): void {
    if (!opened) return;
    opened = false;
    root.hidden = true;
    document.removeEventListener('keydown', onKeyDown, true);
    const restore = lastFocused;
    lastFocused = null;
    if (restore && restore.isConnected) restore.focus();
    opts.onClose?.();
  }

  async function relabel(): Promise<void> {
    if (destroyed || !opened) return;
    if (activeTab === 'changelog') {
      await ensureReleases(true);
    }
    render();
  }

  function destroy(): void {
    if (destroyed) return;
    close();
    destroyed = true;
    root.remove();
  }

  return {
    open,
    close,
    isOpen: () => opened,
    relabel,
    destroy,
  };
}
