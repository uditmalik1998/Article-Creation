import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  snowflakeType, missingColumns, addMissingColumns, addColumnSql, AddColumnsError, sendSyncAlert,
} from '../src/services/snowflakeColumnSync';

const T = 'V2RETAIL.BRONZE.ARTICLE_CREATION_EXTRACTION_RESULTS_FLAT';

test('snowflakeType follows the Supabase type', () => {
  assert.equal(snowflakeType({ name: 'a', dataType: 'character varying' }), 'VARCHAR');
  assert.equal(snowflakeType({ name: 'a', dataType: 'text' }), 'VARCHAR');
  assert.equal(snowflakeType({ name: 'a', dataType: 'USER-DEFINED' }), 'VARCHAR');
  assert.equal(snowflakeType({ name: 'a', dataType: 'numeric', numericPrecision: 10, numericScale: 2 }), 'NUMBER(10,2)');
  assert.equal(snowflakeType({ name: 'a', dataType: 'numeric' }), 'NUMBER(38,10)');
  assert.equal(snowflakeType({ name: 'a', dataType: 'integer' }), 'NUMBER(38,0)');
  assert.equal(snowflakeType({ name: 'a', dataType: 'boolean' }), 'BOOLEAN');
  assert.equal(snowflakeType({ name: 'a', dataType: 'timestamp with time zone' }), 'TIMESTAMP_NTZ');
  assert.equal(snowflakeType({ name: 'a', dataType: 'date' }), 'DATE');
  assert.equal(snowflakeType({ name: 'a', dataType: 'jsonb' }), 'VARIANT');
});

test('missingColumns: only new ones, case-sensitive, in source order', () => {
  const src = [
    { name: 'id', dataType: 'text' },
    { name: 'display_error', dataType: 'text' },
    { name: 'big_size_sizes', dataType: 'jsonb' },
    { name: 'Vendor_Name', dataType: 'text' },
  ];
  assert.deepEqual(missingColumns(src, ['id', 'vendor_name']), [
    { name: 'display_error', sfType: 'VARCHAR' },
    { name: 'big_size_sizes', sfType: 'VARIANT' },
    { name: 'Vendor_Name', sfType: 'VARCHAR' },
  ]);
  assert.deepEqual(missingColumns(src, ['id', 'display_error', 'big_size_sizes', 'Vendor_Name']), []);
});

test('addColumnSql only adds: quoted lower-case name, IF NOT EXISTS', () => {
  const sql = addColumnSql(T, { name: 'display_error', sfType: 'VARCHAR' });
  assert.equal(sql, `ALTER TABLE ${T} ADD COLUMN IF NOT EXISTS "display_error" VARCHAR`);
  assert.doesNotMatch(sql, /DROP|RENAME|ALTER COLUMN/i);
});

/** A fake Snowflake table: ALTER ... ADD COLUMN adds to the column list, nothing else is allowed. */
function fakeTable(cols: string[], refuse: string[] = []) {
  const run = async (sql: string) => {
    const m = /^ALTER TABLE (\S+) ADD COLUMN IF NOT EXISTS "([^"]+)" (\S+)$/.exec(sql);
    if (!m) throw new Error('unexpected SQL: ' + sql);
    if (refuse.includes(m[2])) throw new Error('Insufficient privileges to operate on table');
    if (!cols.includes(m[2])) cols.push(m[2]);
  };
  return { cols, run };
}

test('sync step: a dummy column new in Supabase is added, existing columns are untouched', async () => {
  const table = fakeTable(['id', 'vendor_name', 'm_fab_vdr']);
  const source = [
    { name: 'id', dataType: 'text' },
    { name: 'vendor_name', dataType: 'character varying' },
    { name: 'm_fab_vdr', dataType: 'character varying' },
    { name: 'zz_dummy_test_col', dataType: 'character varying' },
  ];
  const missing = missingColumns(source, table.cols);
  const added = await addMissingColumns(table.run, T, missing);
  assert.deepEqual(added, [{ name: 'zz_dummy_test_col', sfType: 'VARCHAR' }]);
  assert.deepEqual(table.cols, ['id', 'vendor_name', 'm_fab_vdr', 'zz_dummy_test_col']);
  // A second run finds nothing to add.
  assert.deepEqual(missingColumns(source, table.cols), []);
});

test('ALTER refused: error names failed + added columns and the DDL to run', async () => {
  const table = fakeTable(['id'], ['big_size_id']);
  const missing = missingColumns([
    { name: 'id', dataType: 'text' },
    { name: 'big_size_id', dataType: 'text' },
    { name: 'display_error', dataType: 'text' },
  ], table.cols);
  await assert.rejects(addMissingColumns(table.run, T, missing), (err: any) => {
    assert.ok(err instanceof AddColumnsError);
    assert.deepEqual(err.failed.map((c: any) => c.name), ['big_size_id']);
    assert.deepEqual(err.added.map((c: any) => c.name), ['display_error']);
    assert.match(err.message, /Could not add Snowflake columns: big_size_id VARCHAR/);
    assert.match(err.message, /Insufficient privileges/);
    assert.match(err.message, /ADD COLUMN IF NOT EXISTS "big_size_id" VARCHAR/);
    return true;
  });
});

test('sendSyncAlert posts {text} to the webhook and never throws', async () => {
  const prev = process.env.SNOWFLAKE_SYNC_ALERT_WEBHOOK_URL;
  try {
    delete process.env.SNOWFLAKE_SYNC_ALERT_WEBHOOK_URL;
    const origErr = console.error; console.error = () => undefined;
    try {
      assert.equal(await sendSyncAlert('x'), false);
      process.env.SNOWFLAKE_SYNC_ALERT_WEBHOOK_URL = 'https://hooks.example.invalid/abc';
      const calls: any[] = [];
      const ok = await sendSyncAlert('sync FAILED', (async (url: any, init: any) => {
        calls.push({ url, init });
        return new Response('ok', { status: 200 });
      }) as typeof fetch);
      assert.equal(ok, true);
      assert.equal(JSON.parse(calls[0].init.body).text, 'sync FAILED');
      const down = await sendSyncAlert('y', (async () => { throw new Error('network'); }) as typeof fetch);
      assert.equal(down, false);
    } finally { console.error = origErr; }
  } finally {
    if (prev === undefined) delete process.env.SNOWFLAKE_SYNC_ALERT_WEBHOOK_URL;
    else process.env.SNOWFLAKE_SYNC_ALERT_WEBHOOK_URL = prev;
  }
});
