import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import {
  killProcessTree,
  makeFileUnreadable,
  makeFolderUnreadable,
  renameWhenReleased,
  restoreFileAccess,
  restoreFolderAccess,
} from '../helpers/platformFs';

interface Harness {
  tmpRoot: string;
  libraryDir: string;
  launch: () => Promise<{ app: ElectronApplication; page: Page }>;
}

async function createHarness(name: string): Promise<Harness> {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), `gt-${name}-e2e-`));
  return {
    tmpRoot,
    libraryDir: path.join(tmpRoot, 'Library'),
    launch: async () => {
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
        return { app, page };
      } catch (err) {
        // Don't leave an app without a window running
        const exited = once(app.process(), 'exit');
        killProcessTree(app.process().pid!);
        await exited;
        throw err;
      }
    },
  };
}

async function createPdf(filePath: string, marker: string): Promise<void> {
  const doc = await PDFDocument.create();
  for (const n of [1, 2]) {
    doc.addPage([300, 400]).drawText(`${marker} ${n}`, { x: 24, y: 360, size: 14 });
  }
  await fs.writeFile(filePath, await doc.save());
}

async function createLibrary(page: Page, libraryDir: string): Promise<void> {
  await page.getByLabel('Or enter a library folder path').fill(libraryDir);
  await page.getByRole('button', { name: 'Create Library', exact: true }).click();
  await expect(page.getByTestId('empty-selection')).toBeVisible();
}

/** Imports a PDF and adds songs that use it, then reloads the page to show them. */
async function addSongs(page: Page, pdfPath: string, titles: string[]): Promise<void> {
  await page.evaluate(
    async ({ pdf, songTitles }) => {
      const imported = await window.guitarToolbox.importPdfFromPath!(pdf);
      if (imported.status !== 'imported') throw new Error('Import failed');
      for (const title of songTitles) {
        await window.guitarToolbox.createSong({
          title,
          artist: '',
          attachments: [
            {
              id: crypto.randomUUID(),
              type: 'pdf',
              documentId: imported.document.id,
              startPage: 1,
              endPage: 2,
            },
          ],
          capo: 0,
          sections: [],
          notes: '',
        });
      }
    },
    { pdf: pdfPath, songTitles: titles }
  );
  await page.reload();
  await expect(page.getByTestId('song-list')).toContainText(titles[0]!);
}

/** Makes the library read-only, which shows Reopen Library, by giving another computer the lock. */
async function loseLock(page: Page, libraryDir: string): Promise<void> {
  const lockPath = path.join(libraryDir, 'lock.json');
  const now = new Date().toISOString();
  await fs.writeFile(
    lockPath,
    JSON.stringify({
      schemaVersion: 1,
      deviceId: 'other-computer-id',
      hostname: 'Other-PC',
      platform: 'win32',
      acquiredAt: now,
      refreshedAt: now,
    })
  );
  await page.evaluate(() => window.guitarToolbox.simulatePowerResume!());
  await expect(page.getByTestId('read-only-banner')).toBeVisible();
  await fs.unlink(lockPath);
}

async function openSongEditor(page: Page, title: string): Promise<void> {
  const row = page.locator('.song-row', { hasText: title });
  await row.hover();
  await row.getByRole('button', { name: 'Song actions' }).click();
  await row.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Edit Song' })).toBeVisible();
}

