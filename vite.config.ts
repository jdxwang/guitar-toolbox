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
});
