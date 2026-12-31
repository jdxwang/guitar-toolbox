import { _electron as electron, expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';

async function createTestPdf(filePath: string, pageCount: number): Promise<void> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Fretboard Song Page ${i + 1}`, {
      x: 40,
      y: 780,
      size: 24,
      color: rgb(0.1, 0.1, 0.1),
    });
  }
  await fs.writeFile(filePath, await doc.save());
}

test('Fretboard: song sync, written/actual invariant, exploring vs Save to song, fret window, custom tuning, readability at 1280x720', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-fretboard-e2e-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');
  const pdfPath = path.join(tmpRoot, 'FretboardSong.pdf');

  await createTestPdf(pdfPath, 4);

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
    await page.setViewportSize({ width: 1280, height: 720 });

    // Open / create library
    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();

    // Create a song in E natural minor, Half step down, capo 0
    await page.evaluate(async (srcPdf) => {
      if (!window.guitarToolbox.importPdfFromPath) {
        throw new Error('Test IPC not enabled');
      }
      const imported = await window.guitarToolbox.importPdfFromPath(srcPdf);
      if (imported.status !== 'imported') throw new Error('Import failed');
      await window.guitarToolbox.createSong({
        title: 'Half Step Song',
        artist: 'Tester',
        attachments: [
          { id: 'att-1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 4 },
        ],
        key: { tonic: 'E', scaleId: 'natural-minor' },
        tuningId: 'half-step-down',
        capo: 0,
        sections: [],
        notes: '',
      });
    }, pdfPath);

    await app.close();
    app = await launchApp();
    const page2 = await app.firstWindow();
    await page2.waitForLoadState('domcontentloaded');
    await page2.setViewportSize({ width: 1280, height: 720 });

    // Select song and open fretboard with F shortcut
    await page2.getByRole('button', { name: /Half Step Song/ }).click();
    await expect(page2.getByTestId('page-indicator')).toHaveText('1 / 4');
    await page2.locator('.pdf-stage').click();
    await page2.keyboard.press('f');
    await expect(page2.getByTestId('fretboard-drawer')).toBeVisible();

    // 1. Verify song settings applied (E Natural Minor, Half step down, Written view by default)
    await expect(page2.getByTestId('fretboard-key-readout')).toContainText(
      'Written: E Natural Minor (Aeolian)'
    );
    await expect(page2.getByTestId('fretboard-key-readout')).toContainText('(E F♯ G A B C D)');

    // Collect highlighted dots in As Written view
    const writtenDots = await page2
      .locator('[data-testid^="fret-dot-"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
    expect(writtenDots.length).toBeGreaterThan(20);

    // 2. Switch to Actual Pitch view -> key becomes E♭ minor, spelled E♭ F G♭ A♭ B♭ C♭ D♭, and dots NEVER move!
    const t0 = Date.now();
    await page2.getByTestId('fretboard-view-actual').click();
    await expect(page2.getByTestId('fretboard-key-readout')).toContainText(
      'Actual: E♭ Natural Minor (Aeolian)'
    );
    const updateMs = Date.now() - t0;
    console.log(`[Fretboard] Fretboard view switch update latency: ${updateMs} ms (target < 100 ms)`);
    await expect(page2.getByTestId('fretboard-key-readout')).toContainText(
      '(E♭ F G♭ A♭ B♭ C♭ D♭)'
    );

    const actualDots = await page2
      .locator('[data-testid^="fret-dot-"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
    expect(actualDots).toEqual(writtenDots);

    // 3. Verify root shape (rect) vs non-root shape (circle) and Notes vs Intervals toggle
    await expect(page2.locator('[data-testid="fret-dot-s6-f0"] rect')).toHaveCount(1);
    await expect(page2.locator('[data-testid="fret-dot-s6-f2"] circle')).toHaveCount(1);
    await page2.getByTestId('fretboard-label-interval').click();
    await expect(page2.getByTestId('fret-dot-s6-f0')).toHaveText('1');
    await expect(page2.getByTestId('fret-dot-s6-f3')).toHaveText('♭3');

    // 4. Test movable fret window inside More popover (dims dots outside frets 0..4)
    await page2.getByTestId('fretboard-more').click();
    await page2.getByTestId('fretboard-window-toggle').check();
    await page2.keyboard.press('Escape');
    await expect(page2.getByTestId('fret-dot-s6-f0')).toHaveAttribute('data-dimmed', 'false');
    await expect(page2.getByTestId('fret-dot-s6-f7')).toHaveAttribute('data-dimmed', 'true');

    // 5. Exploring does NOT alter the song unless Save to song is clicked
    await page2.getByLabel('Fretboard capo').selectOption('2');
    await expect(page2.getByTestId('fretboard-save-to-song')).toBeEnabled();

    // Check song JSON on disk: capo is still 0!
    const songsDir = path.join(libraryDir, 'songs');
    const songFile = (await fs.readdir(songsDir)).find((f) => f.endsWith('.json'))!;
    const songBeforeSave = JSON.parse(await fs.readFile(path.join(songsDir, songFile), 'utf8'));
    expect(songBeforeSave.capo).toBe(0);

    // Now click Save to song -> capo 2 is persisted!
    await page2.getByTestId('fretboard-save-to-song').click();
    await expect(page2.getByTestId('fretboard-save-to-song')).toHaveText('Save to song');
    await expect(page2.getByTestId('fretboard-save-to-song')).toBeDisabled();
    const songAfterSave = JSON.parse(await fs.readFile(path.join(songsDir, songFile), 'utf8'));
    expect(songAfterSave.capo).toBe(2);

    // 6. Verify PDF remains visible and readable with fretboard open at 1280x720
    const pdfStageBox = await page2.locator('.pdf-stage').boundingBox();
    expect(pdfStageBox).not.toBeNull();
    expect(pdfStageBox!.height).toBeGreaterThan(300);

    // 7. Custom tuning creation persists in settings.json
    await page2.getByTestId('fretboard-more').click();
    await page2.getByRole('button', { name: '+ Tuning' }).click();
    await page2.getByLabel('Custom tuning name').fill('Open C');
    await page2.getByLabel('Custom tuning notes').fill('C G C G C E');
    await page2.getByRole('button', { name: 'Save Tuning' }).click();
    await expect(page2.getByTestId('custom-tuning-form')).not.toBeVisible();
    const settingsRaw = JSON.parse(await fs.readFile(path.join(libraryDir, 'settings.json'), 'utf8'));
    expect(settingsRaw.customTunings).toHaveLength(1);
    expect(settingsRaw.customTunings[0].name).toBe('Open C');
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Archiving and deleting a tuning while Save to song is still running keeps the tuning', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-fretboard-overlap-'));
  const pdfPath = path.join(tmpRoot, 'Song.pdf');
  await createTestPdf(pdfPath, 6);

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
        title: 'Overlap Song',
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

    await page.getByTestId('song-list').getByText('Overlap Song').click();
    await page.getByTestId('fretboard-toggle').click();
    await page.getByTestId('fretboard-more').click();
    await page.getByRole('button', { name: '+ Tuning' }).click();
    await page.getByLabel('Custom tuning name').fill('Open C');
    await page.getByLabel('Custom tuning notes').fill('C G C G C E');
    await page.getByRole('button', { name: 'Save Tuning' }).click();
    await expect(page.getByRole('button', { name: 'Delete tuning' })).toBeVisible();
    await page.keyboard.press('Escape');

    // Hold the save back until the song is archived and the delete prompt is open
    await app.evaluate(({ ipcMain }) => {
      type Handler = (...args: unknown[]) => unknown;
      const original = (
        ipcMain as unknown as { _invokeHandlers: Map<string, Handler> }
      )._invokeHandlers.get('song:update')!;
      const g = globalThis as unknown as { releaseSongUpdate: () => void };
      const released = new Promise<void>((resolve) => {
        g.releaseSongUpdate = resolve;
      });
      ipcMain.removeHandler('song:update');
      ipcMain.handle('song:update', async (...args) => {
        await released;
        return original(...args);
      });
    });

    await page.getByTestId('fretboard-save-to-song').click();
    const row = page.locator('.song-row').filter({ hasText: 'Overlap Song' });
    await row.getByRole('button', { name: 'Song actions' }).click();
    await page.locator('.action-menu:popover-open').getByRole('button', { name: 'Archive' }).click();
    await expect(row).toHaveCount(0);
    await page.getByTestId('fretboard-more').click();
    await page.getByRole('button', { name: 'Delete tuning' }).click();
    await expect(page.getByTestId('delete-tuning-modal')).toBeVisible();
    await app.evaluate(() =>
      (globalThis as unknown as { releaseSongUpdate: () => void }).releaseSongUpdate()
    );

    const inUse = page.getByTestId('tuning-in-use-modal');
    await expect(inUse).toContainText('Overlap Song (Archived)');
    await expect(page.getByTestId('delete-tuning-modal')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(inUse).not.toBeVisible();
  } finally {
    await app.close().catch(() => {});
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
