import { _electron as electron, expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';

async function createSongbookPdf(filePath: string, pageCount: number): Promise<void> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Songbook Page ${i + 1}`, { x: 40, y: 780, size: 24, color: rgb(0.1, 0.1, 0.1) });
  }
  await fs.writeFile(filePath, await doc.save());
}

async function createMixedOrientationPdf(filePath: string): Promise<void> {
  const doc = await PDFDocument.create();
  // 5 pages (odd count) with mixed portrait, landscape, and wide sizes
  const sizes: Array<[number, number]> = [
    [595, 842], // portrait A4
    [842, 595], // landscape A4
    [612, 792], // US Letter
    [900, 450], // wide landscape
    [500, 700], // smaller portrait (odd last page)
  ];
  sizes.forEach(([w, h], idx) => {
    const page = doc.addPage([w, h]);
    page.drawText(`Mixed Page ${idx + 1} (${w}x${h})`, { x: 30, y: h - 50, size: 20 });
  });
  await fs.writeFile(filePath, await doc.save());
}

/**
 * Generates a minimal valid PDF 1.4 file with a Standard /Encrypt dictionary
 * so PDF.js triggers PasswordException without needing external binaries.
 */
async function createPasswordProtectedPdf(filePath: string): Promise<void> {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>\nendobj\n',
    '4 0 obj\n<< /Filter /Standard /V 1 /R 2 /O (01234567890123456789012345678901) /U (01234567890123456789012345678901) /P -4 >>\nendobj\n',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Encrypt 4 0 R /ID [<0123456789abcdef><0123456789abcdef>] >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  await fs.writeFile(filePath, pdf, 'utf8');
}

test('PDF reader: page bounds, 3 views, mixed sizes, keyboard turns, section jump, remembered state, error handling', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-pdf-reader-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');
  const songbookPath = path.join(tmpRoot, 'Songbook20.pdf');
  const mixedPath = path.join(tmpRoot, 'Mixed5.pdf');
  const protectedPath = path.join(tmpRoot, 'Protected.pdf');

  await createSongbookPdf(songbookPath, 20);
  await createMixedOrientationPdf(mixedPath);
  await createPasswordProtectedPdf(protectedPath);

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

    // Open / create library
    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();

    // Import Songbook20 and Mixed5, create songs
    const setupIds = await page.evaluate(
      async ({ sbPath, mxPath }) => {
        if (!window.guitarToolbox.importPdfFromPath) {
          throw new Error('Test IPC importPdfFromPath not enabled');
        }
        const sb = await window.guitarToolbox.importPdfFromPath(sbPath);
        const mx = await window.guitarToolbox.importPdfFromPath(mxPath);
        if (sb.status !== 'imported' || mx.status !== 'imported') {
          throw new Error('Failed to import test PDFs');
        }
        const songRange = await window.guitarToolbox.createSong({
          title: 'Pages 12 to 17',
          artist: 'Tester',
          attachments: [
            { id: 'att-1', type: 'pdf', documentId: sb.document.id, startPage: 12, endPage: 17 },
          ],
          capo: 0,
          sections: [
            { id: 'sec-solo', name: 'Solo', page: 15, targetBpm: 110 },
          ],
          notes: '',
        });
        const songMixed = await window.guitarToolbox.createSong({
          title: 'Mixed Odd Song',
          artist: 'Tester',
          attachments: [
            { id: 'att-2', type: 'pdf', documentId: mx.document.id, startPage: 1, endPage: 5 },
          ],
          capo: 0,
          sections: [],
          notes: '',
        });
        return {
          sbDocId: sb.document.id,
          sbRelPath: sb.document.storedRelativePath,
          mxDocId: mx.document.id,
          songRangeId: songRange.id,
          songMixedId: songMixed.id,
        };
      },
      { sbPath: songbookPath, mxPath: mixedPath }
    );

    await page.reload();
    const songList = page.getByTestId('song-list');

    // 1. Song on pages 12-17 shows exactly 6 pages and cannot navigate beyond bounds
    await songList.getByText('Pages 12 to 17').click();
    const indicator = page.getByTestId('page-indicator');
    await expect(indicator).toHaveText('1 / 6');
    await expect(page.getByTestId('pdf-canvas-left')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Previous page' })).toBeDisabled();

    // Left/PageUp at page 1 stays at page 1
    await page.keyboard.press('ArrowLeft');
    await expect(indicator).toHaveText('1 / 6');

    // Keyboard turn Right and PageDown to page 6, then extra Right stops at 6
    await page.keyboard.press('ArrowRight');
    await expect(indicator).toHaveText('2 / 6');
    await page.keyboard.press('PageDown');
    await expect(indicator).toHaveText('3 / 6');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(indicator).toHaveText('6 / 6');
    await expect(page.getByRole('button', { name: 'Next page' })).toBeDisabled();
    await page.keyboard.press('ArrowRight');
    await expect(indicator).toHaveText('6 / 6');

    // 2. Section jump from toolbar jumps to Solo (doc page 15 -> song page 4 of 6)
    await page.getByLabel('Section').selectOption('sec-solo');
    await expect(indicator).toHaveText('4 / 6');

    // 3. Two-page view & Zoom remembered across restart
    await page.getByRole('button', { name: 'Two-Page' }).click();
    await expect(indicator).toHaveText('3–4 / 6');
    await expect(page.getByTestId('pdf-canvas-right')).toBeVisible();

    // Two-page turn moves by 2 pages
    await page.keyboard.press('ArrowRight');
    await expect(indicator).toHaveText('5–6 / 6');
    await page.keyboard.press('ArrowLeft');
    await expect(indicator).toHaveText('3–4 / 6');

    // Zoom in
    await page.getByRole('button', { name: 'Zoom in' }).click();
    const zoomedText = await page.getByTestId('zoom-readout').textContent();

    // Wait >250ms for debounced view-state persistence
    await page.waitForTimeout(400);

    // 4. Odd page count + mixed portrait/landscape sizes in all 3 views
    await songList.getByText('Mixed Odd Song').click();
    await expect(indicator).toHaveText('1 / 5');
    await page.getByRole('button', { name: 'Two-Page' }).click();
    await expect(indicator).toHaveText('1–2 / 5');
    await page.keyboard.press('ArrowRight');
    await expect(indicator).toHaveText('3–4 / 5');
    await page.keyboard.press('ArrowRight');
    await expect(indicator).toHaveText('5 / 5');
    await expect(page.getByTestId('pdf-canvas-right')).not.toBeVisible();

    // Switch to Scroll vertical scrolling view -> exactly 5 page slots
    await page.getByRole('button', { name: 'Scroll', exact: true }).click();
    await expect(page.getByTestId('pdf-fitwidth-stack').locator('.pdf-fitwidth-page')).toHaveCount(
      5
    );

    // Restart app and confirm view, zoom, and page were remembered for "Pages 12 to 17"
    await app.close();
    app = await launchApp();
    const page2 = await app.firstWindow();
    await page2.waitForLoadState('domcontentloaded');
    await page2.getByTestId('song-list').getByText('Pages 12 to 17').click();
    await expect(page2.getByTestId('page-indicator')).toHaveText('3–4 / 6');
    await expect(page2.getByTestId('zoom-readout')).toHaveText(zoomedText ?? '');

    // 5. Error states: Damaged, Password-protected, and Missing PDFs without crashing
    const sbDiskPath = path.join(libraryDir, setupIds.sbRelPath);

    // 5a. Password-protected PDF
    await fs.copyFile(protectedPath, sbDiskPath);
    await page2.getByTestId('song-list').getByText('Mixed Odd Song').click();
    await page2.getByTestId('song-list').getByText('Pages 12 to 17').click();
    await expect(page2.getByTestId('pdf-error')).toHaveAttribute('data-error-kind', 'password');

    // 5b. Damaged PDF
    await fs.writeFile(sbDiskPath, 'NOT A VALID PDF FILE', 'utf8');
    await page2.getByTestId('song-list').getByText('Mixed Odd Song').click();
    await page2.getByTestId('song-list').getByText('Pages 12 to 17').click();
    await expect(page2.getByTestId('pdf-error')).toHaveAttribute('data-error-kind', 'damaged');

    // 5c. Missing PDF
    await fs.unlink(sbDiskPath);
    await page2.getByTestId('song-list').getByText('Mixed Odd Song').click();
    await page2.getByTestId('song-list').getByText('Pages 12 to 17').click();
    await expect(page2.getByTestId('pdf-error')).toHaveAttribute('data-error-kind', 'missing');
  } finally {
    await app.close().catch(() => {});
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Dragging the sidebar in Fit Width view bounds PDF renders and sizes the final canvas to the stage', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-pdf-drag-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');
  const pdfPath = path.join(tmpRoot, 'FitWidth6.pdf');
  await createSongbookPdf(pdfPath, 6);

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

    await page.evaluate(async (srcPdf) => {
      const api = window.guitarToolbox;
      const imported = await api.importPdfFromPath!(srcPdf);
      if (imported.status !== 'imported') throw new Error('Import failed');
      await api.createSong({
        title: 'Fit Width Song',
        artist: 'Tester',
        attachments: [
          { id: 'att-1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 6 },
        ],
        capo: 0,
        sections: [],
        notes: '',
      });
      await api.reloadLibrary();
    }, pdfPath);
    await page.reload();

    await page.getByTestId('song-list').getByText('Fit Width Song').click();
    await expect(page.getByTestId('page-indicator')).toHaveText('1 / 6');
    await page.getByRole('button', { name: 'Scroll', exact: true }).click();
    await expect(page.getByTestId('pdf-fitwidth-stack').locator('.pdf-fitwidth-page')).toHaveCount(
      6
    );

    // Scroll through pages 1..5 so several FitWidthPageSlot instances become active
    for (const p of [2, 3, 4, 5]) {
      await page.getByTestId(`pdf-canvas-page-${p}`).scrollIntoViewIfNeeded();
      await expect
        .poll(() =>
          page.getByTestId(`pdf-canvas-page-${p}`).evaluate((el) => (el as HTMLCanvasElement).width)
        )
        .toBeGreaterThan(0);
    }

    // Count offscreen canvas creations (each renderPageToOffscreenCanvas creates one)
    await page.evaluate(() => {
      const w = window as unknown as { __pdfCanvasCreates: number };
      w.__pdfCanvasCreates = 0;
      const origCreate = document.createElement.bind(document);
      document.createElement = ((tagName: string, options?: ElementCreationOptions) => {
        if (tagName.toLowerCase() === 'canvas') {
          w.__pdfCanvasCreates += 1;
        }
        return origCreate(tagName, options);
      }) as typeof document.createElement;
    });

    const handle = page.getByRole('separator', { name: 'Resize library' });
    const box = (await handle.boundingBox())!;
    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 180, startY, { steps: 25 });
    await page.mouse.up();

    // Final canvas width must fit the new stage clientWidth (excluding vertical scrollbar) minus 32px
    const stageWidth = await page.locator('.pdf-stage').evaluate((el) => el.clientWidth);
    const expectedCanvasWidth = Math.max(120, stageWidth - 32);
    await expect
      .poll(async () => {
        const canvasBox = await page.getByTestId('pdf-canvas-page-5').boundingBox();
        return canvasBox ? Math.abs(canvasBox.width - expectedCanvasWidth) : 9999;
      })
      .toBeLessThanOrEqual(4);

    // Give any straggler debounced work a moment to settle
    await page.waitForTimeout(300);

    const renderStarts = await page.evaluate(
      () => (window as unknown as { __pdfCanvasCreates: number }).__pdfCanvasCreates
    );
    // 6 pages at most once or twice (bounded), far below 25 steps * 5+ pages = 125+
    expect(renderStarts).toBeGreaterThan(0);
    expect(renderStarts).toBeLessThanOrEqual(18);
  } finally {
    await app.close().catch(() => {});
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Choosing a view before the saved view state arrives keeps the choice and the saved page', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-pdf-early-view-'));
  const pdfPath = path.join(tmpRoot, 'Song.pdf');
  await createSongbookPdf(pdfPath, 6);

  const app = await electron.launch({
    args: [path.resolve('.')],
    env: {
      ...process.env,
      GUITAR_TOOLBOX_USER_DATA: path.join(tmpRoot, 'userData'),
      GUITAR_TOOLBOX_ALLOW_TEST_IPC: '1',
    },
  });

  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.getByLabel('Or enter a library folder path').fill(path.join(tmpRoot, 'Library'));
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();
    await page.evaluate(async (srcPdf) => {
      const api = window.guitarToolbox;
      const imported = await api.importPdfFromPath!(srcPdf);
      if (imported.status !== 'imported') throw new Error('Import failed');
      await api.createSong({
        title: 'Early View Song',
        artist: 'Tester',
        attachments: [
          { id: 'att-1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 6 },
        ],
        capo: 0,
        sections: [],
        notes: '',
      });
      await api.reloadLibrary();
    }, pdfPath);
    await page.reload();

    // Hold the saved view state back until the view has been changed
    await app.evaluate(({ ipcMain }) => {
      const g = globalThis as unknown as { releaseViewState: () => void };
      const released = new Promise<void>((resolve) => {
        g.releaseViewState = resolve;
      });
      ipcMain.removeHandler('song:getViewState');
      ipcMain.handle('song:getViewState', async () => {
        await released;
        return { page: 3, zoom: 1, viewMode: 'single', zoomMode: 'fit-page' };
      });
    });

    await page.getByTestId('song-list').getByText('Early View Song').click();
    await page.getByRole('button', { name: 'Scroll', exact: true }).click();
    await app.evaluate(() =>
      (globalThis as unknown as { releaseViewState: () => void }).releaseViewState()
    );

    await expect(page.getByTestId('page-indicator')).toHaveText('3 / 6');
    await expect(page.getByTestId('pdf-fitwidth-stack').locator('.pdf-fitwidth-page')).toHaveCount(
      6
    );
    await expect(page.getByTestId('pdf-canvas-page-3')).toBeInViewport();
    await expect(page.getByTestId('page-indicator')).toHaveText('3 / 6');
  } finally {
    await app.close().catch(() => {});
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
