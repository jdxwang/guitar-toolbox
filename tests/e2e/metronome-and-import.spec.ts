import { _electron as electron, expect, test } from '@playwright/test';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';

const PDF_PADDING = Buffer.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41,
  0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80,
  0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

function padPassword(password: string): Buffer {
  const bytes = Buffer.from(password, 'latin1');
  if (bytes.length >= 32) return bytes.subarray(0, 32);
  return Buffer.concat([bytes, PDF_PADDING.subarray(0, 32 - bytes.length)]);
}

function rc4(key: Buffer, data: Buffer): Buffer {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) s[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = (j + s[i]! + key[i % key.length]!) & 0xff;
    const tmp = s[i]!;
    s[i] = s[j]!;
    s[j] = tmp;
  }
  const out = Buffer.alloc(data.length);
  let i = 0;
  j = 0;
  for (let k = 0; k < data.length; k += 1) {
    i = (i + 1) & 0xff;
    j = (j + s[i]!) & 0xff;
    const tmp = s[i]!;
    s[i] = s[j]!;
    s[j] = tmp;
    out[k] = data[k]! ^ s[(s[i]! + s[j]!) & 0xff]!;
  }
  return out;
}

function md5(buf: Buffer): Buffer {
  return crypto.createHash('md5').update(buf).digest();
}

async function createEncryptedPdf(
  filePath: string,
  pageCount: number,
  options: { userPassword: string; ownerPassword: string }
): Promise<void> {
  const fileId = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
  const permissions = -64;
  const pBuf = Buffer.alloc(4);
  pBuf.writeInt32LE(permissions, 0);

  const ownerKey = md5(padPassword(options.ownerPassword)).subarray(0, 5);
  const oEntry = rc4(ownerKey, padPassword(options.userPassword));
  const encKey = md5(
    Buffer.concat([padPassword(options.userPassword), oEntry, pBuf, fileId])
  ).subarray(0, 5);
  const uEntry = rc4(encKey, PDF_PADDING);

  const pageObjNums: number[] = [];
  const objects: string[] = [];
  for (let i = 0; i < pageCount; i += 1) {
    pageObjNums.push(3 + i);
  }
  const encryptObjNum = 3 + pageCount;

  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageCount} >>\nendobj\n`
  );
  for (const num of pageObjNums) {
    objects.push(
      `${num} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>\nendobj\n`
    );
  }
  objects.push(
    `${encryptObjNum} 0 obj\n<< /Filter /Standard /V 1 /R 2 /O <${oEntry.toString('hex')}> /U <${uEntry.toString('hex')}> /P ${permissions} >>\nendobj\n`
  );

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const idHex = fileId.toString('hex');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Encrypt ${encryptObjNum} 0 R /ID [<${idHex}><${idHex}>] >>\nstartxref\n${xrefPos}\n%%EOF\n`;

  await fs.writeFile(filePath, pdf, 'utf8');
}

async function createPlainPdf(filePath: string, pageCount: number): Promise<void> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([595, 842]);
    page.drawText(`Page ${i + 1}`, { x: 40, y: 780, size: 24, color: rgb(0.1, 0.1, 0.1) });
  }
  await fs.writeFile(filePath, await doc.save());
}

