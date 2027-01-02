import fs from 'node:fs/promises';
import path from 'node:path';

export const APP_ORIGIN = 'app://bundle';
export const APP_ENTRY_URL = `${APP_ORIGIN}/index.html`;

export function getMimeTypeForAsset(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.wasm':
      return 'application/wasm';
    case '.json':
    case '.map':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.woff2':
      return 'font/woff2';
    case '.woff':
      return 'font/woff';
    case '.ttf':
      return 'font/ttf';
    case '.otf':
      return 'font/otf';
    default:
      return 'application/octet-stream';
  }
}

export async function handleAppProtocolRequest(
  request: Request,
  rendererDistDir: string
): Promise<Response> {
  try {
    const parsed = new URL(request.url);
    if (parsed.protocol !== 'app:' || parsed.hostname !== 'bundle') {
      return new Response('Forbidden', { status: 403 });
    }
    const decodedPath = decodeURIComponent(parsed.pathname);
    if (decodedPath.includes('\0')) {
      return new Response('Forbidden', { status: 403 });
    }
    const trimmed = decodedPath.replace(/^\/+/, '') || 'index.html';
    const candidate = path.resolve(rendererDistDir, trimmed);
    const realDistRoot = await fs.realpath(rendererDistDir);
    let realTarget: string;
    try {
      realTarget = await fs.realpath(candidate);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') {
        return new Response('Not Found', { status: 404 });
      }
      return new Response('Forbidden', { status: 403 });
    }
    const rel = path.relative(realDistRoot, realTarget);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
      return new Response('Forbidden', { status: 403 });
    }
    const bytes = await fs.readFile(realTarget);
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': getMimeTypeForAsset(realTarget),
        'Cache-Control': 'no-store',
      },
    });
  } catch {
    return new Response('Bad Request', { status: 400 });
  }
}

export function isAllowedNavigationUrl(targetUrl: string): boolean {
  return (
    targetUrl === APP_ENTRY_URL ||
    targetUrl.startsWith(`${APP_ENTRY_URL}#`) ||
    targetUrl.startsWith(`${APP_ENTRY_URL}?`)
  );
}

export function isAllowedAppUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'app:' && parsed.hostname === 'bundle';
  } catch {
    return false;
  }
}

export function isAllowedRequestUrl(
  url: string,
  options?: { isPackaged?: boolean }
): boolean {
  if (url.startsWith('data:') || url.startsWith('blob:')) {
    return true;
  }
  if (url.startsWith('app://')) {
    return isAllowedAppUrl(url);
  }
  const isPackaged = options?.isPackaged ?? true;
  if (!isPackaged && url.startsWith('devtools://')) {
    return true;
  }
  return false;
}
