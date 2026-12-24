import { _electron as electron, expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';

async function createSamplePdf(filePath: string, pageCount: number, title: string): Promise<void> {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([300, 400]);
    page.drawText(`${title} - Page ${i + 1}`, { x: 24, y: 360, size: 14 });
  }
  await fs.writeFile(filePath, await doc.save());
}

test('Library end-to-end: library creation, songbook songs, editing, search/archive, lock warning, damaged file', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-e2e-'));
  const userDataA = path.join(tmpRoot, 'userDataA');
  const userDataB = path.join(tmpRoot, 'userDataB');
  const libraryDir = path.join(tmpRoot, 'SharedLibrary');
  const pdfPath = path.join(tmpRoot, 'Classic Rock Songbook.pdf');
  await createSamplePdf(pdfPath, 10, 'Classic Rock Songbook');

  const appA = await electron.launch({
    args: [path.resolve('.')],
    env: {
      ...process.env,
      GUITAR_TOOLBOX_USER_DATA: userDataA,
      GUITAR_TOOLBOX_ALLOW_TEST_IPC: '1',
    },
  });

  try {
    const pageA = await appA.firstWindow();
    await pageA.waitForLoadState('domcontentloaded');
    await expect(pageA).toHaveTitle('guitar-toolbox');

    // Create library via manual path input
    await pageA.getByLabel('Or enter a library folder path').fill(libraryDir);
    await pageA.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(pageA.getByTestId('empty-selection')).toBeVisible();

    // Import PDF via preload IPC (bypasses native OS file dialog in automated test)
    const importRes = await pageA.evaluate(async (p) => {
      if (!window.guitarToolbox.importPdfFromPath) {
        throw new Error('Test IPC importPdfFromPath not enabled');
      }
      return window.guitarToolbox.importPdfFromPath(p);
    }, pdfPath);
    expect(importRes.status).toBe('imported');

    // Reload library UI state via Switch + Open or reloadLibrary; actually let's click "Add song" after reloading
    await pageA.evaluate(async () => {
      await window.guitarToolbox.reloadLibrary();
    });
    // Reload page so UI picks up imported doc cleanly
    await pageA.reload();
    await expect(pageA.getByRole('button', { name: 'Add song', exact: true })).toBeEnabled();

    // Create 3 songs from the single songbook PDF using "Save & Add Another"
    await pageA.getByRole('button', { name: 'Add song', exact: true }).click();
    await pageA
      .getByRole('complementary')
      .getByRole('button', { name: 'Add Song from Existing PDF' })
      .click();
    await expect(pageA.getByTestId('pdf-thumbnail-grid')).toBeVisible();

    await pageA.getByLabel('Title *').fill('Song One');
    await pageA.getByLabel('Artist').fill('Band Alpha');
    await pageA.getByLabel('Start Page *').fill('1');
    await pageA.getByLabel('End Page *').fill('3');
    await pageA.getByRole('button', { name: 'Save & Add Another' }).click();
    await expect(pageA.getByLabel('Title *')).toHaveValue('');

    await pageA.getByLabel('Title *').fill('Song Two');
    await pageA.getByLabel('Artist').fill('Band Beta');
    await pageA.getByLabel('Start Page *').fill('4');
    await pageA.getByLabel('End Page *').fill('7');
    await pageA.getByLabel('Key Tonic').selectOption('E');
    await pageA.getByLabel('Scale').selectOption('natural-minor');
    await pageA.getByLabel('Tuning').selectOption('half-step-down');
    await pageA.getByLabel('Target BPM').fill('120');
    await pageA.getByRole('button', { name: '+ Add Section' }).click();
    await pageA.getByLabel('Section 1 name').fill('Solo');
    await pageA.getByLabel('Section 1 page').fill('6');
    await pageA.getByLabel('Section 1 target BPM').fill('110');
    await pageA.getByRole('button', { name: 'Save & Add Another' }).click();
    await expect(pageA.getByLabel('Title *')).toHaveValue('');

    await pageA.getByLabel('Title *').fill('Song Three');
    await pageA.getByLabel('Artist').fill('Band Gamma');
    await pageA.getByLabel('Start Page *').fill('8');
    await pageA.getByLabel('End Page *').fill('10');
    await pageA.getByRole('button', { name: 'Save Song' }).click();

    // Verify only 1 PDF file was stored in library/pdfs/
    const storedPdfs = await fs.readdir(path.join(libraryDir, 'pdfs'));
    expect(storedPdfs).toHaveLength(1);

    // Verify all 3 songs appear in sidebar
    const songList = pageA.getByTestId('song-list');
    await expect(songList.getByText('Song One')).toBeVisible();
    await expect(songList.getByText('Song Two')).toBeVisible();
    await expect(songList.getByText('Song Three')).toBeVisible();

    // Select Song Two and verify Song Info drawer shows metadata & section
    await songList.getByText('Song Two').click();
    await expect(pageA.getByTestId('pdf-reader')).toBeVisible();
    await pageA.getByRole('button', { name: 'Song Info' }).click();
    const infoDrawer = pageA.getByTestId('song-info-drawer');
    await expect(infoDrawer.getByText('pp. 4–7')).toBeVisible();
    await expect(infoDrawer.getByText('E Natural Minor (Aeolian)')).toBeVisible();
    await expect(infoDrawer.getByText('Half step down')).toBeVisible();
    await expect(infoDrawer.getByRole('button', { name: /Solo/ })).toBeVisible();

    // Test L shortcut: does NOT hide sidebar while typing in search box
    const searchInput = pageA.getByLabel('Search songs');
    await searchInput.click();
    await searchInput.fill('Alpha');
    await expect(songList.getByText('Song One')).toBeVisible();
    await expect(songList.getByText('Song Two')).not.toBeVisible();
    await searchInput.fill('');

    // Blur input and press L -> hides sidebar, press L again -> shows sidebar
    await pageA.getByTestId('page-indicator').click();
    await pageA.keyboard.press('l');
    await expect(pageA.getByRole('complementary', { name: 'Library' })).not.toBeVisible();
    await pageA.keyboard.press('l');
    await expect(pageA.getByRole('complementary', { name: 'Library' })).toBeVisible();

    // Archive Song Three and verify hidden until "Archived" checked
    await songList.getByText('Song Three').click();
    await pageA.getByRole('button', { name: 'Song Info' }).click();
    await pageA.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect(songList.getByText('Song Three')).not.toBeVisible();
    await pageA.getByLabel('Archived').check();
    await expect(songList.getByText('Song Three')).toBeVisible();

    // While App A is STILL OPEN (active lock.json), launch App B on same library
    const appB = await electron.launch({
      args: [path.resolve('.')],
      env: {
        ...process.env,
        GUITAR_TOOLBOX_USER_DATA: userDataB,
      },
    });
    try {
      await appB.evaluate(({ dialog }) => {
        dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
      });
      const pageB = await appB.firstWindow();
      await pageB.waitForLoadState('domcontentloaded');
      await pageB.getByLabel('Or enter a library folder path').fill(libraryDir);
      await pageB.getByRole('button', { name: 'Open', exact: true }).click();

      // In-use warning modal must appear
      await expect(pageB.getByRole('dialog', { name: 'Library in use' })).toBeVisible();

      // Add a damaged song file before forcing open on B
      await fs.writeFile(
        path.join(libraryDir, 'songs', 'corrupt-test.json'),
        '{ invalid json',
        'utf8'
      );

      await pageB.getByRole('button', { name: 'Open Anyway' }).click();

      // Damaged-files banner appears, and healthy songs still load!
      await expect(pageB.getByTestId('damaged-files-banner')).toBeVisible();
      await expect(pageB.getByTestId('song-list').getByText('Song One')).toBeVisible();
      await expect(pageB.getByTestId('song-list').getByText('Song Two')).toBeVisible();
    } finally {
      await appB.close();
    }
  } finally {
    await appA.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Add song button: empty library, menu items, shortcuts while open, read-only', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-e2e-add-'));
  const libraryDir = path.join(tmpRoot, 'Library');
  const firstPdf = path.join(tmpRoot, 'First Book.pdf');
  const secondPdf = path.join(tmpRoot, 'Second Book.pdf');
  await createSamplePdf(firstPdf, 4, 'First Book');
  await createSamplePdf(secondPdf, 2, 'Second Book');

  const app = await electron.launch({
    args: [path.resolve('.')],
    env: {
      ...process.env,
      GUITAR_TOOLBOX_USER_DATA: path.join(tmpRoot, 'userData'),
      GUITAR_TOOLBOX_ALLOW_TEST_IPC: '1',
    },
  });
  // Stands in for the native file picker: the next pick returns this file
  const pickNext = (filePath: string) =>
    app.evaluate(({ dialog }, picked) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
    }, filePath);

  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();

    const sidebar = page.getByRole('complementary');
    const addButton = sidebar.getByRole('button', { name: 'Add song', exact: true });
    const importItem = sidebar.getByRole('button', { name: 'Import PDF' });
    const existingItem = sidebar.getByRole('button', { name: 'Add Song from Existing PDF' });
    const editor = page.getByRole('dialog', { name: 'Add Song' });
    const selectedPdf = editor.getByLabel('PDF Document *').locator('option:checked');

    // No PDFs yet: goes straight to the file picker, with no menu
    await pickNext(firstPdf);
    await addButton.click();
    await expect(selectedPdf).toContainText('First Book.pdf');
    await editor.getByLabel('Title *').fill('First Song');
    await editor.getByRole('button', { name: 'Save Song' }).click();
    await expect(editor).not.toBeVisible();

    // With a PDF: each menu item starts its own flow and closes the menu
    await pickNext(secondPdf);
    await addButton.click();
    await importItem.click();
    await expect(selectedPdf).toContainText('Second Book.pdf');
    await expect(importItem).not.toBeVisible();
    await editor.getByRole('button', { name: 'Cancel' }).click();

    await addButton.click();
    await existingItem.click();
    await expect(editor).toBeVisible();
    await expect(existingItem).not.toBeVisible();
    await editor.getByRole('button', { name: 'Cancel' }).click();

    // Escape and clicking outside close the menu
    await addButton.click();
    await expect(importItem).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(importItem).not.toBeVisible();
    await addButton.click();
    await expect(importItem).toBeVisible();
    await sidebar.getByRole('heading').click();
    await expect(importItem).not.toBeVisible();

    // App and reader shortcuts are ignored while the menu is open
    await page.getByTestId('song-list').getByText('First Song').click();
    const pageIndicator = page.getByTestId('page-indicator');
    const tempo = page.getByTestId('metronome-bpm-input');
    await expect(pageIndicator).toBeVisible();
    const pageBefore = await pageIndicator.innerText();
    const tempoBefore = await tempo.inputValue();
    const metronomeToggle = page.getByTestId('metronome-toggle');
    await expect(metronomeToggle).toHaveAttribute('aria-pressed', 'false');

    await addButton.click();
    await expect(importItem).toBeVisible();
    // Leave the + button, so Space would reach the metronome shortcut rather than press it
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Space');
    await expect(importItem).toBeVisible();
    await expect(pageIndicator).toHaveText(pageBefore);
    await expect(tempo).toHaveValue(tempoBefore);
    await expect(metronomeToggle).toHaveAttribute('aria-pressed', 'false');

    // The same keys work again once it closes
    await page.keyboard.press('Escape');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowUp');
    await expect(pageIndicator).not.toHaveText(pageBefore);
    await expect(tempo).toHaveValue(String(Number(tempoBefore) + 1));

    // Another computer takes over the library: the button is disabled
    await expect(addButton).toBeEnabled();
    const now = new Date().toISOString();
    await fs.writeFile(
      path.join(libraryDir, 'lock.json'),
      JSON.stringify({
        schemaVersion: 1,
        deviceId: 'other-computer-id',
        hostname: 'Other-PC',
        platform: 'win32',
        acquiredAt: now,
        refreshedAt: now,
      }),
      'utf8'
    );
    await page.evaluate(async () => {
      await window.guitarToolbox.simulatePowerResume?.();
    });
    await expect(page.getByTestId('read-only-banner')).toBeVisible();
    await expect(addButton).toBeDisabled();
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Song menu: actions on songs that are not open, right-click, keyboard, deleting during practice', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-e2e-menu-'));
  const pdfPath = path.join(tmpRoot, 'Book.pdf');
  await createSamplePdf(pdfPath, 4, 'Book');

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

    // Enough songs to scroll the list; "Alpha" has practice history
    await page.evaluate(async (srcPdf) => {
      const api = window.guitarToolbox;
      const imported = await api.importPdfFromPath!(srcPdf);
      if (imported.status !== 'imported') throw new Error('Import failed');
      const fillers = Array.from({ length: 20 }, (_, i) => `Filler ${String(i).padStart(2, '0')}`);
      for (const title of ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', ...fillers, 'Zeta']) {
        const song = await api.createSong({
          title,
          artist: 'Tester',
          attachments: [
            {
              id: 'att-1',
              type: 'pdf',
              documentId: imported.document.id,
              startPage: 1,
              endPage: 4,
            },
          ],
          capo: 0,
          targetBpm: title === 'Gamma' ? 90 : 140,
          timeSignature: { beats: 4, unit: 4 },
          sections: [],
          notes: '',
        });
        if (title === 'Alpha') {
          await api.savePracticeRecords([
            {
              source: 'manual',
              activity: { type: 'song', songId: song.id, sectionId: null },
              startedAt: '2026-01-05T10:00:00.000Z',
              localDate: '2026-01-05',
              activeSeconds: 60,
              tempoSegments: [],
              bestTempos: { perfect: null, clean: null, sloppy: null },
              comment: '',
            },
          ]);
        }
      }
      await api.reloadLibrary();
    }, pdfPath);
    await page.reload();

    const songList = page.getByTestId('song-list');
    const row = (title: string) => songList.locator('.song-row').filter({ hasText: title });
    const actions = (title: string) => row(title).getByRole('button', { name: 'Song actions' });
    const item = (title: string, name: string) =>
      row(title).getByRole('button', { name, exact: true });
    const selected = songList.locator('.song-row.selected');
    const tempo = page.getByTestId('metronome-bpm-input');
    const timerToggle = page.getByTestId('timer-toggle');
    const deleteDialog = page.getByRole('dialog', { name: 'Delete Song' });
    const blockedMessage = page.getByText(
      'Save or discard the unsaved practice session before deleting this song.'
    );

    // Opening the menu, either way, doesn't select the song
    await expect(actions('Beta')).toHaveAccessibleDescription('Beta');
    await actions('Beta').click();
    await expect(item('Beta', 'Edit')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(item('Beta', 'Edit')).not.toBeVisible();

    // Right-click: a real press and release, and the menu stays open afterwards
    await row('Beta').getByText('Beta').click({ button: 'right' });
    await expect(item('Beta', 'Edit')).toBeVisible();
    await page.waitForTimeout(200);
    await expect(item('Beta', 'Edit')).toBeVisible();

    // It opens at the pointer, also when already open elsewhere on the row, but ⋯ still opens it next to the button
    const menuBox = async (title: string) =>
      (await row(title).locator('.action-menu').boundingBox())!;
    const betaBox = (await row('Beta').boundingBox())!;
    await row('Beta').click({ button: 'right', position: { x: 10, y: 8 } });
    await expect
      .poll(async () => Math.abs((await menuBox('Beta')).x - betaBox.x - 10))
      .toBeLessThan(2);
    expect(Math.abs((await menuBox('Beta')).y - betaBox.y - 8)).toBeLessThan(2);
    await page.keyboard.press('Escape');
    await actions('Beta').click();
    const buttonBox = (await actions('Beta').boundingBox())!;
    expect(Math.abs((await menuBox('Beta')).x - buttonBox.x)).toBeLessThan(2);
    expect((await menuBox('Beta')).y).toBeGreaterThanOrEqual(buttonBox.y + buttonBox.height);
    await page.keyboard.press('Escape');

    // The highlight covers the whole row, including ⋯
    await row('Beta').hover();
    await expect(row('Beta')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

    // Right-clicking another row moves the menu there
    await row('Delta').getByText('Delta').click({ button: 'right' });
    await expect(item('Delta', 'Edit')).toBeVisible();
    await expect(item('Beta', 'Edit')).not.toBeVisible();
    await page.keyboard.press('Escape');
    await expect(item('Delta', 'Edit')).not.toBeVisible();

    // Macs send the event while the button is still down: wait for the release, then stay open
    const heading = (await page.getByRole('complementary').getByRole('heading').boundingBox())!;
    await page.mouse.move(heading.x + 5, heading.y + 5);
    await page.mouse.down();
    await row('Beta').dispatchEvent('contextmenu', { button: 2, buttons: 2 });
    await expect(item('Beta', 'Edit')).not.toBeVisible();
    await page.mouse.up();
    await expect(item('Beta', 'Edit')).toBeVisible();
    await page.waitForTimeout(200);
    await expect(item('Beta', 'Edit')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(selected).toHaveCount(0);

    // Keyboard: Tab from the song to its menu button, Enter to open, Tab to the first item
    await row('Beta').locator('.song-item').focus();
    await page.keyboard.press('Tab');
    await expect(actions('Beta')).toBeFocused();
    await expect(actions('Beta')).toHaveCSS('opacity', '1');
    await page.keyboard.press('Enter');
    await expect(item('Beta', 'Edit')).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(item('Beta', 'Edit')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(selected).toHaveCount(0);

    // The last row's menu fits in the window when the list is scrolled to the end
    await actions('Zeta').click();
    await expect(item('Zeta', 'Edit')).toBeInViewport({ ratio: 1 });
    await expect(item('Zeta', 'Delete')).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');

    await row('Zeta').click({ button: 'right', position: { x: 60, y: 40 } });
    await expect(item('Zeta', 'Edit')).toBeInViewport({ ratio: 1 });
    await expect(item('Zeta', 'Delete')).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');

    // Practice history: Delete is off, with the reason
    await actions('Alpha').click();
    await expect(item('Alpha', 'Archive')).toBeEnabled();
    await expect(item('Alpha', 'Delete')).toBeDisabled();
    await expect(item('Alpha', 'Delete')).toHaveAttribute('title', /practice history/);
    await page.keyboard.press('Escape');

    // Practise Beta, then Gamma, in one session
    await row('Beta').getByText('Beta').click();
    await timerToggle.click();
    await expect(page.getByTestId('timer-display')).not.toHaveText('00:00');
    await row('Gamma').getByText('Gamma').click();
    await expect(tempo).toHaveValue('90');

    // Edit, archive and delete other songs; Gamma stays open and timed
    await actions('Delta').click();
    await item('Delta', 'Edit').click();
    const editor = page.getByRole('dialog', { name: 'Edit Song' });
    await expect(editor.getByLabel('Title *')).toHaveValue('Delta');
    await editor.getByLabel('Title *').fill('Renamed');
    await editor.getByRole('button', { name: 'Save Song' }).click();
    await expect(row('Renamed')).toBeVisible();

    await actions('Renamed').click();
    await item('Renamed', 'Archive').click();
    await expect(row('Renamed')).toHaveCount(0);
    await page.getByLabel('Archived').check();
    await actions('Renamed').click();
    await item('Renamed', 'Unarchive').click();
    await expect(row('Renamed').locator('.badge-archived')).toHaveCount(0);

    await actions('Epsilon').click();
    await item('Epsilon', 'Delete').click();
    await deleteDialog.getByRole('button', { name: 'Delete Permanently' }).click();
    await expect(row('Epsilon')).toHaveCount(0);

    await expect(selected).toContainText('Gamma');
    await expect(tempo).toHaveValue('90');
    await expect(timerToggle).toHaveText('Pause');

    // Neither song in this session can be deleted, from the menu or the reader
    for (const title of ['Gamma', 'Beta']) {
      await actions(title).click();
      await item(title, 'Delete').click();
      await expect(blockedMessage).toBeVisible();
      await expect(deleteDialog).not.toBeVisible();
      await page.getByRole('button', { name: 'Dismiss' }).click();
    }
    const readerDelete = page
      .getByTestId('song-info-drawer')
      .getByRole('button', { name: 'Delete', exact: true });
    for (const title of ['Gamma', 'Beta']) {
      await row(title).getByText(title).click();
      await page.getByRole('button', { name: 'Song Info' }).click();
      await readerDelete.click();
      await expect(blockedMessage).toBeVisible();
      await expect(deleteDialog).not.toBeVisible();
      await page.getByRole('button', { name: 'Dismiss' }).click();
    }

    // After discarding the session, both ways work again
    await page.getByTestId('timer-stop').click();
    const savePanel = page.getByTestId('practice-save-modal');
    await savePanel.getByRole('button', { name: 'Discard Session' }).click();
    await savePanel.getByRole('button', { name: 'Confirm Discard All' }).click();
    await expect(savePanel).not.toBeVisible();

    await readerDelete.click();
    await deleteDialog.getByRole('button', { name: 'Delete Permanently' }).click();
    await expect(row('Beta')).toHaveCount(0);
    await actions('Gamma').click();
    await item('Gamma', 'Delete').click();
    await deleteDialog.getByRole('button', { name: 'Delete Permanently' }).click();
    await expect(row('Gamma')).toHaveCount(0);
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Library button: hides and shows the library with and without a song, and keeps focus', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-e2e-toggle-'));
  const libraryDir = path.join(tmpRoot, 'Library');
  const pdfPath = path.join(tmpRoot, 'Book.pdf');
  await createSamplePdf(pdfPath, 2, 'Book');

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
    const sidebar = page.getByRole('complementary', { name: 'Library' });
    const libraryButton = page.getByRole('button', { name: /^(Hide|Show) library$/ });
    const hideButton = sidebar.getByRole('button', { name: 'Hide library' });
    const showButton = page.getByRole('main').getByRole('button', { name: 'Show library' });
    const readerShowButton = page
      .getByTestId('pdf-reader')
      .getByRole('button', { name: 'Show library' });

    // No button until a library is open
    await expect(page.getByTestId('welcome-card')).toBeVisible();
    await expect(libraryButton).toHaveCount(0);

    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();
    await page.evaluate(async (srcPdf) => {
      const api = window.guitarToolbox;
      const imported = await api.importPdfFromPath!(srcPdf);
      if (imported.status !== 'imported') throw new Error('Import failed');
      await api.createSong({
        title: 'Toggle Tune',
        artist: 'Tester',
        attachments: [
          { id: 'att-1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 2 },
        ],
        capo: 0,
        targetBpm: 90,
        timeSignature: { beats: 4, unit: 4 },
        sections: [],
        notes: '',
      });
      await api.reloadLibrary();
    }, pdfPath);
    await page.reload();

    // No song open: by keyboard, focus follows the button both ways
    await expect(hideButton).toHaveAttribute('aria-expanded', 'true');
    await expect(hideButton).toHaveAttribute('title', 'Hide library (L)');
    await hideButton.focus();
    await page.keyboard.press('Enter');
    await expect(sidebar).not.toBeVisible();
    await expect(libraryButton).toHaveCount(1);
    await expect(showButton).toBeFocused();
    await expect(showButton).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('Enter');
    await expect(sidebar).toBeVisible();
    await expect(hideButton).toBeFocused();

    // Still usable below a warning banner
    const now = new Date().toISOString();
    await fs.writeFile(
      path.join(libraryDir, 'lock.json'),
      JSON.stringify({
        schemaVersion: 1,
        deviceId: 'other-computer-id',
        hostname: 'Other-PC',
        platform: 'win32',
        acquiredAt: now,
        refreshedAt: now,
      }),
      'utf8'
    );
    await page.evaluate(async () => {
      await window.guitarToolbox.simulatePowerResume?.();
    });
    await expect(page.getByTestId('read-only-banner')).toBeVisible();
    await hideButton.click();
    await showButton.click();
    await expect(sidebar).toBeVisible();

    // Song open: the button moves to the reader toolbar
    await page.getByTestId('song-list').getByText('Toggle Tune').click();
    await hideButton.click();
    await expect(sidebar).not.toBeVisible();
    await expect(libraryButton).toHaveCount(1);
    await expect(readerShowButton).toBeFocused();
    await readerShowButton.click();
    await expect(sidebar).toBeVisible();

    // L doesn't move focus to the button
    await page.getByTestId('page-indicator').click();
    await page.keyboard.press('l');
    await expect(readerShowButton).toBeVisible();
    await expect(readerShowButton).not.toBeFocused();

    await readerShowButton.click();
    await expect(sidebar).toBeVisible();

    // Read-only: every song menu item is off
    await sidebar.getByRole('button', { name: 'Song actions' }).click();
    for (const name of ['Edit', 'Archive', 'Delete']) {
      await expect(sidebar.getByRole('button', { name, exact: true })).toBeDisabled();
    }
    await page.keyboard.press('Escape');
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Resizing the sidebar: drag, limits, reset, restart, small windows', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-e2e-resize-'));
  const userData = path.join(tmpRoot, 'userData');
  const configPath = path.join(userData, 'config.json');
  const pdfPath = path.join(tmpRoot, 'Book.pdf');
  await createSamplePdf(pdfPath, 4, 'Book');

  const launchApp = async () => {
    const app = await electron.launch({
      args: [path.resolve('.')],
      env: {
        ...process.env,
        GUITAR_TOOLBOX_USER_DATA: userData,
        GUITAR_TOOLBOX_ALLOW_TEST_IPC: '1',
      },
    });
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    return { app, page };
  };
  const savedWidth = async () =>
    (JSON.parse(await fs.readFile(configPath, 'utf8')) as { sidebarWidth: number }).sidebarWidth;

  let { app, page } = await launchApp();
  const sidebar = () => page.getByRole('complementary', { name: 'Library' });
  const handle = () => page.getByRole('separator', { name: 'Resize library' });
  const shownWidth = async () => (await sidebar().boundingBox())!.width;
  const widestAllowed = () => page.evaluate(() => Math.min(600, Math.floor(innerWidth / 2)));
  const resizeWindow = (width: number, height: number) =>
    app.evaluate(
      ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size[0]!, size[1]!),
      [width, height]
    );
  const startDrag = async () => {
    const box = (await handle().boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    return { x, y };
  };

  try {
    await page.getByLabel('Or enter a library folder path').fill(path.join(tmpRoot, 'Library'));
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();
    await page.evaluate(async (srcPdf) => {
      const api = window.guitarToolbox;
      const imported = await api.importPdfFromPath!(srcPdf);
      if (imported.status !== 'imported') throw new Error('Import failed');
      await api.createSong({
        title: 'Resize Tune',
        artist: 'Tester',
        attachments: [
          { id: 'att-1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 4 },
        ],
        capo: 0,
        targetBpm: 90,
        timeSignature: { beats: 4, unit: 4 },
        sections: [],
        notes: '',
      });
      await api.reloadLibrary();
    }, pdfPath);
    await page.reload();
    await page.getByTestId('song-list').getByText('Resize Tune').click();
    const pageIndicator = page.getByTestId('page-indicator');
    await expect(pageIndicator).toHaveText('Page 1 of 4');
    expect(await shownWidth()).toBe(310);

    // Drag: follows the pointer, and saves on release
    let start = await startDrag();
    await page.mouse.move(start.x + 90, start.y, { steps: 5 });
    await expect.poll(shownWidth).toBe(400);
    expect(await savedWidth()).toBe(310);
    await page.mouse.up();
    await expect.poll(savedWidth).toBe(400);

    // Dragging doesn't take over the page keys
    await page.keyboard.press('ArrowRight');
    await expect(pageIndicator).toHaveText('Page 2 of 4');
    expect(await shownWidth()).toBe(400);

    // The width survives hiding the library
    await page.keyboard.press('l');
    await expect(sidebar()).not.toBeVisible();
    await page.keyboard.press('l');
    expect(await shownWidth()).toBe(400);

    // Stops at both limits; the header still fits on one line at the narrowest
    start = await startDrag();
    await page.mouse.move(start.x + 900, start.y, { steps: 5 });
    await expect.poll(shownWidth).toBe(await widestAllowed());
    await page.mouse.move(0, start.y, { steps: 5 });
    await expect.poll(shownWidth).toBe(260);
    await page.mouse.up();
    await expect.poll(savedWidth).toBe(260);
    expect((await sidebar().getByRole('heading').boundingBox())!.height).toBeLessThan(30);
    await expect(
      sidebar().getByRole('button', { name: 'Add song', exact: true })
    ).toBeInViewport({ ratio: 1 });

    // Double-click resets
    await handle().dblclick();
    await expect.poll(shownWidth).toBe(310);
    await expect.poll(savedWidth).toBe(310);

    // Restart with the widest saved width, in the smallest window
    await app.close();
    const config = JSON.parse(await fs.readFile(configPath, 'utf8')) as Record<string, unknown>;
    await fs.writeFile(configPath, JSON.stringify({ ...config, sidebarWidth: 600 }), 'utf8');
    ({ app, page } = await launchApp());
    await page.getByTestId('song-list').getByText('Resize Tune').click();
    await resizeWindow(1024, 680);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(1024);
    await expect.poll(shownWidth).toBe(await page.evaluate(() => innerWidth / 2));

    // Every toolbar button is still fully visible
    const toolbarButtons = page.locator('.reader-toolbar button');
    expect(await toolbarButtons.count()).toBeGreaterThan(8);
    for (const button of await toolbarButtons.all()) {
      await expect(button).toBeInViewport({ ratio: 1 });
    }

    // Pushing against the small window's limit keeps the wider saved width, which comes back
    start = await startDrag();
    await page.mouse.move(start.x + 50, start.y, { steps: 3 });
    await page.mouse.up();
    expect(await savedWidth()).toBe(600);
    await resizeWindow(1300, 760);
    await expect.poll(() => page.evaluate(() => innerWidth)).toBeGreaterThan(1024);
    await expect.poll(shownWidth).toBe(await widestAllowed());
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Hiding the library mid-drag saves the width and restores it after restart', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-e2e-hide-drag-'));
  const userData = path.join(tmpRoot, 'userData');
  const configPath = path.join(userData, 'config.json');

  const launchApp = async () => {
    const app = await electron.launch({
      args: [path.resolve('.')],
      env: {
        ...process.env,
        GUITAR_TOOLBOX_USER_DATA: userData,
        GUITAR_TOOLBOX_ALLOW_TEST_IPC: '1',
      },
    });
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    return { app, page };
  };
  const savedWidth = async () =>
    (JSON.parse(await fs.readFile(configPath, 'utf8')) as { sidebarWidth: number }).sidebarWidth;

  let { app, page } = await launchApp();
  const sidebar = () => page.getByRole('complementary', { name: 'Library' });
  const handle = () => page.getByRole('separator', { name: 'Resize library' });
  const shownWidth = async () => (await sidebar().boundingBox())!.width;

  try {
    await page.getByLabel('Or enter a library folder path').fill(path.join(tmpRoot, 'Library'));
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();
    expect(await shownWidth()).toBe(310);

    const box = (await handle().boundingBox())!;
    const startX = box.x + box.width / 2;
    const startY = box.y + box.height / 2;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 110, startY, { steps: 5 });
    await expect.poll(shownWidth).toBe(420);

    // Hide the library with L before releasing the pointer
    await page.keyboard.press('l');
    await expect(sidebar()).not.toBeVisible();
    await page.mouse.up();

    await expect.poll(savedWidth).toBe(420);

    await app.close();
    ({ app, page } = await launchApp());
    await expect(sidebar()).toBeVisible();
    await expect.poll(shownWidth).toBe(420);
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Songs in an unsaved recovery or save-panel session cannot be deleted via keyboard', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-e2e-unsaved-delete-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');
  const pdfPath = path.join(tmpRoot, 'Book.pdf');
  await createSamplePdf(pdfPath, 2, 'Book');

  const launchApp = async () => {
    const app = await electron.launch({
      args: [path.resolve('.')],
      env: {
        ...process.env,
        GUITAR_TOOLBOX_USER_DATA: userData,
        GUITAR_TOOLBOX_ALLOW_TEST_IPC: '1',
      },
    });
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    return { app, page };
  };

  let { app, page } = await launchApp();

  try {
    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();

    await page.evaluate(async (srcPdf) => {
      const api = window.guitarToolbox;
      const imported = await api.importPdfFromPath!(srcPdf);
      if (imported.status !== 'imported') throw new Error('Import failed');
      for (const title of ['Session Song', 'Other Song']) {
        await api.createSong({
          title,
          artist: 'Tester',
          attachments: [
            { id: 'att-1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 2 },
          ],
          capo: 0,
          targetBpm: 90,
          timeSignature: { beats: 4, unit: 4 },
          sections: [],
          notes: '',
        });
      }
      await api.reloadLibrary();
    }, pdfPath);
    await page.reload();

    const songList = () => page.getByTestId('song-list');
    const row = (title: string) => songList().locator('.song-row').filter({ hasText: title });
    const actions = (title: string) => row(title).getByRole('button', { name: 'Song actions' });
    const menuItem = (title: string, name: string) =>
      row(title).getByRole('button', { name, exact: true });
    const deleteDialog = () => page.getByRole('dialog', { name: 'Delete Song' });

    // Start practising Session Song so recovery.json is written, then crash-close
    await row('Session Song').getByText('Session Song').click();
    await page.getByTestId('timer-toggle').click();
    await expect(page.getByTestId('timer-display')).not.toHaveText('00:00');
    await app.close();

    // Reopen -> recovery prompt appears while timer is idle
    ({ app, page } = await launchApp());
    await expect(page.getByTestId('recovery-prompt-modal')).toBeVisible();

    const tryKeyboardDelete = async (title: string) => {
      await row(title).locator('.song-item').focus();
      await page.keyboard.press('Tab');
      await expect(actions(title)).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(menuItem(title, 'Delete')).toBeVisible();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(menuItem(title, 'Delete')).toBeFocused();
      await page.keyboard.press('Enter');
    };

    // 1. With recovery prompt open: Session Song must be refused
    await tryKeyboardDelete('Session Song');
    await expect(deleteDialog()).not.toBeVisible();
    await expect(page.getByRole('alert')).toContainText(/before deleting this song/i);
    await expect(row('Session Song')).toBeVisible();
    await page.getByRole('button', { name: 'Dismiss' }).press('Enter');
    await expect(page.getByRole('alert')).toHaveCount(0);

    // 2. Open the save panel from recovery prompt: Session Song must still be refused
    await page.getByRole('button', { name: 'Recover Session' }).click();
    await expect(page.getByTestId('practice-save-modal')).toBeVisible();

    await tryKeyboardDelete('Session Song');
    await expect(deleteDialog()).not.toBeVisible();
    await expect(page.getByRole('alert')).toContainText(/before deleting this song/i);
    await expect(row('Session Song')).toBeVisible();

    // Unrelated song can still be deleted while save panel is open
    await tryKeyboardDelete('Other Song');
    await expect(deleteDialog()).toBeVisible();
    await deleteDialog().getByRole('button', { name: 'Delete Permanently' }).press('Enter');
    await expect(row('Other Song')).toHaveCount(0);
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