test('Phase 6: metronome stop/repeat fixes, restricted PDF import, fretboard save, and numeric fields', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-phase6-e2e-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');
  const plainPdf = path.join(tmpRoot, 'Plain4.pdf');
  const restrictedPdf = path.join(tmpRoot, 'Restricted3.pdf');
  const lockedPdf = path.join(tmpRoot, 'Locked2.pdf');

  await createPlainPdf(plainPdf, 4);
  await createEncryptedPdf(restrictedPdf, 3, {
    userPassword: '',
    ownerPassword: 'owner-only',
  });
  await createEncryptedPdf(lockedPdf, 2, {
    userPassword: 'secret',
    ownerPassword: 'owner',
  });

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
    await page.setViewportSize({ width: 1280, height: 800 });

    // Create library
    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();

    // #40: Restricted PDF imports with 3 pages; password-protected PDF is rejected clearly
    const importResults = await page.evaluate(
      async ({ restricted, locked, plain }) => {
        if (!window.guitarToolbox.importPdfFromPath) {
          throw new Error('Test IPC not enabled');
        }
        const plainRes = await window.guitarToolbox.importPdfFromPath(plain);
        const restrictedRes = await window.guitarToolbox.importPdfFromPath(restricted);
        const lockedRes = await window.guitarToolbox.importPdfFromPath(locked);
        return { plainRes, restrictedRes, lockedRes };
      },
      { restricted: restrictedPdf, locked: lockedPdf, plain: plainPdf }
    );

    expect(
      importResults.restrictedRes.status,
      JSON.stringify(importResults.restrictedRes)
    ).toBe('imported');
    if (importResults.restrictedRes.status === 'imported') {
      expect(importResults.restrictedRes.document.pageCount).toBe(3);
    }
    expect(importResults.lockedRes).toMatchObject({ status: 'error' });
    if (importResults.lockedRes.status === 'error') {
      expect(importResults.lockedRes.message).toMatch(/password-protected/i);
    }

    // Create a song with NO key and NO tuning on the plain 4-page PDF
    expect(importResults.plainRes.status).toBe('imported');
    const plainDocId =
      importResults.plainRes.status === 'imported' ? importResults.plainRes.document.id : '';
    const songId = await page.evaluate(async (docId) => {
      const created = await window.guitarToolbox.createSong({
        title: 'Unset Metadata Song',
        artist: 'Tester',
        attachments: [{ id: 'att-1', type: 'pdf', documentId: docId, startPage: 1, endPage: 4 }],
        key: null,
        tuningId: null,
        capo: 0,
        sections: [],
        notes: '',
      });
      return created.id;
    }, plainDocId);

    // Relaunch so the newly created song loads cleanly into the sidebar
    await app.close();
    app = await launchApp();
    const page2 = await app.firstWindow();
    await page2.waitForLoadState('domcontentloaded');
    await page2.setViewportSize({ width: 1280, height: 800 });

    await page2.getByRole('button', { name: /Unset Metadata Song/ }).click();
    await expect(page2.getByTestId('page-indicator')).toHaveText('1 / 4');

    // #39: Holding Space, T, L, F (repeated keydown events) toggles only once, while ArrowUp repeats
    await page2.locator('.pdf-stage').click();
    await page2.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, cancelable: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', repeat: true, bubbles: true, cancelable: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', repeat: true, bubbles: true, cancelable: true }));
    });
    await expect(page2.locator('.sidebar')).toHaveCount(0);

    // Restore sidebar with a single L press
    await page2.keyboard.press('l');
    await expect(page2.locator('.sidebar')).toBeVisible();

    // Space with repeats starts metronome once (stays running)
    await page2.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', repeat: true, bubbles: true, cancelable: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', repeat: true, bubbles: true, cancelable: true }));
    });
    await expect(page2.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'true');

    // #38: Rapid repeated ArrowUp presses reach exact tempo without dropping steps
    await page2.evaluate(() => {
      for (let i = 0; i < 20; i += 1) {
        window.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowUp', repeat: i > 0, bubbles: true, cancelable: true })
        );
      }
    });
    await page2.waitForTimeout(300);
    await expect(page2.getByTestId('metronome-bpm-input')).toHaveValue('140');

    // #37: Change time signature mid-bar and stop immediately -> stays 3/4 and 140 BPM
    await page2.getByTestId('metronome-settings-toggle').click();
    await page2.getByLabel('Beats per bar').selectOption('3');
    await page2.keyboard.press('Escape');
    await page2.getByTestId('metronome-toggle').click(); // Stop mid-bar
    await expect(page2.getByTestId('metronome-toggle')).toHaveAttribute('aria-pressed', 'false');
    await expect(page2.getByTestId('metronome-bpm-input')).toHaveValue('140');
    await expect(page2.getByTestId('metronome-timesig')).toHaveAttribute('aria-label', /3\/4/);

    // Restart metronome -> confirms scheduler kept 3/4 and 140 BPM
    await page2.getByTestId('metronome-toggle').click();
    await page2.waitForTimeout(150);
    await expect(page2.getByTestId('metronome-bpm-input')).toHaveValue('140');
    await expect(page2.locator('.metronome-beats .beat-dot')).toHaveCount(3);
    await page2.getByTestId('metronome-toggle').click();

    // #41: Fretboard Save to song only writes changed fields (D32 = A)
    await page2.keyboard.press('f');
    await expect(page2.getByTestId('fretboard-drawer')).toBeVisible();
    await expect(page2.getByTestId('fretboard-save-to-song')).toBeDisabled();

    // Change only Capo -> Save to song -> key & tuning remain unset!
    await page2.getByLabel('Fretboard capo').selectOption('2');
    await expect(page2.getByTestId('fretboard-save-to-song')).toBeEnabled();
    await page2.getByTestId('fretboard-save-to-song').click();
    await expect(page2.getByTestId('fretboard-save-to-song')).toHaveText('Save to song');
    await expect(page2.getByTestId('fretboard-save-to-song')).toBeDisabled();

    const songFile = path.join(libraryDir, 'songs', `${songId}.json`);
    const afterCapoSave = JSON.parse(await fs.readFile(songFile, 'utf8'));
    expect(afterCapoSave.capo).toBe(2);
    expect(afterCapoSave.key).toBeNull();
    expect(afterCapoSave.tuningId).toBeNull();

    // Explicitly choose E (matching default preview) -> Save to song enables and saves E natural minor!
    await page2.getByLabel('Fretboard key').selectOption('E');
    await expect(page2.getByTestId('fretboard-save-to-song')).toBeEnabled();
    await page2.getByTestId('fretboard-save-to-song').click();
    await expect(page2.getByTestId('fretboard-save-to-song')).toHaveText('Save to song');
    await expect(page2.getByTestId('fretboard-save-to-song')).toBeDisabled();

    const afterKeySave = JSON.parse(await fs.readFile(songFile, 'utf8'));
    expect(afterKeySave.key).toEqual({ tonic: 'E', scaleId: 'natural-minor' });
    expect(afterKeySave.tuningId).toBeNull();

    // #42: Negative written shift (-2) can be typed and saved in custom tuning form
    await page2.getByTestId('fretboard-more').click();
    await page2.getByRole('button', { name: '+ Tuning' }).click();
    await page2.getByLabel('Custom tuning name').fill('D Standard');
    await page2.getByLabel('Custom tuning notes').fill('D G C F A D');
    const shiftInput = page2.getByLabel('Custom tuning written shift');
    await shiftInput.fill('');
    await shiftInput.pressSequentially('-2');
    await expect(shiftInput).toHaveValue('-2');
    await page2.getByRole('button', { name: 'Save Tuning' }).click();
    await expect(page2.getByTestId('custom-tuning-form')).not.toBeVisible();
    await page2.keyboard.press('Escape');

    const settingsPath = path.join(libraryDir, 'settings.json');
    const settingsJson = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
    const savedTuning = settingsJson.customTunings.find(
      (t: { name: string }) => t.name === 'D Standard'
    );
    expect(savedTuning?.writtenShift).toBe(-2);

    // Invalid and out-of-range written shifts show errors, keep typed text, and do not save;
    // leading +2 saves writtenShift: 2 when clicking Save Tuning (which blurs the input first)
    const settingsBeforeInvalid = await fs.readFile(settingsPath, 'utf8');
    await page2.getByTestId('fretboard-more').click();
    await page2.getByRole('button', { name: '+ Tuning' }).click();
    const customForm = page2.getByTestId('custom-tuning-form');
    await customForm.getByLabel('Custom tuning name').fill('F# Standard');
    await customForm.getByLabel('Custom tuning notes').fill('F# B E A C# F#');
    const shiftInput2 = customForm.getByLabel('Custom tuning written shift');

    await shiftInput2.fill('');
    await shiftInput2.pressSequentially('15');
    await customForm.getByRole('button', { name: 'Save Tuning' }).click();
    await expect(customForm).toBeVisible();
    await expect(customForm).toContainText('Written shift must be between -12 and 12 semitones.');
    await expect(shiftInput2).toHaveValue('15');
    expect(await fs.readFile(settingsPath, 'utf8')).toBe(settingsBeforeInvalid);

    await shiftInput2.fill('');
    await shiftInput2.pressSequentially('abc');
    await customForm.getByRole('button', { name: 'Save Tuning' }).click();
    await expect(customForm).toBeVisible();
    await expect(customForm).toContainText(
      'Written shift must be a whole number between -12 and 12.'
    );
    await expect(shiftInput2).toHaveValue('abc');
    expect(await fs.readFile(settingsPath, 'utf8')).toBe(settingsBeforeInvalid);

    await shiftInput2.fill('');
    await shiftInput2.pressSequentially('+2');
    await customForm.getByRole('button', { name: 'Save Tuning' }).click();
    await expect(customForm).not.toBeVisible();
    await page2.keyboard.press('Escape');

    const settingsAfterPlusTwo = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
    const savedPlusTwo = settingsAfterPlusTwo.customTunings.find(
      (t: { name: string }) => t.name === 'F# Standard'
    );
    expect(savedPlusTwo?.writtenShift).toBe(2);

    // #42 (watch-for): Clearing page and capo fields in Song Editor doesn't leave a leading zero
    const songRow = page2.locator('.song-row').filter({ hasText: 'Unset Metadata Song' });
    await songRow.getByRole('button', { name: 'Song actions' }).click();
    await songRow.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page2.getByRole('dialog', { name: 'Edit Song' })).toBeVisible();

    const editDialog = page2.getByRole('dialog', { name: 'Edit Song' });
    const startPageInput = editDialog.getByLabel('Start Page *');
    await startPageInput.fill('');
    await startPageInput.pressSequentially('2');
    await expect(startPageInput).toHaveValue('2');

    const capoInput = editDialog.getByLabel('Capo');
    await capoInput.fill('');
    await capoInput.pressSequentially('3');
    await expect(capoInput).toHaveValue('3');

    await editDialog.getByRole('button', { name: 'Save Song' }).click();
    await expect(editDialog).toHaveCount(0);

    const afterEditorSave = JSON.parse(await fs.readFile(songFile, 'utf8'));
    expect(afterEditorSave.attachments[0].startPage).toBe(2);
    expect(afterEditorSave.capo).toBe(3);
  } finally {
    await app.close().catch(() => {});
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
