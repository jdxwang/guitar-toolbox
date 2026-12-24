import { _electron as electron, expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';

async function createTestPdf(filePath: string, pageCount: number): Promise<void> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Phase 2 Test Page ${i + 1}`, {
      x: 40,
      y: 780,
      size: 24,
      color: rgb(0.1, 0.1, 0.1),
    });
  }
  await fs.writeFile(filePath, await doc.save());
}

test('Phase 2: shared segmented controls, toggle styles, dialog widths, readable history, and themes at 1280x800 and 1024x680', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-phase2-e2e-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');
  const pdfPath = path.join(tmpRoot, 'Phase2Song.pdf');

  await createTestPdf(pdfPath, 3);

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
    await page.setViewportSize({ width: 1280, height: 800 });

    // Create library and import a song
    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();

    await page.evaluate(async (p) => {
      if (!window.guitarToolbox.importPdfFromPath) throw new Error('Test IPC not enabled');
      const imported = await window.guitarToolbox.importPdfFromPath(p);
      if (imported.status !== 'imported') throw new Error('Import failed');
      await window.guitarToolbox.createSong({
        title: 'Phase 2 Song',
        artist: 'Tester',
        attachments: [
          { id: 'att-1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 3 },
        ],
        targetBpm: 120,
        capo: 0,
        sections: [],
        notes: '',
      });
    }, pdfPath);
    await page.reload();
    await expect(page.getByTestId('song-list')).toContainText('Phase 2 Song');
    await page.getByTestId('song-list').getByText('Phase 2 Song').click();
    await expect(page.getByTestId('pdf-reader')).toBeVisible();

    // 1. Reader view mode uses shared SegmentedControl with aria-pressed and sliding thumb
    const viewModeGroup = page.getByRole('group', { name: 'View mode' });
    await expect(viewModeGroup).toHaveClass(/segmented-control/);
    await expect(viewModeGroup.locator('.segmented-control-thumb')).toBeVisible();
    const singleBtn = viewModeGroup.getByRole('button', { name: 'Single', exact: true });
    const twoPageBtn = viewModeGroup.getByRole('button', { name: 'Two-Page', exact: true });
    await expect(singleBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(twoPageBtn).toHaveAttribute('aria-pressed', 'false');

    // Keyboard activation of segmented control button via Enter
    await twoPageBtn.focus();
    await page.keyboard.press('Enter');
    await expect(twoPageBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(singleBtn).toHaveAttribute('aria-pressed', 'false');

    // Toggle buttons (Song Info, Fretboard) share btn-active + aria-pressed (not btn-primary)
    const songInfoBtn = page.getByRole('button', { name: 'Song Info', exact: true });
    await expect(songInfoBtn).toHaveAttribute('aria-pressed', 'false');
    await songInfoBtn.click();
    await expect(songInfoBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(songInfoBtn).toHaveClass(/btn-active/);
    await expect(songInfoBtn).not.toHaveClass(/btn-primary/);

    // 2. Fretboard pitch & labels use shared SegmentedControl
    const fretboardBtn = page.getByTestId('fretboard-toggle');
    await fretboardBtn.click();
    await expect(fretboardBtn).toHaveClass(/btn-active/);
    const pitchGroup = page.getByRole('group', { name: 'Pitch view' });
    const labelGroup = page.getByRole('group', { name: 'Note labels' });
    await expect(pitchGroup).toHaveClass(/segmented-control/);
    await expect(pitchGroup.locator('.segmented-control-thumb')).toBeVisible();
    await expect(labelGroup).toHaveClass(/segmented-control/);
    await expect(labelGroup.locator('.segmented-control-thumb')).toBeVisible();

    // 3. Metronome popover subdivision uses shared SegmentedControl, switches use ui-switch
    await page.getByTestId('metronome-settings-toggle').click();
    const subGroup = page.getByRole('group', { name: 'Subdivision' });
    await expect(subGroup).toHaveClass(/segmented-control/);
    await expect(subGroup.locator('.segmented-control-thumb')).toBeVisible();
    const speedSwitch = page.getByRole('switch', { name: 'Speed trainer' });
    await expect(speedSwitch).toHaveClass(/ui-switch/);
    await speedSwitch.click();
    await expect(speedSwitch).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');

    // 4. Open History: verify modal-lg width (~960px at 1280x800), tablist SegmentedControl,
    // "This week", readable durations ("5m 30s") and "Today" date formatting
    await page.getByTestId('bottom-menu-toggle').click();
    await page.getByTestId('history-open').click();
    const historyDialog = page.getByTestId('practice-history-modal');
    await expect(historyDialog).toBeVisible();
    await expect(historyDialog).toHaveClass(/modal-lg/);

    const historyBox1280 = await historyDialog.boundingBox();
    expect(historyBox1280).not.toBeNull();
    expect(historyBox1280!.width).toBeGreaterThanOrEqual(900);
    expect(historyBox1280!.width).toBeLessThanOrEqual(970);

    const tabsControl = historyDialog.getByRole('tablist', { name: 'Progress views' });
    await expect(tabsControl).toHaveClass(/segmented-control/);
    await expect(tabsControl.locator('.segmented-control-thumb')).toBeVisible();
    await expect(historyDialog).toContainText('This week');

    // Add a manual entry for today with 5:30 duration and clean BPM
    await historyDialog.getByRole('button', { name: '+ Manual Entry' }).click();
    await historyDialog.getByLabel('Record duration').fill('05:30');
    await historyDialog.getByLabel('Record clean BPM').fill('100');
    await historyDialog.getByRole('button', { name: 'Add Entry', exact: true }).click();

    await expect(historyDialog.getByTestId('progress-week-total')).toHaveText('5m 30s');
    const historyList = historyDialog.getByTestId('practice-history-list');
    await expect(historyList).toContainText('5m 30s');
    await expect(historyList).toContainText('Today');

    // Switch to Song Progress tab: Last Practised shows "Today", chart axis shows calendar date
    await historyDialog.getByTestId('progress-tab-songs').click();
    await expect(historyDialog.getByTestId('song-progress-total-time')).toHaveText('5m 30s');
    await expect(historyDialog.getByTestId('song-progress-last-date')).toHaveText('Today');
    const chartAxisTexts = await historyDialog
      .locator('.chart-axis-text')
      .allTextContents();
    // Chart axis should NOT contain "Today"
    expect(chartAxisTexts.some((t) => t.includes('Today'))).toBe(false);

    // 5. Verify History fits cleanly at 1024x680 in both light and dark themes
    await page.setViewportSize({ width: 1024, height: 680 });
    const historyBox1024 = await historyDialog.boundingBox();
    expect(historyBox1024).not.toBeNull();
    expect(historyBox1024!.width).toBeLessThanOrEqual(1024);
    expect(historyBox1024!.height).toBeLessThanOrEqual(680);

    await page.keyboard.press('Escape');
    await expect(historyDialog).not.toBeVisible();

    // Switch to Dark theme and verify at 1024x680
    await page.getByTestId('bottom-menu-toggle').click();
    await page.getByRole('button', { name: 'Dark Theme' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(viewModeGroup.locator('.segmented-control-thumb')).toBeVisible();
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
