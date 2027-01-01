/**
 * Concrete local adapters for the desktop profile. Storage is confined to a
 * root directory with atomic writes; secrets are read from the injected
 * environment map and never logged or serialized.
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface StorageProviderLike {
  put(key: string, data: Uint8Array | Buffer, contentType?: string): Promise<{ key: string; bytes: number; sha256: string }>;
  get(key: string): Promise<Uint8Array | null>;
  delete(key: string): Promise<boolean>;
}

export interface SecretProviderLike {
  get(name: string): Promise<string | null>;
  has(name: string): Promise<boolean>;
}

export class LocalFileStorageProvider implements StorageProviderLike {
  readonly root: string;

  constructor(rootDir: string) {
    if (!rootDir || !rootDir.trim()) throw new Error("storage_root_required");
    this.root = path.resolve(rootDir);
  }

  #resolveKey(key: string): string {
    if (!key || !key.trim()) throw new Error("storage_key_required");
    const normalized = key.replaceAll("\\", "/");
    if (normalized.startsWith("/") || normalized.split("/").some((part) => part === ".." || part === "" || part === ".")) {
      throw new Error("storage_key_unsafe");
    }
    const target = path.resolve(this.root, normalized);
    if (!target.startsWith(`${this.root}${path.sep}`)) throw new Error("storage_key_unsafe");
    return target;
  }

  async put(key: string, data: Uint8Array | Buffer, _contentType?: string): Promise<{ key: string; bytes: number; sha256: string }> {
    const target = this.#resolveKey(key);
    const bytes = Buffer.from(data);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const temp = `${target}.tmp-${process.pid}-${randomUUID()}`;
    try {
      fs.writeFileSync(temp, bytes, { mode: 0o600 });
      fs.renameSync(temp, target);
    } catch (error) {
      fs.rmSync(temp, { force: true });
      throw error;
    }
    return { key, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  }

  async get(key: string): Promise<Uint8Array | null> {
    const target = this.#resolveKey(key);
    try {
      return new Uint8Array(fs.readFileSync(target));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async delete(key: string): Promise<boolean> {
    const target = this.#resolveKey(key);
    try {
      fs.unlinkSync(target);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }
}

export class EnvSecretProvider implements SecretProviderLike {
  #env: Record<string, string | undefined>;

  constructor(env: Record<string, string | undefined> = process.env) {
    this.#env = env;
  }

  async get(name: string): Promise<string | null> {
    if (!/^[A-Z][A-Z0-9_]*$/.test(name)) return null;
    const value = this.#env[name];
    return typeof value === "string" && value.length > 0 ? value : null;
  }

  async has(name: string): Promise<boolean> {
    return (await this.get(name)) !== null;
  }
}

/** Convenience: builds the local adapters for a desktop/profile root directory. */
export function createLocalProfileAdapters(options: { storageRoot: string; env?: Record<string, string | undefined> }): {
  storage: LocalFileStorageProvider;
  secrets: EnvSecretProvider;
} {
  return { storage: new LocalFileStorageProvider(options.storageRoot), secrets: new EnvSecretProvider(options.env) };
}
