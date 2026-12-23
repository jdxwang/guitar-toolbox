import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';

export function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export async function getPdfPageCount(filePath: string): Promise<number> {
  const bytes = await fsPromises.readFile(filePath);
  if (bytes.byteLength === 0) {
    throw new Error('The selected PDF file is empty.');
  }

  try {
    const doc = await PDFDocument.load(bytes, {
      ignoreEncryption: true,
      updateMetadata: false,
    });
    const count = doc.getPageCount();
    if (count < 1) {
      throw new Error('The selected PDF has no pages.');
    }
    return count;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not read PDF file: ${detail}`, { cause: err });
  }
}
