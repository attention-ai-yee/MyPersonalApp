import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const APP_JSON_PATH = path.join(PROJECT_ROOT, 'app.json');
const OTA_ROOT = path.join(PROJECT_ROOT, 'bridge', 'ota');
const STAGING_DIR = path.join(OTA_ROOT, '.staging');

const MIME_BY_EXT = {
  js: 'application/javascript',
  bundle: 'application/javascript',
  hbc: 'application/javascript',
  json: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  ttf: 'font/ttf',
  otf: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2',
  css: 'text/css',
};

function parseNoteArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--note' && typeof argv[i + 1] === 'string') {
      return argv[i + 1].trim();
    }
    if (argv[i].startsWith('--note=')) {
      return argv[i].slice(7).trim();
    }
  }
  return '';
}

function option(argv, name) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === name && typeof argv[i + 1] === 'string') {
      return argv[i + 1].trim();
    }
    if (argv[i].startsWith(name + '=')) {
      return argv[i].slice(name.length + 1).trim();
    }
  }
  return '';
}

function runCmd(cmd, args) {
  const res = spawnSync(cmd, args, {
    cwd: PROJECT_ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (res.status !== 0) {
    throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}`);
  }
}

function hashFile(filePath) {
  const buf = fs.readFileSync(filePath);
  const key = crypto.createHash('md5').update(buf).digest('hex');
  const hash = crypto
    .createHash('sha256')
    .update(buf)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return { key, hash, size: buf.length };
}

function main() {
  const argv = process.argv.slice(2);
  const note = parseNoteArg(argv);
  const appJson = JSON.parse(fs.readFileSync(APP_JSON_PATH, 'utf8'));
  const expoCfg = appJson.expo || {};
  const runtimeVersion = option(argv, '--runtime') || String(expoCfg.runtimeVersion || '1.0.0').trim();
  // A compatible release for an older runtime must describe that binary, not the newest app.json.
  const iosBuildNumber = Number(option(argv, '--ios-build') || expoCfg.ios?.buildNumber || 1);
  if (!Number.isSafeInteger(iosBuildNumber) || iosBuildNumber < 1) throw new Error('Invalid iOS build number');
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(runtimeVersion)) throw new Error('Invalid runtime version');
  const targetDir = path.join(OTA_ROOT, runtimeVersion, 'ios');

  console.log('[ota:publish] 1/3 TypeScript check (npx tsc --noEmit)...');
  runCmd('npx', ['tsc', '--noEmit']);

  fs.rmSync(STAGING_DIR, { recursive: true, force: true });
  fs.mkdirSync(STAGING_DIR, { recursive: true });

  console.log('[ota:publish] 2/3 Exporting iOS JS bundle & assets...');
  runCmd('npx', ['expo', 'export', '--platform', 'ios', '--output-dir', STAGING_DIR]);

  const metaPath = path.join(STAGING_DIR, 'metadata.json');
  if (!fs.existsSync(metaPath)) {
    throw new Error(`metadata.json not found in ${STAGING_DIR}`);
  }
  const metadata = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const iosMeta = metadata?.fileMetadata?.ios;
  if (!iosMeta?.bundle) {
    throw new Error('metadata.json missing fileMetadata.ios.bundle');
  }

  const bundleRelPath = String(iosMeta.bundle).replace(/\\/g, '/').replace(/^\/+/, '');
  const bundleFullPath = path.join(STAGING_DIR, bundleRelPath);
  if (!fs.existsSync(bundleFullPath)) {
    throw new Error(`Exported bundle file missing: ${bundleFullPath}`);
  }
  // Inspect the exported Hermes bytes, not just the working tree. An isolated
  // checkout can build successfully while dropping an untracked dashboard.
  const bundle = fs.readFileSync(bundleFullPath);
  for (const route of ['video-factory', 'quant-cb']) {
    for (const marker of [`${route}.tsx`, `/${route}?from=`, `/agent/api/${route}/`]) {
      if (!bundle.includes(marker)) {
        throw new Error(`OTA cancelled before replacing the live release: missing ${marker}`);
      }
    }
  }
  const bundleDigest = hashFile(bundleFullPath);

  const assets = [];
  for (const item of iosMeta.assets || []) {
    const relPath = String(item.path).replace(/\\/g, '/').replace(/^\/+/, '');
    const fullPath = path.join(STAGING_DIR, relPath);
    if (!fs.existsSync(fullPath)) continue;
    const ext = String(item.ext || path.extname(relPath).replace(/^\./, '')).toLowerCase();
    const digest = hashFile(fullPath);
    assets.push({
      hash: digest.hash,
      key: digest.key,
      fileExtension: ext ? `.${ext}` : undefined,
      contentType: MIME_BY_EXT[ext] || 'application/octet-stream',
      relPath,
    });
  }

  const updateId = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const template = {
    id: updateId,
    createdAt,
    runtimeVersion,
    launchAsset: {
      hash: bundleDigest.hash,
      key: bundleDigest.key,
      contentType: 'application/javascript',
      relPath: bundleRelPath,
    },
    assets,
    metadata: {
      note,
      bundleSizeBytes: bundleDigest.size,
    },
    extra: {
      iosBuildNumber,
      expoClient: {
        name: expoCfg.name || 'MyPersonalApp',
        slug: expoCfg.slug || 'my-personal-app',
        version: expoCfg.version || '1.0.0',
        runtimeVersion,
      },
    },
  };

  console.log('[ota:publish] 3/3 Writing OTA release into bridge/ota/...');
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  fs.renameSync(STAGING_DIR, targetDir);
  fs.writeFileSync(
    path.join(targetDir, 'manifest-template.json'),
    JSON.stringify(template, null, 2),
    'utf8'
  );

  console.log('====================================================');
  console.log(' OTA Update Published Locally');
  console.log(` Update ID       : ${updateId}`);
  console.log(` Runtime Version : ${runtimeVersion}`);
  console.log(` iOS Build       : ${iosBuildNumber}`);
  console.log(` Bundle Size     : ${(bundleDigest.size / 1024 / 1024).toFixed(2)} MB`);
  console.log(` Assets Count    : ${assets.length}`);
  if (note) console.log(` Note            : ${note}`);
  console.log(` Target Dir      : ${targetDir}`);
  console.log('====================================================');
}

main();
