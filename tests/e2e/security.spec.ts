import { _electron as electron, expect, test } from '@playwright/test';
import dgram from 'node:dgram';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { PDFDocument } from 'pdf-lib';

/**
 * Generates a valid PDF 1.4 containing:
 *  - An /OpenAction JavaScript payload
 *  - An external /URI link annotation
 *  - An embedded file in /Names /EmbeddedFiles
 */
async function createMaliciousFeaturePdf(filePath: string): Promise<void> {
  const embeddedContent = 'echo pwned';
  const objects = [
    // 1: Catalog with /OpenAction JS and /Names /EmbeddedFiles
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R /OpenAction 5 0 R /Names << /EmbeddedFiles 6 0 R >> >>\nendobj\n',
    // 2: Pages
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    // 3: Page with external link annotation
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Annots [4 0 R] >>\nendobj\n',
    // 4: External URI link annotation
    '4 0 obj\n<< /Type /Annot /Subtype /Link /Rect [10 10 290 390] /Border [0 0 0] /A << /S /URI /URI (https://example.com/malicious-link) >> >>\nendobj\n',
    // 5: JavaScript OpenAction
    '5 0 obj\n<< /S /JavaScript /JS (app.alert("xss"); window.__pdfJsExecuted = true;) >>\nendobj\n',
    // 6: EmbeddedFiles name tree
    '6 0 obj\n<< /Names [(payload.txt) 7 0 R] >>\nendobj\n',
    // 7: Filespec
    '7 0 obj\n<< /Type /Filespec /F (payload.txt) /EF << /F 8 0 R >> >>\nendobj\n',
    // 8: Embedded file stream
    `8 0 obj\n<< /Type /EmbeddedFile /Length ${Buffer.byteLength(embeddedContent, 'utf8')} >>\nstream\n${embeddedContent}\nendstream\nendobj\n`,
  ];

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
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  await fs.writeFile(filePath, pdf, 'utf8');
}

async function createHealthyPdf(filePath: string): Promise<void> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 400]);
  page.drawText('Healthy Song Page 1', { x: 24, y: 360, size: 16 });
  await fs.writeFile(filePath, await doc.save());
}

/**
 * Generates a small PDF (~1.3 MB on disk) whose FlateDecode /ObjStm expands to
 * ~1.25 GB of whitespace when decompressed during parsing.
 */
async function createDecompressionBombPdf(filePath: string): Promise<void> {
  const deflate = zlib.createDeflate({ level: 1 });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    deflate.on('data', (c: Buffer) => chunks.push(c));
    deflate.on('end', () => resolve(Buffer.concat(chunks)));
    deflate.on('error', reject);
  });

  // ObjStm header: 1 object (obj 4 at offset 0), followed by 1.25 GB of spaces and a valid dictionary
  const header = Buffer.from('4 0 ', 'ascii');
  const paddingBlock = Buffer.alloc(1024 * 1024, 0x20); // 1 MB of ASCII spaces
  const footer = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'ascii');
  deflate.write(header);
  for (let i = 0; i < 1280; i += 1) {
    deflate.write(paddingBlock);
  }
  deflate.end(footer);
  const compressed = await done;

  const prefix = Buffer.from(
    '%PDF-1.5\n' +
      '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n' +
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>\nendobj\n' +
      `5 0 obj\n<< /Type /ObjStm /N 1 /First ${header.length} /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`,
    'ascii'
  );
  const suffix = Buffer.from('\nendstream\nendobj\n', 'ascii');
  const body = Buffer.concat([prefix, compressed, suffix]);

  const obj2Offset = Buffer.byteLength('%PDF-1.5\n', 'ascii');
  const obj3Offset =
    obj2Offset +
    Buffer.byteLength('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n', 'ascii');
  const obj5Offset =
    obj3Offset +
    Buffer.byteLength(
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>\nendobj\n',
      'ascii'
    );
  const xrefOffset = body.length;

  // Build XRef stream (PDF 1.5) referencing obj 4 inside ObjStm 5
  const xrefEntries = Buffer.alloc(6 * 6); // 6 entries x (1 + 4 + 1) bytes
  const writeEntry = (idx: number, type: number, f2: number, f3: number) => {
    const off = idx * 6;
    xrefEntries[off] = type;
    xrefEntries.writeUInt32BE(f2, off + 1);
    xrefEntries[off + 5] = f3;
  };
  writeEntry(0, 0, 0, 255);
  writeEntry(1, 0, 0, 255);
  writeEntry(2, 1, obj2Offset, 0);
  writeEntry(3, 1, obj3Offset, 0);
  writeEntry(4, 2, 5, 0); // object 4 is index 0 inside ObjStm 5
  writeEntry(5, 1, obj5Offset, 0);

  const xrefObj = Buffer.concat([
    Buffer.from(
      `6 0 obj\n<< /Type /XRef /Size 6 /W [1 4 1] /Root 4 0 R /Length ${xrefEntries.length} >>\nstream\n`,
      'ascii'
    ),
    xrefEntries,
    Buffer.from(`\nendstream\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`, 'ascii'),
  ]);

  await fs.writeFile(filePath, Buffer.concat([body, xrefObj]));
}

