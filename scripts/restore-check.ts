// Restore drill, the checking half: compares a database restored from backup with the live one.
// Runs inside the pilot's network, as a one-off run of the database job (see
// .github/workflows/restore-drill.yml and docs/restore-drill.md), and never writes to either.
//
//   DATABASE_URL_ADMIN     the live database (the job's own secret; only its host and database are used)
//   PRAGATI_OWNER_PASSWORD the schema owner's login, which reads one community at a time (the fence holds for it too)
//   PRAGATI_WEB_PASSWORD   the app's own login, to check the fence still holds in the restored copy
//   DRILL_HOST             host name of the server restored from backup
//   RESTORE_TIME           the point in time the restore was asked for (ISO 8601)
//
// Passes when the restored copy has every migration, every community table still fenced, the
// app's login unable to see community rows without a community chosen, and the same audit trail
// as the live database had at the restore time (nothing lost before it, nothing from after it).
import pg from 'pg';

const live = process.env.DATABASE_URL_ADMIN ?? '';
const host = process.env.DRILL_HOST ?? '';
const at = process.env.RESTORE_TIME ?? '';
if (!live || !host || !at || Number.isNaN(Date.parse(at))) {
  console.error('Set DATABASE_URL_ADMIN, DRILL_HOST and RESTORE_TIME.');
  process.exit(2);
}
const as = (user: string, password: string, onHost?: string) => {
  const u = new URL(live); u.username = user; u.password = password; if (onHost) u.hostname = onHost; return u.toString();
};
const ownerPw = process.env.PRAGATI_OWNER_PASSWORD ?? '';
const liveUrl = as('pragati_owner', ownerPw), restoredUrl = as('pragati_owner', ownerPw, host);
const webUrl = as('pragati_web', process.env.PRAGATI_WEB_PASSWORD ?? '', host);
const ssl = { rejectUnauthorized: false }; // Azure's private endpoint; the connection is still encrypted

async function connect(url: string) {
  const c = new pg.Client({ connectionString: url.replace(/[?&]sslmode=require/, ''), ssl, connectionTimeoutMillis: 20_000 });
  await c.connect();
  return c;
}

const results: { check: string; ok: boolean; detail: string }[] = [];
let someTenant = '';
const check = (name: string, ok: boolean, detail: string) => { results.push({ check: name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${detail}`); };

const src = await connect(liveUrl);
const dst = await connect(restoredUrl);
try {
  // The same migrations, so the restored copy can run today's app.
  const migs = async (c: pg.Client) => (await c.query(`select name from platform.schema_migrations order by name`)).rows.map(r => r.name).join(',');
  const [m1, m2] = [await migs(src), await migs(dst)];
  check('migrations', m1 === m2, m1 === m2 ? `${m1.split(',').length} applied, as live` : `live ${m1.split(',').length}, restored ${m2.split(',').length}`);

  // Every community table still fenced.
  const fence = (await dst.query(`select c.relname, c.relrowsecurity, c.relforcerowsecurity
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped
     where n.nspname = 'app' and c.relkind = 'r'`)).rows;
  // tenant_domains is the one deliberate exception, as in test/isolation.test.ts: switched on, not forced.
  const open = fence.filter(r => !r.relrowsecurity || (!r.relforcerowsecurity && r.relname !== 'tenant_domains')).map(r => r.relname);
  check('row-level security', fence.length > 20 && !open.length, open.length ? `not fenced: ${open.join(', ')}` : `${fence.length} community tables fenced`);

  // One community at a time, as the fence requires even of the schema owner.
  const inTenant = async <T>(c: pg.Client, id: string, sql: string, params: unknown[]) => {
    await c.query('begin');
    try { await c.query(`select set_config('app.tenant_id', $1, true)`, [id]); return (await c.query(sql, params)).rows[0] as T; }
    finally { await c.query('rollback'); }
  };
  const tenants = (await dst.query(`select id, slug from app.tenants order by slug`)).rows;
  someTenant = tenants[0]?.id ?? '';

  // The audit trail matches the live one up to the restore time: nothing lost, nothing later.
  const lost: string[] = []; let events = 0, later = 0;
  for (const t of tenants) {
    const q = `select count(*)::int as n, coalesce(max(id), 0)::text as last,
      (select count(*)::int from app.audit_events where at > $1::timestamptz + interval '5 minutes') as later from app.audit_events where at <= $1`;
    const [a, b] = [await inTenant<any>(src, t.id, q, [at]), await inTenant<any>(dst, t.id, q, [at])];
    events += b.n; later += b.later;
    if (a.n !== b.n || a.last !== b.last) lost.push(`${t.slug} ${b.n}/${a.n}`);
  }
  check('audit trail up to the restore time', tenants.length > 0 && !lost.length && later === 0,
    lost.length ? `differs: ${lost.join('; ')}` : `${events} events as live${later ? `, but ${later} from after the restore time` : ''}`);

  // Community data came back: each community's main records, live count against restored.
  const tables = ['people', 'units', 'work_orders', 'journals', 'approval_requests', 'files'];
  const have = new Set((await dst.query(`select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'app'`)).rows.map(r => r.relname));
  let rows = 0; const short: string[] = [];
  for (const t of tenants) for (const tbl of tables.filter(x => have.has(x))) {
    const q = `select count(*)::int as n from app.${tbl} where created_at <= $1`;
    const [a, b] = [(await inTenant<any>(src, t.id, q, [at])).n, (await inTenant<any>(dst, t.id, q, [at])).n];
    rows += b;
    if (b < a) short.push(`${t.slug}.${tbl} ${b}/${a}`);
  }
  check('community records', tenants.length > 0 && rows > 0 && !short.length, short.length ? `missing rows: ${short.join('; ')}` : `${tenants.length} communities, ${rows} records`);
} finally {
  await src.end(); await dst.end();
}

// The app's own login, in the restored copy: it can sign in and sees no community rows until a
// community is chosen.
try {
  const web = await connect(webUrl);
  const unfenced = (await web.query(`select (select count(*) from app.people)::int + (select count(*) from app.work_orders)::int as n`)).rows[0].n;
  await web.query('begin'); await web.query(`select set_config('app.tenant_id', $1, true)`, [someTenant]);
  const fenced = (await web.query(`select count(*)::int as n from app.people`)).rows[0].n;
  await web.query('rollback'); await web.end();
  check("the app's login", unfenced === 0 && fenced > 0, `sees ${unfenced} rows with no community chosen, ${fenced} people in one community`);
} catch (e) {
  check("the app's login", false, (e as Error).message.replace(/password[^ ]*/gi, 'password'));
}

const failed = results.filter(r => !r.ok);
console.log(JSON.stringify({ restoreTime: at, host, passed: results.length - failed.length, failed: failed.length }));
process.exit(failed.length ? 1 : 0);
