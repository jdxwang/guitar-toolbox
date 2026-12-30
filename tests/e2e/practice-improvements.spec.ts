import { _electron as electron, expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';

async function createTestPdf(filePath: string, pageCount: number): Promise<void> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Phase 4 Test Page ${i + 1}`, {
      x: 40,
      y: 780,
      size: 24,
      color: rgb(0.1, 0.1, 0.1),
    });
  }
  await fs.writeFile(filePath, await doc.save());
}

test('Phase 4: local persistence across restart, preset update, record date move, removed sections, and tempo chart', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-phase4-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library1');
  const library2Dir = path.join(tmpRoot, 'Library2');
  const pdfPath = path.join(tmpRoot, 'Phase4Song.pdf');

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
        sections: [{ id: 'sec-bridge', name: 'Bridge', page: 2, targetBpm: 100 }],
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

    // Configure metronome: 3/4, subdivision 3, tempo 130, and test preset save + update (#15)
    await page.getByTestId('metronome-settings-toggle').click();
    await page.getByLabel('Beats per bar').selectOption('3');
    await page.getByRole('button', { name: '3 clicks per beat' }).click();

    // Save a preset
    await page.getByRole('button', { name: 'Save…' }).click();
    await page.getByLabel('New preset name').fill('Waltz Triplets');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByTestId('metronome-preset-select')).toContainText('Waltz Triplets');

    // Close and reopen popover: selected preset should be remembered (#15)
    await page.getByLabel('Close metronome settings').click();
    await page.getByTestId('metronome-settings-toggle').click();
    await expect(page.getByTestId('metronome-preset-select')).not.toHaveValue('');

    // Change BPM to 130 and update the preset with confirmation (#15)
    await page.getByLabel('Close metronome settings').click();
    const tempoInput = page.getByTestId('metronome-bpm-input');
    await tempoInput.fill('130');
    await tempoInput.press('Enter');

    await page.getByTestId('metronome-settings-toggle').click();
    await page.getByLabel('Preset actions').click();
    await page.getByRole('button', { name: 'Update with current settings' }).click();
    await expect(page.getByTestId('update-preset-modal')).toBeVisible();
    await expect(page.getByTestId('update-preset-modal')).toContainText('Waltz Triplets');
    await page.getByRole('button', { name: 'Update Preset' }).click();
    await expect(page.getByTestId('metronome-preset-select')).toContainText(
      'Waltz Triplets (130 BPM, 3/4)'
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

    // Remove the Bridge section (has practice history -> should warn, #26)
    await page.getByLabel('Song Info').click();
    await page.getByRole('button', { name: 'Edit Song' }).click();
    await page.getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByTestId('remove-section-confirm-modal')).toBeVisible();
    await page.getByRole('button', { name: 'Remove Section' }).click();
    await page.getByRole('button', { name: 'Save Song' }).click();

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
    app = await launchApp();
    page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');

    // Song is restored, sort order is restored, fretboard options restored
    await expect(page.getByTestId('pdf-reader')).toBeVisible();
    await expect(page.getByLabel('Sort songs')).toHaveValue('artist');
    // D21: song's tempo (112 or last practised 94) wins over 130, while 3/4 and subdivision 3 are kept!
    // Wait: rec-bridge (Dec 15, 88 BPM) is now the latest record for the song, so song opens at 88 BPM!
    await expect(page.getByTestId('metronome-bpm-input')).toHaveValue('88');
    await page.getByTestId('metronome-settings-toggle').click();
    await expect(page.getByLabel('Beats per bar')).toHaveValue('3');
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
