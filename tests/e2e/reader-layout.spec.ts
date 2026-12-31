import { _electron as electron, expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';

async function createMultiPagePdf(filePath: string, pageCount: number): Promise<void> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Layout Test Page ${i + 1}`, {
      x: 40,
      y: 780,
      size: 24,
      color: rgb(0.1, 0.1, 0.1),
    });
  }
  await fs.writeFile(filePath, await doc.save());
}

test('Phase 3 layout: height targets, one-row toolbar & bottom bar, popovers, and gear menu', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-phase3-layout-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');
  const pdfPath = path.join(tmpRoot, 'LongSongbook.pdf');
  await createMultiPagePdf(pdfPath, 6);

  const app = await electron.launch({
    args: [path.resolve('.')],
    env: {
      ...process.env,
      GUITAR_TOOLBOX_USER_DATA: userData,
      GUITAR_TOOLBOX_ALLOW_TEST_IPC: '1',
    },
  });

  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');

    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();

    const longNotes =
      'Play intro with light palm mute, switch to neck pickup for the chorus arpeggios, and build dynamics into the solo.';

    await page.evaluate(
      async ({ srcPdf, notes }) => {
        const api = window.guitarToolbox;
        const imported = await api.importPdfFromPath!(srcPdf);
        if (imported.status !== 'imported') throw new Error('Import failed');
        await api.createSong({
          title: 'A Very Long Fingerstyle Arrangement Title That Needs Ellipsis',
          artist: 'The Acoustic Ensemble',
          attachments: [
            { id: 'att-1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 6 },
          ],
          key: { tonic: 'E', scaleId: 'natural-minor' },
          tuningId: 'half-step-down',
          capo: 2,
          targetBpm: 120,
          timeSignature: { beats: 4, unit: 4 },
          sections: [
            { id: 'sec-1', name: 'Intro', page: 1, targetBpm: 100 },
            { id: 'sec-2', name: 'Verse', page: 2, targetBpm: 110 },
            { id: 'sec-3', name: 'Chorus', page: 3, targetBpm: 120 },
            { id: 'sec-4', name: 'Solo', page: 4, targetBpm: 120 },
            { id: 'sec-5', name: 'Outro', page: null, targetBpm: null },
          ],
          notes,
        });
      },
      { srcPdf: pdfPath, notes: longNotes }
    );

    await page.reload();
    await page.getByTestId('song-list').getByText(/Very Long Fingerstyle/).click();
    await expect(page.getByTestId('pdf-reader')).toBeVisible();

    // Open Song Info and Fretboard
    await page.getByTestId('song-info-toggle').click();
    await expect(page.getByTestId('song-info-drawer')).toBeVisible();
    await page.getByTestId('fretboard-toggle').click();
    await expect(page.getByTestId('fretboard-drawer')).toBeVisible();

    // Enable Speed trainer & Muted bars so both tags show in the bottom bar
    await page.getByTestId('metronome-settings-toggle').click();
    await page.getByRole('switch', { name: 'Speed trainer' }).click();
    await page.getByRole('switch', { name: 'Muted bars' }).click();
    await page.keyboard.press('Escape');

    // Start & pause timer so Finish button is visible alongside Resume
    await page.getByTestId('timer-toggle').click();
    await page.getByTestId('timer-toggle').click();
    await expect(page.getByTestId('timer-stop')).toBeVisible();

    // Check layout metrics in both light and dark themes at 1280x800 and 1024x680
    for (const theme of ['light', 'dark'] as const) {
      if (theme === 'dark') {
        await page.getByTestId('bottom-menu-toggle').click();
        await page.getByRole('button', { name: 'Dark Theme' }).click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      }

      for (const [width, height, minPdfHeight] of [
        [1280, 800, 360],
        [1024, 680, 240],
      ] as const) {
        await page.setViewportSize({ width, height });
        await page.waitForTimeout(100);

        const pdfBox = (await page.locator('.pdf-stage').boundingBox())!;
        expect(pdfBox.height, `PDF height at ${width}x${height} (${theme})`).toBeGreaterThanOrEqual(
          minPdfHeight
        );

        const toolbarBox = (await page.locator('.reader-toolbar').boundingBox())!;
        expect(toolbarBox.height, `Toolbar single row at ${width}x${height}`).toBeLessThanOrEqual(
          46
        );

        const infoBox = (await page.locator('.reader-info-drawer').boundingBox())!;
        expect(infoBox.height, `Song Info single row at ${width}x${height}`).toBeLessThanOrEqual(
          44
        );

        // Bottom-right controls stay on a single row
        const fbBox = (await page.getByTestId('fretboard-toggle').boundingBox())!;
        const histBox = (await page.getByTestId('history-open').boundingBox())!;
        const finishBox = (await page.getByTestId('timer-stop').boundingBox())!;
        expect(Math.abs(fbBox.y - histBox.y)).toBeLessThanOrEqual(6);
        expect(Math.abs(fbBox.y - finishBox.y)).toBeLessThanOrEqual(6);
        expect(histBox.x + histBox.width).toBeLessThanOrEqual(width + 1);
      }
    }

    // Verify Song Info More popover shows PDF range, full notes, and section jump buttons (issue 8)
    await page.getByLabel('Section').selectOption('sec-4');
    await expect(page.getByTestId('page-indicator')).toHaveText('4 / 6');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('page-indicator')).toHaveText('6 / 6');

    await page.getByTestId('song-info-more').click();
    const songMore = page.getByTestId('song-info-more-popover');
    await expect(songMore).toBeVisible();
    await expect(songMore).toContainText('LongSongbook.pdf');
    await expect(songMore).toContainText('pp. 1–6');
    await expect(songMore).toContainText(longNotes);
    await expect(songMore.getByRole('button', { name: 'Outro' })).toBeDisabled();
    // Clicking Solo (p. 4) jumps back to page 4 without changing the selected section
    await songMore.getByRole('button', { name: 'Solo (p. 4)' }).click();
    await expect(page.getByTestId('page-indicator')).toHaveText('4 / 6');
    await expect(page.getByLabel('Section')).toHaveValue('sec-4');

    // Issue 6: At 1024x680 with the widest sidebar (512px pane), Fretboard More & Hide are
    // fully visible and do not overlap any other controls in .fretboard-toolbar
    await page.setViewportSize({ width: 1024, height: 680 });
    const resizeHandle = page.getByRole('separator', { name: 'Resize library' });
    const handleBox = (await resizeHandle.boundingBox())!;
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(600, handleBox.y + handleBox.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(100);

    const fbMore = page.getByTestId('fretboard-more');
    const fbHide = page.getByTestId('fretboard-drawer').getByRole('button', { name: 'Hide' });
    await expect(fbMore).toBeInViewport({ ratio: 1 });
    await expect(fbHide).toBeInViewport({ ratio: 1 });
    const titleBox = (await page.locator('.reader-song-title').boundingBox())!;
    expect(titleBox.width).toBeGreaterThanOrEqual(100);
    const keyReadoutBox = (await page.getByTestId('fretboard-key-readout').boundingBox())!;
    expect(keyReadoutBox.width).toBeGreaterThanOrEqual(140);
    const overlapCheck = await page.locator('.fretboard-toolbar').evaluate((toolbar) => {
      const controls = Array.from(
        toolbar.querySelectorAll<HTMLElement>('select, button:not([popover] button)')
      ).map((el) => ({
        label: el.getAttribute('aria-label') || el.textContent?.trim() || el.tagName,
        rect: el.getBoundingClientRect(),
      }));
      for (let i = 0; i < controls.length; i += 1) {
        for (let j = i + 1; j < controls.length; j += 1) {
          const a = controls[i]!.rect;
          const b = controls[j]!.rect;
          const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (overlapX > 1 && overlapY > 1) {
            return `${controls[i]!.label} overlaps ${controls[j]!.label}`;
          }
        }
      }
      return null;
    });
    expect(overlapCheck).toBeNull();

    // Verify Zoom menu has distinct Fit Page / Fit Width labels and shows "Fit" vs percentage
    const zoomBtn = page.getByTestId('zoom-readout');
    await expect(zoomBtn).toHaveText('Fit');
    await zoomBtn.click();
    const zoomMenu = page.getByTestId('zoom-menu');
    await expect(zoomMenu).toBeVisible();
    await expect(zoomMenu.getByRole('menuitemradio', { name: 'Fit Page' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    await zoomMenu.getByRole('menuitemradio', { name: 'Fit Width' }).click();
    await expect(zoomBtn).toHaveText('Fit');
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await expect(zoomBtn).toHaveText(/^\d+%$/);

    // Verify History opens in one click from bottom bar and is NOT in the gear menu
    await page.getByTestId('bottom-menu-toggle').click();
    const gearMenu = page.getByTestId('bottom-menu');
    await expect(gearMenu).toBeVisible();
    await expect(gearMenu.getByText(/History/)).toHaveCount(0);

    // Verify "Start timer with metronome" lives in the gear menu and toggles aria-checked
    const autoItem = gearMenu.getByTestId('auto-timer-toggle');
    await expect(autoItem).toHaveAttribute('aria-checked', 'false');
    await autoItem.click();
    await expect(autoItem).toHaveAttribute('aria-checked', 'true');
    await autoItem.click();
    await expect(autoItem).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Escape');

    await page.getByTestId('history-open').click();
    await expect(page.getByTestId('practice-history-modal')).toBeVisible();
    await page.keyboard.press('Escape');
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Scroll view fixes (items 18-21): keeps page on switch/reopen, tracks tall pages, allows horizontal scroll, and zooms from real scale', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-phase3-scroll-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');
  const pdfPath = path.join(tmpRoot, 'Scroll6.pdf');
  await createMultiPagePdf(pdfPath, 6);

  const launchApp = () =>
    electron.launch({
      args: [path.resolve('.')],
      env: {
        ...process.env,
        GUITAR_TOOLBOX_USER_DATA: userData,
        GUITAR_TOOLBOX_ALLOW_TEST_IPC: '1',
      },
    });

  let app = await launchApp();
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();

    await page.evaluate(async (srcPdf) => {
      const api = window.guitarToolbox;
      const imported = await api.importPdfFromPath!(srcPdf);
      if (imported.status !== 'imported') throw new Error('Import failed');
      await api.createSong({
        title: 'Scroll Test Song',
        artist: 'Tester',
        attachments: [
          { id: 'att-1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 6 },
        ],
        capo: 0,
        sections: [],
        notes: '',
      });
    }, pdfPath);

    await page.reload();
    await page.getByTestId('song-list').getByText('Scroll Test Song').click();
    const indicator = page.getByTestId('page-indicator');
    await expect(indicator).toHaveText('1 / 6');

    // Item 18a: Navigate to page 4 in Single view, then switch to Scroll view -> stays on page 4!
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(indicator).toHaveText('4 / 6');

    await page.getByRole('button', { name: 'Scroll', exact: true }).click();
    await expect(page.getByTestId('pdf-fitwidth-stack')).toBeVisible();
    await expect
      .poll(() =>
        page.getByTestId('pdf-canvas-page-4').evaluate((el) => (el as HTMLCanvasElement).width)
      )
      .toBeGreaterThan(0);
    await page.waitForTimeout(300);
    await expect(indicator).toHaveText('4 / 6');

    // Item 18b: Go to page 5 in Scroll view, wait for save, reopen app -> still on page 5!
    await page.keyboard.press('ArrowRight');
    await expect(indicator).toHaveText('5 / 6');
    await page.waitForTimeout(400);

    await app.close();
    app = await launchApp();
    const page2 = await app.firstWindow();
    await page2.waitForLoadState('domcontentloaded');
    await page2.setViewportSize({ width: 1280, height: 800 });
    await page2.getByTestId('song-list').getByText('Scroll Test Song').click();
    await expect(page2.getByTestId('pdf-fitwidth-stack')).toBeVisible();
    await expect
      .poll(() =>
        page2.getByTestId('pdf-canvas-page-5').evaluate((el) => (el as HTMLCanvasElement).width)
      )
      .toBeGreaterThan(0);
    await page2.waitForTimeout(400);
    await expect(page2.getByTestId('page-indicator')).toHaveText('5 / 6');

    // Item 19: With both Song Info and Fretboard open (making pages much taller than viewport),
    // render all pages, scroll back to page 3 -> indicator shows 3 / 6, ArrowRight -> 4 / 6
    await page2.getByTestId('song-info-toggle').click();
    await page2.getByTestId('fretboard-toggle').click();
    await page2.waitForTimeout(200);

    for (const p of [1, 2, 3, 4, 5, 6]) {
      await page2.getByTestId(`pdf-canvas-page-${p}`).scrollIntoViewIfNeeded();
      await expect
        .poll(() =>
          page2
            .getByTestId(`pdf-canvas-page-${p}`)
            .evaluate((el) => (el as HTMLCanvasElement).width)
        )
        .toBeGreaterThan(0);
    }

    // Trigger user scroll back to page 3
    await page2.locator('.pdf-stage').evaluate((stage) => {
      stage.dispatchEvent(new Event('wheel'));
      const slot = stage.querySelector('[data-song-page="3"]') as HTMLElement;
      const stageRect = stage.getBoundingClientRect();
      const slotRect = slot.getBoundingClientRect();
      stage.scrollTop += slotRect.top - stageRect.top - 16;
    });
    await expect(page2.getByTestId('page-indicator')).toHaveText('3 / 6');
    await page2.keyboard.press('ArrowRight');
    await expect(page2.getByTestId('page-indicator')).toHaveText('4 / 6');

    // Scrolling by wheel after an arrow-key turn clears the pinned page and updates immediately
    await page2.locator('.pdf-stage').evaluate((stage) => {
      stage.dispatchEvent(new Event('wheel'));
      const slot = stage.querySelector('[data-song-page="5"]') as HTMLElement;
      const stageRect = stage.getBoundingClientRect();
      const slotRect = slot.getBoundingClientRect();
      stage.scrollTop += slotRect.top - stageRect.top - 16;
    });
    await expect(page2.getByTestId('page-indicator')).toHaveText('5 / 6');
    await page2.keyboard.press('ArrowLeft');
    await expect(page2.getByTestId('page-indicator')).toHaveText('4 / 6');

    // Close panels for zoom tests
    await page2.getByTestId('song-info-toggle').click();
    await page2.getByTestId('fretboard-toggle').click();

    // Item 21: In Scroll view at Fit Width, + always enlarges and - always shrinks
    const widthBefore = (await page2.getByTestId('pdf-canvas-page-4').boundingBox())!.width;
    await page2.getByRole('button', { name: 'Zoom in' }).click();
    await expect
      .poll(async () => (await page2.getByTestId('pdf-canvas-page-4').boundingBox())!.width)
      .toBeGreaterThan(widthBefore + 10);
    const widthAfterPlus = (await page2.getByTestId('pdf-canvas-page-4').boundingBox())!.width;

    await page2.getByRole('button', { name: 'Zoom out' }).click();
    await expect
      .poll(async () => (await page2.getByTestId('pdf-canvas-page-4').boundingBox())!.width)
      .toBeLessThan(widthAfterPlus - 10);

    // Item 20: Zoom up to >=250% -> both left and right edges of the page are reachable by scrolling
    for (let i = 0; i < 6; i += 1) {
      const txt = await page2.getByTestId('zoom-readout').textContent();
      if (txt && parseInt(txt, 10) >= 250) break;
      await page2.getByRole('button', { name: 'Zoom in' }).click();
    }
    await expect(page2.getByTestId('zoom-readout')).toHaveText(/^(250|300|400)%$/);
    await page2.waitForTimeout(200);

    const horizontalBounds = await page2.locator('.pdf-stage').evaluate((stage) => {
      const canvas = stage.querySelector('[data-testid="pdf-canvas-page-4"]') as HTMLElement;
      stage.scrollLeft = 0;
      const stageRectLeft = stage.getBoundingClientRect();
      const canvasRectLeft = canvas.getBoundingClientRect();
      const leftOverflow = stageRectLeft.left - canvasRectLeft.left;

      stage.scrollLeft = stage.scrollWidth;
      const stageRectRight = stage.getBoundingClientRect();
      const canvasRectRight = canvas.getBoundingClientRect();
      const rightOverflow = canvasRectRight.right - stageRectRight.right;
      return {
        scrollWidth: stage.scrollWidth,
        clientWidth: stage.clientWidth,
        leftOverflow,
        rightOverflow,
      };
    });
    expect(horizontalBounds.scrollWidth).toBeGreaterThan(horizontalBounds.clientWidth);
    expect(horizontalBounds.leftOverflow).toBeLessThanOrEqual(2);
    expect(horizontalBounds.rightOverflow).toBeLessThanOrEqual(2);

    // Issue 7: Fit Width in Scroll view has no horizontal scrollbar (scrollWidth <= clientWidth)
    await page2.getByTestId('zoom-readout').click();
    await page2.getByTestId('zoom-menu').getByRole('menuitemradio', { name: 'Fit Width' }).click();
    await expect
      .poll(() =>
        page2.locator('.pdf-stage').evaluate((stage) => stage.scrollWidth - stage.clientWidth)
      )
      .toBeLessThanOrEqual(0);

    // Issue 3: Zooming in/out and resizing the sidebar on page 4 keeps page 4 on screen
    const isPageVisibleInStage = (targetPage: number) =>
      page2.locator('.pdf-stage').evaluate((stage, p) => {
        const slot = stage.querySelector(`[data-song-page="${p}"]`) as HTMLElement | null;
        if (!slot) return false;
        const s = stage.getBoundingClientRect();
        const r = slot.getBoundingClientRect();
        return r.bottom > s.top + 20 && r.top < s.bottom - 20;
      }, targetPage);

    await expect(page2.getByTestId('page-indicator')).toHaveText('4 / 6');
    await page2.getByRole('button', { name: 'Zoom in' }).click();
    await page2.getByRole('button', { name: 'Zoom in' }).click();
    await page2.waitForTimeout(300);
    await expect(page2.getByTestId('page-indicator')).toHaveText('4 / 6');
    expect(await isPageVisibleInStage(4)).toBe(true);

    await page2.getByRole('button', { name: 'Zoom out' }).click();
    await page2.waitForTimeout(300);
    await expect(page2.getByTestId('page-indicator')).toHaveText('4 / 6');
    expect(await isPageVisibleInStage(4)).toBe(true);

    const handle = page2.getByRole('separator', { name: 'Resize library' });
    const hBox = (await handle.boundingBox())!;
    await page2.mouse.move(hBox.x + hBox.width / 2, hBox.y + hBox.height / 2);
    await page2.mouse.down();
    await page2.mouse.move(hBox.x + 120, hBox.y + hBox.height / 2, { steps: 6 });
    await page2.mouse.up();
    await page2.waitForTimeout(350);
    await expect(page2.getByTestId('page-indicator')).toHaveText('4 / 6');
    expect(await isPageVisibleInStage(4)).toBe(true);

    // Issue 1: Short last page at 50% zoom activates when scrolled to the bottom
    for (let i = 0; i < 8; i += 1) {
      const txt = await page2.getByTestId('zoom-readout').textContent();
      if (txt === '50%') break;
      await page2.getByRole('button', { name: 'Zoom out' }).click();
    }
    await expect(page2.getByTestId('zoom-readout')).toHaveText('50%');
    await page2.waitForTimeout(250);
    await page2.locator('.pdf-stage').evaluate((stage) => {
      stage.dispatchEvent(new Event('wheel'));
      stage.scrollTop = stage.scrollHeight;
    });
    await expect(page2.getByTestId('page-indicator')).toHaveText('6 / 6');

    // Scrolling back to the top at low zoom (where page 1 ends above the 35% line) shows page 1
    await page2.setViewportSize({ width: 1280, height: 960 });
    for (let i = 0; i < 6; i += 1) {
      const txt = await page2.getByTestId('zoom-readout').textContent();
      if (txt === '25%') break;
      await page2.getByRole('button', { name: 'Zoom out' }).click();
    }
    await expect(page2.getByTestId('zoom-readout')).toHaveText('25%');
    await page2.waitForTimeout(250);

    // Scroll down first, then back to the top
    await page2.locator('.pdf-stage').evaluate((stage) => {
      stage.dispatchEvent(new Event('wheel'));
      stage.scrollTop = stage.scrollHeight;
    });
    await expect(page2.getByTestId('page-indicator')).toHaveText('6 / 6');

    const topPrecondition = await page2.locator('.pdf-stage').evaluate((stage) => {
      stage.dispatchEvent(new Event('wheel'));
      stage.scrollTop = 0;
      const stageRect = stage.getBoundingClientRect();
      const firstSlot = stage.querySelector('[data-song-page="1"]') as HTMLElement;
      const firstRect = firstSlot.getBoundingClientRect();
      return {
        firstBottom: firstRect.bottom - stageRect.top,
        anchorLine: stageRect.height * 0.35,
        maxScroll: stage.scrollHeight - stage.clientHeight,
      };
    });
    expect(topPrecondition.maxScroll).toBeGreaterThan(0);
    expect(topPrecondition.firstBottom).toBeLessThan(topPrecondition.anchorLine);

    await expect(page2.getByTestId('page-indicator')).toHaveText('1 / 6');
    await page2.keyboard.press('ArrowRight');
    await expect(page2.getByTestId('page-indicator')).toHaveText('2 / 6');

    // Restore viewport and scroll to bottom so Issue 2 starts from page 6 -> 5 at 50% zoom
    await page2.setViewportSize({ width: 1280, height: 800 });
    await page2.getByRole('button', { name: 'Zoom in' }).click();
    await expect(page2.getByTestId('zoom-readout')).toHaveText('50%');
    await page2.waitForTimeout(250);
    await page2.locator('.pdf-stage').evaluate((stage) => {
      stage.dispatchEvent(new Event('wheel'));
      stage.scrollTop = stage.scrollHeight;
    });
    await expect(page2.getByTestId('page-indicator')).toHaveText('6 / 6');

    // Issue 2 & Issue 4: Navigate to page 5, wait for save, test delayed load (>600ms) and Retry
    await page2.keyboard.press('ArrowLeft');
    await expect(page2.getByTestId('page-indicator')).toHaveText('5 / 6');
    await page2.waitForTimeout(400);

    // Issue 2: Reload with >700ms delayed PDF getPage -> page 5 stays shown and saved
    await page2.addInitScript(() => {
      const origPostMessage = Worker.prototype.postMessage as (
        this: Worker,
        ...args: unknown[]
      ) => void;
      (Worker.prototype as unknown as { postMessage: (this: Worker, ...args: unknown[]) => void }).postMessage =
        function (this: Worker, ...args: unknown[]) {
          const message = args[0];
          const action =
            message && typeof message === 'object' && 'action' in message
              ? (message as { action?: string }).action
              : null;
          if (action === 'GetPage') {
            setTimeout(() => {
              origPostMessage.apply(this, args);
            }, 750);
            return;
          }
          origPostMessage.apply(this, args);
        };
    });
    await page2.reload();
    await page2.getByTestId('song-list').getByText('Scroll Test Song').click();
    await expect(page2.getByTestId('pdf-fitwidth-stack')).toBeVisible();
    await expect
      .poll(
        () =>
          page2.getByTestId('pdf-canvas-page-5').evaluate((el) => (el as HTMLCanvasElement).width),
        { timeout: 10000 }
      )
      .toBeGreaterThan(0);
    await page2.waitForTimeout(350);
    await expect(page2.getByTestId('page-indicator')).toHaveText('5 / 6');
    expect(await isPageVisibleInStage(5)).toBe(true);
    // Verify saved state in local config is still page 5
    const savedState = await page2.evaluate(async () => {
      const opened = await window.guitarToolbox.reloadLibrary();
      if (opened.status !== 'opened') throw new Error(opened.status);
      const song = opened.state.songs.find((s) => s.title === 'Scroll Test Song')!;
      return window.guitarToolbox.getSongViewState(song.id);
    });
    expect(savedState?.page).toBe(5);

    // Issue 4: Trigger PDF missing error on page 5, restore PDF, click Retry -> page 5 on screen
    const pdfsDir = path.join(libraryDir, 'pdfs');
    const [storedPdf] = await fs.readdir(pdfsDir);
    const storedPdfPath = path.join(pdfsDir, storedPdf!);
    const backupPdfPath = path.join(tmpRoot, 'backup.pdf');
    await fs.copyFile(storedPdfPath, backupPdfPath);
    await fs.unlink(storedPdfPath);

    await page2.reload();
    await page2.getByTestId('song-list').getByText('Scroll Test Song').click();
    await expect(page2.getByTestId('pdf-error')).toBeVisible();
    await fs.copyFile(backupPdfPath, storedPdfPath);
    await page2.getByRole('button', { name: 'Retry' }).click();
    await expect(page2.getByTestId('pdf-fitwidth-stack')).toBeVisible();
    await expect
      .poll(() =>
        page2.getByTestId('pdf-canvas-page-5').evaluate((el) => (el as HTMLCanvasElement).width)
      )
      .toBeGreaterThan(0);
    await page2.waitForTimeout(350);
    await expect(page2.getByTestId('page-indicator')).toHaveText('5 / 6');
    expect(await isPageVisibleInStage(5)).toBe(true);
  } finally {
    await app.close().catch(() => {});
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
