import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  APP_ENTRY_URL,
  handleAppProtocolRequest,
  isAllowedAppUrl,
  isAllowedNavigationUrl,
  isAllowedRequestUrl,
} from '../../src/main/appProtocol';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

describe('appProtocol URL rules', () => {
  it('allows only the app entry URL (with optional query or hash) for navigation', () => {
    expect(isAllowedNavigationUrl(APP_ENTRY_URL)).toBe(true);
    expect(isAllowedNavigationUrl(`${APP_ENTRY_URL}#section`)).toBe(true);
    expect(isAllowedNavigationUrl(`${APP_ENTRY_URL}?view=history`)).toBe(true);

    // Other hosts, schemes, file://, and look-alike URLs are refused
    expect(isAllowedNavigationUrl('https://example.com/')).toBe(false);
    expect(isAllowedNavigationUrl('http://localhost:5173/')).toBe(false);
    expect(isAllowedNavigationUrl('file:///etc/passwd')).toBe(false);
    expect(isAllowedNavigationUrl('file:///C:/Windows/win.ini')).toBe(false);
    expect(isAllowedNavigationUrl('app://other/index.html')).toBe(false);
    expect(isAllowedNavigationUrl('app://bundle.evil/index.html')).toBe(false);
    expect(isAllowedNavigationUrl('app://bundle/other.html')).toBe(false);
    expect(isAllowedNavigationUrl(`${APP_ENTRY_URL}.evil`)).toBe(false);
    expect(isAllowedNavigationUrl(`${APP_ENTRY_URL}/extra`)).toBe(false);
    expect(isAllowedNavigationUrl('javascript:alert(1)')).toBe(false);
  });

  it('validates app:// bundle origin strictly', () => {
    expect(isAllowedAppUrl('app://bundle/index.html')).toBe(true);
    expect(isAllowedAppUrl('app://bundle/assets/app.js')).toBe(true);

    expect(isAllowedAppUrl('app://bundle.attacker.test/index.html')).toBe(false);
    expect(isAllowedAppUrl('app://attacker@bundle/index.html')).toBe(true); // hostname is still bundle; protocol handler only reads pathname
    expect(isAllowedAppUrl('app://bundle@attacker/index.html')).toBe(false);
    expect(isAllowedAppUrl('https://bundle/index.html')).toBe(false);
    expect(isAllowedAppUrl('file:///index.html')).toBe(false);
    expect(isAllowedAppUrl('not-a-url')).toBe(false);
  });

  it('allows only app://bundle, data:, blob:, and unpackaged devtools:// requests', () => {
    expect(isAllowedRequestUrl('app://bundle/index.html')).toBe(true);
    expect(isAllowedRequestUrl('app://bundle/assets/main.js')).toBe(true);
    expect(isAllowedRequestUrl('data:image/png;base64,AAAA')).toBe(true);
    expect(isAllowedRequestUrl('blob:app://bundle/1234')).toBe(true);

    // devtools:// allowed only in unpackaged builds
    expect(isAllowedRequestUrl('devtools://devtools/bundled/inspector.html', { isPackaged: false })).toBe(true);
    expect(isAllowedRequestUrl('devtools://devtools/bundled/inspector.html', { isPackaged: true })).toBe(false);
    expect(isAllowedRequestUrl('devtools://devtools/bundled/inspector.html')).toBe(false);

    // External hosts, file://, dev servers, websockets, and look-alikes are refused
    expect(isAllowedRequestUrl('https://example.com/script.js')).toBe(false);
    expect(isAllowedRequestUrl('http://localhost:5173/src/main.tsx', { isPackaged: false })).toBe(false);
    expect(isAllowedRequestUrl('ws://localhost:5173/', { isPackaged: false })).toBe(false);
    expect(isAllowedRequestUrl('file:///etc/passwd', { isPackaged: false })).toBe(false);
    expect(isAllowedRequestUrl('app://evil/index.html', { isPackaged: false })).toBe(false);
    expect(isAllowedRequestUrl('app://bundle.evil/index.html', { isPackaged: false })).toBe(false);
    expect(isAllowedRequestUrl('app://bundle@evil/index.html', { isPackaged: false })).toBe(false);
  });
});

describe('handleAppProtocolRequest', () => {
  it('serves files inside renderer dist with expected headers and defaults / to index.html', async () => {
    const distDir = await makeTempDir('gt-app-proto-');
    await fs.writeFile(path.join(distDir, 'index.html'), '<html>ok</html>', 'utf8');
    await fs.mkdir(path.join(distDir, 'assets'));
    await fs.writeFile(path.join(distDir, 'assets', 'app.js'), 'console.log(1);', 'utf8');

    const rootRes = await handleAppProtocolRequest(new Request('app://bundle/'), distDir);
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(rootRes.headers.get('Cache-Control')).toBe('no-store');
    expect(await rootRes.text()).toBe('<html>ok</html>');

    const jsRes = await handleAppProtocolRequest(new Request('app://bundle/assets/app.js'), distDir);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get('Content-Type')).toBe('text/javascript; charset=utf-8');
    expect(await jsRes.text()).toBe('console.log(1);');
  });

  it('refuses wrong hosts, missing files, null bytes, and paths escaping the app folder', async () => {
    const rootDir = await makeTempDir('gt-app-proto-escape-');
    const distDir = path.join(rootDir, 'renderer');
    await fs.mkdir(distDir);
    await fs.writeFile(path.join(distDir, 'index.html'), '<html>ok</html>', 'utf8');
    await fs.writeFile(path.join(rootDir, 'secret.txt'), 'TOP-SECRET', 'utf8');

    const wrongHost = await handleAppProtocolRequest(new Request('app://other/index.html'), distDir);
    expect(wrongHost.status).toBe(403);

    const missing = await handleAppProtocolRequest(new Request('app://bundle/missing.js'), distDir);
    expect(missing.status).toBe(404);

    const nullByte = await handleAppProtocolRequest(
      new Request('app://bundle/index.html%00.js'),
      distDir
    );
    expect(nullByte.status).toBe(403);

    // URL normalization resolves /%2e%2e/ inside the root so it cannot reach ../secret.txt
    const normalizedTraversal = await handleAppProtocolRequest(
      new Request('app://bundle/%2e%2e/secret.txt'),
      distDir
    );
    expect(normalizedTraversal.status).toBe(404);

    // Encoded slashes bypass URL normalization and are rejected by the path-escape check
    const encodedTraversal = await handleAppProtocolRequest(
      new Request('app://bundle/%2e%2e%2fsecret.txt'),
      distDir
    );
    expect(encodedTraversal.status).toBe(403);

    const encodedSlash = await handleAppProtocolRequest(
      new Request('app://bundle/..%2fsecret.txt'),
      distDir
    );
    expect(encodedSlash.status).toBe(403);

    // Symlink pointing outside renderer dist must also be refused when symlink creation is permitted
    const symlinkPath = path.join(distDir, 'link.txt');
    let symlinkCreated = false;
    try {
      await fs.symlink(path.join(rootDir, 'secret.txt'), symlinkPath);
      symlinkCreated = true;
    } catch {
      // Windows without Developer Mode may disallow symlinks
    }
    if (symlinkCreated) {
      const symlinkRes = await handleAppProtocolRequest(
        new Request('app://bundle/link.txt'),
        distDir
      );
      expect(symlinkRes.status).toBe(403);
    }
  });
});
