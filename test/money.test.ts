// Phase 3: bills by occupier type (CAM as a share of actual costs, with GST, addressed to the company
// in the office), an operator's monthly invoice with its service credit (each side writes only its
// own part, and paying the site's voucher marks it paid), facility bookings charged through the
// ledger, the month's close and the Buying list.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { addDays, localNow } from '../server/src/services/schedule.ts';
import { buildCommunity, startHarness, type Harness } from './helpers.ts';

let h: Harness;
let A: Awaited<ReturnType<typeof buildCommunity>>;
let accounts: any[], bank: any, roles: any[];
let officeA: any, officeB: any, kavitha: ReturnType<Harness['client']>, owner: ReturnType<Harness['client']>, neighbour: ReturnType<Harness['client']>;
let committee: ReturnType<Harness['client']>;
const today = localNow('Asia/Kolkata').day;
const thisMonth = today.slice(0, 8) + '01';
const lastMonth = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 2, 1)).toISOString().slice(0, 10);
const ok = (r: { status: number; body: any }, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };
const acct = (key: string) => accounts.find(a => a.system_key === key || a.code === key);
const dues = async (c: ReturnType<Harness['client']>, unitId: string) =>
  ok(await c.get('/api/my/dues')).homes.find((x: any) => x.unit.id === unitId)?.dues?.balance ?? 0;

before(async () => {
  h = await startHarness();
  A = await buildCommunity(h, 'alpha');
  roles = ok(await A.admin.get('/api/roles'));
  accounts = ok(await A.admin.get('/api/finance/accounts'));
  bank = ok(await A.admin.post('/api/finance/accounts', { name: 'Operating account', cashKind: 'bank', bankName: 'Sample Bank', last4: '4321',
    opening: '10,00,000', openedOn: addDays(lastMonth, -5) }));
  accounts = ok(await A.admin.get('/api/finance/accounts'));
  // Two offices, one company in them; an owner in A-101 and in B-101.
  const officeType = A.types.find((t: any) => t.code === 'office') ?? ok(await A.admin.post('/api/unit-types', { code: 'office', name: 'Office', category: 'commercial' }));
  officeA = ok(await A.admin.post('/api/units', { nodeId: A.blockA.id, unitTypeId: officeType.id, label: 'O-101', superSqft: 1500 }));
  officeB = ok(await A.admin.post('/api/units', { nodeId: A.blockA.id, unitTypeId: officeType.id, label: 'O-102', superSqft: 500 }));
  await h.asOwner(A.id, `update app.units set super_sqft = 1200 where id = any ($1)`, [[A.unitA.id, A.unitB.id]]);
  const k = await A.person('Kavitha Office', '+919333300001');
  const org = (await h.asOwner(A.id, `insert into app.organisations (name, kind) values ('Brightline Analytics', 'company') returning id`))[0].id;
  await h.asOwner(A.id, `insert into app.organisation_units (organisation_id, unit_id, basis, starts_on) values ($1, $2, 'lease', '2025-01-01'), ($1, $3, 'lease', '2025-01-01')`,
    [org, officeA.id, officeB.id]);
  await h.asOwner(A.id, `insert into app.organisation_people (organisation_id, person_id, position, starts_on) values ($1, $2, 'admin', '2025-01-01')`, [org, k.id]);
  ok(await A.admin.post('/api/members', { personId: k.id, roleId: roles.find(r => r.key === 'occupier_admin').id }));
  kavitha = h.client(A.host, await h.sessionFor(A.id, '+919333300001'));
  for (const [name, phone, unit] of [['Lakshmi Owner', '+919333300002', A.unitA.id], ['Neighbour Owner', '+919333300003', A.unitB.id]] as const) {
    const p = await A.person(name, phone);
    await h.asOwner(A.id, `insert into app.ownerships (unit_id, person_id, share_pct) values ($1, $2, 100)`, [unit, p.id]);
    ok(await A.admin.post('/api/members', { personId: p.id, roleId: roles.find(r => r.key === 'owner').id }));
  }
  owner = h.client(A.host, await h.sessionFor(A.id, '+919333300002'));
  neighbour = h.client(A.host, await h.sessionFor(A.id, '+919333300003'));
  // A committee member who votes on spending.
  const cm = await A.person('Committee Member', '+919333300004');
  ok(await A.admin.post('/api/members', { personId: cm.id, roleId: roles.find(r => r.key === 'committee_member').id }));
  ok(await A.admin.post(`/api/committees/${ok(await A.admin.get('/api/committees'))[0].id}/seats`, { personId: cm.id }));
  committee = h.client(A.host, await h.sessionFor(A.id, '+919333300004'));
  // Last month's common-area spending: security ₹60,000 and housekeeping ₹40,000.
  for (const [code, amount] of [['5010', 60000], ['5020', 40000]] as const)
    ok(await A.admin.post('/api/finance/payments', { date: addDays(lastMonth, 10), accountId: bank.id, amount, mode: 'neft', reference: `N${code}`,
      narration: 'Common area services', debitAccountId: acct(code).id }));
});
after(() => h.close());

