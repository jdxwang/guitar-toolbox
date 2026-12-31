import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatUserError } from '../../src/core/errorFormat';
import { resolveVisibleWindowBounds } from '../../src/core/windowBounds';
import { LibraryStore } from '../../src/main/storage/libraryStore';
import { classifyPdfError } from '../../src/renderer/lib/pdfLoader';

async function createSamplePdf(filePath: string, pageCount: number): Promise<void> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([300, 400]);
    page.drawText(`Page ${i + 1}`, { x: 24, y: 360, size: 14 });
  }
  await fs.writeFile(filePath, await doc.save());
}

describe('Read-only PDF import and window bounds visibility', () => {
  let tmpRoot: string;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-usability-unit-'));
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it('imports a read-only (0444) PDF cleanly', async () => {
    const libraryDir = path.join(tmpRoot, 'Library');
    const pdfPath = path.join(tmpRoot, 'ReadOnlySheet.pdf');
    await createSamplePdf(pdfPath, 3);
    await fs.chmod(pdfPath, 0o444);

    const store = new LibraryStore('device-a');
    try {
      const opened = await store.open(libraryDir, { disableAutoRefresh: true });
      expect(opened.status).toBe('opened');

      const imported = await store.importPdf(pdfPath);
      expect(imported.status).toBe('imported');
      if (imported.status !== 'imported') throw new Error('expected imported');
      expect(imported.document.pageCount).toBe(3);

      const storedBytes = await fs.readFile(
        path.join(libraryDir, imported.document.storedRelativePath)
      );
      expect(storedBytes.byteLength).toBeGreaterThan(0);
    } finally {
      await fs.chmod(pdfPath, 0o644).catch(() => {});
      await store.close();
    }
  });

  it('keeps saved window bounds when overlapping a connected display and resets off-screen bounds to primary', () => {
    const primary = { x: 0, y: 0, width: 1440, height: 900 };
    const secondary = { x: 1440, y: 0, width: 1920, height: 1080 };

    // On primary display -> preserved
    const onPrimary = resolveVisibleWindowBounds(
      { x: 100, y: 80, width: 1200, height: 760 },
      [primary],
      primary
    );
    expect(onPrimary).toEqual({ x: 100, y: 80, width: 1200, height: 760 });

    // On connected secondary display -> preserved
    const onSecondary = resolveVisibleWindowBounds(
      { x: 1600, y: 100, width: 1200, height: 760 },
      [primary, secondary],
      primary
    );
    expect(onSecondary).toEqual({ x: 1600, y: 100, width: 1200, height: 760 });

    // Secondary display unplugged -> moves onto primary display
    const unplugged = resolveVisibleWindowBounds(
      { x: 1600, y: 100, width: 1200, height: 760 },
      [primary],
      primary
    );
    expect(unplugged.x).toBeGreaterThanOrEqual(primary.x);
    expect(unplugged.x! + unplugged.width).toBeLessThanOrEqual(primary.x + primary.width);
    expect(unplugged.y).toBeGreaterThanOrEqual(primary.y);
    expect(unplugged.y! + unplugged.height).toBeLessThanOrEqual(primary.y + primary.height);

    // Barely touching edge (< 100px visible) -> treated as off-screen and centered on primary
    const barelyTouching = resolveVisibleWindowBounds(
      { x: 1420, y: 100, width: 1200, height: 760 },
      [primary],
      primary
    );
    expect(barelyTouching.x).toBe(120);
    expect(barelyTouching.y).toBe(70);
  });

  it('classifies drive read failures (EIO, ETIMEDOUT) as unavailable rather than damaged', () => {
    const eio = classifyPdfError(new Error('EIO: i/o error, read'));
    expect(eio.kind).toBe('unavailable');
    expect(eio.message).toMatch(/can't reach the library/i);

    const timeout = classifyPdfError(new Error('ETIMEDOUT: connection timed out'));
    expect(timeout.kind).toBe('unavailable');
    expect(timeout.message).toMatch(/can't reach the library/i);

    const genericRead = classifyPdfError(new Error('unexpected read failure'), {
      isReadFailure: true,
    });
    expect(genericRead.kind).toBe('unavailable');

    const corrupt = classifyPdfError(new Error('Invalid PDF structure'));
    expect(corrupt.kind).toBe('damaged');
  });

  it('formats Electron IPC permission and drive errors into plain-language messages', () => {
    expect(
      formatUserError(
        new Error(
          "Error invoking remote method 'library:open': Error: EACCES: permission denied, mkdir '/Volumes/ReadOnly/pdfs'"
        ),
        'Fallback'
      )
    ).toBe("You don't have permission to write to this folder.");

    expect(
      formatUserError(
        new Error("Error invoking remote method 'song:update': Error: ETIMEDOUT: timed out"),
        'Fallback'
      )
    ).toMatch(/can't reach the library folder/i);

    expect(
      formatUserError(
        new Error(
          "Error invoking remote method 'practice:saveRecords': PracticeRecordConflictError: This practice was already saved with different details."
        ),
        'Fallback'
      )
    ).toBe('This practice was already saved with different details.');

    expect(
      formatUserError(new Error('Song: Blackbird could not be updated.'), 'Fallback')
    ).toBe('Song: Blackbird could not be updated.');
  });
});
