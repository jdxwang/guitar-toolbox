import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { LocalConfigSchema, type LocalConfig } from '../../core/schemas';
import { writeJsonAtomic } from './atomicWrite';

const CONFIG_FILENAME = 'config.json';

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

    try {
      const rawText = await fs.readFile(this.configPath, 'utf8');
      const parsed: unknown = JSON.parse(rawText);
      const result = LocalConfigSchema.safeParse(parsed);
      if (result.success) {
        this.cached = result.data;
        return this.cached;
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code !== 'ENOENT') {
        // Preserve corrupt local config for debugging before creating a fresh one
        const backupPath = `${this.configPath}.corrupt-${Date.now()}`;
        await fs.rename(this.configPath, backupPath).catch(() => {});
      }
    }

    const fresh: LocalConfig = LocalConfigSchema.parse({
      deviceId: crypto.randomUUID(),
      libraryPath: null,
      theme: 'light',
      volume: 0.8,
      songViewState: {},
    });
    await writeJsonAtomic(this.configPath, fresh);
    this.cached = fresh;
    return fresh;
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