describe('bills by occupier type', () => {
  test('CAM shares last month\'s actual costs by area among the offices, with a margin and GST, addressed to the company', async () => {
    const plan = ok(await A.admin.post('/api/finance/plans', { name: 'CAM: offices', frequency: 'monthly', basis: 'share', areaField: 'super_sqft',
      spaceUses: ['office'], billTo: 'occupier', costAccountIds: [acct('5010').id, acct('5020').id], markupPct: 10, gstPct: 18,
      scopeNodeId: A.root.id, accountId: acct('cam').id }));
    const run = ok(await A.admin.post('/api/finance/runs', { planId: plan.id, periodLabel: 'Last month\'s costs', issueOn: today }));
    assert.equal(run.pool, 11000000, '₹1,00,000 spent plus 10%');
    assert.equal(run.units, 2, 'only the offices');
    assert.equal(run.total, 11000000);
    assert.equal(run.gst, 1980000);
    const detail = ok(await A.admin.get(`/api/finance/runs/${run.id}`));
    const line = (id: string) => detail.lines.find((l: any) => l.unit_id === id);
    assert.equal(Number(line(officeA.id).amount_paise), 8250000, '1,500 of 2,000 sq ft');
    assert.equal(Number(line(officeB.id).amount_paise), 2750000);
    ok(await A.admin.post(`/api/finance/runs/${run.id}/post`, {}));
    const tb = ok(await A.admin.get('/api/finance/reports/trial'));
    assert.equal(tb.totals.debit, tb.totals.credit);
    assert.equal(tb.rows.find((r: any) => r.name === 'GST collected').credit, 1980000);
    // The company's admin sees the bills, numbered and in its name; a homeowner sees none of them.
    const bills = ok(await kavitha.get('/api/my/bills'));
    assert.equal(bills.length, 2);
    assert.ok(bills.every((b: any) => /^BL-\d{4}$/.test(b.bill_no) && b.bill_to === 'Brightline Analytics'));
    const one = ok(await kavitha.get(`/api/bills/${run.id}/${officeA.id}`));
    assert.equal(Number(one.amount_paise) + Number(one.gst_paise), 9735000);
    assert.equal((await owner.get(`/api/bills/${run.id}/${officeA.id}`)).status, 404);
    assert.equal(ok(await owner.get('/api/my/bills')).length, 0);
    assert.equal(await dues(kavitha, officeA.id), 9735000);
  });

  test('a plan for homes charges only the homes, in the owner\'s name', async () => {
    const plan = ok(await A.admin.post('/api/finance/plans', { name: 'Maintenance: homes', frequency: 'monthly', basis: 'area', areaField: 'super_sqft', rate: 3,
      spaceUses: ['home'], scopeNodeId: A.root.id, accountId: acct('maintenance').id }));
    const run = ok(await A.admin.post('/api/finance/runs', { planId: plan.id, periodLabel: 'This month', issueOn: today }));
    assert.equal(run.units, 2);
    assert.equal(run.gst, 0);
    ok(await A.admin.post(`/api/finance/runs/${run.id}/post`, {}));
    const mine = ok(await owner.get('/api/my/bills'));
    assert.equal(mine.length, 1);
    assert.equal(mine[0].bill_to, 'Lakshmi Owner');
    assert.equal(Number(mine[0].amount_paise), 360000);
  });

  test('a share of costs needs expense accounts, and something spent', async () => {
    ok(await A.admin.post('/api/finance/plans', { name: 'Bad share', frequency: 'monthly', basis: 'share', areaField: 'super_sqft', costAccountIds: [bank.id],
      scopeNodeId: A.root.id, accountId: acct('cam').id }), 400);
    const plan = ok(await A.admin.post('/api/finance/plans', { name: 'CAM, nothing spent', frequency: 'monthly', basis: 'share', areaField: 'super_sqft',
      spaceUses: ['office'], costAccountIds: [acct('5090').id], scopeNodeId: A.root.id, accountId: acct('cam').id }));
    ok(await A.admin.post('/api/finance/runs', { planId: plan.id, periodLabel: 'x', issueOn: today }), 400);
  });
});

