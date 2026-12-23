import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findContainingGitRepo, LibraryStore } from '../../src/main/storage/libraryStore';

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
    await fs.symlink(outsideSecretPath, symlinkPdf);

    // Also create a dangling symlink pointing outside the library
    const danglingLink = path.join(libraryDir, 'pdfs', 'dangling-link.pdf');
    await fs.symlink(path.join(tmpRoot, 'nonexistent-outside.pdf'), danglingLink);

    const maliciousCases: Array<{ id: string; storedRelativePath: string }> = [
      { id: 'doc-dotdot', storedRelativePath: '../outside-secret.pdf' },
      { id: 'doc-nested-dotdot', storedRelativePath: 'pdfs/../../outside-secret.pdf' },
      { id: 'doc-abs-posix', storedRelativePath: outsideSecretPath },
      { id: 'doc-abs-win', storedRelativePath: 'C:/Windows/System32/drivers/etc/hosts' },
      { id: 'doc-backslash', storedRelativePath: 'pdfs\\..\\outside-secret.pdf' },
      { id: 'doc-symlink', storedRelativePath: 'pdfs/escape-link.pdf' },
      { id: 'doc-dangling-symlink', storedRelativePath: 'pdfs/dangling-link.pdf' },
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
      await expect(store.readDocumentPdfBytes(tc.id)).rejects.toThrow(/outside library/i);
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
});
