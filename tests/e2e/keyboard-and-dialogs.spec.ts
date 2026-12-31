import { _electron as electron, expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';

async function createTestPdf(filePath: string, pageCount: number): Promise<void> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Phase 1 Test Page ${i + 1}`, {
      x: 40,
      y: 780,
      size: 24,
      color: rgb(0.1, 0.1, 0.1),
    });
  }
  await fs.writeFile(filePath, await doc.save());
}

test('Phase 1: shortcuts vs focused controls, dialog behavior, unsaved edit warnings, and tuning/preset deletion', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-phase1-e2e-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');
  const newerSchemaDir = path.join(tmpRoot, 'NewerSchemaLibrary');
  const pdfPath = path.join(tmpRoot, 'Phase1Song.pdf');

  await createTestPdf(pdfPath, 5);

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

    // Verify "Update required" modal closes with Escape
    await fs.mkdir(newerSchemaDir, { recursive: true });
    await fs.writeFile(
      path.join(newerSchemaDir, 'library.json'),
      JSON.stringify({
        schemaVersion: 999,
        libraryId: 'future-lib',
        createdAt: '2026-12-24T00:00:00.000Z',
      }),
      'utf8'
    );
    await page.getByLabel('Or enter a library folder path').fill(newerSchemaDir);
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    const updateDialog = page.getByRole('dialog', { name: 'Update required' });
    await expect(updateDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(updateDialog).not.toBeVisible();

    // Create library and seed a song with Intro (p. 1) and Solo (p. 3), plus a song with a missing custom tuning ID
    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();

    await page.evaluate(async (srcPdf) => {
      if (!window.guitarToolbox.importPdfFromPath) throw new Error('Test IPC not enabled');
      const imported = await window.guitarToolbox.importPdfFromPath(srcPdf);
      if (imported.status !== 'imported') throw new Error('Import failed');
      await window.guitarToolbox.createSong({
        title: 'Shortcut Song',
        artist: 'Tester',
        attachments: [
          { id: 'att-1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 5 },
        ],
        targetBpm: 100,
        capo: 0,
        sections: [
          { id: 'sec-intro', name: 'Intro', page: 1 },
          { id: 'sec-solo', name: 'Solo', page: 3 },
        ],
        notes: '',
      });
      await window.guitarToolbox.createSong({
        title: 'Dangling Tuning Song',
        artist: 'Tester',
        attachments: [
          { id: 'att-2', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 2 },
        ],
        tuningId: 'custom-deleted-id-1234',
        capo: 0,
        sections: [],
        notes: '',
      });
    }, pdfPath);

    await page.reload();
    await expect(page.getByTestId('song-list')).toBeVisible();
    await page.getByRole('button', { name: /Shortcut Song/ }).click();
    await expect(page.getByTestId('pdf-reader')).toBeVisible();

    // =========================================================================
    // 1. Shortcuts clash with focused control (D1 = B)
    // =========================================================================

    // 1a. Choose Solo with mouse, start timer, press ArrowUp -> tempo goes up, section stays Solo,
    // page stays 3, and no extra Intro practice record is created.
    const sectionSelect = page.getByLabel('Section', { exact: true });
    await sectionSelect.selectOption('sec-solo');
    await expect(page.getByTestId('page-indicator')).toHaveText('3 / 5');

    await page.getByTestId('timer-toggle').click();
    await page.waitForTimeout(1100);
    await sectionSelect.focus();
    await expect(sectionSelect).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(page.getByTestId('metronome-bpm-input')).toHaveValue('101');
    await expect(sectionSelect).toHaveValue('sec-solo');
    await expect(page.getByTestId('page-indicator')).toHaveText('3 / 5');

    // 1b. With section select still focused, ArrowRight / ArrowLeft turn pages without changing section
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('page-indicator')).toHaveText('4 / 5');
    await expect(sectionSelect).toHaveValue('sec-solo');
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByTestId('page-indicator')).toHaveText('3 / 5');
    await expect(sectionSelect).toHaveValue('sec-solo');

    // Stop timer -> Save Practice Session modal opens with ONLY 1 record (Solo)
    await expect(page.getByTestId('timer-display')).not.toHaveText('00:00');
    await page.getByTestId('timer-stop').click();
    const saveModal = page.getByTestId('practice-save-modal');
    await expect(saveModal).toBeVisible();
    await expect(saveModal.locator('[data-testid^="practice-draft-row-"]')).toHaveCount(1);
    await expect(page.getByTestId('practice-draft-row-0')).toContainText('Solo');

    // 2a. Save session modal ignores Escape (D4)
    await page.keyboard.press('Escape');
    await expect(saveModal).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(saveModal).toBeVisible();
    await saveModal.getByRole('button', { name: 'Discard Session' }).click();
    await saveModal.getByRole('button', { name: 'Confirm Discard All' }).click();
    await expect(saveModal).not.toBeVisible();

    // 1c. Click a checkbox in the main window (Archived), press Space -> metronome starts/stops, checkbox does NOT toggle
    const archivedCheckbox = page.getByLabel('Archived');
    await archivedCheckbox.click();
    await expect(archivedCheckbox).toBeChecked();
    await expect(archivedCheckbox).toBeFocused();
    await page.keyboard.press('Space');
    await expect(page.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'true');
    await expect(archivedCheckbox).toBeChecked();
    await page.keyboard.press('Space');
    await expect(page.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'false');
    await expect(archivedCheckbox).toBeChecked();
    await archivedCheckbox.click();
    await expect(archivedCheckbox).not.toBeChecked();

    // 1d. Focus Song Info button via Tab/keyboard: Space toggles metronome (not Song Info), Enter opens Song Info
    const songInfoBtn = page.getByRole('button', { name: 'Song Info' });
    await songInfoBtn.focus();
    await expect(songInfoBtn).toBeFocused();
    await page.keyboard.press('Space');
    await expect(page.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('song-info-drawer')).not.toBeVisible();
    await page.keyboard.press('Space');
    await expect(page.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('song-info-drawer')).toBeVisible();

    // 1e. Metronome panel dropdowns and volume slider keep arrow keys instead of triggering global shortcuts
    await page.getByTestId('metronome-settings-toggle').click();
    const metronomePanel = page.getByTestId('metronome-settings-panel');
    await expect(metronomePanel).toBeVisible();
    await metronomePanel.getByTestId('metronome-sound-toggle').click();

    const volumeSlider = metronomePanel.getByLabel('Metronome volume');
    await volumeSlider.focus();
    await expect(volumeSlider).toBeFocused();
    const initialVolume = Number(await volumeSlider.inputValue());

    await page.keyboard.press('ArrowUp');
    expect(Number(await volumeSlider.inputValue())).toBeGreaterThan(initialVolume);
    await expect(page.getByTestId('metronome-bpm-input')).toHaveValue('101');
    await expect(page.getByTestId('page-indicator')).toHaveText('3 / 5');

    await page.keyboard.press('ArrowDown');
    expect(Number(await volumeSlider.inputValue())).toBe(initialVolume);
    await expect(page.getByTestId('metronome-bpm-input')).toHaveValue('101');
    await expect(page.getByTestId('page-indicator')).toHaveText('3 / 5');

    await page.keyboard.press('ArrowLeft');
    expect(Number(await volumeSlider.inputValue())).toBeLessThan(initialVolume);
    await expect(page.getByTestId('metronome-bpm-input')).toHaveValue('101');
    await expect(page.getByTestId('page-indicator')).toHaveText('3 / 5');

    await page.keyboard.press('ArrowRight');
    expect(Number(await volumeSlider.inputValue())).toBe(initialVolume);
    await expect(page.getByTestId('metronome-bpm-input')).toHaveValue('101');
    await expect(page.getByTestId('page-indicator')).toHaveText('3 / 5');

    // Non-navigation shortcuts (like Space) still work while the volume slider has focus
    await page.keyboard.press('Space');
    await expect(page.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Space');
    await expect(page.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'false');

    const beatsSelect = metronomePanel.getByLabel('Beats per bar');
    await beatsSelect.focus();
    await expect(beatsSelect).toBeFocused();
    // Type-ahead letters do not trigger global shortcuts (safe on both Windows and macOS)
    await page.keyboard.press('l');
    await expect(page.locator('.sidebar')).toBeVisible();
    // Arrow keys are not prevented by global handlers (synthetic check avoids macOS native popup menu)
    const selectArrowResults = await beatsSelect.evaluate((el) => {
      const down = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
      const right = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
      el.dispatchEvent(down);
      el.dispatchEvent(right);
      return { downPrevented: down.defaultPrevented, rightPrevented: right.defaultPrevented };
    });
    expect(selectArrowResults).toEqual({ downPrevented: false, rightPrevented: false });
    if (process.platform !== 'darwin') {
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('ArrowRight');
    }
    await expect(page.getByTestId('metronome-bpm-input')).toHaveValue('101');
    await expect(page.getByTestId('page-indicator')).toHaveText('3 / 5');

    // Saved presets dropdown is excluded so Up/Down nudge BPM instead of loading another preset
    const presetSelect = metronomePanel.getByTestId('metronome-preset-select');
    await presetSelect.focus();
    await expect(presetSelect).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(page.getByTestId('metronome-bpm-input')).toHaveValue('102');
    await page.keyboard.press('ArrowDown');
    await expect(page.getByTestId('metronome-bpm-input')).toHaveValue('101');

    await page.keyboard.press('Escape');
    await expect(metronomePanel).not.toBeVisible();

    // =========================================================================
    // 2 & 3. Modal behavior (Escape, focus trap, focus return) & Unsaved edits
    // =========================================================================

    const editSongBtn = page.getByRole('button', { name: 'Edit Song' });
    await editSongBtn.click();
    const editorDialog = page.getByRole('dialog', { name: 'Edit Song' });
    await expect(editorDialog).toBeVisible();
    // Song editor opens focused on Title, not Close
    await expect(editorDialog.getByLabel('Title *')).toBeFocused();

    // Tab stays inside modal (never focuses elements outside <dialog>)
    for (let i = 0; i < 25; i += 1) {
      await page.keyboard.press('Tab');
      const activeInsideDialog = await page.evaluate(() => {
        const active = document.activeElement;
        return Boolean(active && active.closest('dialog[open]'));
      });
      expect(activeInsideDialog).toBe(true);
    }

    // Unchanged Song Editor closes immediately on Escape and returns focus to Edit Song button
    await page.keyboard.press('Escape');
    await expect(editorDialog).not.toBeVisible();
    await expect(editSongBtn).toBeFocused();

    // Escape still works after removing a focused button inside the dialog (+ Add Section -> Remove -> Escape)
    await editSongBtn.click();
    await expect(editorDialog).toBeVisible();
    await editorDialog.getByRole('button', { name: '+ Add Section' }).click();
    await editorDialog.getByRole('button', { name: 'Remove' }).last().click();
    await page.keyboard.press('Escape');
    await expect(editorDialog).not.toBeVisible();
    await expect(editSongBtn).toBeFocused();

    // Dirty Song Editor asks "Discard changes?" on Cancel, Close, and Escape
    await editSongBtn.click();
    await expect(editorDialog).toBeVisible();
    await editorDialog.getByLabel('Title *').fill('Shortcut Song Modified');

    // Try Cancel -> confirm dialog with Keep Editing focused
    await editorDialog.getByRole('button', { name: 'Cancel' }).click();
    const discardModal = page.getByTestId('discard-changes-modal');
    await expect(discardModal).toBeVisible();
    await expect(discardModal.getByRole('button', { name: 'Keep Editing' })).toBeFocused();
    await discardModal.getByRole('button', { name: 'Keep Editing' }).click();
    await expect(discardModal).not.toBeVisible();
    await expect(editorDialog).toBeVisible();
    await expect(editorDialog.getByLabel('Title *')).toHaveValue('Shortcut Song Modified');

    // Try Close -> Escape on confirm dialog keeps editing
    await editorDialog.getByRole('button', { name: 'Close' }).click();
    await expect(discardModal).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(discardModal).not.toBeVisible();
    await expect(editorDialog).toBeVisible();

    // Repeated Escape without clicking/typing must never natively close the underlying editor
    await page.keyboard.press('Escape');
    await expect(discardModal).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(discardModal).not.toBeVisible();
    await expect(editorDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(discardModal).toBeVisible();
    await discardModal.getByRole('button', { name: 'Keep Editing' }).click();
    await expect(discardModal).not.toBeVisible();
    await expect(editorDialog).toBeVisible();
    await expect(editorDialog.getByLabel('Title *')).toHaveValue('Shortcut Song Modified');

    // Try Escape on dirty editor -> Discard closes editor and drops change
    await page.keyboard.press('Escape');
    await expect(discardModal).toBeVisible();
    await discardModal.getByRole('button', { name: 'Discard' }).click();
    await expect(editorDialog).not.toBeVisible();
    await expect(editSongBtn).toBeFocused();

    // History modal: Escape closes when clean and returns focus to History button
    const menuBtn = page.getByTestId('bottom-menu-toggle');
    const historyBtn = page.getByTestId('history-open');
    await historyBtn.click();
    const historyDialog = page.getByTestId('practice-history-modal');
    await expect(historyDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(historyDialog).not.toBeVisible();
    await expect(historyBtn).toBeFocused();

    // History modal: unchanged manual form closes immediately; dirty form warns on Cancel, Close, Escape
    await historyBtn.click();
    await expect(historyDialog).toBeVisible();
    await historyDialog.getByRole('button', { name: '+ Manual Entry' }).click();
    await expect(page.getByTestId('practice-record-form')).toBeVisible();
    // Unchanged -> Cancel closes form immediately
    await historyDialog.getByTestId('practice-record-form').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByTestId('practice-record-form')).not.toBeVisible();

    // Open again and edit comment -> Cancel asks, Keep Editing keeps it, Discard closes form
    await historyDialog.getByRole('button', { name: '+ Manual Entry' }).click();
    await historyDialog.getByLabel('Record comment').fill('Unsaved note');
    await historyDialog.getByTestId('practice-record-form').getByRole('button', { name: 'Cancel' }).click();
    await expect(discardModal).toBeVisible();
    await expect(discardModal.getByRole('button', { name: 'Keep Editing' })).toBeFocused();
    await discardModal.getByRole('button', { name: 'Keep Editing' }).click();
    await expect(page.getByTestId('practice-record-form')).toBeVisible();

    // Escape while History form is dirty -> asks, Discard closes whole History modal
    await page.keyboard.press('Escape');
    await expect(discardModal).toBeVisible();
    await discardModal.getByRole('button', { name: 'Discard' }).click();
    await expect(historyDialog).not.toBeVisible();
    await expect(historyBtn).toBeFocused();

    // Delete Song modal: Cancel focused first, Escape closes, focus returns to song actions button
    const firstSongMenuBtn = page
      .locator('.song-row')
      .filter({ hasText: 'Shortcut Song' })
      .getByRole('button', { name: 'Song actions' });
    await firstSongMenuBtn.click();
    await page.locator('.action-menu:popover-open').getByRole('button', { name: 'Delete' }).click();
    const deleteSongDialog = page.getByRole('dialog', { name: 'Delete Song' });
    await expect(deleteSongDialog).toBeVisible();
    await expect(deleteSongDialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(deleteSongDialog).not.toBeVisible();
    await expect(firstSongMenuBtn).toBeFocused();

    // Switch Library modal: Cancel focused first, Escape closes, focus returns to gear menu
    await page.getByTestId('timer-toggle').click();
    await menuBtn.click();
    await page.getByTestId('bottom-menu').getByRole('button', { name: 'Switch Library' }).click();
    const switchDialog = page.getByTestId('switch-library-modal');
    await expect(switchDialog).toBeVisible();
    await expect(switchDialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(switchDialog).not.toBeVisible();
    await expect(menuBtn).toBeFocused();
    // Stop timer & discard
    await expect(page.getByTestId('timer-display')).not.toHaveText('00:00');
    await page.getByTestId('timer-stop').click();
    await saveModal.getByRole('button', { name: 'Discard Session' }).click();
    await saveModal.getByRole('button', { name: 'Confirm Discard All' }).click();

    // =========================================================================
    // 4. Tunings and presets delete with warning / in-use block & missing label
    // =========================================================================

    // 4a. Song with missing tuning ID shows "Missing tuning" in Song Info and Song Editor
    await page.getByRole('button', { name: /Dangling Tuning Song/ }).click();
    await page.getByRole('button', { name: 'Song Info' }).click();
    await expect(page.getByTestId('song-info-drawer')).toContainText('Missing tuning');
    await expect(page.getByTestId('song-info-drawer')).not.toContainText('custom-deleted-id-1234');
    await page.getByRole('button', { name: 'Edit Song' }).click();
    const danglingEditor = page.getByRole('dialog', { name: 'Edit Song' });
    await expect(danglingEditor.getByLabel('Tuning')).toContainText('Missing tuning');
    await expect(danglingEditor.getByLabel('Tuning')).toHaveValue('custom-deleted-id-1234');
    // Replace missing tuning with Standard and save
    await danglingEditor.getByLabel('Tuning').selectOption('standard');
    await danglingEditor.getByRole('button', { name: 'Save Song' }).click();
    await expect(danglingEditor).not.toBeVisible();
    await expect(page.getByTestId('song-info-drawer')).toContainText('Standard');

    // 4b. Custom tuning in use (even by an archived song) is blocked with song list
    await page.getByTestId('fretboard-toggle').click();
    await page.getByTestId('fretboard-more').click();
    await page.getByRole('button', { name: '+ Tuning' }).click();
    await page.getByLabel('Custom tuning name').fill('Open C');
    await page.getByLabel('Custom tuning notes').fill('C G C G C E');
    await page.getByRole('button', { name: 'Save Tuning' }).click();
    await expect(page.getByRole('button', { name: 'Delete tuning' })).toBeVisible();
    await page.keyboard.press('Escape');

    // Save Open C to Dangling Tuning Song and archive that song
    await page.getByTestId('fretboard-save-to-song').click();
    await expect(page.getByTestId('fretboard-save-to-song')).toBeDisabled();
    const danglingRow = page.locator('.song-row').filter({ hasText: 'Dangling Tuning Song' });
    await danglingRow.getByRole('button', { name: 'Song actions' }).click();
    await page.locator('.action-menu:popover-open').getByRole('button', { name: 'Archive' }).click();

    // Try deleting Open C -> blocked modal lists the archived song
    await page.getByTestId('fretboard-more').click();
    await page.getByRole('button', { name: 'Delete tuning' }).click();
    const tuningInUseModal = page.getByTestId('tuning-in-use-modal');
    await expect(tuningInUseModal).toBeVisible();
    await expect(tuningInUseModal).toContainText('Dangling Tuning Song (Archived)');
    await page.keyboard.press('Escape');
    await expect(tuningInUseModal).not.toBeVisible();

    // Change the archived song's tuning back to Standard, then delete Open C with confirmation modal
    await page.getByLabel('Archived').check();
    await page.getByRole('button', { name: /Dangling Tuning Song/ }).click();
    await page.getByLabel('Fretboard tuning').selectOption('standard');
    await page.getByTestId('fretboard-save-to-song').click();
    await expect(page.getByTestId('fretboard-save-to-song')).toBeDisabled();

    // Select Open C again and click Delete tuning -> confirmation modal with Cancel focused
    const openCOptionVal = await page.getByLabel('Fretboard tuning').evaluate((el) => {
      const sel = el as HTMLSelectElement;
      return Array.from(sel.options).find((o) => o.textContent?.includes('Open C'))?.value ?? '';
    });
    expect(openCOptionVal).toBeTruthy();
    await page.getByLabel('Fretboard tuning').selectOption(openCOptionVal);
    await page.getByTestId('fretboard-more').click();
    await page.getByRole('button', { name: 'Delete tuning' }).click();
    const deleteTuningModal = page.getByTestId('delete-tuning-modal');
    await expect(deleteTuningModal).toBeVisible();
    await expect(deleteTuningModal.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await deleteTuningModal.getByRole('button', { name: 'Cancel' }).click();
    await expect(deleteTuningModal).not.toBeVisible();
    // Still exists!
    await expect(page.getByLabel('Fretboard tuning')).toHaveValue(openCOptionVal);

    // Confirm deletion
    await page.getByTestId('fretboard-more').click();
    await page.getByRole('button', { name: 'Delete tuning' }).click();
    await deleteTuningModal.getByRole('button', { name: 'Delete Tuning' }).click();
    await expect(deleteTuningModal).not.toBeVisible();
    await expect(page.getByLabel('Fretboard tuning')).toHaveValue('standard');

    // 4c. Metronome preset delete asks confirmation with Cancel focused
    await page.getByTestId('metronome-settings-toggle').click();
    const popover = page.getByTestId('metronome-settings-panel');
    await popover.getByRole('button', { name: 'Save…' }).click();
    await popover.getByLabel('New preset name').fill('Test Groove');
    await popover.getByRole('button', { name: 'Save', exact: true }).click();
    const presetVal = await page.getByTestId('metronome-preset-select').evaluate((el) => {
      const sel = el as HTMLSelectElement;
      return Array.from(sel.options).find((o) => o.textContent?.includes('Test Groove'))?.value ?? '';
    });
    await page.getByTestId('metronome-preset-select').selectOption(presetVal);

    await popover.getByRole('button', { name: 'Preset actions' }).click();
    await popover.getByRole('button', { name: 'Delete' }).click();
    const deletePresetModal = page.getByTestId('delete-preset-modal');
    await expect(deletePresetModal).toBeVisible();
    await expect(deletePresetModal.getByRole('button', { name: 'Cancel' })).toBeFocused();
    // Cancel keeps preset and keeps popover open
    await deletePresetModal.getByRole('button', { name: 'Cancel' }).click();
    await expect(deletePresetModal).not.toBeVisible();
    await expect(popover).toBeVisible();
    await expect(page.getByTestId('metronome-preset-select')).toContainText('Test Groove');

    // Confirm delete removes preset
    await popover.getByRole('button', { name: 'Preset actions' }).click();
    await popover.getByRole('button', { name: 'Delete' }).click();
    await deletePresetModal.getByRole('button', { name: 'Delete Preset' }).click();
    await expect(deletePresetModal).not.toBeVisible();
    await expect(page.getByTestId('metronome-preset-select')).toContainText('No presets saved');

    // 2b. Recovery modal ignores Escape (D4), focuses Recover Session initially, and focuses Cancel on Discard confirm
    await page.evaluate(async (libPath) => {
      await window.guitarToolbox.saveRecoverySnapshot({
        schemaVersion: 1,
        libraryPath: libPath,
        savedAt: new Date().toISOString(),
        groupId: 'grp-rec',
        currentDraft: {
          id: 'draft-rec-1',
          groupId: 'grp-rec',
          activity: { type: 'exercise', name: 'Warmup' },
          startedAt: new Date().toISOString(),
          localDate: '2026-12-24',
          activeMs: 45_000,
          tempoMsByBpm: {},
          tempoOrder: [],
        },
        completedDrafts: [],
      });
    }, libraryDir);

    await app.close();
    app = await launchApp();
    const page2 = await app.firstWindow();
    await page2.waitForLoadState('domcontentloaded');
    const recoveryModal = page2.getByTestId('recovery-prompt-modal');
    await expect(recoveryModal).toBeVisible();
    await expect(recoveryModal.getByRole('button', { name: 'Recover Session' })).toBeFocused();
    await page2.keyboard.press('Escape');
    await expect(recoveryModal).toBeVisible();
    await page2.keyboard.press('Escape');
    await expect(recoveryModal).toBeVisible();
    await recoveryModal.getByRole('button', { name: 'Discard' }).click();
    await expect(recoveryModal.getByRole('button', { name: 'Cancel' })).toBeFocused();
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
