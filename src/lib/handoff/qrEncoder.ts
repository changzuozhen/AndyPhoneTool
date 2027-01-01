/**
 * 纯 TypeScript ISO/IEC 18004 QR Code 编码器（零 React / RN / 外部依赖）。
 * - 支持 UTF-8 Byte 模式；
 * - 支持纠错等级 'L' 与 'M'；
 * - 支持版本 1..20 自动选最小版本；
 * - 完整实现 GF(256) Reed-Solomon 纠错、分块交错、定位/校正/时序/暗模块/格式/版本信息与 8 种掩码惩罚分优选。
 */

export type QrEccLevel = 'L' | 'M';

export interface QrMatrix {
  version: number;
  size: number;
  modules: boolean[][];
}

// [ecCodewordsPerBlock, group1Blocks, group1DataCodewords, group2Blocks, group2DataCodewords]
type EccBlockSpec = readonly [number, number, number, number, number];

// ISO/IEC 18004 Table 9 — Versions 1..20
const ECC_SPECS: Record<QrEccLevel, readonly EccBlockSpec[]> = {
  L: [
    [7, 1, 19, 0, 0], // v1
    [10, 1, 34, 0, 0], // v2
    [15, 1, 55, 0, 0], // v3
    [20, 1, 80, 0, 0], // v4
    [26, 1, 108, 0, 0], // v5
    [18, 2, 68, 0, 0], // v6
    [20, 2, 78, 0, 0], // v7
    [24, 2, 97, 0, 0], // v8
    [30, 2, 116, 0, 0], // v9
    [18, 2, 68, 2, 69], // v10
    [20, 4, 81, 0, 0], // v11
    [24, 2, 92, 2, 93], // v12
    [26, 4, 107, 0, 0], // v13
    [30, 3, 115, 1, 116], // v14
    [22, 5, 87, 1, 88], // v15
    [24, 5, 98, 1, 99], // v16
    [28, 1, 107, 5, 108], // v17
    [30, 5, 120, 1, 121], // v18
    [28, 3, 113, 4, 114], // v19
    [28, 3, 107, 5, 108], // v20
  ],
  M: [
    [10, 1, 16, 0, 0], // v1
    [16, 1, 28, 0, 0], // v2
    [26, 1, 44, 0, 0], // v3
    [18, 2, 32, 0, 0], // v4
    [24, 2, 43, 0, 0], // v5
    [16, 4, 27, 0, 0], // v6
    [18, 4, 31, 0, 0], // v7
    [22, 2, 38, 2, 39], // v8
    [22, 3, 36, 2, 37], // v9
    [26, 4, 43, 1, 44], // v10
    [30, 1, 50, 4, 51], // v11
    [22, 6, 36, 2, 37], // v12
    [22, 8, 37, 1, 38], // v13
    [24, 4, 40, 5, 41], // v14
    [24, 5, 41, 5, 42], // v15
    [28, 7, 45, 3, 46], // v16
    [28, 10, 46, 1, 47], // v17
    [26, 9, 43, 4, 44], // v18
    [26, 3, 44, 11, 45], // v19
    [26, 3, 41, 13, 42], // v20
  ],
};

// ISO/IEC 18004 Annex E Table E.1 — Alignment pattern center coordinates (v1..v20)
const ALIGNMENT_COORDS: readonly (readonly number[])[] = [
  [], // v1
  [6, 18], // v2
  [6, 22], // v3
  [6, 26], // v4
  [6, 30], // v5
  [6, 34], // v6
  [6, 22, 38], // v7
  [6, 24, 42], // v8
  [6, 26, 46], // v9
  [6, 28, 50], // v10
  [6, 30, 54], // v11
  [6, 32, 58], // v12
  [6, 34, 62], // v13
  [6, 26, 46, 66], // v14
  [6, 26, 48, 70], // v15
  [6, 26, 50, 74], // v16
  [6, 30, 54, 78], // v17
  [6, 30, 56, 82], // v18
  [6, 30, 58, 86], // v19
  [6, 34, 62, 90], // v20
];

