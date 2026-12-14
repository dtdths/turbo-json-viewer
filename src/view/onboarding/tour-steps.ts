/**
 * 新手导览步骤定义、纯 CSS/SVG 示意动画与弹窗定位算法（ADR-0032）。
 * 所有文案统一走 i18n 词条层（ADR-0026），无内联中文；整体随导览模块懒加载。
 */
import { t, type MessageKey } from '../../i18n';

export type TourStepId = 'tree' | 'search' | 'expr' | 'raw' | 'import';
export type TourPlacement = 'right' | 'bottom';

export interface TourStepSpec {
  readonly id: TourStepId;
  readonly targetSelector: string;
  readonly panel: 'doc' | 'search' | 'expression';
  readonly placement: TourPlacement;
  readonly titleKey: MessageKey;
  readonly descKey: MessageKey;
}

export const TOUR_STEPS: readonly TourStepSpec[] = [
  {
    id: 'tree',
    targetSelector: '#tree',
    panel: 'doc',
    placement: 'right',
    titleKey: 'view.onboarding.step.tree.title',
    descKey: 'view.onboarding.step.tree.desc',
  },
  {
    id: 'search',
    targetSelector: '#leftPanel',
    panel: 'search',
    placement: 'right',
    titleKey: 'view.onboarding.step.search.title',
    descKey: 'view.onboarding.step.search.desc',
  },
  {
    id: 'expr',
    targetSelector: '#leftPanel',
    panel: 'expression',
    placement: 'right',
    titleKey: 'view.onboarding.step.expr.title',
    descKey: 'view.onboarding.step.expr.desc',
  },
  {
    id: 'raw',
    targetSelector: '#viewSwitchGroup',
    panel: 'doc',
    placement: 'bottom',
    titleKey: 'view.onboarding.step.raw.title',
    descKey: 'view.onboarding.step.raw.desc',
  },
  {
    id: 'import',
    targetSelector: '#importBtn',
    panel: 'doc',
    placement: 'bottom',
    titleKey: 'view.onboarding.step.import.title',
    descKey: 'view.onboarding.step.import.desc',
  },
];

