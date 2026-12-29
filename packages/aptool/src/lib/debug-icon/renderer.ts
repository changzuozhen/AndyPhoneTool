import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { sha256Hex } from './metadata.js';
import {
  renderFallbackIcons,
  type RenderOutputKind,
  type RenderOutputSpec,
  type RenderRequest,
} from './fallbackPngRenderer.js';
import { SWIFT_ICON_RENDERER_SOURCE } from './swiftRendererSource.js';

export type { RenderOutputKind, RenderOutputSpec, RenderRequest };

export type RenderEngine = 'swift' | 'fallback';

export type RenderResult = {
  engine: RenderEngine;
  rendererHash: string;
  outputs: string[];
};

export function getRendererSourceHash(): string {
  return sha256Hex(SWIFT_ICON_RENDERER_SOURCE);
}

function canUseSwiftRenderer(): boolean {
  if (process.env.APTOOL_ICON_RENDERER === 'fallback') return false;
  if (process.platform !== 'darwin') return false;
  try {
    execFileSync('xcrun', ['swiftc', '--version'], {
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    return true;
  } catch {
    return false;
  }
}

function getSwiftCompilerVersion(): string {
  return execFileSync('xcrun', ['swiftc', '--version'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function compileSwiftRenderer(cacheRoot: string): string {
  const version = getSwiftCompilerVersion();
  const key = sha256Hex(`${SWIFT_ICON_RENDERER_SOURCE}\n${version}`).slice(0, 20);
  const cacheDir = join(cacheRoot, '.aptool', 'cache', 'icon-renderer');
  const binaryPath = join(cacheDir, `render-${key}`);
  if (existsSync(binaryPath) && statSync(binaryPath).size > 0) {
    return binaryPath;
  }

  mkdirSync(cacheDir, { recursive: true });
  const modulesDir = join(cacheDir, 'modules');
  mkdirSync(modulesDir, { recursive: true });

  const sourcePath = join(cacheDir, `render-${key}-${process.pid}.swift`);
  const tmpBinaryPath = join(cacheDir, `render-${key}-${process.pid}.tmp`);

  try {
    writeFileSync(sourcePath, SWIFT_ICON_RENDERER_SOURCE, 'utf8');
    execFileSync(
      'xcrun',
      [
        'swiftc',
        '-module-cache-path',
        modulesDir,
        sourcePath,
        '-o',
        tmpBinaryPath,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    renameSync(tmpBinaryPath, binaryPath);
    return binaryPath;
  } finally {
    rmSync(sourcePath, { force: true });
    rmSync(tmpBinaryPath, { force: true });
  }
}

export function renderDebugIcons(
  request: RenderRequest,
  options: { cacheRoot: string; forceEngine?: RenderEngine },
): RenderResult {
  if (!request.outputs.length) {
    throw new Error('INVALID_RENDER_REQUEST: outputs must not be empty');
  }
  for (const output of request.outputs) {
    mkdirSync(dirname(output.path), { recursive: true });
  }

  const engine: RenderEngine =
    options.forceEngine ?? (canUseSwiftRenderer() ? 'swift' : 'fallback');

  if (engine === 'fallback') {
    const outputs = renderFallbackIcons(request);
    for (const outPath of outputs) {
      if (!existsSync(outPath) || statSync(outPath).size === 0) {
        throw new Error(`RENDER_OUTPUT_MISSING: ${outPath}`);
      }
    }
    return {
      engine: 'fallback',
      rendererHash: getRendererSourceHash(),
      outputs,
    };
  }

  const binary = compileSwiftRenderer(options.cacheRoot);
  const workDir = mkdtempSync(join(tmpdir(), 'aptool-icon-render-'));
  try {
    const reqPath = join(workDir, 'render.json');
    writeFileSync(reqPath, JSON.stringify(request), 'utf8');
    execFileSync(binary, [reqPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  const outputs = request.outputs.map((o) => o.path);
  for (const outPath of outputs) {
    if (!existsSync(outPath) || statSync(outPath).size === 0) {
      throw new Error(`RENDER_OUTPUT_MISSING: ${outPath}`);
    }
  }

  return {
    engine: 'swift',
    rendererHash: getRendererSourceHash(),
    outputs,
  };
}
