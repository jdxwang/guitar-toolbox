import { describe, expect, it } from 'vitest';
import {
  computeSinglePageScale,
  computeTwoPageScales,
  docPageToSongPage,
  formatPageIndicator,
  getAdjacentSongPagesToPrepare,
  getVisibleSongPages,
  songPageToDocPage,
  stepSongPage,
  stepZoom,
} from '../../src/core/pdfReader';

describe('pdfReader core logic', () => {
  it('maps between song pages and document pages within a songbook range (12-17)', () => {
    expect(songPageToDocPage(1, 12, 17)).toBe(12);
    expect(songPageToDocPage(6, 12, 17)).toBe(17);
    expect(songPageToDocPage(99, 12, 17)).toBe(17);
    expect(songPageToDocPage(0, 12, 17)).toBe(12);

    expect(docPageToSongPage(12, 12, 17)).toBe(1);
    expect(docPageToSongPage(15, 12, 17)).toBe(4);
    expect(docPageToSongPage(17, 12, 17)).toBe(6);
    expect(docPageToSongPage(5, 12, 17)).toBe(1);
    expect(docPageToSongPage(30, 12, 17)).toBe(6);
  });

  it('steps single page view and stops at boundaries', () => {
    expect(stepSongPage(1, 6, 'single', -1)).toBe(1);
    expect(stepSongPage(1, 6, 'single', 1)).toBe(2);
    expect(stepSongPage(5, 6, 'single', 1)).toBe(6);
    expect(stepSongPage(6, 6, 'single', 1)).toBe(6);
  });

  it('steps two-page view by 2 pages and handles odd page counts cleanly', () => {
    // 5-page song: spreads [1,2], [3,4], [5]
    expect(getVisibleSongPages(1, 5, 'two-page')).toEqual([1, 2]);
    expect(getVisibleSongPages(2, 5, 'two-page')).toEqual([1, 2]);
    expect(stepSongPage(1, 5, 'two-page', 1)).toBe(3);
    expect(getVisibleSongPages(3, 5, 'two-page')).toEqual([3, 4]);
    expect(stepSongPage(3, 5, 'two-page', 1)).toBe(5);
    expect(getVisibleSongPages(5, 5, 'two-page')).toEqual([5]);
    expect(stepSongPage(5, 5, 'two-page', 1)).toBe(5);
    expect(stepSongPage(5, 5, 'two-page', -1)).toBe(3);
    expect(stepSongPage(3, 5, 'two-page', -1)).toBe(1);
    expect(stepSongPage(1, 5, 'two-page', -1)).toBe(1);
  });

  it('formats page indicator strings cleanly', () => {
    expect(formatPageIndicator(2, 6, 'single')).toBe('Page 2 of 6');
    expect(formatPageIndicator(1, 6, 'two-page')).toBe('Pages 1–2 of 6');
    expect(formatPageIndicator(5, 5, 'two-page')).toBe('Page 5 of 5');
    expect(formatPageIndicator(3, 6, 'fit-width')).toBe('Page 3 of 6');
  });

  it('selects adjacent pages to prepare (next first, then previous)', () => {
    expect(getAdjacentSongPagesToPrepare(1, 6, 'single')).toEqual([2]);
    expect(getAdjacentSongPagesToPrepare(3, 6, 'single')).toEqual([4, 2]);
    expect(getAdjacentSongPagesToPrepare(1, 5, 'two-page')).toEqual([3, 4]);
    expect(getAdjacentSongPagesToPrepare(3, 5, 'two-page')).toEqual([5, 1, 2]);
  });

  it('computes scales for portrait, landscape, and mixed two-page spreads', () => {
    // Portrait page 600x800 in 1200x800 container -> fit-page = 1.0, fit-width = 2.0
    expect(computeSinglePageScale({ width: 600, height: 800 }, 1200, 800, 'fit-page', 1)).toBe(1);
    expect(computeSinglePageScale({ width: 600, height: 800 }, 1200, 800, 'fit-width', 1)).toBe(2);

    // Landscape page 1000x500 in 800x600 container -> fit-page constrained by width = 0.8
    expect(computeSinglePageScale({ width: 1000, height: 500 }, 800, 600, 'fit-page', 1)).toBe(0.8);

    // Mixed portrait (600x800) + landscape (1000x500) in 1616x800 with 16px gap -> scale = 1.0
    expect(
      computeTwoPageScales(
        { width: 600, height: 800 },
        { width: 1000, height: 500 },
        1616,
        800,
        16,
        'fit-page',
        1
      )
    ).toEqual([1, 1]);
  });

  it('steps zoom up and down along the zoom ladder', () => {
    expect(stepZoom(1.0, 1)).toBe(1.15);
    expect(stepZoom(1.0, -1)).toBe(0.85);
    expect(stepZoom(4.0, 1)).toBe(4.0);
    expect(stepZoom(0.5, -1)).toBe(0.25);
  });
});