// ECC level format indicator bits (ISO/IEC 18004 Table 25)
const ECC_FORMAT_BITS: Record<QrEccLevel, number> = {
  L: 0b01,
  M: 0b00,
};

// GF(256) lookup tables for primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(function initGaloisField() {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

const rsGeneratorCache = new Map<number, Uint8Array>();

/**
 * 构建 Reed-Solomon 生成多项式：prod_{i=0}^{ecCount-1} (x - alpha^i)。
 * 系数按降幂排列，rs[0] === 1。
 */
function getRsGenerator(ecCount: number): Uint8Array {
  const cached = rsGeneratorCache.get(ecCount);
  if (cached) return cached;

  let poly = new Uint8Array([1]);
  for (let i = 0; i < ecCount; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  rsGeneratorCache.set(ecCount, poly);
  return poly;
}

function computeRsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = getRsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function encodeUtf8Bytes(text: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text);
  }
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1);
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
        i += 1;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

function getDataCodewordCount(spec: EccBlockSpec): number {
  const [, g1Blocks, g1Data, g2Blocks, g2Data] = spec;
  return g1Blocks * g1Data + g2Blocks * g2Data;
}

function getByteModeCountBits(version: number): number {
  return version <= 9 ? 8 : 16;
}

function selectMinimumVersion(byteLength: number, ecc: QrEccLevel): number {
  const specs = ECC_SPECS[ecc];
  for (let version = 1; version <= specs.length; version += 1) {
    const totalDataCodewords = getDataCodewordCount(specs[version - 1]);
    const headerBits = 4 + getByteModeCountBits(version);
    const totalBitsNeeded = headerBits + byteLength * 8;
    if (totalBitsNeeded <= totalDataCodewords * 8) {
      return version;
    }
  }
  const maxVersion = specs.length;
  const maxSpec = specs[maxVersion - 1];
  const maxBytes =
    getDataCodewordCount(maxSpec) - Math.ceil((4 + getByteModeCountBits(maxVersion)) / 8);
  throw new Error(
    `QR payload too long for version 1..${maxVersion} ECC=${ecc} (${byteLength}B > ${maxBytes}B)`,
  );
}

class BitBuffer {
  readonly bits: number[] = [];

  append(value: number, bitLength: number): void {
    for (let i = bitLength - 1; i >= 0; i -= 1) {
      this.bits.push((value >>> i) & 1);
    }
  }
}

function buildDataCodewords(bytes: Uint8Array, version: number, totalDataCodewords: number): Uint8Array {
  const buf = new BitBuffer();
  // Mode indicator: Byte mode = 0100
  buf.append(0b0100, 4);
  // Character count indicator
  buf.append(bytes.length, getByteModeCountBits(version));
  // Payload bytes
  for (let i = 0; i < bytes.length; i += 1) {
    buf.append(bytes[i], 8);
  }
  const totalDataBits = totalDataCodewords * 8;
  // Terminator (up to 4 zero bits)
  const terminatorLen = Math.min(4, totalDataBits - buf.bits.length);
  if (terminatorLen > 0) {
    buf.append(0, terminatorLen);
  }
  // Pad to byte boundary
  const remBits = buf.bits.length % 8;
  if (remBits !== 0) {
    buf.append(0, 8 - remBits);
  }
  const data = new Uint8Array(totalDataCodewords);
  const byteCount = buf.bits.length / 8;
  for (let i = 0; i < byteCount; i += 1) {
    let val = 0;
    for (let b = 0; b < 8; b += 1) {
      val = (val << 1) | buf.bits[i * 8 + b];
    }
    data[i] = val;
  }
  // Alternate pad bytes 0xEC, 0x11
  for (let i = byteCount; i < totalDataCodewords; i += 1) {
    data[i] = (i - byteCount) % 2 === 0 ? 0xec : 0x11;
  }
  return data;
}

