import { describe, expect, it } from 'vitest';
import {
  computeSinglePageScale,
  computeTwoPageScales,
  docPageToSongPage,
  formatPageIndicator,
  getAdjacentSongPagesToPrepare,
  getVisibleSongPages,
  pickActiveScrollPage,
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
    expect(formatPageIndicator(2, 6, 'single')).toBe('2 / 6');
    expect(formatPageIndicator(1, 6, 'two-page')).toBe('1–2 / 6');
    expect(formatPageIndicator(5, 5, 'two-page')).toBe('5 / 5');
    expect(formatPageIndicator(3, 6, 'fit-width')).toBe('3 / 6');
  });

  it('picks the active scroll page even when pages are taller than the viewport', () => {
    // 857px viewport with 2233px tall pages (each <39% visible at once)
    const tallPages = [
      { page: 1, top: -4500, bottom: -2267 },
      { page: 2, top: -2251, bottom: -18 },
      { page: 3, top: -2, bottom: 2231 },
      { page: 4, top: 2247, bottom: 4480 },
    ];
    expect(pickActiveScrollPage(tallPages, 857)).toBe(3);

    // Gap between pages straddles anchor line -> picks nearest page
    const gapAtAnchor = [
      { page: 1, top: -500, bottom: 295 },
      { page: 2, top: 311, bottom: 1100 },
    ];
    expect(pickActiveScrollPage(gapAtAnchor, 857)).toBe(1);
    expect(pickActiveScrollPage([], 857)).toBeNull();
  });

  it('activates a short last page when scrolled to the bottom and keeps a pinned page while visible', () => {
    // Short pages at 50% zoom inside an 800px viewport: page 5 crosses 35% (280px), page 6 sits below it
    const shortPages = [
      { page: 4, top: -450, bottom: -30 },
      { page: 5, top: -14, bottom: 406 },
      { page: 6, top: 422, bottom: 842 },
    ];
    expect(pickActiveScrollPage(shortPages, 800, { atBottom: false, scrollTop: 1200 })).toBe(5);
    expect(pickActiveScrollPage(shortPages, 800, { atBottom: true, scrollTop: 1200 })).toBe(6);
    // At scrollTop === 0 (e.g. a 1-page or very short song that fits without scrolling), don't force last page
    expect(pickActiveScrollPage(shortPages, 800, { atBottom: true, scrollTop: 0 })).toBe(5);

    // Pinned page (reached via arrow key / section jump) stays active while still visible
    expect(
      pickActiveScrollPage(shortPages, 800, { atBottom: false, scrollTop: 1150, pinnedPage: 6 })
    ).toBe(6);
    // Once scrolled out of view, pinnedPage no longer overrides
    expect(
      pickActiveScrollPage(
        [
          { page: 4, top: 0, bottom: 420 },
          { page: 5, top: 436, bottom: 856 },
          { page: 6, top: 872, bottom: 1292 },
        ],
        800,
        { atBottom: false, scrollTop: 500, pinnedPage: 6 }
      )
    ).toBe(4);
  });

  it('activates page 1 when scrolled to the top even if page 1 ends above the 35% anchor', () => {
    const shortTopPages = [
      { page: 1, top: 16, bottom: 276 },
      { page: 2, top: 292, bottom: 552 },
      { page: 3, top: 568, bottom: 828 },
    ];
    expect(pickActiveScrollPage(shortTopPages, 930, { atTop: true })).toBe(1);
    expect(pickActiveScrollPage(shortTopPages, 930, { atTop: false })).toBe(2);
    expect(pickActiveScrollPage(shortTopPages, 930, { atTop: true, pinnedPage: 2 })).toBe(2);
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
