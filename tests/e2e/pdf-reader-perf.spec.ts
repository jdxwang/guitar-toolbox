import { _electron as electron, expect, test } from '@playwright/test';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * Generates a valid ~200 MB, 300-page scanned-style PDF where each page
 * embeds an uncompressed RGB image (~680 KB per page => ~204 MB total).
 */
async function create200MbScannedSongbook(filePath: string, pageCount = 300): Promise<number> {
  const imgWidth = 480;
  const imgHeight = 480;
  const rawImageSize = imgWidth * imgHeight * 3; // 691,200 bytes per page => ~207 MB for 300 pages
  const imgBuffer = Buffer.alloc(rawImageSize, 240);
  // Draw a dark stripe near the top so each rendered page has visible pixels
  imgBuffer.fill(40, 0, imgWidth * 12 * 3);

  const stream = fs.createWriteStream(filePath);
  const writeChunk = (chunk: string | Buffer): Promise<void> =>
    new Promise((resolve, reject) => {
      if (stream.write(chunk)) {
        resolve();
      } else {
        stream.once('drain', resolve);
        stream.once('error', reject);
      }
    });

  let byteOffset = 0;
  const offsets: number[] = [0]; // object 0
  const writeStr = async (s: string) => {
    byteOffset += Buffer.byteLength(s, 'latin1');
    await writeChunk(s);
  };
  const writeBuf = async (b: Buffer) => {
    byteOffset += b.byteLength;
    await writeChunk(b);
  };

  await writeStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  // Obj 1: Catalog
  offsets.push(byteOffset);
  await writeStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // Obj 2: Pages (kids are objects 3, 6, 9, ...)
  const kidRefs = Array.from({ length: pageCount }, (_, i) => `${3 + i * 3} 0 R`).join(' ');
  offsets.push(byteOffset);
  await writeStr(`2 0 obj\n<< /Type /Pages /Count ${pageCount} /Kids [${kidRefs}] >>\nendobj\n`);

  const contentStream = 'q 595 0 0 842 0 0 cm /Im0 Do Q\n';
  const contentLen = Buffer.byteLength(contentStream, 'latin1');

  for (let i = 0; i < pageCount; i += 1) {
    const pageObjNum = 3 + i * 3;
    const contentObjNum = pageObjNum + 1;
    const imageObjNum = pageObjNum + 2;

    // Page object
    offsets.push(byteOffset);
    await writeStr(
      `${pageObjNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 ${imageObjNum} 0 R >> >> /Contents ${contentObjNum} 0 R >>\nendobj\n`
    );

    // Content stream
    offsets.push(byteOffset);
    await writeStr(
      `${contentObjNum} 0 obj\n<< /Length ${contentLen} >>\nstream\n${contentStream}endstream\nendobj\n`
    );

    // Image XObject
    offsets.push(byteOffset);
    await writeStr(
      `${imageObjNum} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imgWidth} /Height ${imgHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${rawImageSize} >>\nstream\n`
    );
    await writeBuf(imgBuffer);
    await writeStr('\nendstream\nendobj\n');
  }

  const xrefOffset = byteOffset;
  await writeStr(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (let i = 1; i < offsets.length; i += 1) {
    await writeStr(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  await writeStr(
    `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  await new Promise<void>((resolve, reject) => {
    stream.end((err?: Error | null) => (err ? reject(err) : resolve()));
  });

  const stat = await fsPromises.stat(filePath);
  return stat.size;
}

test('PDF reader performance targets: 200 MB 300-page scanned songbook (< 3000 ms first page, < 150 ms adjacent prepared turn)', async () => {
  test.setTimeout(120_000);

  const tmpRoot = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'gt-perf-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');
  const pdfsDir = path.join(libraryDir, 'pdfs');
  const docsDir = path.join(libraryDir, 'documents');
  const songsDir = path.join(libraryDir, 'songs');

  await fsPromises.mkdir(pdfsDir, { recursive: true });
  await fsPromises.mkdir(docsDir, { recursive: true });
  await fsPromises.mkdir(songsDir, { recursive: true });

  const bigPdfPath = path.join(pdfsDir, 'Scanned300.pdf');
  const fileSizeBytes = await create200MbScannedSongbook(bigPdfPath, 300);
  const fileSizeMb = (fileSizeBytes / (1024 * 1024)).toFixed(1);

  // Pre-seed library metadata directly so benchmark measures PDF open/render, not file copying
  await fsPromises.writeFile(
    path.join(libraryDir, 'library.json'),
    JSON.stringify({ schemaVersion: 1, libraryId: 'perf-lib', createdAt: new Date().toISOString() })
  );
  await fsPromises.writeFile(
    path.join(docsDir, 'doc-big.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'doc-big',
      originalFileName: 'Scanned300.pdf',
      storedRelativePath: 'pdfs/Scanned300.pdf',
      sha256: 'perf-benchmark-hash',
      pageCount: 300,
      importedAt: new Date().toISOString(),
    })
  );
  await fsPromises.writeFile(
    path.join(songsDir, 'song-big.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'song-big',
      title: 'Big Book Song',
      artist: 'Benchmark',
      attachments: [
        { id: 'att-big', type: 'pdf', documentId: 'doc-big', startPage: 150, endPage: 155 },
      ],
      capo: 0,
      sections: [],
      notes: '',
      archived: false,
      updatedAt: new Date().toISOString(),
    })
  );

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
    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page.getByTestId('song-list').getByText('Big Book Song')).toBeVisible();

    // Measure 1: First page of 200 MB, 300-page scanned songbook
    const t0 = Date.now();
    await page.getByTestId('song-list').getByText('Big Book Song').click();
    await expect(page.getByTestId('page-indicator')).toHaveAttribute('data-render-count', '1', {
      timeout: 10_000,
    });
    const firstPageMs = Date.now() - t0;

    // Wait briefly so background neighbor pre-rendering finishes preparing page 2
    await page.waitForTimeout(800);

    // Measure 2: Turn to adjacent prepared page
    const tTurn0 = Date.now();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('page-indicator')).toHaveAttribute('data-render-count', '2', {
      timeout: 5_000,
    });
    const turnMs = Date.now() - tTurn0;

    console.log(
      `[PDF Reader Perf] File: ${fileSizeMb} MB (300 pages) | First page: ${firstPageMs} ms (target < 3000 ms) | Adjacent prepared turn: ${turnMs} ms (target < 150 ms)`
    );

    expect(fileSizeBytes).toBeGreaterThan(195 * 1024 * 1024);
    expect(firstPageMs).toBeLessThan(3000);
    expect(turnMs).toBeLessThan(150);
  } finally {
    await app.close();
    await fsPromises.rm(tmpRoot, { recursive: true, force: true });
  }
});
