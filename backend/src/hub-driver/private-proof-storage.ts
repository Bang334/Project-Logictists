import { StorageClient } from '@supabase/storage-js';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';

@Injectable()
export class PrivateDriverProofStorage {
  private readonly root: string;

  private readonly remote?: StorageClient;
  private readonly bucket = 'driver-proofs';

  constructor(config: ConfigService) {
    const url = config.get<string>('DRIVER_PROOF_SUPABASE_URL');
    const key = config.get<string>('DRIVER_PROOF_SUPABASE_KEY');
    if (url || key) {
      if (!url || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url) || !key) throw new Error('Invalid private proof storage configuration');
      this.remote = new StorageClient(url + '/storage/v1', { apikey: key,
        ...(key.startsWith('sb_secret_') ? {} : { Authorization: 'Bearer ' + key }) },
        (input, init) => fetch(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(4000) }));
    }
    this.root = resolve(config.get<string>('DRIVER_PROOF_STORAGE_ROOT') || join('.data', 'driver-package-proofs'));
  }

  private path(key: string) {
    if (!/^[0-9a-f-]{36}\.photo$/.test(key)) throw new Error('Invalid private object key');
    return join(this.root, key);
  }

  private async bucketClient(client: StorageClient) {
    const result = await client.getBucket(this.bucket);
    if (result.error || result.data.public !== false) throw this.unavailable();
    return client.from(this.bucket);
  }

  private unavailable() {
    return new ServiceUnavailableException({ code: 'DRIVER_PROOF_UNAVAILABLE' });
  }

  async write(key: string, bytes: Buffer) {
    this.path(key);
    if (this.remote) {
      const bucket = await this.bucketClient(this.remote);
      const { error } = await bucket.upload(key, bytes, { upsert: false, cacheControl: '0',
        contentType: bytes[0] === 0x89 ? 'image/png' : 'image/jpeg' });
      if (error) throw this.unavailable();
      return;
    }
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const file = await open(this.path(key), 'wx', 0o600);
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
  }

  async read(key: string) {
    const local = this.path(key);
    try {
      if (this.remote) {
        const bucket = await this.bucketClient(this.remote);
        const { data, error } = await bucket.download(key);
        if (!error) return Buffer.from(await data.arrayBuffer());
        // Older uploads may still exist only on the original host.
      }
      return await readFile(local);
    } catch {
      throw this.unavailable();
    }
  }

  async remove(key: string) {
    this.path(key);
    if (this.remote) {
      const { error } = await (await this.bucketClient(this.remote)).remove([key]);
      if (error) throw this.unavailable();
      return;
    }
    try { await unlink(this.path(key)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}
