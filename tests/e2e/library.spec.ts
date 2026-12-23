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

    // Reload library UI state via Switch + Open or reloadLibrary; actually let's click "+ Song" after reloading
    await pageA.evaluate(async () => {
      await window.guitarToolbox.reloadLibrary();
    });
    // Reload page so UI picks up imported doc cleanly
    await pageA.reload();
    await expect(pageA.getByRole('button', { name: '+ Song' })).toBeEnabled();

    // Create 3 songs from the single songbook PDF using "Save & Add Another"
    await pageA.getByRole('button', { name: '+ Song' }).click();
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
    await expect(pageA.getByLabel('Library')).not.toBeVisible();
    await pageA.keyboard.press('l');
    await expect(pageA.getByLabel('Library')).toBeVisible();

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
