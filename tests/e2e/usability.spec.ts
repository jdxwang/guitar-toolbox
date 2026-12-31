import { _electron as electron, expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { makeFolderReadOnly, renameWhenReleased, restoreFolderAccess } from '../helpers/platformFs';

async function createMultiPagePdf(filePath: string, pageCount: number): Promise<void> {
  // Build a multi-megabyte PDF with uncompressed per-page image streams (~200 KB/page)
  // so later pages are guaranteed to live in uncached 64 KB byte-range chunks.
  const imgW = 256;
  const imgH = 256;
  const rawImg = Buffer.alloc(imgW * imgH * 3, 235);
  rawImg.fill(50, 0, imgW * 8 * 3);

  const chunks: Buffer[] = [];
  let offset = 0;
  const offsets: number[] = [0];
  const pushStr = (s: string) => {
    const b = Buffer.from(s, 'latin1');
    chunks.push(b);
    offset += b.byteLength;
  };
  const pushBuf = (b: Buffer) => {
    chunks.push(b);
    offset += b.byteLength;
  };

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');
  offsets.push(offset);
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  const pageObjIds: number[] = [];
  for (let i = 0; i < pageCount; i += 1) {
    pageObjIds.push(3 + i * 3);
  }
  offsets.push(offset);
  pushStr(
    `2 0 obj\n<< /Type /Pages /Count ${pageCount} /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] >>\nendobj\n`
  );

  for (let i = 0; i < pageCount; i += 1) {
    const pageId = 3 + i * 3;
    const contentId = pageId + 1;
    const imgId = pageId + 2;

    offsets.push(offset);
    pushStr(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 560] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`
    );

    const content = 'q 360 0 0 360 20 100 cm /Im0 Do Q\n';
    offsets.push(offset);
    pushStr(
      `${contentId} 0 obj\n<< /Length ${content.length} >>\nstream\n${content}endstream\nendobj\n`
    );

    offsets.push(offset);
    pushStr(
      `${imgId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${rawImg.byteLength} >>\nstream\n`
    );
    pushBuf(rawImg);
    pushStr('\nendstream\nendobj\n');
  }

  const xrefOffset = offset;
  pushStr(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (let i = 1; i < offsets.length; i += 1) {
    pushStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  await fs.writeFile(filePath, Buffer.concat(chunks));
}

test('Speed Trainer typing, custom tunings in editor/Song Info, deleted section timer switch, PDF disconnect recovery, and read-only folder error', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-usability-e2e-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');
  const detachedDir = path.join(tmpRoot, 'Library-detached');
  const readOnlyDir = path.join(tmpRoot, 'ReadOnlyLibrary');
  const pdfPath = path.join(tmpRoot, 'Song.pdf');

  await createMultiPagePdf(pdfPath, 10);
  const pdfStat = await fs.stat(pdfPath);
  expect(pdfStat.size).toBeGreaterThan(1_500_000);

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

    // 1. Verify PDF.js decoder assets are packaged and CSP allows wasm-unsafe-eval (not unsafe-eval)
    const cspAndAssets = await page.evaluate(async () => {
      const meta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
      const csp = meta?.getAttribute('content') ?? '';
      const jbig2Res = await fetch(new URL('./pdfjs/wasm/jbig2.wasm', window.location.href).href);
      const openjpegRes = await fetch(
        new URL('./pdfjs/wasm/openjpeg.wasm', window.location.href).href
      );
      return {
        csp,
        jbig2Ok: jbig2Res.ok,
        openjpegOk: openjpegRes.ok,
      };
    });
    expect(cspAndAssets.csp).toContain("'wasm-unsafe-eval'");
    expect(cspAndAssets.csp).not.toContain("'unsafe-eval'");
    expect(cspAndAssets.jbig2Ok).toBe(true);
    expect(cspAndAssets.openjpegOk).toBe(true);

    // 1b. Gear menu shows the app version matching package.json before a library is opened
    const pkg = JSON.parse(await fs.readFile(path.resolve('package.json'), 'utf8')) as {
      version: string;
    };
    await page.getByTestId('bottom-menu-toggle').click();
    const versionEl = page.getByTestId('app-version');
    await expect(versionEl).toBeVisible();
    await expect(versionEl).toContainText(`v${pkg.version}`);
    await page.getByTestId('bottom-menu-toggle').click();

    // 2. Opening a read-only library folder displays a clear error message
    await fs.mkdir(readOnlyDir, { recursive: true });
    await fs.writeFile(
      path.join(readOnlyDir, 'library.json'),
      JSON.stringify({
        schemaVersion: 1,
        libraryId: 'ro-lib',
        createdAt: '2026-12-23T00:00:00.000Z',
      }),
      'utf8'
    );
    await makeFolderReadOnly(readOnlyDir);
    try {
      await page.getByLabel('Or enter a library folder path').fill(readOnlyDir);
      await page.getByRole('button', { name: 'Open', exact: true }).click();
      const alert = page.getByTestId('welcome-card').getByRole('alert');
      await expect(alert).toBeVisible();
      await expect(alert).toContainText("You don't have permission to write to this folder.");
      await expect(alert).not.toContainText('Error invoking remote method');
    } finally {
      await restoreFolderAccess(readOnlyDir).catch(() => {});
    }

    // Create normal library and import PDF
    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();

    await page.evaluate(async (srcPdf) => {
      if (!window.guitarToolbox.importPdfFromPath) throw new Error('Test IPC not enabled');
      const imported = await window.guitarToolbox.importPdfFromPath(srcPdf);
      if (imported.status !== 'imported') throw new Error('Import failed');
      await window.guitarToolbox.createSong({
        title: 'Usability Song',
        artist: 'Tester',
        attachments: [
          { id: 'att-1', type: 'pdf', documentId: imported.document.id, startPage: 1, endPage: 10 },
        ],
        capo: 0,
        sections: [{ id: 'sec-solo', name: 'Solo', page: 3 }],
        notes: '',
      });
    }, pdfPath);

    await page.reload();
    await page.getByRole('button', { name: /Usability Song/ }).click();
    await expect(page.getByTestId('pdf-reader')).toBeVisible();

    // 3. Speed Trainer Start & End boxes and main Tempo box: typing works and Escape cancels
    const mainBpmInput = page.getByTestId('metronome-bpm-input');
    const originalMainBpm = await mainBpmInput.inputValue();
    await mainBpmInput.click();
    await mainBpmInput.fill('');
    await mainBpmInput.pressSequentially('175');
    await mainBpmInput.press('Escape');
    await expect(mainBpmInput).toHaveValue(originalMainBpm);

    await page.getByTestId('metronome-settings-toggle').click();
    await page.getByRole('switch', { name: 'Speed trainer' }).click();

    const startInput = page.getByLabel('Trainer start BPM');
    await startInput.click();
    await startInput.fill('');
    await startInput.pressSequentially('90');
    await startInput.press('Enter');
    await expect(startInput).toHaveValue('90');

    // Escape in Start BPM must cancel instead of saving
    await startInput.click();
    await startInput.fill('');
    await startInput.pressSequentially('150');
    await startInput.press('Escape');
    await expect(startInput).toHaveValue('90');

    const endInput = page.getByLabel('Trainer end BPM');
    await endInput.click();
    await endInput.fill('');
    await endInput.pressSequentially('100');
    await endInput.press('Enter');
    await expect(endInput).toHaveValue('100');

    // Escape in End BPM must cancel instead of saving
    await endInput.click();
    await endInput.fill('');
    await endInput.pressSequentially('210');
    await endInput.press('Escape');
    await expect(endInput).toHaveValue('100');

    await page.getByTestId('metronome-settings-toggle').click();

    // 4. Custom tuning appears in Song Editor and Song Info
    await page.getByTestId('fretboard-toggle').click();
    await page.getByTestId('fretboard-more').click();
    await page.getByRole('button', { name: '+ Tuning' }).click();
    await page.getByLabel('Custom tuning name').fill('Open C');
    await page.getByLabel('Custom tuning notes').fill('C G C G C E');
    await page.getByRole('button', { name: 'Save Tuning' }).click();
    await page.keyboard.press('Escape');
    await page.getByTestId('fretboard-toggle').click();

    await page.getByRole('button', { name: 'Song Info' }).click();
    await page.getByRole('button', { name: 'Edit Song' }).click();
    const tuningSelect = page.getByLabel('Tuning');
    await expect(tuningSelect).toContainText('Open C');
    const customOptionValue = await tuningSelect.evaluate((el) => {
      const sel = el as HTMLSelectElement;
      const opt = Array.from(sel.options).find((o) => o.textContent?.includes('Open C'));
      return opt?.value ?? '';
    });
    expect(customOptionValue).toBeTruthy();
    await tuningSelect.selectOption(customOptionValue);
    await page.getByRole('button', { name: 'Save Song' }).click();

    await expect(page.getByTestId('song-info-drawer')).toContainText('Open C');
    await page.getByRole('button', { name: 'Edit Song' }).click();
    await expect(page.getByLabel('Tuning')).toHaveValue(customOptionValue);
    await page.getByRole('button', { name: 'Cancel' }).click();

    // 5. Removing the active section while timer runs switches the timer to Whole song
    await page.getByLabel('Section').selectOption('sec-solo');
    await page.getByTestId('timer-toggle').click();
    await page.waitForTimeout(1100);

    await page.getByRole('button', { name: 'Edit Song' }).click();
    await page.getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByTestId('remove-section-confirm-modal')).toBeVisible();
    await page.getByRole('button', { name: 'Remove Section' }).click();
    await page.getByRole('button', { name: 'Save Song' }).click();

    await page.waitForTimeout(1100);
    await page.getByTestId('timer-stop').click();
    await expect(page.getByTestId('practice-save-modal')).toBeVisible();
    // Second draft (after removing Solo) must be Whole song ("Usability Song", without "— Solo")
    await expect(page.getByTestId('practice-draft-row-1')).toContainText('Usability Song');
    await expect(page.getByTestId('practice-draft-row-1')).not.toContainText('Solo');
    await page.getByRole('button', { name: 'Discard Session' }).click();
    await page.getByRole('button', { name: 'Confirm Discard' }).click();

    // 6. PDF recovers after library folder disconnects and reconnects
    await renameWhenReleased(libraryDir, detachedDir);
    // Navigate to an uncached page (~1.2 MB into the PDF) while disconnected
    for (let i = 0; i < 4; i += 1) {
      await page.getByRole('button', { name: 'Next page' }).click();
    }
    // Wait for retries to exhaust and show PDF error with Retry button
    await expect(page.getByTestId('pdf-error')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('pdf-error').getByRole('button', { name: 'Retry' })).toBeVisible();

    // Reconnect library and click Retry -> PDF renders again
    await renameWhenReleased(detachedDir, libraryDir);
    await page.getByTestId('pdf-error').getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByTestId('pdf-error')).not.toBeVisible();
    await expect(page.getByTestId('pdf-canvas-left')).toBeVisible();

    // 7. Thumbnails in Song Editor show error with Retry button after drive drop and recover on Retry
    await renameWhenReleased(libraryDir, detachedDir);
    await page.getByRole('button', { name: 'Edit Song' }).click();
    await expect(page.getByTestId('pdf-thumbnail-error')).toBeVisible({ timeout: 10_000 });
    await expect(
      page.getByTestId('pdf-thumbnail-error').getByRole('button', { name: 'Retry' })
    ).toBeVisible();

    await renameWhenReleased(detachedDir, libraryDir);
    await page.getByTestId('pdf-thumbnail-error').getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByTestId('pdf-thumbnail-error')).not.toBeVisible();
    await expect(page.getByTestId('pdf-thumbnail-grid')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
  } finally {
    await renameWhenReleased(detachedDir, libraryDir).catch(() => {});
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
