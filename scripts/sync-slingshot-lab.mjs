import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_SOURCE_PATH = path.resolve(
  __dirname,
  '../../slingshot-aim-lab/demo/slingshot-aim-explainer.html',
);
const OUTPUT_PATH = path.resolve(
  __dirname,
  '../src/lib/slingshot-lab/slingshotHtmlBundle.generated.ts',
);

function parseArgs(argv) {
  let sourcePath = DEFAULT_SOURCE_PATH;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--source') {
      const next = argv[i + 1];
      if (!next) {
        console.error('参数错误：--source 后需要提供源 HTML 文件路径。');
        process.exit(1);
      }
      sourcePath = path.resolve(process.cwd(), next);
      i += 1;
    } else if (arg.startsWith('--source=')) {
      const raw = arg.slice('--source='.length);
      if (!raw) {
        console.error('参数错误：--source= 后需要提供源 HTML 文件路径。');
        process.exit(1);
      }
      sourcePath = path.resolve(process.cwd(), raw);
    } else if (arg === '--help' || arg === '-h') {
      console.log('用法：node scripts/sync-slingshot-lab.mjs [--source <path>]');
      process.exit(0);
    }
  }
  return { sourcePath };
}

function readUpstreamCommit(sourcePath) {
  try {
    const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: path.dirname(sourcePath),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return commit || 'unknown';
  } catch {
    return 'unknown';
  }
}

function detectSchemaVersion(fragmentHtml) {
  const match = /const\s+configSchemaVersion\s*=\s*(\d+)\s*;/.exec(fragmentHtml);
  if (match) {
    const parsed = Number.parseInt(match[1], 10);
    if (Number.isInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return 4;
}

function main() {
  const { sourcePath } = parseArgs(process.argv.slice(2));
  let fragmentHtml;
  try {
    fragmentHtml = readFileSync(sourcePath, 'utf8');
  } catch (error) {
    console.error(
      `无法读取源 HTML 文件：${sourcePath}\n原因：${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }

  const upstreamCommit = readUpstreamCommit(sourcePath);
  const schemaVersion = detectSchemaVersion(fragmentHtml);

  const output = `// 本文件由 scripts/sync-slingshot-lab.mjs 自动生成，请勿手工修改。
export interface SlingshotLabBundleMeta {
  sourceRepo: string;
  upstreamCommit: string;
  schemaVersion: number;
}

export const SLINGSHOT_LAB_META: SlingshotLabBundleMeta = {
  sourceRepo: 'changzuozhen/slingshot-aim-lab',
  upstreamCommit: ${JSON.stringify(upstreamCommit)},
  schemaVersion: ${schemaVersion},
};

export const SLINGSHOT_LAB_FRAGMENT_HTML: string = ${JSON.stringify(fragmentHtml)};
`;

  mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  writeFileSync(OUTPUT_PATH, output, 'utf8');

  const byteSize = Buffer.byteLength(fragmentHtml, 'utf8');
  console.log(
    `已同步 slingshot-aim-lab 离线包：commit=${upstreamCommit}, schemaVersion=${schemaVersion}, size=${byteSize} bytes -> ${path.relative(path.resolve(__dirname, '..'), OUTPUT_PATH)}`,
  );
}

main();
