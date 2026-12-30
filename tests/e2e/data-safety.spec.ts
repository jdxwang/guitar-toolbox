import { _electron as electron, expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';

async function createTestPdf(filePath: string, pageCount: number): Promise<void> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([300, 400]);
    page.drawText(`Page ${i + 1}`, { x: 24, y: 360, size: 14 });
  }
  await fs.writeFile(filePath, await doc.save());
}

test('Launching with a missing saved library creates no files and shows Library not found with Retry', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-missing-lib-e2e-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'SavedLibrary');
  const movedAsideDir = path.join(tmpRoot, 'SavedLibrary-unmounted');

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

    // Create initial library so its path is saved in local config
    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();
    await app.close();

    // Simulate unmounted / moved library folder before next launch
    await fs.rename(libraryDir, movedAsideDir);

    app = await launchApp();
    const page2 = await app.firstWindow();
    await page2.waitForLoadState('domcontentloaded');

    await expect(page2.getByTestId('library-not-found')).toBeVisible();
    await expect(page2.getByTestId('library-not-found')).toContainText('Library not found');

    // Verify no files or folders were created at the missing path
    await expect(fs.access(libraryDir)).rejects.toThrow();

    // Clicking "Open" with the pre-filled missing path must NOT recreate the library
    await page2.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page2.getByTestId('library-not-found')).toBeVisible();
    await expect(fs.access(libraryDir)).rejects.toThrow();

    // Re-mount the library and click Retry -> opens cleanly
    await fs.rename(movedAsideDir, libraryDir);
    await page2.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page2.getByTestId('empty-selection')).toBeVisible();
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Practice session queues locally after another computer takes over the lock and flushes on reopen', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-takeover-queue-e2e-'));
  const userDataA = path.join(tmpRoot, 'userDataA');
  const libraryDir = path.join(tmpRoot, 'SharedLibrary');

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

    await pageA.getByLabel('Or enter a library folder path').fill(libraryDir);
    await pageA.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(pageA.getByTestId('empty-selection')).toBeVisible();

    // Start practice timer on Computer A
    await pageA.getByTestId('timer-toggle').click();
    await expect(pageA.getByTestId('timer-toggle')).toHaveText('Pause');
    await pageA.waitForTimeout(1200);

    // Another computer takes over the lock on disk
    await fs.writeFile(
      path.join(libraryDir, 'lock.json'),
      JSON.stringify({
        schemaVersion: 1,
        deviceId: 'other-computer-id',
        hostname: 'Other-PC',
        platform: 'win32',
        acquiredAt: new Date().toISOString(),
        refreshedAt: new Date().toISOString(),
      }),
      'utf8'
    );

    // Computer A wakes and notices lock loss -> transitions to read-only
    await pageA.evaluate(async () => {
      await window.guitarToolbox.simulatePowerResume?.();
    });
    await expect(pageA.getByTestId('read-only-banner')).toBeVisible();
    await expect(pageA.getByTestId('read-only-banner')).toContainText('Other-PC');

    // User stops timer and saves -> must be queued locally instead of failing or forcing discard
    await pageA.getByTestId('timer-stop').click();
    await expect(pageA.getByTestId('practice-save-modal')).toBeVisible();
    await pageA.getByRole('button', { name: /Save Record/ }).click();
    await expect(pageA.getByTestId('practice-save-modal')).not.toBeVisible();
    await expect(pageA.getByTestId('pending-practice-banner')).toBeVisible();
    await expect(pageA.getByTestId('pending-practice-banner')).toContainText('1 practice record');

    // Other computer closes (removes its lock); user clicks Reopen Library -> queued record saves!
    await fs.unlink(path.join(libraryDir, 'lock.json'));
    await pageA.getByRole('button', { name: 'Reopen Library' }).click();
    await expect(pageA.getByTestId('read-only-banner')).not.toBeVisible();
    await expect(pageA.getByTestId('pending-practice-banner')).not.toBeVisible();
    await expect(pageA.getByTestId('history-open')).toHaveAccessibleName('History (1)');
  } finally {
    await appA.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Switching library while practice timer is running prompts to save or discard and never leaks records to the new library', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-switch-timer-e2e-'));
  const userData = path.join(tmpRoot, 'userData');
  const libA = path.join(tmpRoot, 'LibraryA');
  const libB = path.join(tmpRoot, 'LibraryB');
  const pdfPath = path.join(tmpRoot, 'SongA.pdf');
  await createTestPdf(pdfPath, 2);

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

    // Create Library A and add a song
    await page.getByLabel('Or enter a library folder path').fill(libA);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();

    await page.evaluate(async (srcPdf) => {
      if (!window.guitarToolbox.importPdfFromPath) {
        throw new Error('Test IPC not enabled');
      }
      const imported = await window.guitarToolbox.importPdfFromPath(srcPdf);
      if (imported.status !== 'imported') throw new Error('Import failed');
      await window.guitarToolbox.createSong({
        title: 'Library A Song',
        artist: 'Artist A',
        attachments: [
          { id: 'att-a', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 2 },
        ],
        capo: 0,
        sections: [],
        notes: '',
      });
    }, pdfPath);

    await page.reload();
    await page.getByRole('button', { name: /Library A Song/ }).click();
    await expect(page.getByTestId('pdf-reader')).toBeVisible();

    // Start the practice timer on Library A Song
    await page.getByTestId('timer-toggle').click();
    await expect(page.getByTestId('timer-toggle')).toHaveText('Pause');
    await page.waitForTimeout(1200);

    // Open Menu and click Switch Library -> must prompt to save or discard
    await page.getByTestId('bottom-menu-toggle').click();
    await page.getByRole('button', { name: 'Switch Library' }).click();
    await expect(page.getByTestId('switch-library-modal')).toBeVisible();

    // Choose "Review & Save" -> saves record to Library A, then completes switch
    await page.getByRole('button', { name: 'Review & Save' }).click();
    await expect(page.getByTestId('practice-save-modal')).toBeVisible();
    await page.getByRole('button', { name: /Save Record/ }).click();
    await expect(page.getByTestId('welcome-card')).toBeVisible();

    // Create Library B -> timer is idle and Library B has 0 practice records
    await page.getByLabel('Or enter a library folder path').fill(libB);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();
    await expect(page.getByTestId('timer-toggle')).toHaveText('Timer');
    await expect(page.getByTestId('history-open')).toHaveAccessibleName('History (0)');
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
