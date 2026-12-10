import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = file => readFileSync(new URL('../src-tauri/' + file, import.meta.url), 'utf8');
const config = JSON.parse(read('tauri.conf.json'));

test('macOS: el runtime endurecido usa exactamente los tres entitlements de Node', () => {
  assert.deepEqual(config.bundle.macOS, {
    minimumSystemVersion: '13.5',
    hardenedRuntime: true,
    entitlements: 'entitlements.plist',
  });
  assert.deepEqual(config.bundle.externalBin, ['binaries/node']);

  const plist = read(config.bundle.macOS.entitlements);
  const dict = plist.match(/<plist version="1\.0">\s*<dict>([\s\S]+?)<\/dict>\s*<\/plist>\s*$/)?.[1];
  assert.ok(dict, 'un solo diccionario plist');
  const entitlement = /<key>([^<]+)<\/key>\s*<true\s*\/>/g;
  assert.equal(dict.replace(entitlement, '').trim(), '', 'sin valores ni elementos adicionales');
  assert.deepEqual([...dict.matchAll(entitlement)].map(([, key]) => key).sort(), [
    'com.apple.security.cs.allow-jit',
    'com.apple.security.cs.allow-unsigned-executable-memory',
    'com.apple.security.cs.disable-library-validation',
  ]);
});

test('la firma Apple deja intactos NSIS y la clave pública minisign', () => {
  assert.deepEqual(config.bundle.targets, ['nsis']);
  assert.deepEqual(config.bundle.windows, {
    webviewInstallMode: { type: 'downloadBootstrapper' },
    nsis: { installMode: 'currentUser', languages: ['Spanish'] },
  });
  assert.deepEqual(config.plugins.updater.windows, { installMode: 'passive' });
  assert.equal(config.plugins.updater.pubkey,
    'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDQ2RkFBNEZCQjUwNTQxMDAKUldRQVFRVzErNlQ2UnJmZTl1MVpMWk9sUE82Skx0ZFRDZHFoNDRjTWlwU0NNYkJ2UzhwT1Z4YWQK');
});