describe('the operator\'s invoice', () => {
  const OP = 'ops-z.test.local';
  let op: ReturnType<Harness['client']>, contract: string, invoiceId: string;

  before(async () => {
    const q = async (sql: string, p: unknown[]) => (await h.platform.query(sql, p)).rows[0];
    const opId = (await q(`select platform.create_operator('ops-z', 'Ops Z Services', 'Ops Z Services Private Limited', true) as id`, [])).id;
    const client = (await q(`select platform.add_client($1, 'Alpha Owners Association', 'association') as id`, [opId])).id;
    contract = (await q(`select platform.create_contract($1, $2, 'Z-ALPHA-01', 'Integrated facility management', array['management','security','housekeeping'],
      current_date - 120, current_date + 300, array[$3::uuid]) as id`, [opId, client, A.id])).id;
    await q(`select platform.set_contract_terms($1, $2, $3, 10000000, 18, 1, 10, 'OPZ')`, [opId, contract, A.id]);
    await q(`select platform.add_operator_staff($1, 'Priya Portfolio', '+919444400001', 'portfolio_head') as id`, [opId]);
    const start = ok(await h.client(OP).post('/api/auth/otp/start', { phone: '9444400001' }));
    const v = await h.client(OP).post('/api/auth/otp/verify', { challengeId: start.challengeId, code: start.devCode });
    op = h.client(OP, /pragati_session=([^;]+)/.exec(String(v.raw.headers['set-cookie']))![1]);
  });

  test('the office works out the fee, the service credit for last month and GST; the site never sees a draft', async () => {
    const list = ok(await op.get('/api/operator/invoices'));
    assert.equal(list.toRaise.length, 1);
    const pre = ok(await op.get(`/api/operator/invoices/preview?contractId=${contract}&siteId=${A.id}&month=${thisMonth.slice(0, 7)}`));
    assert.equal(pre.fee, 10000000);
    assert.equal(pre.total, pre.fee - pre.credit + Math.round((pre.fee - pre.credit) * 0.18));
    assert.match(pre.creditNote, /service credit/i);
    const d = ok(await op.post('/api/operator/invoices', { contractId: contract, siteId: A.id, month: thisMonth.slice(0, 7) }));
    invoiceId = d.id;
    assert.match(d.ref, /^OPZ\/\d{4}-\d{2}\/0001$/);
    assert.equal(ok(await A.admin.get('/api/operator-invoices')).length, 0, 'drafts stay with the operator');
    ok(await op.post(`/api/operator/invoices/${invoiceId}/issue`, {}));
    const seen = ok(await A.admin.get('/api/operator-invoices'));
    assert.equal(seen.length, 1);
    assert.equal(seen[0].operator, 'Ops Z Services');
    ok(await op.post('/api/operator/invoices', { contractId: contract, siteId: A.id, month: thisMonth.slice(0, 7) }), 409);
  });

  test('each side writes only its own part, and an issued invoice is fixed', async () => {
    await assert.rejects(h.asApp(A.id, `update app.operator_invoices set fee_paise = 1 where id = $1`, [invoiceId]), /cannot be changed/);
    await assert.rejects(h.asApp(A.id, `update app.operator_invoices set status = 'cancelled', cancel_note = 'x x' where id = $1`, [invoiceId]));
    const [o] = (await h.platform.query(`select id from app.operators where slug = 'ops-z'`)).rows;
    const c = await h.pool.connect();
    try {
      await c.query('begin'); await c.query(`select set_config('app.operator_id', $1, true)`, [o.id]);
      await assert.rejects(c.query(`update app.operator_invoices set dispute_note = 'all fine', paid_on = current_date where id = $1`, [invoiceId]), /site's part/);
      await c.query('rollback'); await c.query('begin'); await c.query(`select set_config('app.operator_id', $1, true)`, [o.id]);
      await assert.rejects(c.query(`insert into app.operator_invoices (tenant_id, contract_id, ref, month, issue_on, due_on, fee_paise, gst_pct, gst_paise, total_paise,
          status, paid_on, prepared_by) select $1, $2, 'OPZ/X/9999', date_trunc('month', current_date + 40)::date, current_date, current_date, 100, 0, 0, 100, 'paid', current_date, s.id
        from app.operator_staff s limit 1`, [A.id, contract]), /nothing decided by the site/);
    } finally { await c.query('rollback'); c.release(); }
  });

  test('only the treasurer accepts; the voucher goes through approval, and paying it marks the invoice paid for both', async () => {
    const sm = await A.person('Site Manager', '+919333300009');
    ok(await A.admin.post('/api/members', { personId: sm.id, roleId: roles.find(r => r.key === 'site_manager').id }));
    const manager = h.client(A.host, await h.sessionFor(A.id, '+919333300009'));
    assert.equal((await manager.post(`/api/operator-invoices/${invoiceId}/accept`, {})).status, 403, 'the operator\'s own site manager does not accept its invoice');
    const acc = ok(await A.admin.post(`/api/operator-invoices/${invoiceId}/accept`, {}));
    const inv = ok(await A.admin.get(`/api/operator-invoices/${invoiceId}`));
    assert.equal(inv.status, 'accepted');
    const voucher = ok(await A.admin.get(`/api/finance/vouchers/${acc.voucher.id}`));
    assert.equal(Number(voucher.amount_paise), Number(inv.total_paise));
    assert.equal(Number(voucher.tds_paise), Math.round((Number(inv.fee_paise) - Number(inv.credit_paise)) * 0.02));
    assert.equal(voucher.vendor, 'Ops Z Services');
    ok(await committee.post(`/api/approvals/${acc.voucher.approvalId}/vote`, { vote: 'approve' }));
    ok(await A.admin.post(`/api/finance/vouchers/${acc.voucher.id}/pay`, { accountId: bank.id, date: today, mode: 'neft', reference: 'NEFT-OPZ-1' }));
    assert.equal(ok(await A.admin.get(`/api/operator-invoices/${invoiceId}`)).status, 'paid');
    const mine = ok(await op.get('/api/operator/invoices')).invoices.find((i: any) => i.id === invoiceId);
    assert.equal(mine.status, 'paid');
    assert.equal(mine.paid_reference, 'NEFT-OPZ-1');
  });
});

describe('facility bookings', () => {
  let hall: string, court: string;
  const tomorrow = addDays(today, 2);

  test('the desk sets up a party hall needing approval and a free court', async () => {
    hall = ok(await A.admin.post('/api/bookings/facilities', { name: 'Party hall', kind: 'hall', nodeId: A.root.id, openTo: ['home'], opensAt: '10:00', closesAt: '22:00',
      slotMinutes: 60, maxHours: 4, fee: 2000, deposit: 5000, needsApproval: true, cancelHours: 24, capacity: 80 })).id;
    court = ok(await A.admin.post('/api/bookings/facilities', { name: 'Tennis court', kind: 'court', nodeId: A.root.id, openTo: ['home', 'office'],
      opensAt: '06:00', closesAt: '21:00', maxHours: 2, perMonth: 1 })).id;
    const list = ok(await kavitha.get('/api/bookings/facilities'));
    assert.deepEqual(list.facilities.map((f: any) => f.name), ['Tennis court'], 'an office sees only what is open to offices');
  });

  test('a booking waits for the desk, charges fee and deposit once confirmed, and a cancellation in time reverses it', async () => {
    const b = ok(await owner.post('/api/bookings', { facilityId: hall, unitId: A.unitA.id, date: tomorrow, start: '18:00', hours: 3, guests: 40, purpose: 'Birthday' }));
    assert.equal(b.status, 'requested');
    assert.equal(await dues(owner, A.unitA.id), 360000, 'nothing charged yet');
    ok(await neighbour.post('/api/bookings', { facilityId: hall, unitId: A.unitB.id, date: tomorrow, start: '20:00', hours: 2 }), 409);
    ok(await neighbour.post('/api/bookings', { facilityId: hall, unitId: A.unitA.id, date: tomorrow, start: '12:00', hours: 1 }), 403);
    ok(await owner.post('/api/bookings', { facilityId: hall, unitId: A.unitA.id, date: tomorrow, start: '10:30', hours: 1 }), 400);
    const day = ok(await neighbour.get(`/api/bookings/day?facilityId=${hall}&date=${tomorrow}`));
    assert.deepEqual(Object.keys(day.taken[0]).sort(), ['end', 'mine', 'start', 'status'], 'neighbours see the time, not who');
    ok(await owner.post(`/api/bookings/${b.id}/approve`, {}), 403);
    ok(await A.admin.post(`/api/bookings/${b.id}/approve`, {}));
    assert.equal(await dues(owner, A.unitA.id), 360000 + 700000);
    ok(await owner.post(`/api/bookings/${b.id}/cancel`, { note: 'Party moved' }));
    assert.equal(await dues(owner, A.unitA.id), 360000);
    const tb = ok(await A.admin.get('/api/finance/reports/trial'));
    assert.equal(tb.totals.debit, tb.totals.credit);
  });

  test('a free court confirms at once, within the monthly limit', async () => {
    const b = ok(await kavitha.post('/api/bookings', { facilityId: court, unitId: officeA.id, date: tomorrow, start: '07:00', hours: 1 }));
    assert.equal(b.status, 'confirmed');
    ok(await kavitha.post('/api/bookings', { facilityId: court, unitId: officeA.id, date: tomorrow, start: '09:00', hours: 1 }), 409);
    ok(await kavitha.post('/api/bookings', { facilityId: court, unitId: officeA.id, date: tomorrow, start: '10:00', hours: 3 }), 400);
  });

  test('after the booking the desk returns the deposit, keeping part with a reason', async () => {
    const b = ok(await owner.post('/api/bookings', { facilityId: hall, unitId: A.unitA.id, date: tomorrow, start: '11:00', hours: 2 }));
    ok(await A.admin.post(`/api/bookings/${b.id}/approve`, {}));
    ok(await A.admin.post(`/api/bookings/${b.id}/deposit`, { kept: 0 }), 409);
    await h.asOwner(A.id, `update app.bookings set starts_at = now() - interval '5 hours', ends_at = now() - interval '3 hours' where id = $1`, [b.id]);
    ok(await A.admin.post(`/api/bookings/${b.id}/deposit`, { kept: 1000 }), 400);
    ok(await A.admin.post(`/api/bookings/${b.id}/deposit`, { kept: 1000, note: 'Broken chair' }));
    assert.equal(await dues(owner, A.unitA.id), 360000 + 200000 + 100000, 'fee and the ₹1,000 kept stay on the dues');
    const desk = ok(await A.admin.get('/api/bookings/desk'));
    assert.equal(desk.deposits.length, 0);
  });
});

describe('closing the month and buying', () => {
  test('the month shows each step and what is left', async () => {
    const m = ok(await A.admin.get(`/api/finance/month?month=${today.slice(0, 7)}`));
    assert.equal(m.steps.bills.plans.filter((p: any) => p.state === 'posted').length, 2);
    assert.equal(m.steps.reconciled.done, false);
    assert.ok(m.steps.collected.billed > 0);
    assert.equal(m.canClose, false, 'the month has not ended');
    assert.equal((await owner.get('/api/finance/month')).status, 403);
  });

  test('Buying lists the operator\'s contract with its latest invoice', async () => {
    const b = ok(await A.admin.get('/api/buying'));
    assert.equal(b.services[0].ref, 'Z-ALPHA-01');
    assert.equal(b.services[0].latest_invoice.status, 'paid');
    assert.ok(b.vendors.some((v: any) => v.name === 'Ops Z Services' && v.operator));
    assert.equal((await owner.get('/api/buying')).status, 403);
  });
});