function interleaveBlocks(data: Uint8Array, spec: EccBlockSpec): Uint8Array {
  const [ecPerBlock, g1Blocks, g1DataLen, g2Blocks, g2DataLen] = spec;
  const dataBlocks: Uint8Array[] = [];
  const eccBlocks: Uint8Array[] = [];

  let offset = 0;
  for (let i = 0; i < g1Blocks; i += 1) {
    const slice = data.subarray(offset, offset + g1DataLen);
    offset += g1DataLen;
    dataBlocks.push(slice);
    eccBlocks.push(computeRsRemainder(slice, ecPerBlock));
  }
  for (let i = 0; i < g2Blocks; i += 1) {
    const slice = data.subarray(offset, offset + g2DataLen);
    offset += g2DataLen;
    dataBlocks.push(slice);
    eccBlocks.push(computeRsRemainder(slice, ecPerBlock));
  }

  const maxDataLen = Math.max(g1DataLen, g2DataLen);
  const totalOut =
    data.length + (g1Blocks + g2Blocks) * ecPerBlock;
  const out = new Uint8Array(totalOut);
  let outIdx = 0;

  for (let col = 0; col < maxDataLen; col += 1) {
    for (let b = 0; b < dataBlocks.length; b += 1) {
      if (col < dataBlocks[b].length) {
        out[outIdx++] = dataBlocks[b][col];
      }
    }
  }
  for (let col = 0; col < ecPerBlock; col += 1) {
    for (let b = 0; b < eccBlocks.length; b += 1) {
      out[outIdx++] = eccBlocks[b][col];
    }
  }
  return out;
}

function bchRemainder(value: number, poly: number, polyDegree: number): number {
  let rem = value << polyDegree;
  for (let i = 31; i >= polyDegree; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= poly << (i - polyDegree);
    }
  }
  return rem;
}

function computeFormatInfoBits(ecc: QrEccLevel, mask: number): number {
  const data = (ECC_FORMAT_BITS[ecc] << 3) | (mask & 0x7);
  const rem = bchRemainder(data, 0x537, 10);
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionInfoBits(version: number): number {
  const rem = bchRemainder(version, 0x1f25, 12);
  return (version << 12) | rem;
}

function createMatrix(size: number): boolean[][] {
  return Array.from({ length: size }, () => Array<boolean>(size).fill(false));
}

function setFunctionModule(
  modules: boolean[][],
  isFunction: boolean[][],
  row: number,
  col: number,
  dark: boolean,
): void {
  modules[row][col] = dark;
  isFunction[row][col] = true;
}

function drawFinderPattern(
  modules: boolean[][],
  isFunction: boolean[][],
  size: number,
  topRow: number,
  leftCol: number,
): void {
  for (let dr = -1; dr <= 7; dr += 1) {
    const r = topRow + dr;
    if (r < 0 || r >= size) continue;
    for (let dc = -1; dc <= 7; dc += 1) {
      const c = leftCol + dc;
      if (c < 0 || c >= size) continue;
      const inSeparator = dr === -1 || dr === 7 || dc === -1 || dc === 7;
      if (inSeparator) {
        setFunctionModule(modules, isFunction, r, c, false);
        continue;
      }
      const inOuterRing = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      setFunctionModule(modules, isFunction, r, c, inOuterRing || inCenter);
    }
  }
}

function drawAlignmentPattern(
  modules: boolean[][],
  isFunction: boolean[][],
  centerRow: number,
  centerCol: number,
): void {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setFunctionModule(
        modules,
        isFunction,
        centerRow + dr,
        centerCol + dc,
        dist !== 1,
      );
    }
  }
}

