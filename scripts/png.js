import { deflateSync, inflateSync } from "node:zlib";

/**
 * Just enough PNG for screenshot comparison: decodes 8-bit greyscale, RGB and RGBA (with or
 * without alpha), non-interlaced, which covers every screenshot Chromium and Firefox write; encodes
 * RGBA for diff images. Pixels come back as RGBA, 4 bytes each.
 */

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export function decodePng(buffer) {
  if (!buffer.subarray(0, 8).equals(SIGNATURE)) throw new Error("Not a PNG file");
  let offset = 8;
  let header = null;
  const data = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], color: body[9], interlace: body[12] };
    else if (type === "IDAT") data.push(body);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  if (!header) throw new Error("PNG has no header");
  const channels = CHANNELS[header.color];
  if (header.depth !== 8 || !channels || header.interlace !== 0) throw new Error(`Unsupported PNG (depth ${header.depth}, colour type ${header.color}, interlace ${header.interlace})`);
  const { width, height } = header;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(data));
  const pixels = Buffer.alloc(width * height * 4);
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? line[i - channels] : 0;
      const up = previous[i];
      const upLeft = i >= channels ? previous[i - channels] : 0;
      if (filter === 1) line[i] = (line[i] + left) & 255;
      else if (filter === 2) line[i] = (line[i] + up) & 255;
      else if (filter === 3) line[i] = (line[i] + ((left + up) >> 1)) & 255;
      else if (filter === 4) line[i] = (line[i] + paeth(left, up, upLeft)) & 255;
    }
    for (let x = 0; x < width; x++) {
      const from = x * channels;
      const to = (y * width + x) * 4;
      const grey = channels <= 2;
      pixels[to] = line[from];
      pixels[to + 1] = grey ? line[from] : line[from + 1];
      pixels[to + 2] = grey ? line[from] : line[from + 2];
      pixels[to + 3] = channels === 4 ? line[from + 3] : channels === 2 ? line[from + 1] : 255;
    }
    previous = line;
  }
  return { width, height, pixels };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, body) {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, "ascii");
  body.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
  return out;
}

export function encodePng({ width, height, pixels }) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) pixels.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([SIGNATURE, chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/**
 * Counts pixels whose largest channel difference exceeds `tolerance` (0 to 255), and returns a
 * diff image: changed pixels red, the rest a faded copy of the baseline.
 */
export function comparePixels(a, b, { tolerance = 32 } = {}) {
  if (a.width !== b.width || a.height !== b.height) return { sameSize: false, changed: a.width * a.height, ratio: 1, diff: null };
  const diff = Buffer.alloc(a.pixels.length);
  let changed = 0;
  for (let i = 0; i < a.pixels.length; i += 4) {
    const delta = Math.max(Math.abs(a.pixels[i] - b.pixels[i]), Math.abs(a.pixels[i + 1] - b.pixels[i + 1]), Math.abs(a.pixels[i + 2] - b.pixels[i + 2]), Math.abs(a.pixels[i + 3] - b.pixels[i + 3]));
    if (delta > tolerance) {
      changed++;
      diff.set([255, 0, 0, 255], i);
    } else {
      const grey = 255 - ((255 - Math.round((a.pixels[i] + a.pixels[i + 1] + a.pixels[i + 2]) / 3)) >> 2);
      diff.set([grey, grey, grey, 255], i);
    }
  }
  return { sameSize: true, changed, ratio: changed / (a.width * a.height), diff: { width: a.width, height: a.height, pixels: diff } };
}
