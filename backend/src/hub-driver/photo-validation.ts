import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';

export function verifyPhoto(bytes: Buffer, claim: { size: number; mime: string; sha256: string }, maxBytes: number) {
  const jpeg = bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const mime = jpeg ? 'image/jpeg' : png ? 'image/png' : null;
  if (!mime || claim.mime !== mime || claim.size !== bytes.length || bytes.length > maxBytes) {
    throw new BadRequestException({ code: 'INVALID_PHOTO_BYTES' });
  }
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (claim.sha256 !== digest) throw new BadRequestException({ code: 'PHOTO_HASH_MISMATCH' });
  return { sha256: digest, size: bytes.length, mime };
}
