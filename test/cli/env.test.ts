import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadLocalEnv } from '../../src/cli/env.js';

afterEach(() => {
  delete process.env.MP_TEST_A;
  delete process.env.MP_TEST_B;
});

describe('loadLocalEnv', () => {
  it('loads .env.local without overriding existing variables', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mp-env-'));
    writeFileSync(join(dir, '.env.local'), 'MP_TEST_A=from-file\nMP_TEST_B=from-file\n');
    process.env.MP_TEST_B = 'from-env';
    loadLocalEnv(dir);
    expect(process.env.MP_TEST_A).toBe('from-file');
    expect(process.env.MP_TEST_B).toBe('from-env');
  });

  it('does nothing when the file is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mp-env-'));
    expect(() => loadLocalEnv(dir)).not.toThrow();
    expect(process.env.MP_TEST_A).toBeUndefined();
  });
});
