import { describe, expect, it } from 'vitest';
import { SAMPLE_DOC_JSON, SAMPLE_DOC_NAME } from '../../../src/view/onboarding/sample-doc';
import { computeTourLayout, renderStepSvg, TOUR_STEPS } from '../../../src/view/onboarding/tour-steps';
import { normalizeUiState } from '../../../src/viewmodel/settings-state';
import { parseLossless } from '../../../src/core/lossless-json';
import { initI18n, setLocalePref, t } from '../../../src/i18n';

describe('onboarding sample document (ADR-0032)', () => {
  it('parses cleanly with lossless 64-bit BigInt IDs', () => {
    expect(SAMPLE_DOC_NAME).toBe('sample-orders.json');
    const parsed = parseLossless(SAMPLE_DOC_JSON) as {
      request_id: unknown;
      orders: Array<{ order_id: unknown; total: number }>;
    };
    expect(typeof parsed.request_id).toBe('bigint');
    expect(parsed.request_id).toBe(297532588187238660n);
    expect(parsed.orders.length).toBeGreaterThanOrEqual(5);
    expect(typeof parsed.orders[0].order_id).toBe('bigint');
  });
});

describe('onboarding tour steps, i18n copy & SVG schematics', () => {
  it('provides 5 steps with complete bilingual copy and non-empty SVG animations', async () => {
    expect(TOUR_STEPS).toHaveLength(5);
    await initI18n('en-US');
    for (const lang of ['en-US', 'zh-CN'] as const) {
      await setLocalePref(lang);
      expect(t('view.onboarding.dialog').length).toBeGreaterThan(0);
      for (const step of TOUR_STEPS) {
        expect(t(step.titleKey).length).toBeGreaterThan(0);
        expect(t(step.descKey).length).toBeGreaterThan(0);
        const svg = renderStepSvg(step.id);
        expect(svg).toContain('<svg');
        expect(svg).toContain('</svg>');
      }
    }
  });

  it('clamps and flips popover inside narrow viewports without overflow', () => {
    const viewport = { width: 420, height: 500 };
    const popSize = { width: 360, height: 318 };

    const layout = computeTourLayout(
      { top: 430, left: 300, width: 100, height: 36 },
      viewport,
      'import',
      'bottom',
      popSize,
    );
    expect(layout.popover.left).toBeGreaterThanOrEqual(16);
    expect(layout.popover.left + popSize.width).toBeLessThanOrEqual(viewport.width - 16);
    expect(layout.popover.top).toBeGreaterThanOrEqual(16);
    expect(layout.popover.top + popSize.height).toBeLessThanOrEqual(viewport.height - 16);
  });
});

describe('onboarding persistence in UiState (tjv.ui.v1)', () => {
  it('defaults onboardingDone to false and validates boolean values', () => {
    expect(normalizeUiState(undefined).onboardingDone).toBe(false);
    expect(normalizeUiState({ onboardingDone: 'yes' }).onboardingDone).toBe(false);
    expect(normalizeUiState({ onboardingDone: true }).onboardingDone).toBe(true);
  });
});