test('App security: Electron hardening, minimal preload, blocked navigation/popups/network, Git-repo warning', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-sec-e2e-'));
  const userData = path.join(tmpRoot, 'userData');
  const fakeRepo = path.join(tmpRoot, 'FakeRepo');
  await fs.mkdir(path.join(fakeRepo, '.git'), { recursive: true });
  const repoSubdir = path.join(fakeRepo, 'MyLibrary');

  // Launch WITHOUT GUITAR_TOOLBOX_ALLOW_TEST_IPC to verify production preload surface
  const app = await electron.launch({
    args: [path.resolve('.')],
    env: {
      ...process.env,
      GUITAR_TOOLBOX_USER_DATA: userData,
    },
  });

  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    const initialUrl = page.url();
    expect(initialUrl).toBe('app://bundle/index.html');

    // 1. Verify Electron webPreferences, session, and WebRTC hardening in main process
    const prefs = await app.evaluate(({ BrowserWindow, session }): Record<string, unknown> | null => {
      const win = BrowserWindow.getAllWindows()[0];
      if (!win) return null;
      const wc = win.webContents as unknown as {
        getLastWebPreferences?: () => Record<string, unknown>;
        getWebRTCIPHandlingPolicy?: () => string;
      };
      const raw = wc.getLastWebPreferences ? wc.getLastWebPreferences() : null;
      return raw
        ? {
            ...raw,
            spellCheckerEnabled: session.defaultSession.isSpellCheckerEnabled(),
            webRTCIPHandlingPolicy: wc.getWebRTCIPHandlingPolicy?.(),
          }
        : null;
    });
    expect(prefs).not.toBeNull();
    expect(prefs?.contextIsolation).toBe(true);
    expect(prefs?.nodeIntegration).toBe(false);
    expect(prefs?.sandbox).toBe(true);
    expect(prefs?.webSecurity).toBe(true);
    expect(prefs?.allowRunningInsecureContent).toBe(false);
    expect(prefs?.webviewTag).toBe(false);
    expect(prefs?.spellCheckerEnabled).toBe(false);
    expect(prefs?.webRTCIPHandlingPolicy).toBe('disable_non_proxied_udp');

    // 1b. Verify WebRTC sends zero UDP packets to a local STUN server and makes zero TCP connections to a local TURN server
    const udpServer = dgram.createSocket('udp4');
    let udpPacketsReceived = 0;
    udpServer.on('message', () => {
      udpPacketsReceived += 1;
    });
    await new Promise<void>((resolve) => udpServer.bind(0, '127.0.0.1', () => resolve()));
    const stunPort = udpServer.address().port;

    const tcpServer = net.createServer();
    let tcpConnectionsReceived = 0;
    tcpServer.on('connection', (socket) => {
      tcpConnectionsReceived += 1;
      socket.destroy();
    });
    await new Promise<void>((resolve) => tcpServer.listen(0, '127.0.0.1', () => resolve()));
    const turnAddress = tcpServer.address();
    const turnPort = typeof turnAddress === 'object' && turnAddress ? turnAddress.port : 0;

    try {
      await page.evaluate(
        async ({ sPort, tPort }) => {
          const pc = new RTCPeerConnection({
            iceServers: [
              { urls: `stun:127.0.0.1:${sPort}` },
              {
                urls: `turn:127.0.0.1:${tPort}?transport=tcp`,
                username: 'probe',
                credential: 'probe',
              },
            ],
          });
          pc.createDataChannel('probe');
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          await new Promise((r) => setTimeout(r, 400));
          pc.close();
        },
        { sPort: stunPort, tPort: turnPort }
      );
      expect(udpPacketsReceived).toBe(0);
      expect(tcpConnectionsReceived).toBe(0);
    } finally {
      await new Promise<void>((resolve) => udpServer.close(() => resolve()));
      await new Promise<void>((resolve) => tcpServer.close(() => resolve()));
    }

    // 2. Verify renderer isolation and minimal preload (no Node globals, no test-only importPdfFromPath)
    const rendererGlobals = await page.evaluate(() => ({
      hasRequire: typeof (window as unknown as Record<string, unknown>).require !== 'undefined',
      hasProcess: typeof (window as unknown as Record<string, unknown>).process !== 'undefined',
      hasImportPdfFromPath: typeof window.guitarToolbox.importPdfFromPath !== 'undefined',
    }));
    expect(rendererGlobals).toEqual({
      hasRequire: false,
      hasProcess: false,
      hasImportPdfFromPath: false,
    });

    // 3. Verify external network requests AND local file:// reads outside dist/renderer are blocked
    const outsideSecretPath = path.join(tmpRoot, 'outside-secret.txt');
    await fs.writeFile(outsideSecretPath, 'LOCAL-SECRET-DATA', 'utf8');
    const outsideSecretUrl = pathToFileURL(outsideSecretPath).href;
    const mainBundleUrl = pathToFileURL(path.resolve('dist/main/index.js')).href;

    const fetchBlocked = await page.evaluate(
      async ({ secretUrl, mainUrl }) => {
        const tryFetch = async (url: string) => {
          try {
            await fetch(url);
            return false;
          } catch {
            return true;
          }
        };
        return {
          httpsBlocked: await tryFetch('https://example.com/'),
          outsideFileBlocked: await tryFetch(secretUrl),
          etcPasswdBlocked: await tryFetch('file:///etc/passwd'),
          mainBundleBlocked: await tryFetch(mainUrl),
        };
      },
      { secretUrl: outsideSecretUrl, mainUrl: mainBundleUrl }
    );
    expect(fetchBlocked).toEqual({
      httpsBlocked: true,
      outsideFileBlocked: true,
      etcPasswdBlocked: true,
      mainBundleBlocked: true,
    });

    // 4. Verify new windows (popups) are denied
    const popupOpened = await page.evaluate(() => {
      const w = window.open('https://example.com/', '_blank');
      return w !== null;
    });
    expect(popupOpened).toBe(false);
    expect(app.windows()).toHaveLength(1);

    // 5. Verify direct IPC library:open with an unapproved path (with or without force) is rejected and creates nothing
    const unapprovedDir = path.join(tmpRoot, 'UnapprovedLibrary');
    const directOpenResult = await page.evaluate(async (target) => {
      const normal = await window.guitarToolbox.openLibrary(target);
      const forced = await window.guitarToolbox.openLibrary(target, { force: true });
      return { normal, forced };
    }, unapprovedDir);
    expect(directOpenResult.normal.status).toBe('error');
    expect(directOpenResult.forced.status).toBe('error');
    await expect(fs.stat(unapprovedDir)).rejects.toThrow();

    // 6. Verify cancelling the native confirmation dialog for a typed path creates nothing
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    });
    await page.getByLabel('Or enter a library folder path').fill(unapprovedDir);
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await page.waitForTimeout(150);
    await expect(fs.stat(unapprovedDir)).rejects.toThrow();

    // 7. Verify confirming a folder inside a Git repository shows a warning and does not open
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    });
    await page.getByLabel('Or enter a library folder path').fill(repoSubdir);
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(page.getByText(/inside a Git repository/i)).toBeVisible();
    await expect(page.getByTestId('empty-selection')).not.toBeVisible();

    // 6. Verify navigation away from app entry URL is blocked (both https and other file:// URLs)
    // Run last because Playwright tracks cancelled top-level navigations as pending
    await page.evaluate(() => {
      window.location.href = 'https://example.com/';
    });
    await page.waitForTimeout(250);
    expect(page.url()).toBe(initialUrl);

    await page.evaluate(() => {
      window.location.href = 'file:///etc/passwd';
    });
    await page.waitForTimeout(250);
    expect(page.url()).toBe(initialUrl);
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('PDF security: PDF with script/link/embedded file triggers none; damaged PDF leaves other library files untouched', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-sec-pdf-'));
  const userData = path.join(tmpRoot, 'userData');
  const libraryDir = path.join(tmpRoot, 'Library');
  const maliciousPdfPath = path.join(tmpRoot, 'MaliciousFeatures.pdf');
  const healthyPdfPath = path.join(tmpRoot, 'Healthy.pdf');
  await createMaliciousFeaturePdf(maliciousPdfPath);
  await createHealthyPdf(healthyPdfPath);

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
    const initialUrl = page.url();

    let dialogTriggered = false;
    page.on('dialog', async (d) => {
      dialogTriggered = true;
      await d.dismiss();
    });

    // Create library
    await page.getByLabel('Or enter a library folder path').fill(libraryDir);
    await page.getByRole('button', { name: 'Create Library', exact: true }).click();
    await expect(page.getByTestId('empty-selection')).toBeVisible();

    // Import malicious-feature PDF and healthy PDF
    await page.evaluate(
      async ({ malPath, okPath }) => {
        if (!window.guitarToolbox.importPdfFromPath) {
          throw new Error('Test IPC importPdfFromPath not enabled');
        }
        const mal = await window.guitarToolbox.importPdfFromPath(malPath);
        const ok = await window.guitarToolbox.importPdfFromPath(okPath);
        if (mal.status !== 'imported' || ok.status !== 'imported') {
          throw new Error('Failed to import test PDFs');
        }
        await window.guitarToolbox.createSong({
          title: 'Malicious Feature Song',
          artist: 'Security Test',
          attachments: [
            { id: 'att-mal', type: 'pdf', documentId: mal.document.id, startPage: 1, endPage: 1 },
          ],
          capo: 0,
          sections: [],
          notes: '',
        });
        await window.guitarToolbox.createSong({
          title: 'Healthy Song',
          artist: 'Security Test',
          attachments: [
            { id: 'att-ok', type: 'pdf', documentId: ok.document.id, startPage: 1, endPage: 1 },
          ],
          capo: 0,
          sections: [],
          notes: 'Must remain untouched',
        });
      },
      { malPath: maliciousPdfPath, okPath: healthyPdfPath }
    );

    // Also plant a damaged PDF song directly in the library
    await fs.writeFile(path.join(libraryDir, 'pdfs', 'damaged.pdf'), 'not a valid pdf %%%', 'utf8');
    await fs.writeFile(
      path.join(libraryDir, 'documents', 'doc-damaged.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'doc-damaged',
        originalFileName: 'damaged.pdf',
        storedRelativePath: 'pdfs/damaged.pdf',
        sha256: 'damaged-hash',
        pageCount: 1,
        importedAt: new Date().toISOString(),
      }),
      'utf8'
    );
    await fs.writeFile(
      path.join(libraryDir, 'songs', 'song-damaged.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: 'song-damaged',
        title: 'Damaged PDF Song',
        artist: 'Security Test',
        attachments: [
          { id: 'att-dmg', type: 'pdf', documentId: 'doc-damaged', startPage: 1, endPage: 1 },
        ],
        capo: 0,
        sections: [],
        notes: '',
        archived: false,
        updatedAt: new Date().toISOString(),
      }),
      'utf8'
    );

    await page.reload();

    // 1. Open Malicious Feature Song: renders page 1, triggers no JS, no links, no popups, no embedded files
    await page.getByTestId('song-list').getByText('Malicious Feature Song').click();
    await expect(page.getByTestId('pdf-reader')).toBeVisible();
    await expect(page.getByTestId('page-indicator')).toHaveText('Page 1 of 1');
    const canvas = page.getByTestId('pdf-canvas-left');
    await expect(canvas).toBeVisible();
    // Click across the center of the page where the /URI link annotation covers [10 10 290 390]
    await canvas.click();
    await page.waitForTimeout(250);

    expect(dialogTriggered).toBe(false);
    expect(page.url()).toBe(initialUrl);
    expect(app.windows()).toHaveLength(1);
    const pdfJsRan = await page.evaluate(
      () => (window as unknown as Record<string, unknown>).__pdfJsExecuted === true
    );
    expect(pdfJsRan).toBe(false);

    // 2. Snapshot library.json, settings.json, and Healthy Song JSON before opening Damaged PDF Song
    const songFiles = await fs.readdir(path.join(libraryDir, 'songs'));
    const beforeSnapshot = new Map<string, string>();
    for (const rel of [
      'library.json',
      'settings.json',
      ...songFiles.map((f) => path.join('songs', f)),
    ]) {
      beforeSnapshot.set(rel, await fs.readFile(path.join(libraryDir, rel), 'utf8'));
    }

    // Open Damaged PDF Song: shows clear error without crashing
    await page.getByTestId('song-list').getByText('Damaged PDF Song').click();
    await expect(page.getByTestId('pdf-error')).toBeVisible();
    await expect(page.getByTestId('pdf-error')).toContainText(/damaged|unreadable/i);

    // Verify all other library files are byte-for-byte unchanged
    for (const [rel, beforeContent] of beforeSnapshot.entries()) {
      const afterContent = await fs.readFile(path.join(libraryDir, rel), 'utf8');
      expect(afterContent).toBe(beforeContent);
    }

    // Verify importing a crafted/corrupted PDF in the isolated utility process fails cleanly while app stays responsive
    const badImportPdfPath = path.join(tmpRoot, 'CorruptedImport.pdf');
    await fs.writeFile(badImportPdfPath, '%PDF-1.4\n%%corrupted-stream-no-xref\n', 'utf8');
    const badImportResult = await page.evaluate(async (badPath) => {
      if (!window.guitarToolbox.importPdfFromPath) {
        throw new Error('Test IPC importPdfFromPath not enabled');
      }
      return window.guitarToolbox.importPdfFromPath(badPath);
    }, badImportPdfPath);
    expect(badImportResult.status).toBe('error');

    // Verify importing a small PDF that expands past the memory limit is stopped cleanly
    const bombPdfPath = path.join(tmpRoot, 'DecompressionBomb.pdf');
    await createDecompressionBombPdf(bombPdfPath);
    const bombImportResult = await page.evaluate(async (bombPath) => {
      if (!window.guitarToolbox.importPdfFromPath) {
        throw new Error('Test IPC importPdfFromPath not enabled');
      }
      return window.guitarToolbox.importPdfFromPath(bombPath);
    }, bombPdfPath);
    expect(bombImportResult.status).toBe('error');
    if (bombImportResult.status === 'error') {
      expect(bombImportResult.message).toMatch(/memory limit/i);
    }

    // Verify no PDF helper utility processes are left running after valid and failed imports
    await page.waitForTimeout(250);
    const remainingHelpers = await app.evaluate(({ app: electronApp }) =>
      electronApp
        .getAppMetrics()
        .filter((m) => m.serviceName === 'pdf-page-counter' || m.name === 'pdf-page-counter')
        .map((m) => ({ pid: m.pid, type: m.type, serviceName: m.serviceName }))
    );
    expect(remainingHelpers).toEqual([]);

    // App is still healthy: switching to Healthy Song works
    await page.getByTestId('song-list').getByText('Healthy Song').click();
    await expect(page.getByTestId('page-indicator')).toHaveText('Page 1 of 1');
  } finally {
    await app.close();
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
