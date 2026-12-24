import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

function parseCssBlock(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (!match) {
    throw new Error(`Could not find CSS block for selector "${selector}"`);
  }
  const vars: Record<string, string> = {};
  for (const m of match[1]!.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[m[1]!] = m[2]!.trim();
  }
  return vars;
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  if (clean.length !== 6) {
    throw new Error(`Expected 6-digit hex color, got "${hex}"`);
  }
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('Theme colour contrast (WCAG AA >= 4.5:1)', () => {
  const cssPath = path.resolve(__dirname, '../../src/renderer/styles.css');
  const css = fs.readFileSync(cssPath, 'utf8');
  const light = parseCssBlock(css, ':root');
  const dark = { ...light, ...parseCssBlock(css, "[data-theme='dark']") };

  const themes = [
    { name: 'light', vars: light },
    { name: 'dark', vars: dark },
  ] as const;

  for (const { name, vars } of themes) {
    describe(`${name} theme`, () => {
      it('meets 4.5:1 for white text on primary and hovered primary buttons', () => {
        expect(contrastRatio('#ffffff', vars['--accent']!)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio('#ffffff', vars['--accent-hover']!)).toBeGreaterThanOrEqual(4.5);
      });

      it('meets 4.5:1 for danger button text and hovered danger fill', () => {
        expect(contrastRatio(vars['--danger-text']!, vars['--danger-soft']!)).toBeGreaterThanOrEqual(
          4.5
        );
        expect(contrastRatio(vars['--danger-text']!, vars['--surface']!)).toBeGreaterThanOrEqual(
          4.5
        );
        expect(contrastRatio('#ffffff', vars['--danger']!)).toBeGreaterThanOrEqual(4.5);
      });

      it('meets 4.5:1 for accent text on accent-soft (timer, Clean badge, active buttons)', () => {
        expect(contrastRatio(vars['--accent-text']!, vars['--accent-soft']!)).toBeGreaterThanOrEqual(
          4.5
        );
        expect(contrastRatio(vars['--accent-text']!, vars['--surface']!)).toBeGreaterThanOrEqual(
          4.5
        );
      });

      it('meets 4.5:1 for segmented control active text on the selected thumb', () => {
        const thumbBg = name === 'dark' ? vars['--border']! : vars['--surface']!;
        expect(contrastRatio(vars['--accent-text']!, thumbBg)).toBeGreaterThanOrEqual(4.5);
      });

      it('meets 3:1 for focus outlines on surfaces, tracks, and selected segmented thumbs', () => {
        const thumbBg = name === 'dark' ? vars['--border']! : vars['--surface']!;
        expect(contrastRatio(vars['--accent-text']!, vars['--surface']!)).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(vars['--accent-text']!, vars['--surface-alt']!)).toBeGreaterThanOrEqual(
          3
        );
        expect(contrastRatio(vars['--accent-text']!, thumbBg)).toBeGreaterThanOrEqual(3);
      });
    });
  }
});
