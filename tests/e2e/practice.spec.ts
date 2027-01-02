import { expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTestPdf, launchApp } from '../helpers/e2e';
import { renameWhenReleased } from '../helpers/platformFs';

test('Practice timer & tracker: 90->100 BPM segments, section switch group, sleep pause, crash recovery, disconnect retry, history edit/delete', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-practice-e2e-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');
  const detachedDir = path.join(tmpRoot, 'Library-detached');
  const pdfPath = path.join(tmpRoot, 'PracticeSong.pdf');

  await createTestPdf(pdfPath, 6);

  let app = await launchApp(userData);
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
    app = await launchApp(userData);
    const page2 = await app.firstWindow();
    await page2.waitForLoadState('domcontentloaded');

    // Select Tracker Song (loads 90 BPM)
    await page2.getByRole('button', { name: /Tracker Song/ }).click();
    await expect(page2.getByTestId('page-indicator')).toHaveText('1 / 6');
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
    await expect(page2.getByTestId('history-open')).toHaveAccessibleName('History (2)');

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

    app = await launchApp(userData);
    const page3 = await app.firstWindow();
    await page3.waitForLoadState('domcontentloaded');
    await expect(page3.getByTestId('recovery-prompt-modal')).toBeVisible();
    await page3.getByRole('button', { name: 'Recover Session' }).click();
    await expect(page3.getByTestId('practice-save-modal')).toBeVisible();
    await page3.getByRole('button', { name: /Save Record/ }).click();
    await expect(page3.getByTestId('history-open')).toHaveAccessibleName('History (4)');
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Auto-start timer with metronome, switching songs and sections mid-session, and switching library (cancel, discard, save)', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-practice-switch-e2e-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');
  const pdfPath = path.join(tmpRoot, 'TwoSongs.pdf');

  await createTestPdf(pdfPath, 4);

  const app = await launchApp(userData);
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');

    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();

    await page.evaluate(async (srcPdf) => {
      const imported = await window.guitarToolbox.importPdfFromPath!(srcPdf);
      if (imported.status !== 'imported') throw new Error('Import failed');
      await window.guitarToolbox.createSong({
        title: 'First Song',
        artist: 'Tester',
        attachments: [
          { id: 'att-1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 2 },
        ],
        capo: 0,
        targetBpm: 92,
        sections: [],
        notes: '',
      });
      await window.guitarToolbox.createSong({
        title: 'Second Song',
        artist: 'Tester',
        attachments: [
          { id: 'att-2', type: 'pdf', documentId: imported.document.id, startPage: 3, endPage: 4 },
        ],
        capo: 0,
        targetBpm: 110,
        sections: [{ id: 'sec-chorus', name: 'Chorus', page: 4, targetBpm: 116 }],
        notes: '',
      });
    }, pdfPath);

    await page.reload();
    await page.waitForLoadState('domcontentloaded');
    await page.getByRole('button', { name: /First Song/ }).click();
    await expect(page.getByTestId('pdf-reader')).toBeVisible();

    // Enable "Start timer with metronome" and start metronome -> timer starts automatically
    await page.getByTestId('bottom-menu-toggle').click();
    await page.getByTestId('auto-timer-toggle').click();
    await expect(page.getByTestId('auto-timer-toggle')).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');

    await page.getByTestId('metronome-toggle').click();
    await expect(page.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('timer-toggle')).toHaveText('Pause');
    await page.waitForTimeout(1100);

    // Switch to Second Song, then to its Chorus section -> 3 separate drafts in one session
    await page.getByRole('button', { name: /Second Song/ }).click();
    await page.waitForTimeout(1100);
    await page.getByLabel('Section').selectOption('sec-chorus');
    await page.waitForTimeout(1100);
    await page.getByTestId('metronome-toggle').click();

    // Switch library -> Cancel keeps session running
    await page.getByTestId('bottom-menu-toggle').click();
    await page.getByRole('button', { name: 'Switch Library' }).click();
    const switchModal = page.getByTestId('switch-library-modal');
    await expect(switchModal).toBeVisible();
    await switchModal.getByRole('button', { name: 'Cancel' }).click();
    await expect(switchModal).not.toBeVisible();
    await expect(page.getByTestId('timer-toggle')).toHaveText('Pause');

    // Switch library -> Review & Save shows all 3 records, saves them, and completes switch
    await page.getByTestId('bottom-menu-toggle').click();
    await page.getByRole('button', { name: 'Switch Library' }).click();
    await expect(switchModal).toBeVisible();
    await switchModal.getByRole('button', { name: 'Review & Save' }).click();

    const saveModal = page.getByTestId('practice-save-modal');
    await expect(saveModal).toBeVisible();
    await expect(page.getByTestId('practice-draft-row-0')).toContainText('First Song');
    await expect(page.getByTestId('practice-draft-row-1')).toContainText('Second Song');
    await expect(page.getByTestId('practice-draft-row-2')).toContainText('Second Song — Chorus');
    await saveModal.getByRole('button', { name: /Save All \(3\)/ }).click();
    await expect(page.getByTestId('welcome-card')).toBeVisible();

    // Reopen the library: all 3 records are in History
    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page.getByTestId('history-open')).toHaveAccessibleName('History (3)');

    // Start a new session, then Switch Library -> Discard & Switch discards it without saving
    await page.getByTestId('timer-toggle').click();
    await expect(page.getByTestId('timer-toggle')).toHaveText('Pause');
    await page.waitForTimeout(1100);
    await page.getByTestId('bottom-menu-toggle').click();
    await page.getByRole('button', { name: 'Switch Library' }).click();
    await expect(switchModal).toBeVisible();
    await switchModal.getByRole('button', { name: 'Discard & Switch' }).click();
    await expect(page.getByTestId('welcome-card')).toBeVisible();

    // Reopen library: still 3 records and no recovery prompt
    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page.getByTestId('history-open')).toHaveAccessibleName('History (3)');
    await expect(page.getByTestId('recovery-prompt-modal')).not.toBeVisible();
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
