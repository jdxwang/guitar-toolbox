import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    // PDF imports start a child process that loads pdf-lib and sometimes pdf.js, which can take
    // over 5s on a cold CI runner. Stay above the app's own limits (30s read + 15s parse) so a
    // real hang fails with the app's error instead of a generic test timeout.
    testTimeout: 60_000,
  },
});
