import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('configured database failure stops startup instead of falling back to JSON', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sosach-startup-'));
  try {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e',
      'import { initStore } from "./src/store.js"; await initStore(process.env.DATA_DIR);'], {
      cwd: new URL('..', import.meta.url),
      env: { ...process.env, DATABASE_URL: 'postgres://test:test@localhost:1/test', DATA_DIR: dir },
      encoding: 'utf8', timeout: 10000,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /configured Postgres is unavailable; startup stopped/);
    assert.equal(existsSync(join(dir, 'ledger.json')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
