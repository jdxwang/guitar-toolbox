import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { LocalConfigSchema, SafeIdSchema, type LocalConfig } from '../../core/schemas';
import { writeJsonAtomic } from './atomicWrite';

const CONFIG_FILENAME = 'config.json';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class LocalConfigStore {
  private readonly configPath: string;
  private cached: LocalConfig | null = null;
  private queue: Promise<void> = Promise.resolve();

  constructor(userDataDir: string) {
    this.configPath = path.join(userDataDir, CONFIG_FILENAME);
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  private async loadUnlocked(): Promise<LocalConfig> {
    if (this.cached) {
      return this.cached;
    }

    let rawText: string;
    try {
      rawText = await fs.readFile(this.configPath, 'utf8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code !== 'ENOENT') {
        // Do not treat read errors (e.g. EACCES, EIO) as corruption
        throw err;
      }
      const fresh = LocalConfigSchema.parse({ deviceId: crypto.randomUUID() });
      await writeJsonAtomic(this.configPath, fresh);
      this.cached = fresh;
      return fresh;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }

    if (!isPlainObject(parsed)) {
      // Preserve damaged JSON before resetting local config
      const backupPath = `${this.configPath}.corrupt-${Date.now()}`;
      await fs.rename(this.configPath, backupPath).catch(() => {});
      const fresh = LocalConfigSchema.parse({ deviceId: crypto.randomUUID() });
      await writeJsonAtomic(this.configPath, fresh);
      this.cached = fresh;
      return fresh;
    }

    const existingDeviceId = SafeIdSchema.safeParse(parsed.deviceId);
    const deviceId = existingDeviceId.success ? existingDeviceId.data : crypto.randomUUID();
    const config = LocalConfigSchema.parse({ ...parsed, deviceId });
    if (!existingDeviceId.success) {
      await writeJsonAtomic(this.configPath, config);
    }
    this.cached = config;
    return config;
  }

  load(): Promise<LocalConfig> {
    return this.enqueue(() => this.loadUnlocked());
  }

  update(updater: (current: LocalConfig) => LocalConfig): Promise<LocalConfig> {
    return this.enqueue(async () => {
      const current = await this.loadUnlocked();
      const next = LocalConfigSchema.parse(updater(current));
      await writeJsonAtomic(this.configPath, next);
      this.cached = next;
      return next;
    });
  }
}
