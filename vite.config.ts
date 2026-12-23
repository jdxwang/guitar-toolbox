import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';

const PDFJS_ASSET_DIRS = ['wasm', 'cmaps', 'standard_fonts'] as const;

function copyPdfjsAssets(): Plugin {
  const pdfjsRoot = path.resolve(__dirname, 'node_modules/pdfjs-dist');
  const outRoot = path.resolve(__dirname, 'dist/renderer/pdfjs');

  return {
    name: 'copy-pdfjs-assets',
    closeBundle() {
      for (const dir of PDFJS_ASSET_DIRS) {
        const src = path.join(pdfjsRoot, dir);
        const dest = path.join(outRoot, dir);
        if (fs.existsSync(src)) {
          fs.cpSync(src, dest, { recursive: true, force: true });
        }
      }
    },
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        const rawUrl = (req.url ?? '').split('?')[0] ?? '';
        const cleaned = rawUrl.replace(/^\/+/, '');
        const [firstSeg] = cleaned.split('/');
        if (!firstSeg || !PDFJS_ASSET_DIRS.includes(firstSeg as (typeof PDFJS_ASSET_DIRS)[number])) {
          next();
          return;
        }
        const resolved = path.resolve(pdfjsRoot, cleaned);
        if (!resolved.startsWith(pdfjsRoot + path.sep) || !fs.existsSync(resolved)) {
          next();
          return;
        }
        if (resolved.endsWith('.wasm')) {
          res.setHeader('Content-Type', 'application/wasm');
        } else if (resolved.endsWith('.js') || resolved.endsWith('.mjs')) {
          res.setHeader('Content-Type', 'application/javascript');
        }
        fs.createReadStream(resolved).pipe(res);
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), copyPdfjsAssets()],
  root: path.resolve(__dirname, 'src/renderer'),
  base: './',
  build: {
    outDir: path.resolve(__dirname, 'dist/renderer'),
    emptyOutDir: true,
    sourcemap: true,
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
