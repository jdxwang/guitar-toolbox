import { expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTestPdf, launchApp } from '../helpers/e2e';

test('Phase 4: local persistence across restart, preset update, record date move, removed sections, and tempo chart', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-phase4-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library1');
  const library2Dir = path.join(tmpRoot, 'Library2');
  const pdfPath = path.join(tmpRoot, 'Phase4Song.pdf');

  await createTestPdf(pdfPath, 4);

  let app = await launchApp(userData);
  try {
    let page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');

    // Create Library 1
    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();

    // Seed a song with a section and practice records (including unrated metronome-only & section record)
    const { songId } = await page.evaluate(async (srcPdf) => {
      if (!window.guitarToolbox.importPdfFromPath) {
        throw new Error('Test IPC not enabled');
      }
      const imported = await window.guitarToolbox.importPdfFromPath(srcPdf);
      if (imported.status !== 'imported') throw new Error('Import failed');

      const song = await window.guitarToolbox.createSong({
        title: 'Persistence Etude',
        artist: 'Zeta',
        attachments: [
          { id: 'att-1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 4 },
        ],
        capo: 0,
        targetBpm: 112,
        timeSignature: { beats: 6, unit: 8 },
        sections: [
          { id: 'sec-bridge', name: 'Bridge', page: 2, targetBpm: 100 },
          { id: 'sec-outro', name: 'Outro', page: 3, targetBpm: 105 },
        ],
        notes: '',
      });

      // Whole song unrated session with metronome tempo (tests #27)
      await window.guitarToolbox.savePracticeRecords([
        {
          id: 'rec-older',
          source: 'timer',
          activity: { type: 'song', songId: song.id, sectionId: null },
          startedAt: '2026-12-10T10:00:00.000Z',
          localDate: '2026-12-10',
          activeSeconds: 300,
          tempoSegments: [{ bpm: 94, seconds: 300 }],
          bestTempos: { perfect: null, clean: null, sloppy: null },
          comment: 'Unrated metronome run',
        },
        {
          id: 'rec-newer',
          source: 'manual',
          activity: { type: 'song', songId: song.id, sectionId: null },
          startedAt: '2026-12-20T10:00:00.000Z',
          localDate: '2026-12-20',
          activeSeconds: 180,
          tempoSegments: [],
          bestTempos: { perfect: 112, clean: null, sloppy: null },
          comment: 'Newer rated run',
        },
        {
          id: 'rec-bridge',
          source: 'timer',
          activity: { type: 'song', songId: song.id, sectionId: 'sec-bridge' },
          startedAt: '2026-12-15T10:00:00.000Z',
          localDate: '2026-12-15',
          activeSeconds: 240,
          tempoSegments: [{ bpm: 88, seconds: 240 }],
          bestTempos: { perfect: null, clean: 88, sloppy: null },
          comment: 'Bridge practice',
        },
      ]);

      return { songId: song.id };
    }, pdfPath);

    // Reload window so UI reflects seeded song & records
    await page.reload();
    await page.waitForLoadState('domcontentloaded');

    // Select the song
    await page.getByRole('button', { name: /Persistence Etude/ }).click();
    await expect(page.getByTestId('pdf-reader')).toBeVisible();

    // Change sort order to Artist (#14)
    await page.getByLabel('Sort songs').selectOption('artist');

    // Open fretboard, set 24 frets & Intervals, hide and reopen to verify persistence (#14)
    await page.getByTestId('fretboard-toggle').click();
    await page.getByTestId('fretboard-more').click();
    await page.getByLabel('Fret count').selectOption('24');
    await page.getByTestId('fretboard-more').click();
    await page.getByRole('button', { name: 'Intervals', exact: true }).click();
    // Hide and reopen fretboard
    await page.getByTestId('fretboard-toggle').click();
    await page.getByTestId('fretboard-toggle').click();
    await expect(page.getByRole('button', { name: 'Intervals', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    // Configure metronome: 6/8 dotted-quarter with custom beat 2 off, subdivision 3, and test preset save/load/update (#15)
    await page.getByTestId('metronome-settings-toggle').click();
    await page.getByTestId('metronome-beat-unit').selectOption('dotted-quarter');
    // Cycle beat 2 from normal -> silent (off)
    await page.locator('.mp-beats-grid').getByRole('button', { name: /Beat 2/ }).click();
    await expect(
      page.locator('.mp-beats-grid').getByRole('button', { name: 'Beat 2, accent' })
    ).toBeVisible();
    await page.getByRole('button', { name: '3 clicks per beat' }).click();

    // Save a preset
    await page.getByRole('button', { name: 'Save…' }).click();
    await page.getByLabel('New preset name').fill('Compound Triplets');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('metronome-preset-select')).toContainText('Compound Triplets');

    // Close and reopen popover: selected preset should be remembered (#15)
    await page.getByLabel('Close metronome settings').click();
    const tempoInput = page.getByTestId('metronome-bpm-input');
    await tempoInput.fill('130');
    await tempoInput.press('Enter');

    // Reloading the remembered preset via ⋯ -> Load preset restores its tempo
    await page.getByTestId('metronome-settings-toggle').click();
    await expect(page.getByTestId('metronome-preset-select')).not.toHaveValue('');
    await page.getByLabel('Preset actions').click();
    await page.getByRole('button', { name: 'Load preset' }).click();
    await expect(tempoInput).toHaveValue('112');

    // Change BPM to 130 and update the preset with confirmation (#15)
    await page.getByLabel('Close metronome settings').click();
    await tempoInput.fill('130');
    await tempoInput.press('Enter');

    await page.getByTestId('metronome-settings-toggle').click();
    await page.getByLabel('Preset actions').click();
    await page.getByRole('button', { name: 'Update with current settings' }).click();
    await expect(page.getByTestId('update-preset-modal')).toBeVisible();
    await expect(page.getByTestId('update-preset-modal')).toContainText('Compound Triplets');
    await page.getByRole('button', { name: 'Update Preset' }).click();
    await expect(page.getByTestId('metronome-preset-select')).toContainText(
      'Compound Triplets (130 BPM, 6/8)'
    );
    await page.getByLabel('Close metronome settings').click();

    // Edit record date (#23): move rec-newer from Dec 20 to Dec 05 so rec-older becomes newer
    await page.getByTestId('history-open').click();
    const newerItem = page.getByTestId('history-item-rec-newer');
    await newerItem.getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Practice date').fill('2026-12-05');
    await page.getByRole('button', { name: 'Save Changes' }).click();

    const firstHistoryItem = page.getByTestId('practice-history-list').locator('.history-item').first();
    await expect(firstHistoryItem).toHaveAttribute('data-testid', 'history-item-rec-bridge');

    // Switch to Song Progress tab and check Tempo Over Time chart (#16, #27)
    await page.getByRole('tab', { name: 'Song Progress' }).click();
    await expect(page.getByTestId('tempo-over-time-chart')).toBeVisible();
    await expect(page.locator('.chart-dot-metronome')).toHaveCount(1);
    await expect(page.locator('.badge-metronome')).toBeVisible();

    // Close History
    await page.getByRole('button', { name: 'Close', exact: true }).click();

    // Remove the Bridge section (has saved practice history -> should warn, #26)
    await page.getByLabel('Song Info').click();
    await page.getByRole('button', { name: 'Edit Song' }).click();
    await page.getByRole('button', { name: 'Remove' }).first().click();
    await expect(page.getByTestId('remove-section-confirm-modal')).toBeVisible();
    await page.getByRole('button', { name: 'Remove Section' }).click();
    await page.getByRole('button', { name: 'Save Song' }).click();

    // Start timer on Outro (no saved history yet) -> removing Outro must also warn!
    await page.getByLabel('Section', { exact: true }).selectOption('sec-outro');
    await page.getByTestId('timer-toggle').click();
    await page.getByRole('button', { name: 'Edit Song' }).click();
    await page.getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByTestId('remove-section-confirm-modal')).toBeVisible();
    await expect(page.getByTestId('remove-section-confirm-modal')).toContainText('Outro');
    await page
      .getByTestId('remove-section-confirm-modal')
      .getByRole('button', { name: 'Cancel' })
      .click();
    await page.getByRole('button', { name: 'Cancel' }).click();
    // Stop and discard the active session before restarting. Sessions under half a second skip
    // the save dialog, so wait for a full second to make sure it opens.
    await expect(page.getByTestId('timer-display')).not.toHaveText('00:00');
    await page.getByTestId('timer-stop').click();
    const saveModal = page.getByTestId('practice-save-modal');
    await expect(saveModal).toBeVisible();
    await saveModal.getByRole('button', { name: 'Discard Session' }).click();
    await saveModal.getByRole('button', { name: 'Confirm Discard All' }).click();
    await expect(saveModal).not.toBeVisible();

    // Reopen History -> Song Progress -> verify "Removed sections" row and chart scope (#26)
    await page.getByTestId('history-open').click();
    await page.getByRole('tab', { name: 'Song Progress' }).click();
    await expect(page.getByTestId('section-progress-__removed_sections__')).toContainText(
      'Removed sections'
    );
    await page.getByTestId('tempo-chart-scope-select').selectOption('__removed_sections__');
    await expect(page.locator('.chart-dot-clean')).toHaveCount(1);
    await page.getByRole('button', { name: 'Close', exact: true }).click();

    // Restart app to verify #14 (D20 & D21)
    await app.close();
    app = await launchApp(userData);
    page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');

    // Song is restored, sort order is restored, fretboard options restored
    await expect(page.getByTestId('pdf-reader')).toBeVisible();
    await expect(page.getByLabel('Sort songs')).toHaveValue('artist');
    // D21: song's tempo (88 BPM from latest record) wins over 130, while matching 6/8 preserves dotted-quarter, custom beat 2 off, and subdivision 3!
    await expect(page.getByTestId('metronome-bpm-input')).toHaveValue('88');
    await page.getByTestId('metronome-settings-toggle').click();
    await expect(page.getByLabel('Beats per bar')).toHaveValue('6');
    await expect(page.getByTestId('metronome-beat-unit')).toHaveValue('dotted-quarter');
    await expect(
      page.locator('.mp-beats-grid').getByRole('button', { name: 'Beat 2, accent' })
    ).toBeVisible();
    await expect(page.getByRole('button', { name: '3 clicks per beat' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await page.getByLabel('Close metronome settings').click();

    await page.getByTestId('fretboard-toggle').click();
    await expect(page.getByRole('button', { name: 'Intervals', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await page.getByTestId('fretboard-more').click();
    await expect(page.getByLabel('Fret count')).toHaveValue('24');

    // Switch to Library 2: selected song from Library 1 should not be selected
    await page.getByTestId('bottom-menu-toggle').click();
    await page.getByRole('button', { name: 'Switch Library' }).click();
    await page.getByLabel('Or enter a library folder path').fill(library2Dir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();

    // Silence unused var warning
    expect(songId).toBeTruthy();
  } finally {
    await app.close().catch(() => {});
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Saving practice updates last practised BPM and blocks song deletion immediately without restart', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-phase9-summary-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');
  const pdfPath = path.join(tmpRoot, 'SummarySongs.pdf');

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
        title: 'Alpha Tune',
        artist: 'Tester',
        attachments: [
          { id: 'att-1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 2 },
        ],
        targetBpm: 120,
        capo: 0,
        sections: [],
        notes: '',
      });
      await window.guitarToolbox.createSong({
        title: 'Beta Tune',
        artist: 'Tester',
        attachments: [
          { id: 'att-2', type: 'pdf', documentId: imported.document.id, startPage: 3, endPage: 4 },
        ],
        targetBpm: 140,
        capo: 0,
        sections: [],
        notes: '',
      });
    }, pdfPath);

    await page.reload();
    await expect(page.getByRole('button', { name: /Alpha Tune/ })).toBeVisible();

    // Before practice history exists, Alpha Tune can be deleted
    const alphaRow = page.locator('.song-row', { hasText: 'Alpha Tune' });
    await alphaRow.getByRole('button', { name: 'Song actions' }).click();
    await expect(alphaRow.getByRole('button', { name: 'Delete', exact: true })).toBeEnabled();
    await page.keyboard.press('Escape');

    // Select Alpha Tune (loads targetBpm 120), practise briefly, and save with Clean 94 BPM
    await page.getByRole('button', { name: /Alpha Tune/ }).click();
    await expect(page.getByTestId('metronome-bpm-input')).toHaveValue('120');

    await page.getByTestId('timer-toggle').click();
    await page.waitForTimeout(1100);
    await page.getByTestId('timer-stop').click();
    const saveModal = page.getByTestId('practice-save-modal');
    await expect(saveModal).toBeVisible();
    await saveModal.getByLabel('Clean tempo for record 1').fill('94');
    await saveModal.getByRole('button', { name: /Save Record/ }).click();
    await expect(saveModal).not.toBeVisible();

    // Without restarting, Alpha Tune can no longer be deleted
    await alphaRow.getByRole('button', { name: 'Song actions' }).click();
    await expect(alphaRow.getByRole('button', { name: 'Delete', exact: true })).toBeDisabled();
    await page.keyboard.press('Escape');

    // Switch to Beta Tune (loads 140 BPM), then reselect Alpha Tune -> loads 94 BPM without restart
    await page.getByRole('button', { name: /Beta Tune/ }).click();
    await expect(page.getByTestId('metronome-bpm-input')).toHaveValue('140');
    await page.getByRole('button', { name: /Alpha Tune/ }).click();
    await expect(page.getByTestId('metronome-bpm-input')).toHaveValue('94');
  } finally {
    await app.close().catch(() => {});
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
