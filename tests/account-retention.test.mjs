import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function loadBackend() {
  const result = await build({
    entryPoints: [path.join(root, 'src', 'lib', 'backend-cloudflare.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
    logLevel: 'silent',
    define: { 'import.meta.env.PUBLIC_API_BASE': JSON.stringify('/api') },
  });
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

test('the profile retention notice reads the configured retention window from the API', async () => {
  const backend = await loadBackend();
  assert.equal(typeof backend.getAccountRetentionDays, 'function');

  const previousFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input) => {
    calls.push(String(input));
    return new Response(JSON.stringify({ inactiveDays: 45 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    assert.equal(await backend.getAccountRetentionDays(), 45);
  } finally {
    globalThis.fetch = previousFetch;
  }
  assert.equal(calls[0], '/api/account/retention');
});
