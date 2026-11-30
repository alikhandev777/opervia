import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join, normalize, sep } from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config/app-config.ts';

/**
 * Object storage port (spec §1: S3-compatible storage; MinIO locally). This development adapter
 * writes to a local directory with the same key semantics, so an S3 adapter can replace it without
 * touching feature code. Keys are generated server-side; clients never supply paths or URLs.
 */
@Injectable()
export class ObjectStorageService {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  /** Checks the mounted media directory, not just database connectivity. */
  async checkReady(): Promise<void> {
    await mkdir(this.config.mediaStorageDir, { recursive: true });
    await access(this.config.mediaStorageDir, constants.R_OK | constants.W_OK | constants.X_OK);
  }

  private pathFor(key: string): string {
    if (!/^[a-z0-9/_.-]{10,200}$/.test(key) || key.includes('..'))
      throw new Error('invalid storage key');
    const full = normalize(join(this.config.mediaStorageDir, key));
    if (!full.startsWith(normalize(this.config.mediaStorageDir) + sep))
      throw new Error('invalid storage key');
    return full;
  }

  async put(key: string, bytes: Buffer): Promise<void> {
    const target = this.pathFor(key);
    await mkdir(dirname(target), { recursive: true });
    const temp = `${target}.${process.pid}.tmp`;
    await writeFile(temp, bytes, { flag: 'wx' });
    await rename(temp, target);
  }

  get(key: string): Promise<Buffer> {
    return readFile(this.pathFor(key));
  }

  async remove(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }
}

/** Detects the real image type from magic bytes (never trust the declared header alone). */
export function sniffImageType(bytes: Buffer): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return 'image/jpeg';
  if (
    bytes.length >= 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

/** Reads pixel dimensions for PNG/JPEG/WebP headers (no decoding); null if unknown. */
export function imageDimensions(
  bytes: Buffer,
  type: string,
): { width: number; height: number } | null {
  try {
    if (type === 'image/png')
      return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    if (type === 'image/webp' && bytes.toString('ascii', 12, 16) === 'VP8X') {
      return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
    }
    if (type === 'image/jpeg') {
      let offset = 2;
      while (offset + 9 < bytes.length) {
        if (bytes[offset] !== 0xff) return null;
        const marker = bytes[offset + 1] as number;
        const length = bytes.readUInt16BE(offset + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
        }
        offset += 2 + length;
      }
    }
  } catch {
    return null;
  }
  return null;
}