function drawFormatInfo(
  modules: boolean[][],
  isFunction: boolean[][],
  size: number,
  formatBits: number,
): void {
  // Bit index 14 (MSB) -> 0 (LSB)
  const bitAt = (pos: number): boolean => ((formatBits >>> pos) & 1) !== 0;

  // Copy 1: around top-left finder
  for (let i = 0; i <= 5; i += 1) {
    setFunctionModule(modules, isFunction, 8, i, bitAt(14 - i));
  }
  setFunctionModule(modules, isFunction, 8, 7, bitAt(8));
  setFunctionModule(modules, isFunction, 8, 8, bitAt(7));
  setFunctionModule(modules, isFunction, 7, 8, bitAt(6));
  for (let i = 0; i <= 5; i += 1) {
    setFunctionModule(modules, isFunction, 5 - i, 8, bitAt(5 - i));
  }

  // Copy 2: bottom-left vertical & top-right horizontal
  for (let i = 0; i <= 6; i += 1) {
    setFunctionModule(modules, isFunction, size - 1 - i, 8, bitAt(14 - i));
  }
  for (let i = 0; i <= 7; i += 1) {
    setFunctionModule(modules, isFunction, 8, size - 8 + i, bitAt(7 - i));
  }
}

function drawVersionInfo(
  modules: boolean[][],
  isFunction: boolean[][],
  size: number,
  version: number,
): void {
  if (version < 7) return;
  const bits = computeVersionInfoBits(version);
  for (let i = 0; i < 18; i += 1) {
    const dark = ((bits >>> i) & 1) !== 0;
    const a = Math.floor(i / 3);
    const b = i % 3;
    // Bottom-left block
    setFunctionModule(modules, isFunction, size - 11 + b, a, dark);
    // Top-right block
    setFunctionModule(modules, isFunction, a, size - 11 + b, dark);
  }
}

function drawFunctionPatterns(version: number, size: number): {
  modules: boolean[][];
  isFunction: boolean[][];
} {
  const modules = createMatrix(size);
  const isFunction = createMatrix(size);

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    setFunctionModule(modules, isFunction, 6, i, dark);
    setFunctionModule(modules, isFunction, i, 6, dark);
  }

  // 3 Finder patterns + separators
  drawFinderPattern(modules, isFunction, size, 0, 0);
  drawFinderPattern(modules, isFunction, size, 0, size - 7);
  drawFinderPattern(modules, isFunction, size, size - 7, 0);

  // Alignment patterns
  const coords = ALIGNMENT_COORDS[version - 1];
  for (let i = 0; i < coords.length; i += 1) {
    for (let j = 0; j < coords.length; j += 1) {
      // Skip corners overlapping the 3 finder patterns
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === coords.length - 1) ||
        (i === coords.length - 1 && j === 0)
      ) {
        continue;
      }
      drawAlignmentPattern(modules, isFunction, coords[i], coords[j]);
    }
  }

  // Always-dark module at (4*version + 9, 8)
  setFunctionModule(modules, isFunction, 4 * version + 9, 8, true);

  // Reserve format info bits (dummy value 0 for now)
  drawFormatInfo(modules, isFunction, size, 0);

  // Version info (versions 7..20)
  drawVersionInfo(modules, isFunction, size, version);

  return { modules, isFunction };
}

function placeCodewords(
  modules: boolean[][],
  isFunction: boolean[][],
  size: number,
  codewords: Uint8Array,
): void {
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) {
      rightCol = 5;
    }
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const col = rightCol - dc;
        if (isFunction[row][col]) continue;
        if (bitIdx < totalBits) {
          const byte = codewords[bitIdx >>> 3];
          const bit = (byte >>> (7 - (bitIdx & 7))) & 1;
          modules[row][col] = bit !== 0;
          bitIdx += 1;
        } else {
          modules[row][col] = false;
        }
      }
    }
    upward = !upward;
  }
}

