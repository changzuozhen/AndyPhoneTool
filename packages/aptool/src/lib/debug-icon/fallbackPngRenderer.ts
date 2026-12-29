/**
 * Pure Node.js fallback PNG renderer (zero external binaries/dependencies).
 * Used on Linux/Windows or when APTOOL_ICON_RENDERER=fallback is selected.
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type RenderOutputKind =
  | 'legacy'
  | 'adaptive-background'
  | 'adaptive-foreground'
  | 'adaptive-monochrome';

export type RenderOutputSpec = {
  path: string;
  size: number;
  kind: RenderOutputKind;
};

export type RenderRequest = {
  variant: 'debug' | 'release';
  configuration: 'D' | 'R';
  dirty: boolean;
  dirtyCount: number;
  noteHighlighted: boolean;
  packageLabel: { prefix: string; suffix: string };
  bodyLines: [string, string, string, string, string];
  outputs: RenderOutputSpec[];
};

type RGBA = [number, number, number, number];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  const crcInput = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width: number, height: number, pixels: Uint8Array, hasAlpha: boolean): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = hasAlpha ? 6 : 2; // RGBA vs RGB (no alpha)
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const channels = hasAlpha ? 4 : 3;
  const stride = width * channels + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter type None
    for (let x = 0; x < width; x += 1) {
      const src = (y * width + x) * 4;
      const dst = rowStart + 1 + x * channels;
      raw[dst] = pixels[src]!;
      raw[dst + 1] = pixels[src + 1]!;
      raw[dst + 2] = pixels[src + 2]!;
      if (hasAlpha) {
        raw[dst + 3] = pixels[src + 3]!;
      }
    }
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', deflateSync(raw, { level: 6 })),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Compact 5x7 bitmap font (each row is 5 bits, MSB on the left)
const GLYPHS: Record<string, string[]> = {
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '_': ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '#': ['01010', '01010', '11111', '01010', '11111', '01010', '01010'],
  '*': ['00000', '10101', '01110', '11111', '01110', '10101', '00000'],
  '~': ['00000', '00000', '01001', '10110', '00000', '00000', '00000'],
  '^': ['00100', '01110', '10101', '00100', '00100', '00100', '00000'],
  'v': ['00000', '00000', '10001', '10001', '10001', '01010', '00100'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  'A': ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  'B': ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  'C': ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  'D': ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  'E': ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  'F': ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  'G': ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  'H': ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  'I': ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  'J': ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  'K': ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  'L': ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  'M': ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  'N': ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  'O': ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  'P': ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  'Q': ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  'R': ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  'S': ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  'T': ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  'U': ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  'V': ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  'W': ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  'X': ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  'Y': ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  'Z': ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
};

function toAsciiLabel(text: string): string {
  return text
    .replaceAll('调', 'DBG')
    .replaceAll('离', 'REL')
    .replaceAll('真机', 'DEV')
    .replaceAll('模拟', 'SIM')
    .replaceAll('预览', 'PRV')
    .replaceAll('离线JS', 'OFFLINE')
    .replaceAll('独立包', 'SOLO')
    .replaceAll('·', '-')
    .replaceAll('↑', '^')
    .replaceAll('↓', 'v')
    .replace(/[^\x20-\x7e]/g, '');
}

function setPixel(buf: Uint8Array, width: number, height: number, x: number, y: number, color: RGBA, clear = false): void {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || iy < 0 || ix >= width || iy >= height) return;
  const idx = (iy * width + ix) * 4;
  if (clear) {
    buf[idx] = 0;
    buf[idx + 1] = 0;
    buf[idx + 2] = 0;
    buf[idx + 3] = 0;
    return;
  }
  const srcA = color[3] / 255;
  if (srcA <= 0) return;
  const dstA = buf[idx + 3]! / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  buf[idx] = Math.round((color[0] * srcA + buf[idx]! * dstA * (1 - srcA)) / outA);
  buf[idx + 1] = Math.round((color[1] * srcA + buf[idx + 1]! * dstA * (1 - srcA)) / outA);
  buf[idx + 2] = Math.round((color[2] * srcA + buf[idx + 2]! * dstA * (1 - srcA)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

function fillRect(buf: Uint8Array, size: number, x0: number, y0: number, w: number, h: number, color: RGBA): void {
  const startX = Math.max(0, Math.floor(x0));
  const startY = Math.max(0, Math.floor(y0));
  const endX = Math.min(size, Math.ceil(x0 + w));
  const endY = Math.min(size, Math.ceil(y0 + h));
  for (let y = startY; y < endY; y += 1) {
    for (let x = startX; x < endX; x += 1) {
      setPixel(buf, size, size, x, y, color);
    }
  }
}

function drawCircle(
  buf: Uint8Array,
  size: number,
  cx: number,
  cy: number,
  radius: number,
  color: RGBA,
  strokeWidth = 0,
): void {
  const minX = Math.max(0, Math.floor(cx - radius - strokeWidth));
  const maxX = Math.min(size - 1, Math.ceil(cx + radius + strokeWidth));
  const minY = Math.max(0, Math.floor(cy - radius - strokeWidth));
  const maxY = Math.min(size - 1, Math.ceil(cy + radius + strokeWidth));
  const inner = Math.max(0, radius - strokeWidth);
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (strokeWidth > 0) {
        if (dist <= radius && dist >= inner) {
          setPixel(buf, size, size, x, y, color);
        }
      } else if (dist <= radius) {
        setPixel(buf, size, size, x, y, color);
      }
    }
  }
}

function drawRoundedRect(
  buf: Uint8Array,
  size: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  r: number,
  color: RGBA,
): void {
  const startX = Math.max(0, Math.floor(x0));
  const startY = Math.max(0, Math.floor(y0));
  const endX = Math.min(size, Math.ceil(x0 + w));
  const endY = Math.min(size, Math.ceil(y0 + h));
  for (let y = startY; y < endY; y += 1) {
    for (let x = startX; x < endX; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      const cx = Math.max(x0 + r, Math.min(x0 + w - r, px));
      const cy = Math.max(y0 + r, Math.min(y0 + h - r, py));
      if (Math.hypot(px - cx, py - cy) <= r) {
        setPixel(buf, size, size, x, y, color);
      }
    }
  }
}

function drawBitmapText(
  buf: Uint8Array,
  size: number,
  text: string,
  centerX: number,
  centerY: number,
  maxWidth: number,
  targetPixelHeight: number,
  color: RGBA,
  clear = false,
): void {
  const clean = toAsciiLabel(text).toUpperCase();
  if (!clean) return;
  const cols = clean.length * 6 - 1;
  const scaleByHeight = Math.max(1, Math.floor(targetPixelHeight / 7));
  const scaleByWidth = Math.max(1, Math.floor(maxWidth / Math.max(1, cols)));
  const scale = Math.max(1, Math.min(scaleByHeight, scaleByWidth));
  const totalW = cols * scale;
  const totalH = 7 * scale;
  const startX = Math.round(centerX - totalW / 2);
  const startY = Math.round(centerY - totalH / 2);

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]!;
    const glyph = GLYPHS[ch] ?? GLYPHS[' ']!;
    const gx = startX + i * 6 * scale;
    for (let row = 0; row < 7; row += 1) {
      const bits = glyph[row]!;
      for (let col = 0; col < 5; col += 1) {
        if (bits[col] === '1') {
          for (let sy = 0; sy < scale; sy += 1) {
            for (let sx = 0; sx < scale; sx += 1) {
              setPixel(buf, size, size, gx + col * scale + sx, startY + row * scale + sy, color, clear);
            }
          }
        }
      }
    }
  }
}

export function renderFallbackPng(request: RenderRequest, output: RenderOutputSpec): Buffer {
  const size = output.size;
  const pixels = new Uint8Array(size * size * 4);
  const isDebug = request.configuration === 'D';
  const isLegacy = output.kind === 'legacy';
  const isAdaptiveBg = output.kind === 'adaptive-background';
  const isAdaptiveFg = output.kind === 'adaptive-foreground';
  const isMono = output.kind === 'adaptive-monochrome';
  const hasAlpha = isAdaptiveFg || isMono;

  const bg: RGBA = isDebug ? [11, 18, 32, 255] : [11, 23, 20, 255];
  const accent: RGBA = isDebug ? [77, 163, 255, 255] : [52, 211, 153, 255];
  const bandColor: RGBA = isDebug ? [77, 163, 255, 66] : [52, 211, 153, 66];
  const dirtyColor: RGBA = [255, 179, 71, 255];
  const white: RGBA = [255, 255, 255, 255];
  const badgeBg: RGBA = isDebug ? [224, 31, 41, 255] : [5, 150, 105, 255];
  const noteColor: RGBA = [253, 230, 138, 255];

  if (isLegacy || isAdaptiveBg) {
    fillRect(pixels, size, 0, 0, size, size, bg);
    if (isLegacy) {
      fillRect(pixels, size, 0, 0, size, size * 0.326, bandColor);
      fillRect(pixels, size, 0, size * 0.326, size, Math.max(1, size * 0.006), accent);
      if (request.dirty) {
        fillRect(pixels, size, 0, 0, size, Math.max(2, size * 0.025), dirtyColor);
      }
    }
  }

  if (!isAdaptiveBg) {
    const scale = isAdaptiveFg || isMono ? 66 / 108 : 1;
    const side = size * scale;
    const left = (size - side) / 2;
    const cx = left + side * 0.5;
    const cy = size * 0.5;

    if (isAdaptiveFg) {
      const r = side * 0.495;
      const bandEndY = left + side * 0.326;
      for (let y = Math.floor(left); y < Math.ceil(bandEndY); y += 1) {
        for (let x = Math.floor(left); x < Math.ceil(left + side); x += 1) {
          if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r) {
            setPixel(pixels, size, size, x, y, bandColor);
          }
        }
      }
      if (request.dirty) {
        drawCircle(pixels, size, cx, cy, r, dirtyColor, Math.max(1, side * 0.022));
      }
    }

    const ns = request.packageLabel.prefix.replace(/\.$/, '');
    const id = request.packageLabel.suffix;
    // y coordinates in top-down PNG space
    drawBitmapText(pixels, size, ns, cx, left + side * 0.145, side * 0.58, side * 0.068, white);
    drawBitmapText(
      pixels,
      size,
      id,
      cx,
      left + side * 0.255,
      side * 0.76,
      side * 0.088,
      isMono ? white : accent,
    );

    const rowY = [0.415, 0.52, 0.62, 0.735, 0.845];
    const rowH = [0.085, 0.072, 0.072, 0.082, 0.068];
    const rowW = [0.82, 0.82, 0.78, 0.58, 0.58];
    request.bodyLines.forEach((line, index) => {
      const color = isMono
        ? white
        : index === 0
          ? accent
          : index === 1 && request.noteHighlighted
            ? noteColor
            : index === 3 && request.dirty
              ? dirtyColor
              : white;
      const lineCx = index === 3 ? left + side * 0.41 : cx;
      drawBitmapText(
        pixels,
        size,
        line,
        lineCx,
        left + side * rowY[index]!,
        side * rowW[index]!,
        side * rowH[index]!,
        color,
      );
    });

    // Badge on bottom-right side of commit row (strictly inside 66/108 safe circle)
    const bx = left + side * 0.748;
    const by = left + side * 0.653;
    const bs = side * 0.132;
    const bcx = bx + bs / 2;
    const bcy = by + bs / 2;

    if (isMono) {
      if (isDebug) {
        drawCircle(pixels, size, bcx, bcy, bs / 2, white, Math.max(1, side * 0.013));
        drawBitmapText(pixels, size, 'D', bcx, bcy, bs * 0.65, bs * 0.6, white);
      } else {
        drawRoundedRect(pixels, size, bx, by, bs, bs, bs * 0.24, white);
        drawBitmapText(pixels, size, 'R', bcx, bcy, bs * 0.65, bs * 0.6, white, true);
      }
    } else if (isDebug) {
      drawCircle(pixels, size, bcx, bcy, bs / 2, badgeBg);
      drawBitmapText(pixels, size, 'D', bcx, bcy, bs * 0.65, bs * 0.6, white);
    } else {
      drawRoundedRect(pixels, size, bx, by, bs, bs, bs * 0.24, badgeBg);
      drawBitmapText(pixels, size, 'R', bcx, bcy, bs * 0.65, bs * 0.6, white);
    }
  }

  return encodePng(size, size, pixels, hasAlpha);
}

export function renderFallbackIcons(request: RenderRequest): string[] {
  const written: string[] = [];
  for (const output of request.outputs) {
    mkdirSync(dirname(output.path), { recursive: true });
    const png = renderFallbackPng(request, output);
    writeFileSync(output.path, png);
    written.push(output.path);
  }
  return written;
}
