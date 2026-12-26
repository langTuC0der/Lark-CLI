import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

/** Persisted local session metadata stored in `~/.plark/config.json`. */
export interface PlarkConfig {
  tenantOrigin: string;
  userName?: string;
  updatedAt: string;
}

export interface PlarkPaths {
  rootDir: string;
  profileDir: string;
  configPath: string;
  daemonPath: string;
}

/** Manages `~/.plark/` directory permissions and persisted configuration files. */
export class ConfigStore {
  private readonly rootDir: string;

  constructor(rootDir = path.join(os.homedir(), '.plark')) {
    this.rootDir = rootDir;
  }

  getPaths(): PlarkPaths {
    return {
      rootDir: this.rootDir,
      profileDir: path.join(this.rootDir, 'profile'),
      configPath: path.join(this.rootDir, 'config.json'),
      daemonPath: path.join(this.rootDir, 'daemon.json'),
    };
  }

  async ensureDir(): Promise<void> {
    await fs.mkdir(this.rootDir, { recursive: true, mode: 0o700 });
    await fs.chmod(this.rootDir, 0o700);
  }

  async loadConfig(): Promise<PlarkConfig | null> {
    const { configPath } = this.getPaths();
    try {
      const raw = await fs.readFile(configPath, 'utf8');
      return JSON.parse(raw) as PlarkConfig;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async saveConfig(cfg: PlarkConfig): Promise<void> {
    await this.ensureDir();
    const { configPath } = this.getPaths();
    await fs.writeFile(configPath, JSON.stringify(cfg, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });
    await fs.chmod(configPath, 0o600);
  }

  async clearAll(): Promise<void> {
    await fs.rm(this.rootDir, { recursive: true, force: true });
  }
}
