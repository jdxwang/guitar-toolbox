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
    await expect(page2.getByTestId('page-indicator')).toHaveText('1 / 4');
    await expect(page2.getByTestId('metronome-bpm-input')).toHaveValue('96');
    await expect(page2.getByTestId('metronome-timesig')).toHaveAttribute(
      'aria-label',
      'Time signature 6/8'
    );

    // 2. Opening History Song loads last practised tempo=84 (not target 120) and 3/4
    await page2.getByRole('button', { name: /History Song/ }).click();
    await expect(page2.getByTestId('page-indicator')).toHaveText('1 / 6');
    await expect(page2.getByTestId('metronome-bpm-input')).toHaveValue('84');
    await expect(page2.getByTestId('metronome-timesig')).toHaveAttribute(
      'aria-label',
      'Time signature 3/4'
    );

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
    await expect(page2.getByTestId('page-indicator')).toHaveText('2 / 6');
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
    await expect(page2.getByTestId('metronome-timesig')).toHaveAttribute(
      'aria-label',
      'Time signature 6/8, dotted quarter beat'
    );
    await expect(page2.getByTestId('metronome-timesig')).not.toContainText('♩.');

    // Save, load, rename, and delete a preset in shared settings.json
    const popover = page2.getByTestId('metronome-settings-panel');
    await popover.getByRole('button', { name: 'Save…' }).click();
    await popover.getByLabel('New preset name').fill('Blues Shuffle 6/8');
    await popover.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page2.getByTestId('metronome-preset-select')).toContainText('Blues Shuffle 6/8');

    // Verify settings.json on disk contains the preset
    const settingsRaw = JSON.parse(await fs.readFile(path.join(libraryDir, 'settings.json'), 'utf8'));
    expect(settingsRaw.metronomePresets).toHaveLength(1);
    expect(settingsRaw.metronomePresets[0].name).toBe('Blues Shuffle 6/8');
    expect(settingsRaw.metronomePresets[0].beatUnit).toBe('dotted-quarter');

    // Load, rename, and delete the preset via the ⋯ menu
    const presetId = settingsRaw.metronomePresets[0].id as string;
    await page2.getByLabel('Beats per bar').selectOption('4');
    await page2.getByTestId('metronome-preset-select').selectOption(presetId);
    await expect(page2.getByTestId('metronome-timesig')).toHaveAttribute(
      'aria-label',
      'Time signature 6/8, dotted quarter beat'
    );

    await popover.getByRole('button', { name: 'Preset actions' }).click();
    await popover.getByRole('button', { name: 'Rename' }).click();
    await popover.getByLabel('Rename preset').fill('Renamed 6/8');
    await popover.getByLabel('Rename preset').press('Enter');
    await expect(page2.getByTestId('metronome-preset-select')).toContainText('Renamed 6/8');

    await popover.getByRole('button', { name: 'Preset actions' }).click();
    await popover.getByRole('button', { name: 'Delete' }).click();
    const deletePresetDialog = page2.getByTestId('delete-preset-modal');
    await expect(deletePresetDialog).toBeVisible();
    await deletePresetDialog.getByRole('button', { name: 'Delete Preset' }).click();
    await expect(page2.getByTestId('metronome-preset-select')).toContainText('No presets saved');
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Metronome popover: beats, keyboard Space/Enter, closing, playback, scrolling, and read-only presets', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-metronome-popover-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');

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

    // Before opening a library (read-only / no writable library), preset controls are disabled with explanation
    await page.getByTestId('metronome-settings-toggle').click();
    const popover = page.getByTestId('metronome-settings-panel');
    await expect(popover).toBeVisible();
    await expect(page.getByTestId('metronome-preset-select')).toBeDisabled();
    await expect(popover.getByRole('button', { name: 'Save…' })).toBeDisabled();
    await expect(page.getByTestId('metronome-presets-readonly')).toBeVisible();
    await page.getByTestId('metronome-settings-toggle').click();
    await expect(popover).not.toBeVisible();

    // Create writable library
    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();

    // Open popover and test beat cycling (accent -> normal -> off) synced immediately with bottom bar, including during playback
    await page.getByTestId('metronome-settings-toggle').click();
    await expect(popover).toBeVisible();

    const beat2Btn = popover.locator('.mp-beat-btn').nth(1);
    const barDot2 = page.locator('.metronome-beats .beat-dot').nth(1);
    await expect(beat2Btn).toHaveAttribute('aria-label', 'Beat 2, normal');
    await expect(barDot2).toHaveAttribute('data-beat-state', 'normal');

    await beat2Btn.click();
    await expect(beat2Btn).toHaveAttribute('aria-label', 'Beat 2, accent');
    await expect(barDot2).toHaveAttribute('data-beat-state', 'accent');

    await beat2Btn.click();
    await expect(beat2Btn).toHaveAttribute('aria-label', 'Beat 2, off');
    await expect(barDot2).toHaveAttribute('data-beat-state', 'off');

    // Space with a beat button focused plays/stops and does NOT change the beat; Enter changes it
    await beat2Btn.focus();
    await page.keyboard.press('Space');
    await expect(page.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'true');
    await expect(beat2Btn).toHaveAttribute('aria-label', 'Beat 2, off');

    await page.keyboard.press('Enter');
    await expect(beat2Btn).toHaveAttribute('aria-label', 'Beat 2, normal');
    await expect(barDot2).toHaveAttribute('data-beat-state', 'normal');

    // Clicking a beat circle directly in the bottom bar cycles its state during playback
    await barDot2.click();
    await expect(barDot2).toHaveAttribute('data-beat-state', 'accent');
    await expect(beat2Btn).toHaveAttribute('aria-label', 'Beat 2, accent');
    await expect(page.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'true');
    await expect(popover).toBeVisible();

    // Changing settings during playback does not stop playback, and Play/+ keep popover open
    await popover.getByRole('button', { name: 'Shuffle' }).click();
    await expect(popover.getByRole('button', { name: 'Shuffle' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await page.getByLabel('+1 BPM').click();
    await expect(popover).toBeVisible();
    await expect(page.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'true');

    // Stop playback via Play button -> popover stays open
    await page.getByTestId('metronome-toggle').click();
    await expect(page.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'false');
    await expect(popover).toBeVisible();

    // Regression: clicking a bottom bar circle while 4/4 plays after loading a 24-beat preset
    // must preserve beats 5-24 instead of truncating config.accents to 4 entries.
    await page.getByTestId('metronome-bpm-input').fill('20');
    await page.getByTestId('metronome-bpm-input').press('Enter');
    await popover.getByLabel('Beats per bar').selectOption('24');
    // Set beat 6 (index 5) and beat 24 (index 23) to off (normal -> accent -> off)
    const beat6Btn = popover.locator('.mp-beat-btn').nth(5);
    const beat24Btn = popover.locator('.mp-beat-btn').nth(23);
    await beat6Btn.click();
    await beat6Btn.click();
    await expect(beat6Btn).toHaveAttribute('aria-label', 'Beat 6, off');
    await beat24Btn.click();
    await beat24Btn.click();
    await expect(beat24Btn).toHaveAttribute('aria-label', 'Beat 24, off');

    await popover.getByRole('button', { name: 'Save…' }).click();
    await popover.getByLabel('New preset name').fill('24 Beat Pattern');
    await popover.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('metronome-preset-select')).toContainText('24 Beat Pattern');
    const saved24Settings = JSON.parse(
      await fs.readFile(path.join(libraryDir, 'settings.json'), 'utf8')
    );
    const preset24Id = saved24Settings.metronomePresets.find(
      (p: { name: string }) => p.name === '24 Beat Pattern'
    ).id as string;

    // Switch back to 4/4 and start playing at 20 BPM (bar 1 lasts 12 seconds)
    await popover.getByLabel('Beats per bar').selectOption('4');
    await expect(page.locator('.metronome-beats .beat-dot')).toHaveCount(4);
    await page.getByTestId('metronome-toggle').click();
    await expect(page.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'true');

    // Load the 24-beat preset mid-bar while 4/4 is still playing in the bottom bar
    await page.getByTestId('metronome-preset-select').selectOption(preset24Id);
    await expect(page.locator('.metronome-beats .beat-dot')).toHaveCount(4);
    await expect(beat6Btn).toHaveAttribute('aria-label', 'Beat 6, off');
    await expect(beat24Btn).toHaveAttribute('aria-label', 'Beat 24, off');

    // Click beat 2 in the bottom bar before bar 2 starts
    const barDot2BeforeNextBar = page.locator('.metronome-beats .beat-dot').nth(1);
    const prevBeat2State = await barDot2BeforeNextBar.getAttribute('data-beat-state');
    await barDot2BeforeNextBar.click();
    await expect(barDot2BeforeNextBar).not.toHaveAttribute('data-beat-state', prevBeat2State!);

    // Beats 6 and 24 must still be off, and saving a preset must keep all 24 states intact
    await expect(beat6Btn).toHaveAttribute('aria-label', 'Beat 6, off');
    await expect(beat24Btn).toHaveAttribute('aria-label', 'Beat 24, off');
    await popover.getByRole('button', { name: 'Save…' }).click();
    await popover.getByLabel('New preset name').fill('24 Beat Edited');
    await popover.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('metronome-preset-select')).toContainText('24 Beat Edited');
    const edited24Settings = JSON.parse(
      await fs.readFile(path.join(libraryDir, 'settings.json'), 'utf8')
    );
    const edited24 = edited24Settings.metronomePresets.find(
      (p: { name: string }) => p.name === '24 Beat Edited'
    );
    expect(edited24.accents).toHaveLength(24);
    expect(edited24.accents[5]).toBe('silent');
    expect(edited24.accents[23]).toBe('silent');

    // Clean up presets and restore 4/4, stopped state for subsequent assertions
    await page.getByTestId('metronome-toggle').click();
    await expect(page.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'false');
    await page.getByTestId('metronome-preset-select').selectOption(edited24.id);
    await popover.getByRole('button', { name: 'Preset actions' }).click();
    await popover.getByRole('button', { name: 'Delete' }).click();
    await page.getByTestId('delete-preset-modal').getByRole('button', { name: 'Delete Preset' }).click();
    await expect(page.getByTestId('metronome-preset-select')).not.toContainText('24 Beat Edited');
    await page.getByTestId('metronome-preset-select').selectOption(preset24Id);
    await popover.getByRole('button', { name: 'Preset actions' }).click();
    await popover.getByRole('button', { name: 'Delete' }).click();
    await page.getByTestId('delete-preset-modal').getByRole('button', { name: 'Delete Preset' }).click();
    await expect(page.getByTestId('metronome-preset-select')).toContainText('No presets saved');
    await popover.getByLabel('Beats per bar').selectOption('4');

    // Closing: close button, Escape, settings button
    await popover.getByRole('button', { name: 'Close metronome settings' }).click();
    await expect(popover).not.toBeVisible();

    // Escape while naming with focus on another control cancels naming first, then closes on next Escape
    await page.getByTestId('metronome-settings-toggle').click();
    await expect(popover).toBeVisible();
    await popover.getByRole('button', { name: 'Save…' }).click();
    await popover.getByLabel('New preset name').fill('Draft Name');
    await page.keyboard.press('Tab');
    await expect(popover.getByRole('button', { name: 'Save', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(popover).toBeVisible();
    await expect(popover.getByRole('button', { name: 'Save…' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(popover).not.toBeVisible();

    // Outside click with an unfinished number commits the number, closes, and lets the click do its normal job
    await page.getByTestId('metronome-settings-toggle').click();
    await popover.getByRole('switch', { name: 'Muted bars' }).click();
    const playBarsInput = popover.getByLabel('Play bars');
    await playBarsInput.click();
    await playBarsInput.fill('3');
    const searchInput = page.getByLabel('Search songs');
    await searchInput.click();
    await expect(popover).not.toBeVisible();
    await expect(searchInput).toBeFocused();
    await expect(page.getByTestId('metronome-muted-tag')).toHaveText('Mute 3:1');

    // Outside click with a typed preset name AND a newly edited number saves the new number in the preset
    await page.getByTestId('metronome-settings-toggle').click();
    await popover.getByRole('button', { name: 'Save…' }).click();
    await popover.getByLabel('New preset name').fill('Outside Saved');
    const playBarsInput2 = popover.getByLabel('Play bars');
    await playBarsInput2.click();
    await playBarsInput2.fill('5');
    await page.locator('.sidebar-title').click();
    await expect(popover).not.toBeVisible();
    await expect(page.getByTestId('metronome-muted-tag')).toHaveText('Mute 5:1');

    await page.getByTestId('metronome-settings-toggle').click();
    await expect(page.getByTestId('metronome-preset-select')).toContainText('Outside Saved');

    // Outside click with a blank preset name discards it and closes
    await popover.getByRole('button', { name: 'Save…' }).click();
    await popover.getByLabel('New preset name').fill('   ');
    await page.locator('.sidebar-title').click();
    await expect(popover).not.toBeVisible();

    const settingsRaw = JSON.parse(await fs.readFile(path.join(libraryDir, 'settings.json'), 'utf8'));
    expect(settingsRaw.metronomePresets).toHaveLength(1);
    expect(settingsRaw.metronomePresets[0].name).toBe('Outside Saved');
    expect(settingsRaw.metronomePresets[0].mutedBars.playBars).toBe(5);

    // Sound & count-in toggle draws its keyboard focus ring inside the clipped container
    await page.getByTestId('metronome-settings-toggle').click();
    const soundToggle = popover.getByTestId('metronome-sound-toggle');
    await popover.getByLabel('Mute bars').focus();
    await page.keyboard.press('Tab');
    await expect(soundToggle).toBeFocused();
    const soundOutline = await soundToggle.evaluate((el) => {
      const style = window.getComputedStyle(el);
      return {
        style: style.outlineStyle,
        width: Number.parseFloat(style.outlineWidth),
        offset: Number.parseFloat(style.outlineOffset),
      };
    });
    expect(soundOutline.style).not.toBe('none');
    expect(soundOutline.width).toBeGreaterThan(0);
    expect(soundOutline.offset).toBeLessThan(0);
    await page.getByTestId('metronome-settings-toggle').click();
    await expect(popover).not.toBeVisible();

    // Fully expanded with 24 beats at 1024x680: header stays visible and volume slider is reachable by scrolling
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]!;
      win.unmaximize();
      win.setSize(1024, 680);
    });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(1024);

    await page.getByTestId('metronome-settings-toggle').click();
    await popover.getByLabel('Beats per bar').selectOption('24');
    await popover.getByRole('switch', { name: 'Speed trainer' }).click();
    await popover.getByTestId('metronome-sound-toggle').click();

    const header = popover.locator('.mp-header');
    const volumeSlider = popover.getByLabel('Metronome volume');
    await volumeSlider.scrollIntoViewIfNeeded();
    await expect(volumeSlider).toBeVisible();
    await expect(header).toBeVisible();
    const headerBox = await header.boundingBox();
    const popoverBox = await popover.boundingBox();
    expect(headerBox && popoverBox).toBeTruthy();
    expect(headerBox!.y).toBeGreaterThanOrEqual(popoverBox!.y - 1);
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Bottom bar fits at the minimum window size with 1, 4, 6, 12, 16 and 24 beats and both tags', async () => {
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
    const popover = page.getByTestId('metronome-settings-panel');
    // Enable both Muted bars and Speed trainer so both tags are visible
    await popover.getByRole('switch', { name: 'Speed trainer' }).click();
    await popover.getByRole('switch', { name: 'Muted bars' }).click();
    await expect(page.getByTestId('metronome-muted-tag')).toBeVisible();
    await expect(page.getByTestId('metronome-trainer-tag')).toBeVisible();

    const initialPlayBox = await page.getByTestId('metronome-toggle').boundingBox();
    const initialSettingsBox = await page.getByTestId('metronome-settings-toggle').boundingBox();
    expect(initialPlayBox && initialSettingsBox).toBeTruthy();

    for (const beats of [1, 4, 6, 12, 16, 24]) {
      await popover.getByLabel('Beats per bar').selectOption(String(beats));
      await expect(page.locator('.metronome-beats .beat-dot')).toHaveCount(beats);
      const overflow = await bar.evaluate((el) => ({
        x: el.scrollWidth - el.clientWidth,
        y: el.scrollHeight - el.clientHeight,
      }));
      expect(overflow, `${beats} beats`).toEqual({ x: 0, y: 0 });

      const playBox = await page.getByTestId('metronome-toggle').boundingBox();
      const settingsBox = await page.getByTestId('metronome-settings-toggle').boundingBox();
      expect(Math.abs(playBox!.x - initialPlayBox!.x), `${beats} beats play x`).toBeLessThanOrEqual(1);
      expect(
        Math.abs(settingsBox!.x - initialSettingsBox!.x),
        `${beats} beats settings x`
      ).toBeLessThanOrEqual(1);
    }

    // Close popover before checking gear menu
    await page.getByTestId('metronome-settings-toggle').click();
    await expect(popover).not.toBeVisible();

    // Verify bottom bar layout: menu on left, tags don't overlap menu, metronome centered, fretboard + timer on right
    const barBox = await bar.boundingBox();
    expect(barBox!.height).toBeLessThanOrEqual(68.5);
    for (const label of ['−1 BPM', '−5 BPM', '+1 BPM', '+5 BPM']) {
      const btnBox = await page.getByLabel(label, { exact: true }).boundingBox();
      expect(btnBox, label).not.toBeNull();
      expect(btnBox!.width, `${label} width`).toBeGreaterThanOrEqual(32);
      expect(btnBox!.height, `${label} height`).toBeGreaterThanOrEqual(24);
    }
    const menuBox = await page.getByTestId('bottom-menu-toggle').boundingBox();
    const tagsBox = await page.getByTestId('metronome-tags').boundingBox();
    const metronomeBox = await page.getByTestId('metronome-bar').boundingBox();
    const fretboardBox = await page.getByTestId('fretboard-toggle').boundingBox();
    const timerBox = await page.getByTestId('timer-bar').boundingBox();
    expect(barBox && menuBox && tagsBox && metronomeBox && fretboardBox && timerBox).toBeTruthy();
    const barCenterX = barBox!.x + barBox!.width / 2;
    const metronomeCenterX = metronomeBox!.x + metronomeBox!.width / 2;
    expect(Math.abs(metronomeCenterX - barCenterX)).toBeLessThanOrEqual(2);
    expect(menuBox!.x + menuBox!.width).toBeLessThan(tagsBox!.x);
    expect(tagsBox!.x + tagsBox!.width).toBeLessThan(metronomeBox!.x);
    expect(fretboardBox!.x).toBeGreaterThan(metronomeBox!.x + metronomeBox!.width);
    expect(timerBox!.x).toBeGreaterThan(metronomeBox!.x + metronomeBox!.width);

    // History button sits on the bottom-right; gear menu holds Switch Library, Theme toggle, and Start timer with metronome
    await expect(page.getByTestId('history-open')).toBeVisible();
    const menuPopover = page.getByTestId('bottom-menu');
    await expect(menuPopover).not.toBeVisible();
    await page.getByTestId('bottom-menu-toggle').click();
    await expect(menuPopover).toBeVisible();
    await expect(menuPopover.getByRole('button', { name: 'Switch Library' })).toBeVisible();
    await expect(menuPopover.getByRole('button', { name: 'Dark Theme' })).toBeVisible();
    await expect(menuPopover.getByTestId('auto-timer-toggle')).toBeVisible();
    await menuPopover.getByRole('button', { name: 'Dark Theme' }).click();
    await expect(menuPopover).not.toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Phase 7: synchronous step bursts, ±5 buttons, digits-only inputs, timer sync, and immediate close persistence', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-phase7-e2e-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');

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

    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();

    const bpmInput = page.getByTestId('metronome-bpm-input');
    await expect(bpmInput).toHaveValue('120');

    // 1. 20 synchronous button clicks in one page.evaluate add 20 when stopped
    await page.evaluate(() => {
      const btn = document.querySelector<HTMLButtonElement>('button[aria-label="+1 BPM"]');
      if (!btn) throw new Error('Missing +1 BPM button');
      for (let i = 0; i < 20; i += 1) btn.click();
    });
    await expect(bpmInput).toHaveValue('140');

    // Same while playing
    await page.getByTestId('metronome-toggle').click();
    await expect(page.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'true');
    await page.evaluate(() => {
      const btn = document.querySelector<HTMLButtonElement>('button[aria-label="+1 BPM"]');
      if (!btn) throw new Error('Missing +1 BPM button');
      for (let i = 0; i < 20; i += 1) btn.click();
    });
    await expect(bpmInput).toHaveValue('160');

    // ±5 buttons and clamping at 300 and 20
    await page.getByLabel('+5 BPM', { exact: true }).click();
    await expect(bpmInput).toHaveValue('165');
    await page.getByLabel('−5 BPM', { exact: true }).click();
    await expect(bpmInput).toHaveValue('160');

    await page.evaluate(() => {
      const up5 = document.querySelector<HTMLButtonElement>('button[aria-label="+5 BPM"]');
      for (let i = 0; i < 40; i += 1) up5?.click();
    });
    await expect(bpmInput).toHaveValue('300');

    await page.evaluate(() => {
      const dn5 = document.querySelector<HTMLButtonElement>('button[aria-label="−5 BPM"]');
      for (let i = 0; i < 80; i += 1) dn5?.click();
    });
    await expect(bpmInput).toHaveValue('20');
    await page.getByTestId('metronome-toggle').click();
    await expect(page.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'false');

    // 2. BPM box: typing 1a2 0 gives 120; paste cases; Escape; empty; ↑/↓ with & without Shift
    await bpmInput.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('1a2 0');
    await expect(bpmInput).toHaveValue('120');
    await page.keyboard.press('Enter');
    await expect(bpmInput).toHaveValue('120');

    const dispatchPaste = async (selector: string, text: string) => {
      await page.evaluate(
        ({ sel, val }) => {
          const el = document.querySelector<HTMLInputElement>(sel);
          if (!el) throw new Error(`Missing ${sel}`);
          el.focus();
          el.select();
          const dt = new DataTransfer();
          dt.setData('text/plain', val);
          const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
          el.dispatchEvent(ev);
        },
        { sel: selector, val: text }
      );
    };

    // Valid paste with spaces around digits
    await dispatchPaste('[data-testid="metronome-bpm-input"]', ' 135 ');
    await page.keyboard.press('Enter');
    await expect(bpmInput).toHaveValue('135');

    // Invalid pastes change nothing
    for (const bad of ['1 20', '120 bpm', '12.5', '-5']) {
      await dispatchPaste('[data-testid="metronome-bpm-input"]', bad);
      await expect(bpmInput, `paste ${bad}`).toHaveValue('135');
    }

    // Drop on unfocused BPM box: invalid drop changes nothing; valid drop replaces value, focuses, and saves on blur
    const dispatchDrop = async (selector: string, text: string) => {
      await page.evaluate(
        ({ sel, val }) => {
          const el = document.querySelector<HTMLInputElement>(sel);
          if (!el) throw new Error(`Missing ${sel}`);
          const dt = new DataTransfer();
          dt.setData('text/plain', val);
          const ev = new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true });
          el.dispatchEvent(ev);
        },
        { sel: selector, val: text }
      );
    };

    await page.getByTestId('empty-selection').click();
    await expect(bpmInput).not.toBeFocused();
    await dispatchDrop('[data-testid="metronome-bpm-input"]', '1 20');
    await expect(bpmInput).toHaveValue('135');
    await expect(bpmInput).not.toBeFocused();

    await dispatchDrop('[data-testid="metronome-bpm-input"]', '120');
    await expect(bpmInput).toHaveValue('120');
    await expect(bpmInput).toBeFocused();
    // Leaving the field saves 120 (verify by stepping +1 -> 121)
    await page.getByTestId('empty-selection').click();
    await expect(bpmInput).toHaveValue('120');
    await page.keyboard.press('ArrowUp');
    await expect(bpmInput).toHaveValue('121');

    // Drop + Escape restores old value, drop + Enter saves new value (restore 135 for following checks)
    await dispatchDrop('[data-testid="metronome-bpm-input"]', '99');
    await expect(bpmInput).toHaveValue('99');
    await page.keyboard.press('Escape');
    await expect(bpmInput).toHaveValue('121');
    await dispatchDrop('[data-testid="metronome-bpm-input"]', ' 135 ');
    await page.keyboard.press('Enter');
    await expect(bpmInput).toHaveValue('135');

    // Escape restores old value
    await bpmInput.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('99');
    await page.keyboard.press('Escape');
    await expect(bpmInput).toHaveValue('135');

    // Empty restores old value
    await bpmInput.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Enter');
    await expect(bpmInput).toHaveValue('135');

    // ↑/↓ inside BPM box (including after typing valid text)
    await bpmInput.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('140');
    await page.keyboard.press('ArrowUp');
    await expect(bpmInput).toHaveValue('141');
    await page.keyboard.press('Shift+ArrowUp');
    await expect(bpmInput).toHaveValue('146');
    await page.keyboard.press('Shift+ArrowDown');
    await expect(bpmInput).toHaveValue('141');
    await page.keyboard.press('ArrowDown');
    await expect(bpmInput).toHaveValue('140');
    await page.keyboard.press('Escape');

    // Repeat typing & pasting in Speed Trainer Start field
    await page.getByTestId('metronome-settings-toggle').click();
    const popover = page.getByTestId('metronome-settings-panel');
    await popover.getByRole('switch', { name: 'Speed trainer' }).click();
    const trainerStart = popover.getByLabel('Trainer start BPM');
    await trainerStart.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('9x5 ');
    await expect(trainerStart).toHaveValue('95');
    await page.keyboard.press('Enter');
    await expect(trainerStart).toHaveValue('95');
    await dispatchPaste('input[aria-label="Trainer start BPM"]', ' 105 ');
    await page.keyboard.press('Enter');
    await expect(trainerStart).toHaveValue('105');
    await dispatchPaste('input[aria-label="Trainer start BPM"]', '1 05');
    await expect(trainerStart).toHaveValue('105');
    await popover.getByRole('switch', { name: 'Speed trainer' }).click();
    await page.getByTestId('metronome-settings-toggle').click();

    // 3. ↑/↓ outside the box still changes tempo once per press
    await page.getByTestId('empty-selection').click();
    await page.keyboard.press('ArrowUp');
    await expect(bpmInput).toHaveValue('141');
    await page.keyboard.press('Shift+ArrowUp');
    await expect(bpmInput).toHaveValue('146');

    // 4. Quick changes while playing: saved practice record's last tempo matches bottom bar
    await page.getByTestId('metronome-toggle').click();
    await page.getByTestId('timer-toggle').click();
    await expect(page.getByTestId('timer-display')).not.toHaveText('00:00');
    await page.evaluate(() => {
      const btn = document.querySelector<HTMLButtonElement>('button[aria-label="+1 BPM"]');
      for (let i = 0; i < 12; i += 1) btn?.click();
    });
    await expect(bpmInput).toHaveValue('158');
    await page.waitForTimeout(1100);
    await page.getByTestId('timer-stop').click();
    const saveModal = page.getByTestId('practice-save-modal');
    await expect(saveModal).toBeVisible();
    await saveModal.getByRole('button', { name: /^Save/ }).click();
    await expect(saveModal).not.toBeVisible();

    const savedRecords = await page.evaluate(async () => {
      const cfg = await window.guitarToolbox.getAppConfig();
      const opened = await window.guitarToolbox.openLibrary(cfg.libraryPath!, {
        createIfMissing: false,
      });
      return opened.status === 'opened' ? opened.state.practiceRecords : [];
    });
    expect(savedRecords.length).toBeGreaterThan(0);
    const lastSegs = savedRecords[savedRecords.length - 1]!.tempoSegments;
    expect(lastSegs[lastSegs.length - 1]?.bpm).toBe(158);
    await page.getByTestId('metronome-toggle').click();

    // 5. Change tempo, close at once (within 300 ms debounce), reopen with no song selected: last tempo is back
    await page.getByLabel('+5 BPM', { exact: true }).click();
    await expect(bpmInput).toHaveValue('163');
    await app.close();

    app = await launchApp();
    const page2 = await app.firstWindow();
    await page2.waitForLoadState('domcontentloaded');
    await expect(page2.getByTestId('empty-selection')).toBeVisible();
    await expect(page2.getByTestId('metronome-bpm-input')).toHaveValue('163');
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
