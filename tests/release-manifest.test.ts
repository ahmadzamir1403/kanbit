import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildLatestManifest } from '../scripts/generate-latest-json.mjs';

function setupFixture(options?: { configVersion?: string; omitMacSig?: boolean }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kanbit-manifest-'));
  const assetsDir = path.join(root, 'release-assets');
  fs.mkdirSync(assetsDir);
  const configPath = path.join(root, 'tauri.conf.json');
  fs.writeFileSync(
    configPath,
    JSON.stringify({ version: options?.configVersion ?? '0.6.1' }),
    'utf8',
  );
  fs.writeFileSync(path.join(assetsDir, 'Kanbit_0.6.1_x64-setup.exe'), 'setup');
  fs.writeFileSync(path.join(assetsDir, 'Kanbit_0.6.1_x64-setup.exe.sig'), 'WIN_SIG\n');
  fs.writeFileSync(path.join(assetsDir, 'Kanbit-macos-universal.app.tar.gz'), 'mac');
  if (!options?.omitMacSig) {
    fs.writeFileSync(
      path.join(assetsDir, 'Kanbit-macos-universal.app.tar.gz.sig'),
      'MAC_SIG\n',
    );
  }
  return { root, assetsDir, configPath };
}

test('builds a latest.json manifest for Windows and both macOS architectures', () => {
  const fixture = setupFixture();
  try {
    const manifest = buildLatestManifest({
      assetsDir: fixture.assetsDir,
      configPath: fixture.configPath,
      tag: 'v0.6.1',
      repo: 'ahmadzamir1403/kanbit',
    });

    assert.equal(manifest.version, '0.6.1');
    assert.equal(manifest.notes, 'See the GitHub release notes for details.');
    assert.ok(!Number.isNaN(Date.parse(manifest.pub_date)));
    assert.deepEqual(
      Object.keys(manifest.platforms).sort(),
      ['darwin-aarch64', 'darwin-x86_64', 'windows-x86_64'],
    );

    assert.equal(manifest.platforms['windows-x86_64'].signature, 'WIN_SIG');
    assert.equal(
      manifest.platforms['windows-x86_64'].url,
      'https://github.com/ahmadzamir1403/kanbit/releases/download/v0.6.1/Kanbit_0.6.1_x64-setup.exe',
    );

    for (const arch of ['darwin-aarch64', 'darwin-x86_64']) {
      assert.equal(manifest.platforms[arch].signature, 'MAC_SIG');
      assert.equal(
        manifest.platforms[arch].url,
        'https://github.com/ahmadzamir1403/kanbit/releases/download/v0.6.1/Kanbit-macos-universal.app.tar.gz',
      );
    }
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('custom release notes override the default manifest notes', () => {
  const fixture = setupFixture();
  try {
    const manifest = buildLatestManifest({
      assetsDir: fixture.assetsDir,
      configPath: fixture.configPath,
      tag: 'v0.6.1',
      repo: 'ahmadzamir1403/kanbit',
      notes: 'Automatic updates are now enabled.',
    });
    assert.equal(manifest.notes, 'Automatic updates are now enabled.');
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('rejects a tag that does not match the app version', () => {
  const fixture = setupFixture({ configVersion: '0.6.0' });
  try {
    assert.throws(
      () =>
        buildLatestManifest({
          assetsDir: fixture.assetsDir,
          configPath: fixture.configPath,
          tag: 'v0.6.1',
          repo: 'ahmadzamir1403/kanbit',
        }),
      /does not match tauri\.conf\.json version/,
    );
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

test('rejects a missing macOS updater signature', () => {
  const fixture = setupFixture({ omitMacSig: true });
  try {
    assert.throws(
      () =>
        buildLatestManifest({
          assetsDir: fixture.assetsDir,
          configPath: fixture.configPath,
          tag: 'v0.6.1',
          repo: 'ahmadzamir1403/kanbit',
        }),
      /Missing updater signature/,
    );
  } finally {
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});
