/**
 * 新手导览控制器（ADR-0032）：
 * 懒加载挂载，管理聚光灯遮罩、气泡定位、键盘导航（←/→/Esc）与退出收尾。
 */
import { t } from '../../i18n';
import { computeTourLayout, renderStepSvg, TOUR_STEPS } from './tour-steps';

export type TourEndReason = 'done' | 'skip' | 'abort';

export interface TourHost {
  setPanel(panel: 'doc' | 'search' | 'expression'): void;
  setViewMode(mode: 'tree' | 'raw'): void;
  onEnd(reason: TourEndReason): void;
}

export interface OnboardingTourController {
  start(initialIndex?: number): void;
  stop(reason?: TourEndReason): void;
  isActive(): boolean;
  refreshLocale(): void;
}

export function createOnboardingTour(host: TourHost): OnboardingTourController {
  let active = false;
  let stepIndex = 0;
  let root: HTMLDivElement | null = null;
  let spotlightEl: HTMLDivElement | null = null;
  let popoverEl: HTMLDivElement | null = null;
  let stageEl: HTMLDivElement | null = null;
  let counterEl: HTMLSpanElement | null = null;
  let dotsEl: HTMLDivElement | null = null;
  let titleEl: HTMLHeadingElement | null = null;
  let descEl: HTMLParagraphElement | null = null;
  let skipBtn: HTMLButtonElement | null = null;
  let prevBtn: HTMLButtonElement | null = null;
  let nextBtn: HTMLButtonElement | null = null;

  function ensureMounted(): void {
    if (root) return;
    root = document.createElement('div');
    root.className = 'tour-layer';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.hidden = true;
    root.innerHTML = `
      <div class="tour-backdrop"></div>
      <div class="tour-spotlight"></div>
      <div class="tour-popover" tabindex="-1">
        <div class="tour-stage"></div>
        <div class="tour-content">
          <div class="tour-meta">
            <span class="tour-counter"></span>
            <div class="tour-dots"></div>
          </div>
          <h3 class="tour-title"></h3>
          <p class="tour-desc"></p>
        </div>
        <div class="tour-footer">
          <button class="tour-skip" type="button"></button>
          <div class="tour-nav">
            <button class="btn tour-prev" type="button"></button>
            <button class="btn btn--primary tour-next" type="button"></button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(root);

    spotlightEl = root.querySelector('.tour-spotlight');
    popoverEl = root.querySelector('.tour-popover');
    stageEl = root.querySelector('.tour-stage');
    counterEl = root.querySelector('.tour-counter');
    dotsEl = root.querySelector('.tour-dots');
    titleEl = root.querySelector('.tour-title');
    descEl = root.querySelector('.tour-desc');
    skipBtn = root.querySelector('.tour-skip');
    prevBtn = root.querySelector('.tour-prev');
    nextBtn = root.querySelector('.tour-next');

    root.querySelector('.tour-backdrop')?.addEventListener('click', () => stop('skip'));
    skipBtn?.addEventListener('click', () => stop('skip'));
    prevBtn?.addEventListener('click', () => {
      if (stepIndex > 0) {
        stepIndex -= 1;
        renderStep();
      }
    });
    nextBtn?.addEventListener('click', () => {
      if (stepIndex < TOUR_STEPS.length - 1) {
        stepIndex += 1;
        renderStep();
      } else {
        stop('done');
      }
    });
  }

  function position(): void {
    if (!active || !spotlightEl || !popoverEl) return;
    const spec = TOUR_STEPS[stepIndex];
    const target = document.querySelector<HTMLElement>(spec.targetSelector);
    if (!target) return;
    const rect = target.getBoundingClientRect();
    const popRect = popoverEl.getBoundingClientRect();
    const layout = computeTourLayout(
      { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
      { width: window.innerWidth, height: window.innerHeight },
      spec.id,
      spec.placement,
      { width: popRect.width || 360, height: popRect.height || 318 },
    );

    spotlightEl.style.top = `${layout.spotlight.top}px`;
    spotlightEl.style.left = `${layout.spotlight.left}px`;
    spotlightEl.style.width = `${layout.spotlight.width}px`;
    spotlightEl.style.height = `${layout.spotlight.height}px`;
    popoverEl.style.top = `${layout.popover.top}px`;
    popoverEl.style.left = `${layout.popover.left}px`;
  }

  function renderStep(): void {
    if (!root || !stageEl || !counterEl || !dotsEl || !titleEl || !descEl || !skipBtn || !prevBtn || !nextBtn) return;
    const spec = TOUR_STEPS[stepIndex];

    // 切步只自动展开目标面板，不发 Worker 查询（ADR-0032 §3）
    host.setPanel(spec.panel);

    root.setAttribute('aria-label', t('view.onboarding.dialog'));
    stageEl.innerHTML = renderStepSvg(spec.id);
    counterEl.textContent = `${stepIndex + 1} / ${TOUR_STEPS.length}`;
    dotsEl.innerHTML = TOUR_STEPS.map(
      (_, idx) => `<span class="tour-dot${idx === stepIndex ? ' is-active' : ''}"></span>`,
    ).join('');
    titleEl.textContent = t(spec.titleKey);
    descEl.textContent = t(spec.descKey);
    skipBtn.textContent = t('view.onboarding.skip');
    prevBtn.textContent = t('view.onboarding.prev');
    prevBtn.hidden = stepIndex === 0;
    nextBtn.textContent =
      stepIndex === TOUR_STEPS.length - 1 ? t('view.onboarding.done') : t('view.onboarding.next');

    requestAnimationFrame(() => position());
  }

  function onKeyDown(e: KeyboardEvent): void {
    if (!active) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      stop('skip');
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (stepIndex < TOUR_STEPS.length - 1) {
        stepIndex += 1;
        renderStep();
      } else {
        stop('done');
      }
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (stepIndex > 0) {
        stepIndex -= 1;
        renderStep();
      }
    }
  }

  function onResize(): void {
    if (active) position();
  }

  function start(initialIndex = 0): void {
    ensureMounted();
    stepIndex = Math.min(Math.max(0, initialIndex), TOUR_STEPS.length - 1);
    if (!active) {
      active = true;
      window.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('resize', onResize);
    }
    host.setViewMode('tree');
    if (root) root.hidden = false;
    renderStep();
    popoverEl?.focus();
  }

  function stop(reason: TourEndReason = 'skip'): void {
    if (!active) return;
    active = false;
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('resize', onResize);
    if (root) root.hidden = true;
    // 正常完成时收尾回到干净的树视图并收起左面板（ADR-0032 §5）
    if (reason === 'done') {
      host.setViewMode('tree');
      host.setPanel('doc');
    }
    host.onEnd(reason);
  }

  function refreshLocale(): void {
    if (active) renderStep();
  }

  return {
    start,
    stop,
    isActive: () => active,
    refreshLocale,
  };
}
