import { _electron as electron, expect, test } from '@playwright/test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('Window size survives closing the window, and a second launch reuses the running app', async () => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-lifecycle-e2e-'));
  const userData = path.join(tmpRoot, 'userData');
  const env = {
    ...process.env,
    GUITAR_TOOLBOX_USER_DATA: userData,
    GUITAR_TOOLBOX_ALLOW_TEST_IPC: '1',
  };

  const app = await electron.launch({ args: [path.resolve('.')], env });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');

    // A second copy sharing the same data must exit by itself
    const electronPath = await app.evaluate(() => process.execPath);
    const second = spawn(electronPath, [path.resolve('.')], { env, stdio: 'ignore' });
    try {
      await once(second, 'exit', { signal: AbortSignal.timeout(15_000) });
    } finally {
      second.kill();
    }
    expect(app.windows()).toHaveLength(1);

    // macOS shrinks windows that don't fit the screen (as on CI), so read back the real size
    const resized = await app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]!;
      win.setBounds({ x: 60, y: 60, width: 1111, height: 777 });
      await new Promise((resolve) => setTimeout(resolve, 200));
      const { width, height } = win.getNormalBounds();
      return { width, height };
    });
    expect(resized.width).toBe(1111);

    const processExit = once(app.process(), 'exit');
    await app.evaluate(({ app: electronApp, BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]!;
      // Closing the last window quits on Windows; macOS needs an explicit quit
      setTimeout(() => (process.platform === 'darwin' ? electronApp.quit() : win.close()), 200);
    });
    await processExit;

    const config = JSON.parse(await fs.readFile(path.join(userData, 'config.json'), 'utf8'));
    expect(config.windowBounds).toMatchObject({ ...resized, isMaximized: false });
    expect((await fs.readdir(userData)).filter((name) => name.startsWith('.tmp-'))).toEqual([]);
  } finally {
    await app.close().catch(() => {});
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('On macOS, a second launch reopens the window after it was closed', async () => {
  test.skip(process.platform !== 'darwin', 'Closing the last window quits the app elsewhere');
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gt-relaunch-e2e-'));
  const env = {
    ...process.env,
    GUITAR_TOOLBOX_USER_DATA: path.join(tmpRoot, 'userData'),
    GUITAR_TOOLBOX_ALLOW_TEST_IPC: '1',
  };

  const app = await electron.launch({ args: [path.resolve('.')], env });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    const electronPath = await app.evaluate(() => process.execPath);
    const windowCount = () =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
    await expect.poll(windowCount).toBe(0);

    // Two launches in quick succession must still produce only one window
    const launches = [1, 2].map(() =>
      spawn(electronPath, [path.resolve('.')], { env, stdio: 'ignore' })
    );
    try {
      await Promise.all(
        launches.map((child) => once(child, 'exit', { signal: AbortSignal.timeout(15_000) }))
      );
    } finally {
      launches.forEach((child) => child.kill());
    }

    await expect
      .poll(() =>
        app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().map((win) => win.isVisible())
        )
      )
      .toEqual([true]);
  } finally {
    await app.close().catch(() => {});
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});
