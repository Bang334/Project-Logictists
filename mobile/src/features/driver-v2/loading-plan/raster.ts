type Point = { x: number; y: number };
type Color = readonly [number, number, number];
const base64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function createRaster(width: number, height: number, background: Color) {
  const stride = width * 3 + 1; // PNG filter byte at the start of each RGB row.
  const pixels = new Uint8Array(stride * height);
  function write(x: number, y: number, color: Color) {
    const offset = y * stride + x * 3 + 1;
    pixels[offset] = color[0];
    pixels[offset + 1] = color[1];
    pixels[offset + 2] = color[2];
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) write(x, y, background);
  }
  return {
    fill(points: readonly Point[], color: Color) {
      const minY = Math.max(0, Math.ceil(Math.min(...points.map(point => point.y)) - 0.5));
      const maxY = Math.min(height, Math.ceil(Math.max(...points.map(point => point.y)) - 0.5));
      for (let y = minY; y < maxY; y++) {
        let left = Infinity;
        let right = -Infinity;
        const row = y + 0.5;
        for (let i = 0; i < points.length; i++) {
          const a = points[i];
          const b = points[(i + 1) % points.length];
          if ((a.y <= row && row < b.y) || (b.y <= row && row < a.y)) {
            const x = a.x + (b.x - a.x) * ((row - a.y) / (b.y - a.y));
            left = Math.min(left, x);
            right = Math.max(right, x);
          }
        }
        const limit = Math.min(width, Math.ceil(right - 0.5));
        for (let x = Math.max(0, Math.ceil(left - 0.5)); x < limit; x++) write(x, y, color);
      }
    },
    line(a: Point, b: Point, color: Color) {
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y))));
      for (let i = 0; i <= steps; i++) {
        const x = Math.round(a.x + (b.x - a.x) * i / steps);
        const y = Math.round(a.y + (b.y - a.y) * i / steps);
        if (x >= 0 && x < width && y >= 0 && y < height) write(x, y, color);
      }
    },
    png() { return encodeRgb(width, height, pixels); },
  };
}
const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = ((value & 1) ? 0xedb88320 : 0) ^ (value >>> 1);
  return value;
});

function pngChunk(type: string, data: Uint8Array) {
  const out = new Uint8Array(data.length + 12);
  out.set(u32(data.length));
  out.set([...type].map(char => char.charCodeAt(0)), 4);
  out.set(data, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < out.length - 4; i++) crc = crcTable[(crc ^ out[i]) & 255] ^ (crc >>> 8);
  out.set(u32(crc ^ 0xffffffff), out.length - 4);
  return out;
}

// PNG zlib stream with stored DEFLATE blocks. The bounded raster needs no codec dependency.
function storedZlib(input: Uint8Array) {
  const blockSize = 65535;
  const out = new Uint8Array(input.length + Math.ceil(input.length / blockSize) * 5 + 6);
  out.set([0x78, 0x01]);
  let cursor = 2;
  let a = 1;
  let b = 0;
  for (let start = 0; start < input.length; start += blockSize) {
    const data = input.subarray(start, start + blockSize);
    const size = data.length;
    out.set([start + size === input.length ? 1 : 0, size & 255, size >>> 8,
      (~size) & 255, ((~size) >>> 8) & 255], cursor);
    out.set(data, cursor + 5);
    cursor += size + 5;
    for (const value of data) {
      a = (a + value) % 65521;
      b = (b + a) % 65521;
    }
  }
  out.set(u32((b << 16) | a), cursor);
  return out;
}

function encodeRgb(width: number, height: number, pixels: Uint8Array) {
  const chunks = [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    pngChunk("IHDR", Uint8Array.of(...u32(width), ...u32(height), 8, 2, 0, 0, 0)),
    pngChunk("IDAT", storedZlib(pixels)), pngChunk("IEND", new Uint8Array())];
  const bytes = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  // Hermes and the Jest environment both expose the standard base64 function.
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 8190) {
    const slice = bytes.subarray(i, i + 8190);
    const encoded = typeof btoa === "function" ? btoa(String.fromCharCode(...slice)) : encodeBase64(slice);
    parts.push(encoded);
  }
  return "data:image/png;base64," + parts.join("");
}

function encodeBase64(bytes: Uint8Array) {
  let result = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    result += base64[a >>> 2] + base64[((a & 3) << 4) | (b >>> 4)] +
      (i + 1 < bytes.length ? base64[((b & 15) << 2) | (c >>> 6)] : "=") +
      (i + 2 < bytes.length ? base64[c & 63] : "=");
  }
  return result;
}
