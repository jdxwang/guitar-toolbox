import { _electron as electron, type ElectronApplication } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument, rgb } from 'pdf-lib';

export interface LaunchAppOptions {
  allowTestIpc?: boolean;
  env?: NodeJS.ProcessEnv;
}

export function launchApp(
  userData: string,
  options: LaunchAppOptions = {}
): Promise<ElectronApplication> {
  const { allowTestIpc = true, env } = options;
  const mergedEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries({ ...process.env, ...env })) {
    if (value !== undefined) {
      mergedEnv[key] = value;
    }
  }
  mergedEnv.GUITAR_TOOLBOX_USER_DATA = userData;
  if (allowTestIpc) {
    mergedEnv.GUITAR_TOOLBOX_ALLOW_TEST_IPC = '1';
  } else {
    delete mergedEnv.GUITAR_TOOLBOX_ALLOW_TEST_IPC;
  }
  return electron.launch({
    args: [path.resolve('.')],
    env: mergedEnv,
  });
}

export interface CreateTestPdfOptions {
  label?: string;
  size?: [number, number];
}

export async function createTestPdf(
  filePath: string,
  pageCount: number,
  options: CreateTestPdfOptions = {}
): Promise<void> {
  const { label = 'Page', size = [595, 842] } = options;
  const [width, height] = size;
  const doc = await PDFDocument.create();
  for (let i = 0; i < pageCount; i += 1) {
    const page = doc.addPage([width, height]);
    page.drawText(`${label} ${i + 1}`, {
      x: 40,
      y: height - 62,
      size: 20,
      color: rgb(0.1, 0.1, 0.1),
    });
  }
  await fs.writeFile(filePath, await doc.save());
}