export interface RectBox {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

export interface PopoverLayout {
  readonly spotlight: RectBox;
  readonly popover: { readonly top: number; readonly left: number };
}

/**
 * 纯几何定位：根据目标框、视口尺寸与偏好方位计算聚光灯与气泡坐标，
 * 自动翻转并钳制在视口安全边距内，窄屏不溢出（ADR-0032 §5）。
 */
export function computeTourLayout(
  targetRect: RectBox,
  viewport: { readonly width: number; readonly height: number },
  stepId: TourStepId,
  placement: TourPlacement,
  popSize: { readonly width: number; readonly height: number } = { width: 360, height: 318 },
): PopoverLayout {
  const pad = 6;
  const margin = 16;
  const sTop = Math.max(4, targetRect.top - pad);
  const sLeft = Math.max(4, targetRect.left - pad);
  const sWidth = Math.min(viewport.width - sLeft - 4, targetRect.width + pad * 2);
  const sHeight = Math.min(viewport.height - sTop - 4, targetRect.height + pad * 2);

  let pTop = sTop;
  let pLeft = sLeft + sWidth + margin;

  if (stepId === 'tree') {
    pLeft = Math.max(margin, viewport.width - popSize.width - 28);
    pTop = Math.max(margin, sTop + 20);
  } else if (placement === 'bottom' || pLeft + popSize.width > viewport.width - margin) {
    pTop = sTop + sHeight + 14;
    pLeft = sLeft + sWidth / 2 - popSize.width / 2;
    if (pTop + popSize.height > viewport.height - margin) {
      const aboveTop = sTop - popSize.height - 14;
      pTop = aboveTop >= margin ? aboveTop : viewport.height - popSize.height - margin;
    }
  }

  pLeft = Math.min(Math.max(margin, pLeft), Math.max(margin, viewport.width - popSize.width - margin));
  pTop = Math.min(Math.max(margin, pTop), Math.max(margin, viewport.height - popSize.height - margin));

  return {
    spotlight: { top: sTop, left: sLeft, width: Math.max(0, sWidth), height: Math.max(0, sHeight) },
    popover: { top: Math.round(pTop), left: Math.round(pLeft) },
  };
}

/** 5 步纯 CSS + 内联 SVG 线框微动画（复用 tokens.css 语义变量，支持深浅主题与 reduced-motion）。 */
export function renderStepSvg(id: TourStepId): string {
  if (id === 'tree') {
    return `<svg class="tour-svg" viewBox="0 0 320 132" aria-hidden="true">
      <rect x="12" y="10" width="296" height="112" rx="8" class="ts-panel"/>
      <rect x="18" y="22" width="284" height="22" rx="4" fill="var(--bg-selected)" class="ts1-hl"/>
      <text x="26" y="36" class="ts-key">▾ "meta":</text>
      <text x="86" y="36" class="ts-mono-muted">{ 5 }</text>
      <g class="ts1-act">
        <rect x="224" y="25" width="34" height="16" rx="4" class="ts-elev"/>
        <text x="231" y="36" class="ts-muted">${t('view.onboarding.svg.copy')}</text>
        <rect x="262" y="25" width="34" height="16" rx="4" fill="var(--accent-soft)" stroke="var(--accent-border)"/>
        <text x="268" y="36" class="ts-accent-text">✎ F2</text>
      </g>
      <text x="26" y="58" class="ts-key">"order_id":</text>
      <text x="90" y="58" class="ts-num">297532588187238660</text>
      <text x="26" y="80" class="ts-key">"customer":</text>
      <text x="94" y="80" class="ts-str">"Lin Chen"</text>
      <text x="26" y="102" class="ts-key">"orders":</text>
      <text x="84" y="102" class="ts-mono-muted">[ 5 ]</text>
      <g class="ts1-modal">
        <rect x="150" y="38" width="148" height="78" rx="7" class="ts-elev" stroke="var(--accent)"/>
        <rect x="155" y="43" width="138" height="16" rx="4" fill="var(--accent-soft)" class="ts1-mfocus"/>
        <text x="162" y="54" class="ts-text">${t('view.onboarding.svg.ctxCopy')}</text>
        <text x="162" y="71" class="ts-muted">${t('view.onboarding.svg.ctxSubtree')}</text>
        <text x="162" y="88" class="ts-accent-text">${t('view.onboarding.svg.ctxSort')}</text>
        <text x="162" y="105" class="ts-text">${t('view.onboarding.svg.ctxEdit')}</text>
      </g>
      <g class="ts1-cursor">
        <circle cx="0" cy="0" r="5" fill="var(--accent)" opacity="0.28"/>
        <circle cx="0" cy="0" r="2.5" fill="var(--accent)"/>
      </g>
    </svg>`;
  }

  if (id === 'search') {
    return `<svg class="tour-svg" viewBox="0 0 320 132" aria-hidden="true">
      <rect x="12" y="10" width="296" height="112" rx="8" class="ts-panel"/>
      <rect x="22" y="20" width="212" height="24" rx="5" class="ts-input" stroke="var(--accent)"/>
      <g class="ts2-query">
        <text x="30" y="35" class="ts-text ts-mono">.total</text>
      </g>
      <rect x="240" y="20" width="26" height="24" rx="5" class="ts-elev"/>
      <text x="247" y="35" class="ts-muted">.*</text>
      <rect x="270" y="20" width="28" height="24" rx="5" class="ts-elev"/>
      <text x="277" y="35" class="ts-muted">\\b</text>
      <g class="ts2-hit1">
        <rect x="22" y="52" width="276" height="20" rx="4" fill="var(--hit-bg)" stroke="var(--hit-border)"/>
      </g>
      <text x="30" y="65" class="ts-key">$.orders[0].total</text>
      <text x="256" y="65" class="ts-num">249.5</text>
      <g class="ts2-hit2">
        <rect x="22" y="75" width="276" height="20" rx="4" fill="var(--hit-bg)" stroke="var(--hit-border)"/>
      </g>
      <text x="30" y="88" class="ts-key">$.orders[2].total</text>
      <text x="256" y="88" class="ts-num">512.0</text>
      <text x="30" y="110" class="ts-mono-muted">$.orders[3].paid · false</text>
      <rect x="18" y="54" width="2.5" height="16" rx="1.5" class="ts-accent ts2-focus"/>
    </svg>`;
  }

  if (id === 'expr') {
    return `<svg class="tour-svg" viewBox="0 0 320 132" aria-hidden="true">
      <rect x="12" y="10" width="296" height="112" rx="8" class="ts-panel"/>
      <rect x="22" y="18" width="224" height="22" rx="5" class="ts-input" stroke="var(--accent-border)"/>
      <text x="29" y="32" class="ts-str">orders.filter(o =&gt; o.total &gt; 100)</text>
      <g class="ts3-run">
        <rect x="252" y="18" width="46" height="22" rx="5" class="ts-accent"/>
        <text x="263" y="32" class="ts-on-accent">${t('view.onboarding.svg.run')}</text>
      </g>
      <rect x="22" y="48" width="276" height="18" rx="4" fill="var(--bg-selected)"/>
      <text x="30" y="60" class="ts-key">[0] total:</text>
      <text x="92" y="60" class="ts-num">249.5</text>
      <text x="224" y="60" class="ts-accent-text ts3-origin">← $.orders[0]</text>
      <g class="ts3-drop">
        <rect x="22" y="69" width="276" height="18" rx="4" class="ts-input"/>
        <text x="30" y="81" class="ts-mono-muted">[1] total: 42.0 ${t('view.onboarding.svg.filtered')}</text>
      </g>
      <g class="ts3-keep">
        <rect x="22" y="90" width="276" height="18" rx="4" fill="var(--bg-selected)"/>
        <text x="30" y="102" class="ts-key">[2] total:</text>
        <text x="92" y="102" class="ts-num">512.0</text>
        <text x="224" y="102" class="ts-accent-text ts3-origin">← $.orders[2]</text>
      </g>
    </svg>`;
  }

  if (id === 'raw') {
    return `<svg class="tour-svg" viewBox="0 0 320 132" aria-hidden="true">
      <rect x="12" y="10" width="296" height="112" rx="8" class="ts-panel"/>
      <rect x="114" y="18" width="92" height="20" rx="5" class="ts-input"/>
      <rect x="116" y="20" width="44" height="16" rx="4" fill="var(--accent-soft)" stroke="var(--accent-border)" class="ts4-seg"/>
      <text x="128" y="31" class="ts-text">${t('view.onboarding.svg.tree')}</text>
      <text x="171" y="31" class="ts-text">${t('view.onboarding.svg.raw')}</text>
      <g class="ts4-tree">
        <rect x="22" y="48" width="276" height="64" rx="5" class="ts-input"/>
        <rect x="26" y="66" width="268" height="20" rx="4" fill="var(--bg-selected)" class="ts4-glow"/>
        <text x="34" y="61" class="ts-mono-muted">▾ {</text>
        <text x="44" y="79" class="ts-key">"order_id":</text>
        <text x="112" y="79" class="ts-num">900719925474099312</text>
        <text x="44" y="99" class="ts-key">"total":</text>
        <text x="92" y="99" class="ts-num">249.5</text>
      </g>
      <g class="ts4-raw">
        <rect x="22" y="48" width="276" height="64" rx="5" class="ts-input"/>
        <text x="30" y="62" class="ts-mono-muted">13  {</text>
        <rect x="26" y="68" width="268" height="20" rx="4" fill="var(--bg-selected)"/>
        <text x="30" y="81" class="ts-mono-muted">14</text>
        <text x="48" y="81" class="ts-key">"order_id":</text>
        <text x="114" y="81" class="ts-num">900719925474099312</text>
        <g class="ts4-jump">
          <rect x="238" y="70" width="52" height="16" rx="4" class="ts-accent"/>
          <text x="245" y="81" class="ts-on-accent">${t('view.onboarding.svg.jumpTree')}</text>
        </g>
        <text x="30" y="101" class="ts-mono-muted">15    "total": 249.5</text>
      </g>
    </svg>`;
  }

  return `<svg class="tour-svg" viewBox="0 0 320 132" aria-hidden="true">
    <rect x="12" y="10" width="296" height="112" rx="8" class="ts-panel"/>
    <rect x="18" y="16" width="84" height="18" rx="4" class="ts-elev"/>
    <text x="26" y="28" class="ts-mono-muted">sample.json</text>
    <g class="ts5-tab">
      <rect x="106" y="16" width="90" height="18" rx="4" fill="var(--accent-soft)" stroke="var(--accent)"/>
      <text x="114" y="28" class="ts-accent-text">pasted.json ×</text>
    </g>
    <g class="ts5-key">
      <rect x="24" y="46" width="44" height="24" rx="5" class="ts-elev" stroke="var(--accent-border)"/>
      <text x="35" y="62" class="ts-accent-text">⌘V</text>
    </g>
    <text x="22" y="86" class="ts-muted">${t('view.onboarding.svg.pasteHint')}</text>
    <text x="22" y="102" class="ts-muted">${t('view.onboarding.svg.selectionHint')}</text>
    <g class="ts5-confirm">
      <rect x="96" y="44" width="202" height="66" rx="7" class="ts-elev" stroke="var(--accent)"/>
      <text x="106" y="61" class="ts-text">${t('view.onboarding.svg.pendingTitle')}</text>
      <text x="260" y="61" class="ts-muted">14 KB</text>
      <rect x="128" y="76" width="66" height="22" rx="5" class="ts-panel"/>
      <text x="139" y="90" class="ts-muted">${t('view.onboarding.svg.replace')}</text>
      <rect x="200" y="76" width="88" height="22" rx="5" class="ts-accent"/>
      <text x="210" y="90" class="ts-on-accent">${t('view.onboarding.svg.newTab')}</text>
    </g>
  </svg>`;
}
