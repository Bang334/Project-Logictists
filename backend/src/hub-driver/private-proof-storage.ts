import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';

@Injectable()
export class PrivateDriverProofStorage {
  private readonly root: string;

  constructor(config: ConfigService) {
    this.root = resolve(config.get<string>('DRIVER_PROOF_STORAGE_ROOT') || join('.data', 'driver-package-proofs'));
  }

  private path(key: string) {
    if (!/^[0-9a-f-]{36}\.photo$/.test(key)) throw new Error('Invalid private object key');
    return join(this.root, key);
  }

  async write(key: string, bytes: Buffer) {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const file = await open(this.path(key), 'wx', 0o600);
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
  }

  read(key: string) {
    return readFile(this.path(key));
  }

  async remove(key: string) {
    try { await unlink(this.path(key)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}
