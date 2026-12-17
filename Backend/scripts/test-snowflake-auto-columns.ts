/**
 * Live check of the flat sync's "add missing columns" step, on a throwaway CLONE of the
 * Snowflake flat table (the real table is never altered).
 *
 *   1. Shows the role the app connects as and the owner of the real table
 *      (ALTER TABLE needs OWNERSHIP: if they differ, the nightly sync can't add columns).
 *   2. CLONEs the table to ..._AUTOCOL_TEST_<ts>, runs the same addMissingColumns() the sync
 *      uses with a dummy column "zz_autocol_test", reads INFORMATION_SCHEMA back, then a
 *      second pass (must add nothing), then DROPs the clone.
 *
 * Needs the same SNOWFLAKE_* env as the backend. Run from Backend/:
 *   npx ts-node --transpile-only scripts/test-snowflake-auto-columns.ts
 */
import 'dotenv/config';
import snowflake from 'snowflake-sdk';
import { addMissingColumns, missingColumns, describeColumns } from '../src/services/snowflakeColumnSync';

snowflake.configure({ logLevel: 'ERROR' });

const DB = 'V2RETAIL', SCHEMA = 'BRONZE', NAME = 'ARTICLE_CREATION_EXTRACTION_RESULTS_FLAT';

function exec<T = any>(conn: snowflake.Connection, sqlText: string): Promise<T[]> {
  return new Promise((resolve, reject) => conn.execute({
    sqlText, complete: (err, _s, rows) => (err ? reject(err) : resolve((rows ?? []) as T[])),
  }));
}

async function main() {
  for (const v of ['SNOWFLAKE_ACCOUNT', 'SNOWFLAKE_USER', 'SNOWFLAKE_PRIVATE_KEY_B64']) {
    if (!process.env[v]) throw new Error(`${v} is not set`);
  }
  const conn = snowflake.createConnection({
    account: process.env.SNOWFLAKE_ACCOUNT!,
    username: process.env.SNOWFLAKE_USER!,
    authenticator: 'SNOWFLAKE_JWT',
    privateKey: Buffer.from(process.env.SNOWFLAKE_PRIVATE_KEY_B64!, 'base64').toString('utf8'),
    role: process.env.SNOWFLAKE_ROLE || undefined,
    warehouse: process.env.SNOWFLAKE_WAREHOUSE || undefined,
  });
  await conn.connectAsync(() => undefined);
  const clone = `${NAME}_AUTOCOL_TEST_${Date.now()}`;
  const full = `${DB}.${SCHEMA}.${clone}`;
  const colsOf = async (t: string) => (await exec<{ COLUMN_NAME: string }>(conn,
    `SELECT COLUMN_NAME FROM ${DB}.INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = '${SCHEMA}' AND TABLE_NAME = '${t}'`))
    .map(r => r.COLUMN_NAME);
  try {
    const role = (await exec<{ R: string }>(conn, 'SELECT CURRENT_ROLE() AS R'))[0].R;
    const owner = (await exec<{ O: string }>(conn,
      `SELECT TABLE_OWNER AS O FROM ${DB}.INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = '${SCHEMA}' AND TABLE_NAME = '${NAME}'`))[0]?.O;
    console.log(`App role: ${role}. Owner of ${NAME}: ${owner ?? '?'}` +
      (owner && owner !== role ? '  -> DIFFERENT: the sync cannot ALTER the real table; transfer ownership or grant the owner role.' : '  -> OK'));

    await exec(conn, `CREATE TRANSIENT TABLE ${full} CLONE ${DB}.${SCHEMA}.${NAME}`);
    const before = await colsOf(clone);
    console.log(`Clone ${clone}: ${before.length} columns`);

    const source = [...before.map(name => ({ name, dataType: 'text' })), { name: 'zz_autocol_test', dataType: 'character varying' }];
    const missing = missingColumns(source, before);
    console.log(`Missing: ${describeColumns(missing)}`);
    const added = await addMissingColumns(sql => exec(conn, sql), full, missing);
    const after = await colsOf(clone);
    console.log(`Added: ${describeColumns(added)}. Columns now ${after.length}; zz_autocol_test present: ${after.includes('zz_autocol_test')}`);
    const lost = before.filter(c => !after.includes(c));
    console.log(`Existing columns lost: ${lost.length ? lost.join(', ') : 'none'}`);
    const again = missingColumns(source, after);
    console.log(`Second pass adds: ${again.length ? describeColumns(again) : 'nothing'}`);
    if (!after.includes('zz_autocol_test') || lost.length || again.length) process.exitCode = 1;
  } finally {
    await exec(conn, `DROP TABLE IF EXISTS ${full}`).catch(e => console.error('DROP clone failed:', e.message));
    console.log(`Dropped ${clone}`);
    await new Promise<void>(r => conn.destroy(() => r()));
  }
}

main().catch(err => { console.error(err?.message ?? err); process.exit(1); });