function shouldFlipMask(mask: number, row: number, col: number): boolean {
  switch (mask) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function applyMask(
  baseModules: boolean[][],
  isFunction: boolean[][],
  size: number,
  ecc: QrEccLevel,
  mask: number,
): boolean[][] {
  const out = createMatrix(size);
  for (let r = 0; r < size; r += 1) {
    const srcRow = baseModules[r];
    const fnRow = isFunction[r];
    const dstRow = out[r];
    for (let c = 0; c < size; c += 1) {
      dstRow[c] = !fnRow[c] && shouldFlipMask(mask, r, c) ? !srcRow[c] : srcRow[c];
    }
  }
  // Format info is written cleanly after masking
  const formatBits = computeFormatInfoBits(ecc, mask);
  const dummyFn = createMatrix(size);
  drawFormatInfo(out, dummyFn, size, formatBits);
  return out;
}

const FINDER_LIKE_A = [true, false, true, true, true, false, true, false, false, false, false];
const FINDER_LIKE_B = [false, false, false, false, true, false, true, true, true, false, true];

function matchesPattern(line: readonly boolean[], start: number, pattern: readonly boolean[]): boolean {
  for (let i = 0; i < pattern.length; i += 1) {
    if (line[start + i] !== pattern[i]) return false;
  }
  return true;
}

function computePenaltyScore(modules: boolean[][], size: number): number {
  let penalty = 0;

  // N1: 5+ consecutive same-color modules in rows & columns
  for (let r = 0; r < size; r += 1) {
    let runColor = modules[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < size; c += 1) {
    let runColor = modules[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // N2: 2x2 solid blocks
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const color = modules[r][c];
      if (
        modules[r][c + 1] === color &&
        modules[r + 1][c] === color &&
        modules[r + 1][c + 1] === color
      ) {
        penalty += 3;
      }
    }
  }

  // N3: 1:1:3:1:1 finder-like ratio preceded or followed by 4 light modules
  const colBuffer = new Array<boolean>(size);
  for (let r = 0; r < size; r += 1) {
    const row = modules[r];
    for (let c = 0; c <= size - 11; c += 1) {
      if (matchesPattern(row, c, FINDER_LIKE_A) || matchesPattern(row, c, FINDER_LIKE_B)) {
        penalty += 40;
      }
    }
  }
  for (let c = 0; c < size; c += 1) {
    for (let r = 0; r < size; r += 1) {
      colBuffer[r] = modules[r][c];
    }
    for (let r = 0; r <= size - 11; r += 1) {
      if (
        matchesPattern(colBuffer, r, FINDER_LIKE_A) ||
        matchesPattern(colBuffer, r, FINDER_LIKE_B)
      ) {
        penalty += 40;
      }
    }
  }

  // N4: dark/light module balance
  let darkCount = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c]) darkCount += 1;
    }
  }
  const total = size * size;
  const percent = (darkCount * 100) / total;
  const prevMultiple = Math.floor(Math.abs(percent - 50) / 5);
  penalty += prevMultiple * 10;

  return penalty;
}

/**
 * 将 UTF-8 文本编码为 ISO/IEC 18004 标准 QR Code 布尔矩阵（true = 深色模块）。
 */
export function encodeQrMatrix(text: string, ecc: QrEccLevel = 'M'): QrMatrix {
  const bytes = encodeUtf8Bytes(text);
  const version = selectMinimumVersion(bytes.length, ecc);
  const size = 17 + 4 * version;
  const spec = ECC_SPECS[ecc][version - 1];
  const totalDataCodewords = getDataCodewordCount(spec);

  const dataCodewords = buildDataCodewords(bytes, version, totalDataCodewords);
  const allCodewords = interleaveBlocks(dataCodewords, spec);

  const { modules: baseModules, isFunction } = drawFunctionPatterns(version, size);
  placeCodewords(baseModules, isFunction, size, allCodewords);

  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestModules = baseModules;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = applyMask(baseModules, isFunction, size, ecc, mask);
    const score = computePenaltyScore(candidate, size);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestModules = candidate;
    }
  }

  void bestMask;
  return {
    version,
    size,
    modules: bestModules,
  };
}
