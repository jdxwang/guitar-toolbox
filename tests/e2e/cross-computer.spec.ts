import { _electron as electron, expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';

async function createSongbookPdf(filePath: string, pageCount: number): Promise<void> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Final E2E Songbook Page ${i + 1}`, {
      x: 40,
      y: 780,
      size: 24,
      color: rgb(0.1, 0.1, 0.1),
    });
  }
  await fs.writeFile(filePath, await doc.save());
}

/**
 * Shares one library between two computers:
 * 1. Create a library on Computer A and import a songbook.
 * 2. Add a song using pages 12–17, in E minor, half step down, with a Solo section and a target of 120 BPM.
 * 3. Practise the whole song at 90 BPM, then the Solo at 100 BPM.
 * 4. Record the song as Clean at 90 BPM and the Solo as Sloppy at 100 BPM, then save and close.
 * 5. Open the library on Computer B. Confirm the pages, fretboard, two records, whole-song best Clean of 90 BPM
 *    and Solo best Sloppy of 100 BPM. The Solo must have no best Clean and no progress to target.
 * 6. On Computer B, clear the Solo's Sloppy tempo, enter Clean at 100 BPM, and close.
 * 7. Reopen on Computer A. Confirm the Solo's best Clean is 100 BPM, its best Sloppy is blank, and no record is duplicated.
 */
test('Cross-computer: practice records and tempo edits round-trip between Computer A and Computer B', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-cross-computer-'));
  const userDataA = path.join(tmpRoot, 'computer-a');
  const userDataB = path.join(tmpRoot, 'computer-b');
  const libraryDir = path.join(tmpRoot, 'SharedGuitarLibrary');
  const songbookPath = path.join(tmpRoot, 'Songbook20.pdf');

  await createSongbookPdf(songbookPath, 20);

  const launchOnComputer = (userData: string) =>
    electron.launch({
      args: [path.resolve('.')],
      env: {
        ...process.env,
        GUITAR_TOOLBOX_USER_DATA: userData,
        GUITAR_TOOLBOX_ALLOW_TEST_IPC: '1',
      },
    });

  // --- COMPUTER A (Steps 1–4) ---
  let appA = await launchOnComputer(userDataA);
  try {
    const pageA = await appA.firstWindow();
    await pageA.waitForLoadState('domcontentloaded');

    // Step 1: Create library on Computer A
    await pageA.getByLabel('Or enter a library folder path').fill(libraryDir);
    await pageA.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(pageA.getByTestId('empty-selection')).toBeVisible();

    // Step 1 & 2: Import songbook & add song (pages 12–17, E minor, half step down, Solo section, target 120 BPM)
    await pageA.evaluate(async (sbPath) => {
      if (!window.guitarToolbox.importPdfFromPath) {
        throw new Error('Test IPC not enabled');
      }
      const imported = await window.guitarToolbox.importPdfFromPath(sbPath);
      if (imported.status !== 'imported') throw new Error('Import failed');
      await window.guitarToolbox.createSong({
        title: 'Fade to Practice',
        artist: 'Owner',
        attachments: [
          { id: 'att-1', type: 'pdf', documentId: imported.document.id, startPage: 12, endPage: 17 },
        ],
        key: { tonic: 'E', scaleId: 'natural-minor' },
        tuningId: 'half-step-down',
        capo: 0,
        targetBpm: 120,
        timeSignature: { beats: 4, unit: 4 },
        sections: [{ id: 'sec-solo', name: 'Solo', page: 15, targetBpm: 120 }],
        notes: '',
      });
    }, songbookPath);

    await appA.close();
    appA = await launchOnComputer(userDataA);
    const pageA2 = await appA.firstWindow();
    await pageA2.waitForLoadState('domcontentloaded');

    // Open song on Computer A
    await pageA2.getByRole('button', { name: /Fade to Practice/ }).click();
    await expect(pageA2.getByTestId('page-indicator')).toHaveText('Page 1 of 6');

    // Step 3: Practise whole song at 90 BPM, then Solo at 100 BPM
    await pageA2.getByTestId('metronome-bpm-input').click();
    await pageA2.getByTestId('metronome-bpm-input').fill('90');
    await pageA2.getByTestId('metronome-bpm-input').press('Enter');
    await pageA2.getByTestId('metronome-toggle').click();
    await pageA2.getByTestId('timer-toggle').click();
    await pageA2.waitForTimeout(1600);

    await pageA2.getByLabel('Section').selectOption('sec-solo');
    await pageA2.getByTestId('metronome-bpm-input').click();
    await pageA2.getByTestId('metronome-bpm-input').fill('100');
    await pageA2.getByTestId('metronome-bpm-input').press('Enter');
    await pageA2.waitForTimeout(1600);

    // Step 4: Stop, record Whole Song as Clean 90 and Solo as Sloppy 100, save & close
    await pageA2.getByTestId('metronome-toggle').click();
    await pageA2.getByTestId('timer-stop').click();
    await expect(pageA2.getByTestId('practice-save-modal')).toBeVisible();
    await pageA2.getByTestId('practice-draft-row-0').getByRole('button', { name: 'Clean' }).click();
    await expect(pageA2.getByLabel('Clean tempo for record 1')).toHaveValue('90');
    await pageA2.getByTestId('practice-draft-row-1').getByRole('button', { name: 'Sloppy' }).click();
    await expect(pageA2.getByLabel('Sloppy tempo for record 2')).toHaveValue('100');
    await pageA2.getByRole('button', { name: /Save All \(2\)/ }).click();
    await expect(pageA2.getByTestId('practice-save-modal')).not.toBeVisible();
    await expect(pageA2.getByTestId('history-open')).toContainText('History (2)');
  } finally {
    await appA.close();
  }

  // --- COMPUTER B (Steps 5–6) ---
  const appB = await launchOnComputer(userDataB);
  try {
    const pageB = await appB.firstWindow();
    await pageB.waitForLoadState('domcontentloaded');

    // Step 5: Open shared library on Computer B
    await pageB.getByLabel('Or enter a library folder path').fill(libraryDir);
    await pageB.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(pageB.getByTestId('song-list')).toContainText('Fade to Practice');

    // Confirm pages (12–17 => 6 pages) & fretboard (E minor, half step down => actual E♭ minor)
    await pageB.getByRole('button', { name: /Fade to Practice/ }).click();
    await expect(pageB.getByTestId('page-indicator')).toHaveText('Page 1 of 6');
    await pageB.getByTestId('fretboard-toggle').click();
    await expect(pageB.getByTestId('fretboard-key-readout')).toContainText('Written: E Natural Minor');
    await pageB.getByTestId('fretboard-view-actual').click();
    await expect(pageB.getByTestId('fretboard-key-readout')).toContainText('Actual: E♭ Natural Minor');
    await pageB.getByTestId('fretboard-toggle').click();

    // Confirm 2 records & Song Progress metrics
    await pageB.getByTestId('bottom-menu-toggle').click();
    await pageB.getByTestId('history-open').click();
    await expect(pageB.getByTestId('practice-history-list').locator('.history-item')).toHaveCount(2);
    await pageB.getByTestId('progress-tab-songs').click();

    // Whole song: best Clean = 90 BPM, progress = 90 of 120 BPM
    await expect(pageB.getByTestId('whole-song-progress')).toContainText('90 BPM');
    await expect(pageB.getByTestId('whole-song-progress')).toContainText('90 of 120 BPM');

    // Solo: best Sloppy = 100 BPM, NO best Clean, NO progress to target
    const soloRowB = pageB.getByTestId('section-progress-sec-solo');
    await expect(soloRowB).toContainText('100 BPM');
    await expect(soloRowB.locator('td').nth(3)).toHaveText('—'); // Clean blank
    await expect(soloRowB.locator('td').nth(5)).toHaveText('—'); // Progress to target blank

    // Step 6: On Computer B, edit Solo record -> clear Sloppy, enter Clean 100 BPM, save & close
    await pageB.getByTestId('progress-tab-history').click();
    const soloHistoryItem = pageB
      .getByTestId('practice-history-list')
      .locator('.history-item', { hasText: 'Fade to Practice — Solo' });
    await soloHistoryItem.getByRole('button', { name: 'Edit' }).click();
    await pageB.getByLabel('Record sloppy BPM').fill('');
    await pageB.getByLabel('Record clean BPM').fill('100');
    await pageB.getByRole('button', { name: 'Save Changes' }).click();
    await expect(pageB.getByTestId('practice-record-form')).not.toBeVisible();
  } finally {
    await appB.close();
  }

  // --- COMPUTER A REOPEN (Step 7) ---
  const appA3 = await launchOnComputer(userDataA);
  try {
    const pageA3 = await appA3.firstWindow();
    await pageA3.waitForLoadState('domcontentloaded');
    await pageA3.getByTestId('bottom-menu-toggle').click();
    await expect(pageA3.getByTestId('history-open')).toContainText('History (2)');

    await pageA3.getByTestId('history-open').click();
    await expect(pageA3.getByTestId('practice-history-list').locator('.history-item')).toHaveCount(2);
    await pageA3.getByTestId('progress-tab-songs').click();

    const soloRowA = pageA3.getByTestId('section-progress-sec-solo');
    await expect(soloRowA.locator('td').nth(3)).toContainText('100 BPM'); // Best Clean = 100
    await expect(soloRowA.locator('td').nth(4)).toHaveText('—'); // Best Sloppy = blank
    await expect(soloRowA.locator('td').nth(5)).toHaveText('100 of 120 BPM'); // Progress = 100 of 120
  } finally {
    await appA3.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
