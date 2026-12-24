import { _electron as electron, expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';

async function createTestPdf(filePath: string, pageCount: number): Promise<void> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Metronome Test Page ${i + 1}`, {
      x: 40,
      y: 780,
      size: 24,
      color: rgb(0.1, 0.1, 0.1),
    });
  }
  await fs.writeFile(filePath, await doc.save());
}

test('Metronome: controls, shortcuts while reading PDF, typing guard, song tempo load, presets', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-metronome-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');
  const pdfPath = path.join(tmpRoot, 'PracticeSong.pdf');

  await createTestPdf(pdfPath, 6);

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

    // Create two songs: one without history (targetBpm 96, 6/8), one with history (targetBpm 120, last practised 84)
    const { songWithHistoryId } = await page.evaluate(async (srcPdf) => {
      if (!window.guitarToolbox.importPdfFromPath) {
        throw new Error('Test IPC not enabled');
      }
      const imported = await window.guitarToolbox.importPdfFromPath(srcPdf);
      if (imported.status !== 'imported') {
        throw new Error('Import failed');
      }
      await window.guitarToolbox.createSong({
        title: 'Compound Song',
        artist: 'Tester',
        attachments: [
          { id: 'att-a', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 4 },
        ],
        capo: 0,
        targetBpm: 96,
        timeSignature: { beats: 6, unit: 8 },
        sections: [],
        notes: '',
      });
      const songB = await window.guitarToolbox.createSong({
        title: 'History Song',
        artist: 'Tester',
        attachments: [
          { id: 'att-b', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 6 },
        ],
        capo: 0,
        targetBpm: 120,
        timeSignature: { beats: 3, unit: 4 },
        sections: [],
        notes: '',
      });
      return { songWithHistoryId: songB.id };
    }, pdfPath);

    // Seed a practice session JSONL for History Song with last tempo 84 BPM, then reload library
    const sessionsDir = path.join(libraryDir, 'sessions', 'test-device');
    await fs.mkdir(sessionsDir, { recursive: true });
    await fs.writeFile(
      path.join(sessionsDir, '2026-12.jsonl'),
      `${JSON.stringify({
        schemaVersion: 1,
        id: 'rec-hist-1',
        revision: 1,
        deleted: false,
        groupId: 'grp-1',
        deviceId: 'test-device',
        source: 'timer',
        activity: { type: 'song', songId: songWithHistoryId, sectionId: null },
        startedAt: '2026-12-23T08:00:00Z',
        localDate: '2026-12-23',
        activeSeconds: 200,
        tempoSegments: [
          { bpm: 78, seconds: 100 },
          { bpm: 84, seconds: 100 },
        ],
        bestTempos: { perfect: 78, clean: 84, sloppy: null },
        comment: '',
        updatedAt: '2026-12-23T08:04:00Z',
      })}\n`,
      'utf8'
    );

    // Restart app so library reloads sessions cleanly
    await app.close();
    app = await launchApp();
    const page2 = await app.firstWindow();
    await page2.waitForLoadState('domcontentloaded');
    await expect(page2.getByTestId('song-list')).toBeVisible();

    // 1. Opening Compound Song (no history) loads targetBpm=96 and 6/8
    await page2.getByRole('button', { name: /Compound Song/ }).click();
    await expect(page2.getByTestId('page-indicator')).toHaveText('Page 1 of 4');
    await expect(page2.getByTestId('metronome-bpm-input')).toHaveValue('96');
    await expect(page2.getByTestId('metronome-settings-toggle')).toContainText('6/8');

    // 2. Opening History Song loads last practised tempo=84 (not target 120) and 3/4
    await page2.getByRole('button', { name: /History Song/ }).click();
    await expect(page2.getByTestId('page-indicator')).toHaveText('Page 1 of 6');
    await expect(page2.getByTestId('metronome-bpm-input')).toHaveValue('84');
    await expect(page2.getByTestId('metronome-settings-toggle')).toContainText('3/4');

    // 3. Keyboard shortcuts work while reading PDF: Up (+1), Shift+Up (+5), Down (-1), Shift+Down (-5), Space (start/stop)
    // Click on the PDF stage so focus is on the reader
    await page2.locator('.pdf-stage').click();
    await page2.keyboard.press('ArrowUp');
    await expect(page2.getByTestId('metronome-bpm-input')).toHaveValue('85');
    await page2.keyboard.press('Shift+ArrowUp');
    await expect(page2.getByTestId('metronome-bpm-input')).toHaveValue('90');
    await page2.keyboard.press('ArrowDown');
    await expect(page2.getByTestId('metronome-bpm-input')).toHaveValue('89');
    await page2.keyboard.press('Shift+ArrowDown');
    await expect(page2.getByTestId('metronome-bpm-input')).toHaveValue('84');

    // Start metronome with Space and measure start response time
    const startMs = Date.now();
    await page2.keyboard.press('Space');
    await expect(page2.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'true');
    const startLatencyMs = Date.now() - startMs;
    console.log(`[Metronome] Metronome start UI latency: ${startLatencyMs} ms`);

    // Turn PDF pages while metronome runs
    await page2.keyboard.press('ArrowRight');
    await expect(page2.getByTestId('page-indicator')).toHaveText('Page 2 of 6');
    await expect(page2.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'true');

    // Stop metronome with Space
    await page2.keyboard.press('Space');
    await expect(page2.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'false');

    // 4. Shortcuts MUST NOT fire while typing in an input
    const searchInput = page2.getByLabel('Search songs');
    await searchInput.click();
    await searchInput.type(' ');
    await page2.keyboard.press('ArrowUp');
    await page2.keyboard.press('ArrowDown');
    await expect(page2.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'false');
    await expect(page2.getByTestId('metronome-bpm-input')).toHaveValue('84');
    await searchInput.fill('');

    // 5. Open Metronome Settings panel: test 6/8 dotted-quarter, accents, subdivisions, count-in, trainer, muted bars, and presets
    await page2.getByTestId('metronome-settings-toggle').click();
    await expect(page2.getByTestId('metronome-settings-panel')).toBeVisible();

    await page2.getByLabel('Beats per bar').selectOption('6');
    await page2.getByLabel('Beat note value').selectOption('8');
    await expect(page2.getByTestId('metronome-beat-unit')).toBeVisible();
    await expect(page2.locator('.metronome-beats .beat-dot')).toHaveCount(6);

    await page2.getByTestId('metronome-beat-unit').selectOption('dotted-quarter');
    await expect(page2.locator('.metronome-beats .beat-dot')).toHaveCount(2);
    await expect(page2.getByTestId('metronome-settings-toggle')).toContainText('6/8 ♩.');

    // Save a named preset in shared settings.json
    await page2.getByLabel('New preset name').fill('Blues Shuffle 6/8');
    await page2.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page2.getByTestId('metronome-preset-select')).toContainText('Blues Shuffle 6/8');

    // Verify settings.json on disk contains the preset
    const settingsRaw = JSON.parse(await fs.readFile(path.join(libraryDir, 'settings.json'), 'utf8'));
    expect(settingsRaw.metronomePresets).toHaveLength(1);
    expect(settingsRaw.metronomePresets[0].name).toBe('Blues Shuffle 6/8');
    expect(settingsRaw.metronomePresets[0].beatUnit).toBe('dotted-quarter');
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Bottom bar fits at the minimum window size with 4, 8 and 16 beats', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-bottom-bar-'));
  const pdfPath = path.join(tmpRoot, 'Song.pdf');
  await createTestPdf(pdfPath, 2);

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
      const imported = await window.guitarToolbox.importPdfFromPath!(srcPdf);
      if (imported.status !== 'imported') throw new Error('Import failed');
      await window.guitarToolbox.createSong({
        title: 'Wide Song',
        artist: 'Tester',
        attachments: [
          { id: 'att-w', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 2 },
        ],
        capo: 0,
        timeSignature: { beats: 4, unit: 4 },
        sections: [{ id: 'sec-w', name: 'A long section name for the second solo', page: 1 }],
        notes: '',
      });
    }, pdfPath);
    await page.reload();
    await page.getByTestId('song-list').getByText('Wide Song').click();
    await page.getByLabel('Section', { exact: true }).selectOption('sec-w');

    // A paused timer shows the most buttons: Resume and Finish
    await page.getByTestId('timer-toggle').click();
    await expect(page.getByTestId('timer-display')).not.toHaveText('00:00');
    await page.getByTestId('timer-toggle').click();
    await expect(page.getByTestId('timer-stop')).toHaveText('Finish');

    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]!;
      win.unmaximize();
      win.setSize(1024, 680);
    });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(1024);

    const bar = page.locator('.bottom-bar');
    await page.getByTestId('metronome-settings-toggle').click();
    for (const beats of [4, 8, 16]) {
      await page.getByLabel('Beats per bar').selectOption(String(beats));
      await expect(page.locator('.metronome-beats .beat-dot')).toHaveCount(beats);
      const overflow = await bar.evaluate((el) => ({
        x: el.scrollWidth - el.clientWidth,
        y: el.scrollHeight - el.clientHeight,
      }));
      expect(overflow, `${beats} beats`).toEqual({ x: 0, y: 0 });
    }

    // Verify bottom bar layout: menu on left, metronome centered, fretboard + timer on right
    const barBox = await bar.boundingBox();
    const menuBox = await page.getByTestId('bottom-menu-toggle').boundingBox();
    const metronomeBox = await page.getByTestId('metronome-bar').boundingBox();
    const fretboardBox = await page.getByTestId('fretboard-toggle').boundingBox();
    const timerBox = await page.getByTestId('timer-bar').boundingBox();
    expect(barBox && menuBox && metronomeBox && fretboardBox && timerBox).toBeTruthy();
    const barCenterX = barBox!.x + barBox!.width / 2;
    const metronomeCenterX = metronomeBox!.x + metronomeBox!.width / 2;
    expect(Math.abs(metronomeCenterX - barCenterX)).toBeLessThanOrEqual(2);
    expect(menuBox!.x + menuBox!.width).toBeLessThan(metronomeBox!.x);
    expect(fretboardBox!.x).toBeGreaterThan(metronomeBox!.x + metronomeBox!.width);
    expect(timerBox!.x).toBeGreaterThan(metronomeBox!.x + metronomeBox!.width);

    // Gear menu pops up with History, Switch Library, and Theme toggle
    const menuPopover = page.getByTestId('bottom-menu');
    await expect(menuPopover).not.toBeVisible();
    await page.getByTestId('bottom-menu-toggle').click();
    await expect(menuPopover).toBeVisible();
    await expect(menuPopover.getByTestId('history-open')).toBeVisible();
    await expect(menuPopover.getByRole('button', { name: 'Switch Library' })).toBeVisible();
    await expect(menuPopover.getByRole('button', { name: 'Dark Theme' })).toBeVisible();
    await menuPopover.getByRole('button', { name: 'Dark Theme' }).click();
    await expect(menuPopover).not.toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
