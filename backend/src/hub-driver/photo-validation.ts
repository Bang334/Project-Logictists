import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';

const pngMagic = Buffer.from('89504e470d0a1a0a', 'hex');

function validPng(bytes: Buffer) {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(pngMagic)) return false;
  let imageData = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + length + 12;
    if (end > bytes.length) return false;
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    if (offset === 8 && (type !== 'IHDR' || length !== 13 || bytes.readUInt32BE(offset + 8) === 0 || bytes.readUInt32BE(offset + 12) === 0)) return false;
    if (type === 'IDAT' && length > 0) imageData = true;
    if (type === 'IEND') return imageData && length === 0 && end === bytes.length;
    offset = end;
  }
  return false;
}

function validJpeg(bytes: Buffer) {
  if (bytes.length < 16 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return false;
  let frame = false;
  for (let offset = 2; offset + 4 < bytes.length;) {
    if (bytes[offset++] !== 0xff) return false;
    while (bytes[offset] === 0xff) offset++;
    if (offset + 3 >= bytes.length) return false;
    const marker = bytes[offset++];
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length >= bytes.length - 2) return false;
    if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 11 && bytes.readUInt16BE(offset + 3) && bytes.readUInt16BE(offset + 5)) frame = true;
    if (marker === 0xda) return frame && length >= 8;
    offset += length;
  }
  return false;
}

export function verifyPhoto(bytes: Buffer, claim: { size: number; mime: string; sha256: string }, maxBytes: number) {
  const { mime } = claim;
  if (claim.size !== bytes.length || bytes.length > maxBytes ||
      !(mime === 'image/jpeg' ? validJpeg(bytes) : mime === 'image/png' && validPng(bytes))) {
    throw new BadRequestException({ code: 'INVALID_PHOTO_BYTES' });
  }
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (claim.sha256 !== digest) throw new BadRequestException({ code: 'PHOTO_HASH_MISMATCH' });
  return { sha256: digest, size: bytes.length, mime };
}
