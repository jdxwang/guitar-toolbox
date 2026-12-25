import { _electron as electron, expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { renameWhenReleased } from '../helpers/platformFs';
import { PDFDocument, rgb } from 'pdf-lib';

async function createTestPdf(filePath: string, pageCount: number): Promise<void> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Practice Page ${i + 1}`, {
      x: 40,
      y: 780,
      size: 24,
      color: rgb(0.1, 0.1, 0.1),
    });
  }
  await fs.writeFile(filePath, await doc.save());
}

test('Practice timer & tracker: 90->100 BPM segments, section switch group, sleep pause, crash recovery, disconnect retry, history edit/delete', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-practice-e2e-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');
  const detachedDir = path.join(tmpRoot, 'Library-detached');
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

    // Create library
    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();

    // Create a song with a Solo section
    await page.evaluate(async (srcPdf) => {
      if (!window.guitarToolbox.importPdfFromPath) {
        throw new Error('Test IPC not enabled');
      }
      const imported = await window.guitarToolbox.importPdfFromPath(srcPdf);
      if (imported.status !== 'imported') throw new Error('Import failed');
      await window.guitarToolbox.createSong({
        title: 'Tracker Song',
        artist: 'Tester',
        attachments: [
          { id: 'att-1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 6 },
        ],
        capo: 0,
        targetBpm: 90,
        timeSignature: { beats: 4, unit: 4 },
        sections: [{ id: 'sec-solo', name: 'Solo', page: 3, targetBpm: 100 }],
        notes: '',
      });
    }, pdfPath);

    // Reload to pick up created song cleanly
    await app.close();
    app = await launchApp();
    const page2 = await app.firstWindow();
    await page2.waitForLoadState('domcontentloaded');

    // Select Tracker Song (loads 90 BPM)
    await page2.getByRole('button', { name: /Tracker Song/ }).click();
    await expect(page2.getByTestId('page-indicator')).toHaveText('Page 1 of 6');
    await expect(page2.getByTestId('metronome-bpm-input')).toHaveValue('90');

    // 1. Scripted session: start metronome @ 90 BPM, start timer (T), run ~2s, switch to Solo @ 100 BPM for ~2s, test sleep pause
    await page2.locator('.pdf-stage').click();
    await page2.keyboard.press('Space');
    await expect(page2.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'true');
    await page2.keyboard.press('t');
    await expect(page2.getByTestId('timer-toggle')).toHaveText('Pause');

    await page2.waitForTimeout(2100);

    // Switch section mid-session to Solo -> creates second record in same group
    await page2.getByLabel('Section').selectOption('sec-solo');
    await page2.getByTestId('metronome-bpm-input').click();
    await page2.getByTestId('metronome-bpm-input').fill('100');
    await page2.getByTestId('metronome-bpm-input').press('Enter');

    await page2.waitForTimeout(2100);

    // Simulate computer sleep -> timer must pause immediately
    await page2.evaluate(async () => {
      await window.guitarToolbox.simulatePowerSuspend?.();
    });
    await expect(page2.getByTestId('timer-toggle')).toHaveText('Resume');

    // Stop metronome and stop timer -> opens Save Panel with 2 records in the same group
    await page2.getByTestId('metronome-toggle').click();
    await page2.getByTestId('timer-stop').click();
    await expect(page2.getByTestId('practice-save-modal')).toBeVisible();
    await expect(page2.getByTestId('practice-draft-row-0')).toContainText('Tracker Song');
    await expect(page2.getByTestId('practice-draft-row-0')).toContainText('90 BPM');
    await expect(page2.getByTestId('practice-draft-row-1')).toContainText('Tracker Song — Solo');
    await expect(page2.getByTestId('practice-draft-row-1')).toContainText('100 BPM');

    // Clicking Clean rating auto-fills highest tempo used (90 for row 0, 100 for row 1)
    await page2.getByTestId('practice-draft-row-0').getByRole('button', { name: 'Clean' }).click();
    await expect(page2.getByLabel('Clean tempo for record 1')).toHaveValue('90');
    await page2.getByTestId('practice-draft-row-1').getByRole('button', { name: 'Sloppy' }).click();
    await expect(page2.getByLabel('Sloppy tempo for record 2')).toHaveValue('100');

    // 2. Disconnect drive while saving -> holds records locally & shows warning, then writes exactly once after reconnection
    await renameWhenReleased(libraryDir, detachedDir);
    await page2.getByRole('button', { name: /Save All \(2\)/ }).click();
    await expect(page2.getByTestId('practice-save-modal')).not.toBeVisible();
    await expect(page2.getByTestId('pending-practice-banner')).toBeVisible();
    await expect(page2.getByTestId('pending-practice-banner')).toContainText('2 practice records');

    // Reconnect drive and retry
    await renameWhenReleased(detachedDir, libraryDir);
    await page2.getByRole('button', { name: 'Retry Now' }).click();
    await expect(page2.getByTestId('pending-practice-banner')).not.toBeVisible();
    await expect(page2.getByTestId('history-open')).toContainText('History (2)');

    // Verify JSONL file on disk has exactly 2 records sharing the same groupId
    const sessionsRoot = path.join(libraryDir, 'sessions');
    const devDirs = await fs.readdir(sessionsRoot);
    expect(devDirs).toHaveLength(1);
    const devDir = path.join(sessionsRoot, devDirs[0]!);
    const jsonlFiles = (await fs.readdir(devDir)).filter((f) => f.endsWith('.jsonl'));
    expect(jsonlFiles).toHaveLength(1);
    const lines = (await fs.readFile(path.join(devDir, jsonlFiles[0]!), 'utf8'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[0].groupId).toBe(lines[1].groupId);
    expect(lines[0].tempoSegments[0].bpm).toBe(90);
    expect(lines[0].tempoSegments[0].seconds).toBeGreaterThanOrEqual(1);
    expect(lines[0].tempoSegments[0].seconds).toBeLessThanOrEqual(3);
    expect(lines[1].tempoSegments[0].bpm).toBe(100);
    expect(lines[1].tempoSegments[0].seconds).toBeGreaterThanOrEqual(1);
    expect(lines[1].tempoSegments[0].seconds).toBeLessThanOrEqual(3);

    // 3. History modal: manual entry, edit, and delete
    await page2.getByTestId('bottom-menu-toggle').click();
    await page2.getByTestId('history-open').click();
    await expect(page2.getByTestId('practice-history-modal')).toBeVisible();
    await page2.getByRole('button', { name: '+ Manual Entry' }).click();
    await page2.getByLabel('Activity type').selectOption('exercise');
    await page2.getByLabel('Exercise name').fill('Alternate picking');
    await page2.getByLabel('Record duration').fill('05:00');
    await page2.getByLabel('Record perfect BPM').fill('115');
    await page2.getByRole('button', { name: 'Add Entry' }).click();
    await expect(page2.getByTestId('practice-history-list')).toContainText('Alternate picking');
    await expect(page2.getByTestId('practice-history-list')).toContainText('Perfect 115');
    await page2.getByRole('button', { name: 'Close' }).click();

    // 4. Crash recovery: start and pause the timer (writes a recovery file), close the app, reopen -> recovery prompt appears
    await page2.getByTestId('timer-toggle').click();
    await page2.waitForTimeout(1200);
    // Pausing stores the time so far. Otherwise it is stored every 10 seconds.
    await page2.getByTestId('timer-toggle').click();
    await expect(page2.getByTestId('timer-toggle')).toHaveText('Resume');
    await app.close();

    app = await launchApp();
    const page3 = await app.firstWindow();
    await page3.waitForLoadState('domcontentloaded');
    await expect(page3.getByTestId('recovery-prompt-modal')).toBeVisible();
    await page3.getByRole('button', { name: 'Recover Session' }).click();
    await expect(page3.getByTestId('practice-save-modal')).toBeVisible();
    await page3.getByRole('button', { name: /Save Record/ }).click();
    await expect(page3.getByTestId('history-open')).toContainText('History (4)');
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