test('Reopening the library keeps an active session, and a failed reopen says why', async () => {
  const { tmpRoot, libraryDir, launch } = await createHarness('reopen');
  let { app, page } = await launch();
  try {
    await createLibrary(page, libraryDir);
    const reopen = page.getByRole('button', { name: 'Reopen Library' });
    const recovery = page.getByTestId('recovery-prompt-modal');

    await page.getByTestId('timer-toggle').click();
    await page.waitForTimeout(1200);

    // Running, then paused: neither offers to recover the session in progress
    for (const label of ['Pause', 'Resume']) {
      await expect(page.getByTestId('timer-toggle')).toHaveText(label);
      await loseLock(page, libraryDir);
      await reopen.click();
      await expect(page.getByTestId('read-only-banner')).not.toBeVisible();
      await page.waitForTimeout(400);
      await expect(recovery).not.toBeVisible();
      await expect(page.getByTestId('timer-toggle')).toHaveText(label);
      if (label === 'Pause') await page.getByTestId('timer-toggle').click();
    }

    // Every kind of failed reopen shows a message over the open library
    await loseLock(page, libraryDir);
    const errorBanner = page.getByTestId('action-error-banner');

    const detachedDir = `${libraryDir}-detached`;
    await renameWhenReleased(libraryDir, detachedDir);
    await reopen.click();
    await expect(errorBanner).toContainText('The library folder was not found');
    await renameWhenReleased(detachedDir, libraryDir);

    const metaPath = path.join(libraryDir, 'library.json');
    await makeFileUnreadable(metaPath);
    await reopen.click();
    await expect(errorBanner).toContainText('Could not read library.json');
    await restoreFileAccess(metaPath);

    await fs.mkdir(path.join(libraryDir, '.git'));
    await reopen.click();
    await expect(errorBanner).toContainText('inside a Git repository');
    await fs.rmdir(path.join(libraryDir, '.git'));

    await reopen.click();
    await expect(errorBanner).not.toBeVisible();

    // The full session is saved, and is still there after a restart
    await page.getByTestId('timer-toggle').click();
    await page.waitForTimeout(1200);
    await page.getByTestId('timer-stop').click();
    await page.getByRole('button', { name: 'Save Record' }).click();
    await expect(page.getByTestId('practice-save-modal')).not.toBeVisible();
    await app.close();

    ({ app, page } = await launch());
    await expect(page.getByTestId('history-open')).toHaveAccessibleName('History (1)');
    await expect(page.getByTestId('recovery-prompt-modal')).not.toBeVisible();
    const localFiles = await fs.readdir(path.join(tmpRoot, 'userData'));
    expect(localFiles.filter((name) => name.startsWith('recovery'))).toEqual([]);
    const [deviceDir] = await fs.readdir(path.join(libraryDir, 'sessions'));
    const logDir = path.join(libraryDir, 'sessions', deviceDir!);
    const [logName] = await fs.readdir(logDir);
    const lines = (await fs.readFile(path.join(logDir, logName!), 'utf8')).trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!).activeSeconds).toBeGreaterThanOrEqual(2);
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Queued practice and an unsaved session follow a library that moves', async () => {
  const { tmpRoot, libraryDir, launch } = await createHarness('moved');
  let { app, page } = await launch();
  try {
    await createLibrary(page, libraryDir);
    const movedDir = path.join(tmpRoot, 'MovedLibrary');

    // Queue one record while the drive is away, then leave a second session unsaved
    await page.getByTestId('timer-toggle').click();
    await page.waitForTimeout(1100);
    await page.getByTestId('timer-stop').click();
    await renameWhenReleased(libraryDir, movedDir);
    await page.getByRole('button', { name: 'Save Record' }).click();
    await expect(page.getByTestId('pending-practice-banner')).toBeVisible();
    await page.getByTestId('timer-toggle').click();
    await page.waitForTimeout(1100);
    await page.getByTestId('timer-toggle').click();
    await expect(page.getByTestId('timer-toggle')).toHaveText('Resume');
    await app.close();

    ({ app, page } = await launch());
    await page.getByLabel('Or enter a library folder path').fill(movedDir);
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await page.getByRole('button', { name: 'Recover Session' }).click();
    await page.getByRole('button', { name: 'Save Record' }).click();
    await expect(page.getByTestId('history-open')).toHaveAccessibleName('History (2)');
    await expect(page.getByTestId('pending-practice-banner')).not.toBeVisible();
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Adding a song moves the timer to it, and songs only clicked while paused are not saved', async () => {
  const { tmpRoot, libraryDir, launch } = await createHarness('timer-song');
  const pdfPath = path.join(tmpRoot, 'Book.pdf');
  await createPdf(pdfPath, 'Book');
  const { app, page } = await launch();
  try {
    await createLibrary(page, libraryDir);
    await addSongs(page, pdfPath, ['Old Song', 'Clicked Song']);
    await page.getByRole('button', { name: /^Old Song/ }).click();
    await page.getByTestId('timer-toggle').click();
    await page.waitForTimeout(1200);

    await page.getByRole('button', { name: 'Add song', exact: true }).click();
    await page.getByRole('button', { name: 'Add Song from Existing PDF' }).click();
    const editor = page.getByRole('dialog', { name: 'Add Song' });
    await editor.getByLabel('Title *').fill('New Song');
    await editor.getByRole('button', { name: 'Save Song' }).click();
    await expect(editor).not.toBeVisible();
    await page.waitForTimeout(2200);

    await page.getByTestId('timer-toggle').click();
    await expect(page.getByTestId('timer-toggle')).toHaveText('Resume');
    await page.getByRole('button', { name: /^Clicked Song/ }).click();
    await page.getByTestId('timer-stop').click();

    await expect(page.getByTestId('practice-draft-row-0')).toContainText('Old Song');
    await expect(page.getByTestId('practice-draft-row-1')).toContainText('New Song');
    await expect(page.getByTestId('practice-draft-row-2')).not.toBeVisible();
    await page.getByRole('button', { name: 'Save All (2)' }).click();
    await expect(page.getByTestId('history-open')).toHaveAccessibleName('History (2)');
    const records = await page.evaluate(async () => {
      const result = await window.guitarToolbox.reloadLibrary();
      if (result.status !== 'opened') throw new Error(result.status);
      const { songs, practiceRecords } = result.state;
      return practiceRecords.map((r) => ({
        title: songs.find((s) => r.activity.type === 'song' && s.id === r.activity.songId)?.title,
        seconds: r.activeSeconds,
      }));
    });
    const newSong = records.find((r) => r.title === 'New Song')!;
    expect(newSong.seconds).toBeGreaterThanOrEqual(2);
    expect(newSong.seconds).toBeLessThanOrEqual(4);

    // A session with no practice at all skips the save panel
    await page.getByTestId('timer-toggle').click();
    await page.getByTestId('timer-stop').click();
    await expect(page.getByTestId('timer-toggle')).toHaveText('Timer');
    await expect(page.getByTestId('practice-save-modal')).not.toBeVisible();
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Save & Add Another moves the timer only when the editor closes, to the last song', async () => {
  const { tmpRoot, libraryDir, launch } = await createHarness('add-another');
  const pdfPath = path.join(tmpRoot, 'Book.pdf');
  await createPdf(pdfPath, 'Book');
  const { app, page } = await launch();
  try {
    await createLibrary(page, libraryDir);
    await addSongs(page, pdfPath, ['Old Song']);
    await page.getByRole('button', { name: /^Old Song/ }).click();
    await page.getByTestId('timer-toggle').click();

    await page.getByRole('button', { name: 'Add song', exact: true }).click();
    await page.getByRole('button', { name: 'Add Song from Existing PDF' }).click();
    const editor = page.getByRole('dialog', { name: 'Add Song' });
    for (const title of ['First New', 'Second New']) {
      await editor.getByLabel('Title *').fill(title);
      await editor.getByRole('button', { name: 'Save & Add Another' }).click();
      await expect(editor.getByLabel('Title *')).toHaveValue('');
      await page.waitForTimeout(1200);
    }
    await editor.getByRole('button', { name: 'Cancel' }).click();
    await expect(editor).not.toBeVisible();
    await page.waitForTimeout(1200);
    await page.getByTestId('timer-stop').click();

    await expect(page.getByTestId('practice-draft-row-0')).toContainText('Old Song');
    await expect(page.getByTestId('practice-draft-row-1')).toContainText('Second New');
    await expect(page.getByTestId('practice-draft-row-2')).not.toBeVisible();
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('A queued edit is dropped once replaced, and a conflicting one can be discarded', async () => {
  const { tmpRoot, libraryDir, launch } = await createHarness('conflict');
  const detachedDir = `${libraryDir}-detached`;
  let { app, page } = await launch();
  const waiting = () => page.getByTestId('pending-practice-banner');
  const conflict = () => page.getByTestId('practice-conflict-banner');
  const editComment = async (comment: string) => {
    await page.getByTestId('history-open').click();
    await page.locator('.history-item').getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Record comment').fill(comment);
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByLabel('Record comment')).not.toBeVisible();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
  };
  try {
    await createLibrary(page, libraryDir);
    await page.getByTestId('history-open').click();
    await page.getByRole('button', { name: '+ Manual Entry' }).click();
    await page.getByLabel('Exercise name').fill('Scales');
    await page.getByRole('button', { name: 'Add Entry' }).click();
    await expect(page.locator('.history-item')).toHaveCount(1);
    await page.getByRole('button', { name: 'Close', exact: true }).click();

    // Edited while the drive is away, then again before the queue is retried
    await renameWhenReleased(libraryDir, detachedDir);
    await editComment('Queued');
    await expect(waiting()).toBeVisible();
    await renameWhenReleased(detachedDir, libraryDir);
    const replaced = await page.evaluate(async () => {
      const api = window.guitarToolbox;
      const opened = await api.reloadLibrary();
      if (opened.status !== 'opened') throw new Error(opened.status);
      const record = opened.state.practiceRecords[0]!;
      const saved = await api.updatePracticeRecord({ ...record, comment: 'Replacement' });
      return { before: record.comment, status: saved.status, queue: await api.getPendingPracticeStatus() };
    });
    expect(replaced).toEqual({
      before: '',
      status: 'saved',
      queue: { pendingCount: 0, conflicts: [] },
    });
    await expect(waiting()).not.toBeVisible({ timeout: 10_000 });
    await expect(conflict()).not.toBeVisible();

    // The library gains a different version of the same edit while this one is queued
    await page.reload();
    await expect(page.getByTestId('history-open')).toBeAttached();
    await renameWhenReleased(libraryDir, detachedDir);
    await editComment('My copy');
    await expect(waiting()).toBeVisible();
    const [deviceDir] = await fs.readdir(path.join(detachedDir, 'sessions'));
    const logDir = path.join(detachedDir, 'sessions', deviceDir!);
    const logPath = path.join(logDir, (await fs.readdir(logDir))[0]!);
    const lines = (await fs.readFile(logPath, 'utf8')).trim().split('\n');
    const last = JSON.parse(lines.at(-1)!);
    expect(last.comment).toBe('Replacement');
    await fs.appendFile(
      logPath,
      `${JSON.stringify({ ...last, revision: last.revision + 1, comment: 'Other copy' })}\n`
    );
    await renameWhenReleased(detachedDir, libraryDir);
    await expect(conflict()).toContainText('1 practice change was not saved', { timeout: 10_000 });
    await expect(conflict()).toContainText('My copy');
    await expect(waiting()).not.toBeVisible();
    await app.close();

    // Still there after a restart, until it is discarded
    ({ app, page } = await launch());
    await expect(conflict()).toContainText('My copy');
    await expect(waiting()).not.toBeVisible();
    const dialog = page.getByTestId('discard-conflicts-modal');
    await conflict().getByRole('button', { name: 'Discard…' }).click();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(conflict()).toBeVisible();
    await conflict().getByRole('button', { name: 'Discard…' }).click();
    await dialog.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(conflict()).not.toBeVisible();
    await page.reload();
    await expect(page.getByTestId('history-open')).toBeAttached();
    await page.waitForTimeout(500);
    await expect(conflict()).not.toBeVisible();
    expect(await fs.readFile(logPath.replace(detachedDir, libraryDir), 'utf8')).not.toContain('My copy');
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('A finished import leaves an open song editor alone', async () => {
  const { tmpRoot, libraryDir, launch } = await createHarness('import');
  const firstPdf = path.join(tmpRoot, 'First.pdf');
  const secondPdf = path.join(tmpRoot, 'Second.pdf');
  await createPdf(firstPdf, 'First');
  await createPdf(secondPdf, 'Second');
  const { app, page } = await launch();
  // Holds the import until finishImport, as a large PDF on a slow drive would
  const holdNextImport = (filePath: string) =>
    app.evaluate(({ dialog, BrowserWindow }, picked) => {
      const scope = globalThis as unknown as { finishImport: () => void; pickCount?: number };
      dialog.showOpenDialog = () => {
        scope.pickCount = (scope.pickCount ?? 0) + 1;
        BrowserWindow.getAllWindows()[0]!.webContents.send('library:importStarted');
        return new Promise((resolve) => {
          scope.finishImport = () => resolve({ canceled: false, filePaths: [picked] });
        });
      };
    }, filePath);
  const finishImport = () =>
    app.evaluate(() => (globalThis as unknown as { finishImport: () => void }).finishImport());

  try {
    await createLibrary(page, libraryDir);
    await addSongs(page, firstPdf, ['Original Title']);
    const importButton = page
      .getByTestId('empty-selection')
      .getByRole('button', { name: 'Import PDF' });
    const status = page.getByTestId('import-status');
    const editor = page.getByRole('dialog', { name: 'Edit Song' });

    for (const [pdf, message, title] of [
      [secondPdf, 'Second.pdf has been imported and is ready to use.', 'Edited Once'],
      [secondPdf, 'Second.pdf is already in this library and ready to use.', 'Edited Twice'],
    ] as const) {
      await holdNextImport(pdf);
      await importButton.click();
      await expect(status).toBeVisible();
      await expect(importButton).toHaveAttribute('aria-disabled', 'true');
      await importButton.click({ force: true });

      await openSongEditor(page, title === 'Edited Once' ? 'Original Title' : 'Edited Once');
      await editor.getByLabel('Title *').fill(title);
      await finishImport();
      await expect(editor.getByRole('status')).toHaveText(message);
      await expect(status).not.toBeVisible();
      await expect(editor.getByLabel('Title *')).toHaveValue(title);
      await editor.getByRole('button', { name: 'Save Song' }).click();
      await expect(editor).not.toBeVisible();

      await expect(page.locator('.song-row')).toHaveCount(1);
      await expect(page.getByTestId('song-list')).toContainText(title);
      await expect(page.getByTestId('import-notice')).toContainText(message);
      if (title === 'Edited Once') {
        // Not dismissed: opening another editor clears it
        await openSongEditor(page, title);
        await expect(editor.getByRole('status')).not.toBeVisible();
        await editor.getByRole('button', { name: 'Cancel' }).click();
      } else {
        await page.getByTestId('import-notice').getByRole('button', { name: 'Dismiss' }).click();
      }
      await expect(page.getByTestId('import-notice')).not.toBeVisible();
    }
    const pickCount = await app.evaluate(
      () => (globalThis as unknown as { pickCount: number }).pickCount
    );
    expect(pickCount).toBe(2);
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('History asks before replacing a changed form', async () => {
  const { tmpRoot, libraryDir, launch } = await createHarness('history');
  const { app, page } = await launch();
  try {
    await createLibrary(page, libraryDir);
    await page.getByTestId('history-open').click();
    const manualEntry = page.getByRole('button', { name: '+ Manual Entry' });
    const comment = page.getByLabel('Record comment');
    const discard = page.getByTestId('discard-changes-modal');
    for (const name of ['Scales', 'Chords']) {
      await manualEntry.click();
      await page.getByLabel('Exercise name').fill(name);
      await page.getByRole('button', { name: 'Add Entry' }).click();
      await expect(page.getByTestId('practice-history-list')).toContainText(name);
    }
    const editButton = (name: string) =>
      page.locator('.history-item', { hasText: name }).getByRole('button', { name: 'Edit' });

    // Unchanged: opens at once
    await editButton('Scales').click();
    await editButton('Chords').click();
    await expect(discard).not.toBeVisible();
    await expect(page.getByLabel('Exercise name')).toHaveValue('Chords');

    // Changed: Keep Editing keeps the form, and Discard opens the requested one
    await comment.fill('Not saved yet');
    await editButton('Scales').click();
    await discard.getByRole('button', { name: 'Keep Editing' }).click();
    await expect(comment).toHaveValue('Not saved yet');
    await editButton('Scales').click();
    await discard.getByRole('button', { name: 'Discard' }).click();
    await expect(page.getByLabel('Exercise name')).toHaveValue('Scales');
    await expect(comment).toHaveValue('');

    await comment.fill('Changed again');
    await manualEntry.click();
    await discard.getByRole('button', { name: 'Discard' }).click();
    await expect(page.getByRole('button', { name: 'Add Entry' })).toBeVisible();
    await expect(comment).toHaveValue('');
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Closing, quitting and reloading ask only when there are unsaved edits', async () => {
  const { tmpRoot, libraryDir, launch } = await createHarness('close');
  const pdfPath = path.join(tmpRoot, 'Song.pdf');
  await createPdf(pdfPath, 'Song');
  const lockPath = path.join(libraryDir, 'lock.json');

  // Stands in for the native dialog. Counts prompts and answers Keep Editing (0) or Discard (1).
  const answerWith = (target: ElectronApplication, response: 0 | 1) =>
    target.evaluate(({ dialog }, answer) => {
      const scope = globalThis as unknown as { prompts: number };
      scope.prompts = 0;
      dialog.showMessageBox = async () => {
        scope.prompts += 1;
        return { response: answer, checkboxChecked: false };
      };
    }, response);
  const promptCount = (target: ElectronApplication) =>
    target.evaluate(() => (globalThis as unknown as { prompts: number }).prompts);
  type Action = 'close' | 'quit' | 'reload';
  // Runs after a delay, so the call returns before the app exits
  const act = (target: ElectronApplication, action: Action) =>
    target.evaluate(({ app: electronApp, BrowserWindow, Menu }, name) => {
      const win = BrowserWindow.getAllWindows()[0]!;
      setTimeout(() => {
        if (name === 'close') win.close();
        else if (name === 'quit') electronApp.quit();
        else Menu.getApplicationMenu()!.getMenuItemById('reload')!.click();
      }, 100);
    }, action);

  let { app, page } = await launch();
  try {
    await createLibrary(page, libraryDir);
    await addSongs(page, pdfPath, ['Close Song']);
    const title = () => page.getByRole('dialog', { name: 'Edit Song' }).getByLabel('Title *');

    // Keep Editing: nothing is lost, and quitting has not released the library lock
    await openSongEditor(page, 'Close Song');
    await title().fill('Changed');
    for (const action of ['close', 'quit', 'reload'] as const) {
      await answerWith(app, 0);
      await act(app, action);
      await expect.poll(() => promptCount(app)).toBe(1);
      await page.waitForTimeout(300);
      await expect(title()).toHaveValue('Changed');
      await fs.access(lockPath);
    }

    // Discard: the reload goes ahead
    await answerWith(app, 1);
    await act(app, 'reload');
    await expect(title()).not.toBeVisible();
    await expect(page.getByTestId('song-list')).toContainText('Close Song');
    expect(await promptCount(app)).toBe(1);

    // Unchanged editor: no question
    await openSongEditor(page, 'Close Song');
    await answerWith(app, 0);
    await act(app, 'reload');
    await expect(title()).not.toBeVisible();
    expect(await promptCount(app)).toBe(0);

    // A changed History form counts too, until it is discarded in the app
    await page.getByTestId('history-open').click();
    await page.getByRole('button', { name: '+ Manual Entry' }).click();
    await page.getByLabel('Record comment').fill('Draft');
    await answerWith(app, 0);
    await act(app, 'close');
    await expect.poll(() => promptCount(app)).toBe(1);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByTestId('discard-changes-modal').getByRole('button', { name: 'Discard' }).click();
    await answerWith(app, 0);
    const reloaded = page.waitForEvent('load');
    await act(app, 'reload');
    await reloaded;
    await expect(page.getByTestId('song-list')).toContainText('Close Song');
    expect(await promptCount(app)).toBe(0);

    // Discard on quit exits cleanly and releases the lock
    await openSongEditor(page, 'Close Song');
    await title().fill('Changed');
    await answerWith(app, 1);
    let exited = once(app.process(), 'exit');
    await act(app, 'quit');
    await exited;
    await expect(fs.access(lockPath)).rejects.toThrow();

    // Discard on close closes the window, which also quits except on macOS
    ({ app, page } = await launch());
    await openSongEditor(page, 'Close Song');
    await title().fill('Changed');
    await answerWith(app, 1);
    if (process.platform === 'darwin') {
      await act(app, 'close');
      await expect
        .poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length))
        .toBe(0);
      expect(await promptCount(app)).toBe(1);
      return;
    }
    exited = once(app.process(), 'exit');
    await act(app, 'close');
    await exited;

    // Unchanged: closes without asking
    ({ app, page } = await launch());
    await openSongEditor(page, 'Close Song');
    await answerWith(app, 0);
    exited = once(app.process(), 'exit');
    await act(app, 'close');
    await exited;
  } finally {
    await app.close().catch(() => {});
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('An unreadable config still opens a window, and is neither replaced nor forgotten', async () => {
  const { tmpRoot, libraryDir, launch } = await createHarness('unreadable-config');
  const userData = path.join(tmpRoot, 'userData');
  const configPath = path.join(userData, 'config.json');
  let { app, page } = await launch();
  try {
    await createLibrary(page, libraryDir);
    await page.evaluate(() => window.guitarToolbox.setTheme('dark'));
    await app.close();
    const saved = await fs.readFile(configPath, 'utf8');
    expect(JSON.parse(saved)).toMatchObject({ theme: 'dark', libraryPath: libraryDir });

    await makeFileUnreadable(configPath);
    ({ app, page } = await launch());
    await expect(page.getByLabel('Or enter a library folder path')).toBeVisible();
    const configAlert = page.getByRole('alert');
    await expect(configAlert).toContainText('config.json');
    await expect(configAlert).not.toContainText('write to this folder');
    await expect(configAlert).not.toContainText('Error invoking remote method');

    // Saving a preference must fail rather than replace the file with defaults
    const saveResult = await page.evaluate(() =>
      window.guitarToolbox.setTheme('light').then(
        () => 'saved',
        () => 'failed'
      )
    );
    expect(saveResult).toBe('failed');

    await restoreFileAccess(configPath);
    expect(await fs.readFile(configPath, 'utf8')).toBe(saved);
    expect((await fs.readdir(userData)).filter((name) => name.includes('.corrupt-'))).toEqual([]);

    // Once the file can be read again, the saved settings and library come back
    await page.reload();
    await expect(page.getByTestId('empty-selection')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  } finally {
    await app.close().catch(() => {});
    await restoreFileAccess(configPath).catch(() => {});
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Reopening the library moves a running timer to the remembered song it restores', async () => {
  const { tmpRoot, libraryDir, launch } = await createHarness('restored-song');
  const userData = path.join(tmpRoot, 'userData');
  const songsDir = path.join(libraryDir, 'songs');
  const pdfPath = path.join(tmpRoot, 'Restored.pdf');
  await createPdf(pdfPath, 'Restored');
  let { app, page } = await launch();
  try {
    await createLibrary(page, libraryDir);
    await addSongs(page, pdfPath, ['Restored Song']);
    await page.getByRole('button', { name: /Restored Song/ }).click();
    await expect(page.getByTestId('pdf-reader')).toBeVisible();
    const readSelectedSongId = async (): Promise<string | undefined> => {
      const config = JSON.parse(await fs.readFile(path.join(userData, 'config.json'), 'utf8'));
      return config.selectedSong?.songId;
    };
    await expect.poll(readSelectedSongId).toBeTruthy();
    const songId = (await readSelectedSongId())!;
    await app.close();

    // The songs can't be listed, so the timer starts without one
    await makeFolderUnreadable(songsDir);
    ({ app, page } = await launch());
    await expect(page.getByTestId('empty-selection')).toBeVisible();
    await page.getByTestId('timer-toggle').click();
    await page.waitForTimeout(1200);

    await restoreFolderAccess(songsDir);
    await loseLock(page, libraryDir);
    await page.getByRole('button', { name: 'Reopen Library' }).click();
    await expect(page.getByTestId('pdf-reader')).toBeVisible();
    await expect(page.getByTestId('timer-toggle')).toHaveText('Pause');

    // The recovery file follows at once, without waiting for the 10-second save
    await expect
      .poll(
        async () => {
          const name = (await fs.readdir(userData)).find((file) => file.startsWith('recovery-'));
          if (!name) return null;
          const snapshot = JSON.parse(await fs.readFile(path.join(userData, name), 'utf8'));
          return snapshot.currentDraft?.activity;
        },
        { timeout: 4000 }
      )
      .toEqual({ type: 'song', songId, sectionId: null });

    await page.waitForTimeout(1200);
    await page.getByTestId('timer-stop').click();
    const saveModal = page.getByTestId('practice-save-modal');
    await expect(saveModal.getByTestId(/^practice-draft-row-/)).toHaveCount(2);
    await expect(saveModal.getByTestId('practice-draft-row-0')).toContainText('General practice');
    await expect(saveModal.getByTestId('practice-draft-row-1')).toContainText('Restored Song');
  } finally {
    await app.close().catch(() => {});
    await restoreFolderAccess(songsDir).catch(() => {});
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('Failed archive/delete, failed Retry Now, and repeated recovery save failures show clean messages', async () => {
  const { tmpRoot, libraryDir, launch } = await createHarness('phase8-errors');
  const pdfPath = path.join(tmpRoot, 'Errors.pdf');
  await createPdf(pdfPath, 'Errors');
  const { app, page } = await launch();
  const pageErrors: Error[] = [];
  page.on('pageerror', (err) => pageErrors.push(err));

  try {
    await createLibrary(page, libraryDir);
    await addSongs(page, pdfPath, ['Error Test Song']);

    // 1. Failed archive shows a plain-language message without IPC wrapper
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('song:setArchived');
      ipcMain.handle('song:setArchived', () => {
        throw new Error("EACCES: permission denied, open 'song.json'");
      });
    });

    const songRow = page.locator('.song-row', { hasText: 'Error Test Song' });
    await songRow.click({ button: 'right' });
    await songRow.getByRole('button', { name: 'Archive', exact: true }).click();

    const errorBanner = page.getByTestId('action-error-banner');
    await expect(errorBanner).toBeVisible();
    await expect(errorBanner).toContainText("You don't have permission to write to this folder.");
    await expect(errorBanner).not.toContainText('Error invoking remote method');
    await errorBanner.getByRole('button', { name: 'Dismiss' }).click();
    await expect(errorBanner).not.toBeVisible();

    // 2. Failed delete strips a custom error class name
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('song:delete');
      ipcMain.handle('song:delete', () => {
        const err = new Error('The song file could not be removed.');
        err.name = 'CustomStorageError';
        throw err;
      });
    });

    await songRow.click({ button: 'right' });
    await songRow.getByRole('button', { name: 'Delete', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Delete Song' })
      .getByRole('button', { name: 'Delete Permanently' })
      .click();

    await expect(errorBanner).toBeVisible();
    await expect(errorBanner).toContainText('The song file could not be removed.');
    await expect(errorBanner).not.toContainText('Error invoking remote method');
    await expect(errorBanner).not.toContainText('CustomStorageError:');
    await errorBanner.getByRole('button', { name: 'Dismiss' }).click();
    await expect(errorBanner).not.toBeVisible();

    // 3. "Retry Now" shows a clean message when flushPendingPractice itself rejects
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('practice:saveRecords');
      ipcMain.handle('practice:saveRecords', () => ({
        status: 'queued',
        pendingCount: 1,
        conflicts: [],
        errorMessage: 'Library folder unreachable.',
      }));
      ipcMain.removeHandler('practice:flushPending');
      ipcMain.handle('practice:flushPending', () => {
        throw new Error('EIO: i/o error, write');
      });
    });

    await page.getByTestId('timer-toggle').click();
    await page.waitForTimeout(1100);
    await page.getByTestId('timer-stop').click();
    await page.getByTestId('practice-save-modal').getByRole('button', { name: 'Save' }).click();

    const pendingBanner = page.getByTestId('pending-practice-banner');
    await expect(pendingBanner).toBeVisible();
    await pendingBanner.getByRole('button', { name: 'Retry Now' }).click();
    await expect(pendingBanner).toContainText(
      'The drive reported a read or write error. Check the drive connection and try again.'
    );
    await expect(pendingBanner).not.toContainText('Error invoking remote method');

    // 4. Failed recovery save shows once, stays quiet on repeated failures, and reports again after a success
    await app.evaluate(({ ipcMain }) => {
      const state = { shouldFail: true, calls: 0 };
      (globalThis as Record<string, unknown>).__phase8RecoveryState = state;
      ipcMain.removeHandler('practice:saveRecovery');
      ipcMain.handle('practice:saveRecovery', () => {
        state.calls += 1;
        if (state.shouldFail) {
          throw new Error('ENOSPC: no space left on device');
        }
      });
    });

    await page.getByTestId('timer-toggle').click();
    await expect(errorBanner).toBeVisible();
    await expect(errorBanner).toContainText(
      "Your practice session can't be backed up on this computer. Save it before closing the app."
    );
    await errorBanner.getByRole('button', { name: 'Dismiss' }).click();
    await expect(errorBanner).not.toBeVisible();

    // Pause and resume triggers two more failed recovery saves, but the banner does not reappear
    await page.getByTestId('timer-toggle').click();
    await page.getByTestId('timer-toggle').click();
    await expect
      .poll(() =>
        app.evaluate(
          () => ((globalThis as Record<string, unknown>).__phase8RecoveryState as { calls: number }).calls
        )
      )
      .toBeGreaterThanOrEqual(3);
    await expect(errorBanner).not.toBeVisible();

    // After a recovery save succeeds, a later failure shows the banner again
    await app.evaluate(() => {
      ((globalThis as Record<string, unknown>).__phase8RecoveryState as { shouldFail: boolean }).shouldFail =
        false;
    });
    await page.getByTestId('timer-toggle').click(); // pause -> succeeds
    await app.evaluate(() => {
      ((globalThis as Record<string, unknown>).__phase8RecoveryState as { shouldFail: boolean }).shouldFail =
        true;
    });
    await page.getByTestId('timer-toggle').click(); // resume -> fails again
    await expect(errorBanner).toBeVisible();

    // 5. A damaged recovery snapshot on disk reports in the error banner when reopening
    await app.close();
    const userData = path.join(tmpRoot, 'userData');
    const libMeta = JSON.parse(await fs.readFile(path.join(libraryDir, 'library.json'), 'utf8')) as {
      libraryId: string;
    };
    const { createHash } = await import('node:crypto');
    const recoveryHash = createHash('sha256')
      .update(`id:${libMeta.libraryId}`)
      .digest('hex')
      .slice(0, 16);
    await fs.writeFile(path.join(userData, `recovery-${recoveryHash}.json`), '{broken json', 'utf8');

    const reopened = await launch();
    try {
      const reopenedBanner = reopened.page.getByTestId('action-error-banner');
      await expect(reopenedBanner).toBeVisible();
      await expect(reopenedBanner).toContainText('Could not read practice recovery data');
      await expect(reopenedBanner).toContainText('damaged');
      await expect(reopenedBanner).not.toContainText('Error invoking remote method');

      // The damaged file was moved aside to a .corrupt-... backup, so reopening does not repeat the error
      const userDataFiles = await fs.readdir(userData);
      expect(userDataFiles.some((f) => f.includes('.corrupt-'))).toBe(true);
      expect(userDataFiles).not.toContain(`recovery-${recoveryHash}.json`);
      await reopened.page.reload();
      await expect(reopened.page.getByTestId('song-list')).toContainText('Error Test Song');
      await expect(reopened.page.getByTestId('action-error-banner')).not.toBeVisible();
    } finally {
      await reopened.app.close().catch(() => {});
    }

    expect(pageErrors).toEqual([]);
  } finally {
    await app.close().catch(() => {});
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
