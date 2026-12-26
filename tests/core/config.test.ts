import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ConfigStore, type PlarkConfig } from '../../src/core/config.js';

describe('ConfigStore', () => {
  let baseTmpDir: string;
  let rootDir: string;

  beforeEach(async () => {
    baseTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'plark-cfg-'));
    rootDir = path.join(baseTmpDir, '.plark');
  });

  afterEach(async () => {
    await fs.rm(baseTmpDir, { recursive: true, force: true });
  });

  it('returns expected paths under rootDir', () => {
    const store = new ConfigStore(rootDir);
    expect(store.getPaths()).toEqual({
      rootDir,
      profileDir: path.join(rootDir, 'profile'),
      configPath: path.join(rootDir, 'config.json'),
      daemonPath: path.join(rootDir, 'daemon.json'),
    });
  });

  it('creates rootDir with 0700 permissions on ensureDir()', async () => {
    const store = new ConfigStore(rootDir);
    await store.ensureDir();

    const stat = await fs.stat(rootDir);
    expect(stat.mode & 0o777).toBe(0o700);
  });

  it('returns null when config does not exist', async () => {
    const store = new ConfigStore(rootDir);
    await expect(store.loadConfig()).resolves.toBeNull();
  });

  it('persists and loads PlarkConfig, and clearAll() removes rootDir', async () => {
    const store = new ConfigStore(rootDir);
    const cfg: PlarkConfig = {
      tenantOrigin: 'https://acme.larksuite.com',
      userName: 'Alice',
      updatedAt: '2026-12-26T00:00:00.000Z',
    };

    await store.saveConfig(cfg);
    await expect(store.loadConfig()).resolves.toEqual(cfg);

    const rootStat = await fs.stat(rootDir);
    expect(rootStat.mode & 0o777).toBe(0o700);

    await store.clearAll();
    await expect(fs.stat(rootDir)).rejects.toThrow();
    await expect(store.loadConfig()).resolves.toBeNull();
  });
});
