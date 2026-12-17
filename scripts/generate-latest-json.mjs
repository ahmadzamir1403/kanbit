#!/usr/bin/env node
/**
 * Generates the Tauri updater static manifest (`latest.json`) for a GitHub Release.
 *
 * Expected staged asset names:
 *   - Kanbit_<version>_x64-setup.exe (+ .sig)         -> windows-x86_64
 *   - Kanbit-macos-universal.app.tar.gz (+ .sig)      -> darwin-aarch64 / darwin-x86_64
 *
 * Usage:
 *   node scripts/generate-latest-json.mjs \
 *     --assets release-assets --tag v0.6.1 --repo ahmadzamir1403/kanbit
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_NOTES = 'See the GitHub release notes for details.';
const WINDOWS_INSTALLER_PREFIX = 'Kanbit_';
const WINDOWS_INSTALLER_SUFFIX = '_x64-setup.exe';
const MACOS_ASSET = 'Kanbit-macos-universal.app.tar.gz';

function stripTagPrefix(tag) {
  return String(tag ?? '').trim().replace(/^v/i, '');
}

function assertSemver(version) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Invalid release version derived from tag: "${version}"`);
  }
}

function readSignature(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing updater signature: ${filePath}`);
  }
  const signature = fs.readFileSync(filePath, 'utf8').trim();
  if (!signature) {
    throw new Error(`Updater signature is empty: ${filePath}`);
  }
  return signature;
}

function findWindowsInstaller(assetsDir, version) {
  const expected = `${WINDOWS_INSTALLER_PREFIX}${version}${WINDOWS_INSTALLER_SUFFIX}`;
  if (fs.existsSync(path.join(assetsDir, expected))) {
    return expected;
  }

  const matches = fs
    .readdirSync(assetsDir)
    .filter(
      (name) =>
        name.startsWith(WINDOWS_INSTALLER_PREFIX) &&
        name.endsWith(WINDOWS_INSTALLER_SUFFIX),
    );
  if (matches.length === 1) {
    return matches[0];
  }
  if (matches.length === 0) {
    throw new Error(
      `Missing Windows installer (${expected}) in ${assetsDir}. Stage the NSIS setup executable before generating latest.json.`,
    );
  }
  throw new Error(
    `Ambiguous Windows installer assets in ${assetsDir}: ${matches.join(', ')}`,
  );
}

/**
 * Builds the updater manifest from staged release assets.
 * @param {{ assetsDir: string, tag: string, repo: string, notes?: string, configPath?: string }} options
 */
export function buildLatestManifest(options) {
  const assetsDir = path.resolve(options.assetsDir);
  const tag = String(options.tag ?? '').trim();
  const repo = String(options.repo ?? '').trim();
  const configPath = path.resolve(options.configPath ?? 'src-tauri/tauri.conf.json');
  const version = stripTagPrefix(tag);

  if (!tag) throw new Error('Missing --tag');
  if (!repo) throw new Error('Missing --repo');
  assertSemver(version);

  if (!fs.existsSync(configPath)) {
    throw new Error(`Missing Tauri config: ${configPath}`);
  }
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const configVersion = String(config.version ?? '').trim();
  if (configVersion !== version) {
    throw new Error(
      `Release tag ${tag} does not match tauri.conf.json version "${configVersion}". Bump the app version before tagging.`,
    );
  }

  const windowsInstaller = findWindowsInstaller(assetsDir, version);
  const windowsSignature = readSignature(
    path.join(assetsDir, `${windowsInstaller}.sig`),
  );
  const macSignature = readSignature(path.join(assetsDir, `${MACOS_ASSET}.sig`));
  if (!fs.existsSync(path.join(assetsDir, MACOS_ASSET))) {
    throw new Error(`Missing macOS updater bundle: ${path.join(assetsDir, MACOS_ASSET)}`);
  }

  const baseUrl = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}`;
  return {
    version,
    notes: options.notes?.trim() || DEFAULT_NOTES,
    pub_date: new Date().toISOString(),
    platforms: {
      'windows-x86_64': {
        signature: windowsSignature,
        url: `${baseUrl}/${encodeURIComponent(windowsInstaller)}`,
      },
      'darwin-aarch64': {
        signature: macSignature,
        url: `${baseUrl}/${encodeURIComponent(MACOS_ASSET)}`,
      },
      'darwin-x86_64': {
        signature: macSignature,
        url: `${baseUrl}/${encodeURIComponent(MACOS_ASSET)}`,
      },
    },
  };
}

function parseArgs(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) {
      throw new Error(`Unexpected argument: ${arg}`);
    }
    const key = arg.slice(2);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`Missing value for --${key}`);
    }
    parsed[key] = value;
    index += 1;
  }
  return parsed;
}

function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    const assetsDir = args.assets ?? 'release-assets';
    const manifest = buildLatestManifest({
      assetsDir,
      tag: args.tag,
      repo: args.repo,
      notes: args.notes,
      configPath: args.config,
    });
    const outPath = path.join(path.resolve(assetsDir), 'latest.json');
    fs.writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.log(
      `Wrote ${outPath} for v${manifest.version} (${Object.keys(manifest.platforms).join(', ')})`,
    );
  } catch (error) {
    console.error(
      `Failed to generate latest.json: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
