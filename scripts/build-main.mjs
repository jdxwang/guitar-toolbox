import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';

function getShortCommit() {
  try {
    const out = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

const isRelease = process.env.GITHUB_REF_TYPE === 'tag';
const buildInfo = {
  isRelease,
  commit: isRelease ? null : getShortCommit(),
};

await build({
  entryPoints: ['src/main/index.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  external: ['electron'],
  outfile: 'dist/main/index.js',
  define: {
    __APP_BUILD_INFO__: JSON.stringify(buildInfo),
  },
});

await build({
  entryPoints: ['src/main/storage/pdfPageCountWorker.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  external: ['electron', 'pdfjs-dist'],
  outfile: 'dist/main/pdfPageCountWorker.js',
});
