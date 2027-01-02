import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BACKUP_MARKER_FILENAME,
  runDailyBackupWithReport,
} from '../../src/main/storage/dailyBackup';
import {
  findContainingGitRepo,
  LibraryStore,
  MAX_PDF_RANGE_BYTES,
} from '../../src/main/storage/libraryStore';
import { getPdfPageCount } from '../../src/main/storage/pdfMeta';
import { canSymlinkFiles, renameWhenReleased, symlinkFolder } from '../helpers/platformFs';

async function createMinimalPdf(filePath: string): Promise<void> {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  await fs.writeFile(filePath, await doc.save());
}

describe('Security: untrusted paths, Git repo rejection, and ignore rules', () => {
  let tmpRoot: string;
  let libraryDir: string;
  let outsideSecretPath: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'guitar-toolbox-sec-'));
    libraryDir = path.join(tmpRoot, 'Library');
    outsideSecretPath = path.join(tmpRoot, 'outside-secret.pdf');
    await fs.writeFile(outsideSecretPath, '%PDF-1.4\n%secret\n', 'utf8');
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('rejects untrusted storedRelativePath values (.., absolute, Windows drive, backslashes, symlinks)', async () => {
    const store = new LibraryStore('sec-device');
    const opened = await store.open(libraryDir, { disableAutoRefresh: true });
    expect(opened.status).toBe('opened');

    // Create a symlink inside pdfs/ pointing outside the library
    const symlinkPdf = path.join(libraryDir, 'pdfs', 'escape-link.pdf');
    if (canSymlinkFiles) await fs.symlink(outsideSecretPath, symlinkPdf);

    // Also create a dangling symlink pointing outside the library
    const danglingLink = path.join(libraryDir, 'pdfs', 'dangling-link.pdf');
    if (canSymlinkFiles) {
      await fs.symlink(path.join(tmpRoot, 'nonexistent-outside.pdf'), danglingLink);
    }

    const maliciousCases: Array<{ id: string; storedRelativePath: string }> = [
      { id: 'doc-dotdot', storedRelativePath: '../outside-secret.pdf' },
      { id: 'doc-nested-dotdot', storedRelativePath: 'pdfs/../../outside-secret.pdf' },
      { id: 'doc-abs-posix', storedRelativePath: outsideSecretPath },
      { id: 'doc-abs-win', storedRelativePath: 'C:/Windows/System32/drivers/etc/hosts' },
      { id: 'doc-backslash', storedRelativePath: 'pdfs\\..\\outside-secret.pdf' },
      ...(canSymlinkFiles
        ? [
            { id: 'doc-symlink', storedRelativePath: 'pdfs/escape-link.pdf' },
            { id: 'doc-dangling-symlink', storedRelativePath: 'pdfs/dangling-link.pdf' },
          ]
        : []),
    ];

    for (const tc of maliciousCases) {
      await fs.writeFile(
        path.join(libraryDir, 'documents', `${tc.id}.json`),
        JSON.stringify({
          schemaVersion: 1,
          id: tc.id,
          originalFileName: 'test.pdf',
          storedRelativePath: tc.storedRelativePath,
          sha256: 'deadbeef',
          pageCount: 1,
          importedAt: new Date().toISOString(),
        }),
        'utf8'
      );
    }

    const reloaded = await store.reload();
    expect(reloaded.status).toBe('opened');

    for (const tc of maliciousCases) {
      await expect(store.getDocumentPdfInfo(tc.id)).rejects.toThrow(/outside library/i);
      await expect(store.readDocumentPdfRange(tc.id, 0, 16)).rejects.toThrow(/outside library/i);
    }

    await store.close();
  });

  it('rejects opening or creating a library inside a Git repository without writing files', async () => {
    const fakeRepo = path.join(tmpRoot, 'FakeRepo');
    await fs.mkdir(path.join(fakeRepo, '.git'), { recursive: true });
    const nestedLib = path.join(fakeRepo, 'subfolder', 'MyLibrary');

    expect(await findContainingGitRepo(nestedLib)).toBe(fakeRepo);

    const store = new LibraryStore('sec-device');
    const result = await store.open(nestedLib, { disableAutoRefresh: true });
    expect(result.status).toBe('inside_git_repo');
    if (result.status === 'inside_git_repo') {
      expect(result.gitRoot).toBe(fakeRepo);
    }

    // Verify no folder or files were created inside the Git repo
    await expect(fs.stat(nestedLib)).rejects.toThrow();
  });

  it('ignores PDFs outside tests/fixtures/ in .gitignore while allowing fixtures', () => {
    const isIgnored = (relPath: string): boolean => {
      try {
        execFileSync('git', ['check-ignore', '-q', relPath], { stdio: 'ignore' });
        return true;
      } catch {
        return false;
      }
    };

    expect(isIgnored('MySongbook.pdf')).toBe(true);
    expect(isIgnored('docs/tab.PDF')).toBe(true);
    expect(isIgnored('.env')).toBe(true);
    expect(isIgnored('library.json')).toBe(true);
    expect(isIgnored('sessions/2026-12.jsonl')).toBe(true);
    expect(isIgnored('tests/fixtures/sample.pdf')).toBe(false);
  });

  it('rejects malicious song IDs (.., slashes, backslashes, absolute paths, drive letters) and filename mismatches without touching outside files', async () => {
    const store = new LibraryStore('sec-device');
    const opened = await store.open(libraryDir, { disableAutoRefresh: true });
    expect(opened.status).toBe('opened');

    const samplePdf = path.join(tmpRoot, 'sample.pdf');
    await createMinimalPdf(samplePdf);
    const imported = await store.importPdf(samplePdf);
    expect(imported.status).toBe('imported');
    if (imported.status !== 'imported') throw new Error('expected imported');

    const outsideJsonPath = path.join(tmpRoot, 'outside-target.json');
    const originalOutsideContent = '{"keep":"intact"}';
    await fs.writeFile(outsideJsonPath, originalOutsideContent, 'utf8');

    const maliciousIds = [
      '../outside-target',
      '../../outside-target',
      'sub/outside-target',
      'sub\\outside-target',
      outsideJsonPath.replace(/\.json$/, ''),
      'C:/Windows/outside-target',
      'C:outside-target',
      'valid-but-mismatched-id',
    ];

    for (let i = 0; i < maliciousIds.length; i += 1) {
      const badId = maliciousIds[i]!;
      await fs.writeFile(
        path.join(libraryDir, 'songs', `tampered-${i}.json`),
        JSON.stringify({
          schemaVersion: 1,
          id: badId,
          title: `Tampered ${i}`,
          artist: '',
          attachments: [
            {
              id: 'att-1',
              type: 'pdf',
              documentId: imported.document.id,
              startPage: 1,
              endPage: 1,
            },
          ],
          capo: 0,
          sections: [],
          notes: '',
          archived: false,
          updatedAt: new Date().toISOString(),
        }),
        'utf8'
      );
    }

    const reloaded = await store.reload();
    expect(reloaded.status).toBe('opened');
    if (reloaded.status !== 'opened') throw new Error('expected opened');

    // None of the tampered or mismatched songs should be loaded; all should be reported damaged
    expect(reloaded.state.songs).toHaveLength(0);
    expect(reloaded.state.damagedFiles.length).toBe(maliciousIds.length);
    const mismatchReport = reloaded.state.damagedFiles.find(
      (d) => d.relativePath === `songs/tampered-${maliciousIds.length - 1}.json`
    );
    expect(mismatchReport?.reason).toMatch(/does not match filename/i);

    // Direct edit, archive, and delete calls with malicious IDs must reject and never touch outside files
    for (const badId of maliciousIds.slice(0, -1)) {
      await expect(
        store.updateSong({
          id: badId,
          title: 'Overwrite',
          artist: '',
          attachments: [
            {
              id: 'att-1',
              type: 'pdf',
              documentId: imported.document.id,
              startPage: 1,
              endPage: 1,
            },
          ],
          capo: 0,
          sections: [],
          notes: '',
        })
      ).rejects.toThrow();
      await expect(store.setSongArchived(badId, true)).rejects.toThrow();
      await expect(store.deleteSong(badId)).rejects.toThrow();
    }

    // Outside file must be completely unchanged
    expect(await fs.readFile(outsideJsonPath, 'utf8')).toBe(originalOutsideContent);
    await store.close();
  });

  it('refuses symlinked library subfolders on open and blocks symlinked files across load, save, import, and backup', async () => {
    const outsideDir = path.join(tmpRoot, 'outside-dir');
    await fs.mkdir(outsideDir, { recursive: true });
    const outsideKeyPath = path.join(tmpRoot, 'private-key.txt');
    await fs.writeFile(outsideKeyPath, 'TOP-SECRET-KEY-DATA', 'utf8');

    // 1. Refuse opening when any required subfolder is a symlink
    for (const subdir of ['pdfs', 'documents', 'songs', 'sessions', 'backups'] as const) {
      const subLib = path.join(tmpRoot, `lib-symlink-${subdir}`);
      const initStore = new LibraryStore('sec-device');
      const opened = await initStore.open(subLib, { disableAutoRefresh: true });
      expect(opened.status).toBe('opened');
      await initStore.close();

      await fs.rm(path.join(subLib, subdir), { recursive: true, force: true });
      await symlinkFolder(outsideDir, path.join(subLib, subdir));

      const reopen = await initStore.open(subLib, { disableAutoRefresh: true });
      expect(reopen.status).toBe('error');
      if (reopen.status === 'error') {
        expect(reopen.message).toMatch(/symbolic link/i);
      }
    }

    // 2. Skip and report symlinked files on load, never copy them in backup, and refuse saving/importing over symlinks
    const store = new LibraryStore('sec-device');
    const opened = await store.open(libraryDir, {
      disableAutoRefresh: true,
      now: new Date('2026-12-23T08:00:00Z'),
    });
    expect(opened.status).toBe('opened');
    if (opened.status !== 'opened') throw new Error('expected opened');

    const samplePdf = path.join(tmpRoot, 'real.pdf');
    await createMinimalPdf(samplePdf);

    // Place symlinked files inside songs/, documents/, sessions/, and settings.json
    if (canSymlinkFiles) {
      await fs.symlink(outsideKeyPath, path.join(libraryDir, 'songs', 'linked-song.json'));
      await fs.symlink(outsideKeyPath, path.join(libraryDir, 'documents', 'linked-doc.json'));
    }
    await fs.mkdir(path.join(libraryDir, 'sessions', 'other-device'), { recursive: true });
    if (canSymlinkFiles) {
      await fs.symlink(
        outsideKeyPath,
        path.join(libraryDir, 'sessions', 'other-device', '2026-12.jsonl')
      );
    }
    await symlinkFolder(outsideDir, path.join(libraryDir, 'sessions', 'linked-device'));
    if (canSymlinkFiles) {
      await fs.rm(path.join(libraryDir, 'settings.json'));
      await fs.symlink(outsideKeyPath, path.join(libraryDir, 'settings.json'));
    }

    const reloaded = await store.reload();
    expect(reloaded.status).toBe('opened');
    if (reloaded.status !== 'opened') throw new Error('expected opened');

    const damagedPaths = reloaded.state.damagedFiles.map((d) => d.relativePath);
    expect(damagedPaths).toContain('sessions/linked-device');
    if (canSymlinkFiles) {
      expect(damagedPaths).toContain('songs/linked-song.json');
      expect(damagedPaths).toContain('documents/linked-doc.json');
      expect(damagedPaths).toContain('sessions/other-device/2026-12.jsonl');
      expect(damagedPaths).toContain('settings.json');
    }

    // Saving settings must refuse to follow the symlinked settings.json
    if (canSymlinkFiles) {
      await expect(
        store.saveCustomTuning({
          name: 'Test Tuning',
          notes: ['E', 'A', 'D', 'G', 'B', 'E'],
          writtenShift: 0,
        })
      ).rejects.toThrow(/symlink/i);
    }
    expect(await fs.readFile(outsideKeyPath, 'utf8')).toBe('TOP-SECRET-KEY-DATA');

    // Run a daily backup on a new day and verify no symlinked file was copied into the backup
    const backupResult = await runDailyBackupWithReport(
      libraryDir,
      new Date('2026-12-24T08:00:00Z'),
      reloaded.state.meta.libraryId
    );
    expect(['created', 'incomplete']).toContain(backupResult.status);
    const dayBackup = path.join(libraryDir, 'backups', '2026-12-24');
    await expect(fs.access(path.join(dayBackup, 'songs', 'linked-song.json'))).rejects.toThrow();
    await expect(
      fs.access(path.join(dayBackup, 'documents', 'linked-doc.json'))
    ).rejects.toThrow();
    await expect(
      fs.access(path.join(dayBackup, 'sessions', 'other-device', '2026-12.jsonl'))
    ).rejects.toThrow();
    if (canSymlinkFiles) {
      await expect(fs.access(path.join(dayBackup, 'settings.json'))).rejects.toThrow();
    }

    // If pdfs/ becomes a symlink at runtime before import, importPdf must refuse it
    await fs.rm(path.join(libraryDir, 'pdfs'), { recursive: true, force: true });
    await symlinkFolder(outsideDir, path.join(libraryDir, 'pdfs'));
    await expect(store.importPdf(samplePdf)).rejects.toThrow(/symlink/i);
    expect(await fs.readdir(outsideDir)).toEqual([]);

    await store.close();
  });

  it('refuses non-empty non-library folders and never prunes unmarked or symlinked backup folders', async () => {
    // 1. Non-empty folder without library.json is refused and untouched
    const existingDocs = path.join(tmpRoot, 'UserDocuments');
    const foreignBackup = path.join(existingDocs, 'backups', '2025-01-01');
    await fs.mkdir(foreignBackup, { recursive: true });
    await fs.writeFile(path.join(foreignBackup, 'important.txt'), 'keep me', 'utf8');

    const store = new LibraryStore('sec-device');
    const refused = await store.open(existingDocs, { disableAutoRefresh: true });
    expect(refused.status).toBe('error');
    if (refused.status === 'error') {
      expect(refused.message).toMatch(/not empty/i);
    }
    await expect(fs.access(path.join(existingDocs, 'library.json'))).rejects.toThrow();
    expect(await fs.readFile(path.join(foreignBackup, 'important.txt'), 'utf8')).toBe('keep me');

    // 2. Inside a valid library, pruning only removes app-created backups matching this libraryId
    const opened = await store.open(libraryDir, {
      disableAutoRefresh: true,
      now: new Date('2026-12-23T08:00:00Z'),
    });
    expect(opened.status).toBe('opened');
    if (opened.status !== 'opened') throw new Error('expected opened');
    const libraryId = opened.state.meta.libraryId;

    const backupsRoot = path.join(libraryDir, 'backups');

    // Create an unmarked dated folder, a different-library dated folder, and a symlinked dated folder
    const unmarkedDir = path.join(backupsRoot, '2025-01-01');
    await fs.mkdir(unmarkedDir, { recursive: true });
    await fs.writeFile(path.join(unmarkedDir, 'user-file.txt'), 'unmarked', 'utf8');

    const foreignMarkerDir = path.join(backupsRoot, '2025-01-02');
    await fs.mkdir(foreignMarkerDir, { recursive: true });
    await fs.writeFile(
      path.join(foreignMarkerDir, BACKUP_MARKER_FILENAME),
      JSON.stringify({
        schemaVersion: 1,
        libraryId: 'some-other-library-id',
        backupDate: '2025-01-02',
        createdAt: '2025-01-02T08:00:00.000Z',
      }),
      'utf8'
    );

    const outsideTargetDir = path.join(tmpRoot, 'outside-backup-target');
    await fs.mkdir(outsideTargetDir, { recursive: true });
    await fs.writeFile(path.join(outsideTargetDir, 'precious.txt'), 'do not delete', 'utf8');
    await symlinkFolder(outsideTargetDir, path.join(backupsRoot, '2025-01-03'));

    // Seed 15 app-marked backups matching this libraryId
    for (let day = 1; day <= 15; day += 1) {
      const d = `2026-11-${String(day).padStart(2, '0')}`;
      const dirPath = path.join(backupsRoot, d);
      await fs.mkdir(dirPath, { recursive: true });
      await fs.writeFile(
        path.join(dirPath, BACKUP_MARKER_FILENAME),
        JSON.stringify({
          schemaVersion: 1,
          libraryId,
          backupDate: d,
          createdAt: `${d}T08:00:00.000Z`,
        }),
        'utf8'
      );
    }

    const backupResult = await runDailyBackupWithReport(
      libraryDir,
      new Date('2026-12-24T08:00:00Z'),
      libraryId
    );
    expect(backupResult.status).toBe('created');

    // Unmarked, foreign-library, and symlinked dated folders must ALL remain intact
    expect(await fs.readFile(path.join(unmarkedDir, 'user-file.txt'), 'utf8')).toBe('unmarked');
    await fs.access(path.join(foreignMarkerDir, BACKUP_MARKER_FILENAME));
    expect((await fs.lstat(path.join(backupsRoot, '2025-01-03'))).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(path.join(outsideTargetDir, 'precious.txt'), 'utf8')).toBe(
      'do not delete'
    );

    // Oldest app-marked backups (2026-11-01, 2026-11-02, 2026-11-03) were pruned so 14 remain
    await expect(fs.access(path.join(backupsRoot, '2026-11-01'))).rejects.toThrow();
    await expect(fs.access(path.join(backupsRoot, '2026-11-02'))).rejects.toThrow();
    await expect(fs.access(path.join(backupsRoot, '2026-11-03'))).rejects.toThrow();
    await fs.access(path.join(backupsRoot, '2026-11-04'));
    await fs.access(path.join(backupsRoot, '2026-12-24'));

    // Also verify runDailyBackupWithReport refuses when backups/ itself is a symlink
    await fs.rm(backupsRoot, { recursive: true, force: true });
    await symlinkFolder(outsideTargetDir, backupsRoot);
    await expect(
      runDailyBackupWithReport(libraryDir, new Date('2026-12-25T08:00:00Z'), libraryId)
    ).rejects.toThrow(/symlink/i);
    expect(await fs.readFile(path.join(outsideTargetDir, 'precious.txt'), 'utf8')).toBe(
      'do not delete'
    );

    await store.close();
  });

  // Windows has no O_NOFOLLOW, so this protection only exists on macOS and Linux
  it.skipIf(process.platform === 'win32')('blocks a TOCTOU swap to a symlink during backup copy via O_NOFOLLOW', async () => {
    const store = new LibraryStore('sec-device');
    const opened = await store.open(libraryDir, {
      disableAutoRefresh: true,
      now: new Date('2026-12-23T08:00:00Z'),
    });
    expect(opened.status).toBe('opened');
    if (opened.status !== 'opened') throw new Error('expected opened');

    const outsideSecret = path.join(tmpRoot, 'toctou-secret.txt');
    await fs.writeFile(outsideSecret, 'DO-NOT-COPY-ME', 'utf8');

    const targetSongPath = path.join(libraryDir, 'songs', 'race-song.json');
    await fs.writeFile(targetSongPath, '{"id":"race-song"}', 'utf8');

    // Simulate an attacker swapping race-song.json for a symlink immediately after realpath() succeeds
    const realRealpath = fs.realpath.bind(fs);
    let swapped = false;
    const realpathSpy = vi.spyOn(fs, 'realpath').mockImplementation(async (p, ...rest) => {
      const result = await realRealpath(p, ...(rest as []));
      if (!swapped && typeof p === 'string' && p.endsWith('race-song.json')) {
        swapped = true;
        await fs.unlink(targetSongPath);
        await fs.symlink(outsideSecret, targetSongPath);
      }
      return result;
    });

    try {
      const backupResult = await runDailyBackupWithReport(
        libraryDir,
        new Date('2026-12-24T08:00:00Z'),
        opened.state.meta.libraryId
      );
      expect(['created', 'incomplete']).toContain(backupResult.status);
      expect(swapped).toBe(true);

      // The swapped symlink must NOT have been copied into the backup
      const backedUpSong = path.join(libraryDir, 'backups', '2026-12-24', 'songs', 'race-song.json');
      await expect(fs.access(backedUpSong)).rejects.toThrow();
    } finally {
      realpathSpy.mockRestore();
      await store.close();
    }
  });

  it('recovers cleanly if an interrupted first setup left only empty app subfolders', async () => {
    const interruptedDir = path.join(tmpRoot, 'InterruptedSetup');
    for (const subdir of ['pdfs', 'documents', 'songs', 'sessions', 'backups']) {
      await fs.mkdir(path.join(interruptedDir, subdir), { recursive: true });
    }

    const store = new LibraryStore('sec-device');
    const opened = await store.open(interruptedDir, { disableAutoRefresh: true });
    expect(opened.status).toBe('opened');
    await fs.access(path.join(interruptedDir, 'library.json'));
    await store.close();
  });

  it('isolates PDF page counting and rejects empty, oversized, or corrupted PDFs cleanly', async () => {
    const validPdf = path.join(tmpRoot, 'valid.pdf');
    await createMinimalPdf(validPdf);
    expect(await getPdfPageCount(validPdf)).toBe(1);

    // Oversized PDF rejected before loading into memory
    await expect(getPdfPageCount(validPdf, { maxBytes: 10 })).rejects.toThrow(
      /maximum supported size/i
    );

    // Empty PDF rejected
    const emptyPdf = path.join(tmpRoot, 'empty.pdf');
    await fs.writeFile(emptyPdf, '', 'utf8');
    await expect(getPdfPageCount(emptyPdf)).rejects.toThrow(/empty/i);

    // Corrupted/crafted PDF rejected cleanly inside isolated worker
    const corruptPdf = path.join(tmpRoot, 'corrupt.pdf');
    await fs.writeFile(corruptPdf, '%PDF-1.7\nnot-valid-pdf-objects\n', 'utf8');
    await expect(getPdfPageCount(corruptPdf)).rejects.toThrow(/Could not read PDF file/i);
  });

  it('caps PDF range reads to 1 MB and file size and returns exact-sized buffers with no pooled memory', async () => {
    const libraryDir = path.join(tmpRoot, 'RangeLimitLib');
    const pdfPath = path.join(tmpRoot, 'small.pdf');
    await createMinimalPdf(pdfPath);
    const fullBytes = await fs.readFile(pdfPath);

    const store = new LibraryStore('sec-device');
    await store.open(libraryDir, { disableAutoRefresh: true });
    const imported = await store.importPdf(pdfPath);
    if (imported.status !== 'imported') throw new Error('expected imported');

    // Oversized range request (> 1 MB) must be rejected
    await expect(
      store.readDocumentPdfRange(imported.document.id, 0, MAX_PDF_RANGE_BYTES + 1)
    ).rejects.toThrow(/exceeds maximum/i);

    // Small read must return a fresh buffer whose underlying ArrayBuffer is exact-sized (no 8 KB pool)
    const smallChunk = await store.readDocumentPdfRange(imported.document.id, 0, 8);
    expect(smallChunk.byteLength).toBe(8);
    expect(smallChunk.buffer.byteLength).toBe(8);
    expect(Buffer.from(smallChunk).equals(fullBytes.subarray(0, 8))).toBe(true);

    // Read extending past EOF is clamped to file size and exact-sized
    const tailStart = Math.max(0, fullBytes.byteLength - 12);
    const tailChunk = await store.readDocumentPdfRange(
      imported.document.id,
      tailStart,
      fullBytes.byteLength + 500
    );
    expect(tailChunk.byteLength).toBe(fullBytes.byteLength - tailStart);
    expect(tailChunk.buffer.byteLength).toBe(tailChunk.byteLength);
    expect(Buffer.from(tailChunk).equals(fullBytes.subarray(tailStart))).toBe(true);

    // Read starting at/past EOF returns empty buffer
    const emptyChunk = await store.readDocumentPdfRange(
      imported.document.id,
      fullBytes.byteLength,
      fullBytes.byteLength + 100
    );
    expect(emptyChunk.byteLength).toBe(0);
    expect(emptyChunk.buffer.byteLength).toBe(0);

    // The PDF must be released soon after reading, or Windows blocks moving the library folder
    const movedDir = path.join(tmpRoot, 'RangeLimitLib-moved');
    await renameWhenReleased(libraryDir, movedDir);
    await fs.rename(movedDir, libraryDir);

    await store.close();
  });
});
