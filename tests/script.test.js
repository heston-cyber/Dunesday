// Tests for apps-script/Code.gs (the Sheet's script), run in Node with tests/gas.js.
// Run: node --test tests/
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { makeBook, makeRunner } = require('./gas');

const ADMIN = 'admin-0000-1111-2222-333333333333';
const GUEST = 'guest-aaaa-bbbb-cccc-dddddddddddd';
const OTHER = 'other-eeee-ffff-0000-111111111111';
const STRANGER = 'stranger-9999-8888-7777-66666666';

function setup() {
  const book = makeBook({
    seats: [
      ['dune', 'I19', 'Chrissie', OTHER, ''],
      ['dune', 'I18', 'Josh', OTHER, ''],
      ['dune', 'I17', 'Heston Hill', ADMIN, ''],
      ['dune', 'I12', 'Madi', GUEST, ''],
      ['dune', 'I11', '', '', ''],
      ['dune', 'I10', '', '', '']
    ],
    tickets: [
      ['dune', 'WJ8S73N', 'I16, I17, I18, I19', 'Box office', '', ''],
      ['dune', 'WKQJGCC', 'I12, I13, I14, I15', 'Box office', '', ''],
      ['dune', 'WJ8H67Z', 'I10, I11', 'Box office', '', '']
    ],
    admins: [[ADMIN, 'Heston']]
  });
  return makeRunner(book);
}
const seatOf = (res, seat) => res.seats.find(s => s.film === 'dune' && s.seat === seat);
const rowOf = (run, seat) => run.book.getSheetByName('Seats').rows().find(r => r[0] === 'dune' && r[1] === seat);
const admin = (run, body) => run.post(Object.assign({ action: 'admin', token: ADMIN, film: 'dune' }, body));

test('T1 guests still claim, move and give up their own seats as before', () => {
  const run = setup();
  let r = run.post({ action: 'claim', token: STRANGER, film: 'dune', seat: 'I11', name: 'Sam' });
  assert.ok(r.ok); assert.strictEqual(seatOf(r, 'I11').mine, true);
  r = run.post({ action: 'move', token: STRANGER, film: 'dune', from: 'I11', seat: 'I10' });
  assert.ok(r.ok); assert.ok(!seatOf(r, 'I11')); assert.strictEqual(seatOf(r, 'I10').name, 'Sam');
  r = run.post({ action: 'release', token: STRANGER, film: 'dune', seat: 'I10' });
  assert.ok(r.ok); assert.ok(!seatOf(r, 'I10'));
  r = run.post({ action: 'release', token: STRANGER, film: 'dune', seat: 'I12' });
  assert.strictEqual(r.error, 'not_yours');
});

test('T2 only admin phones are told they are admin, and only they see owner ids', () => {
  const run = setup();
  const a = run.get(ADMIN), g = run.get(GUEST), n = run.get('');
  assert.strictEqual(a.admin, true); assert.strictEqual(g.admin, false); assert.strictEqual(n.admin, false);
  assert.ok(seatOf(a, 'I19').owner && seatOf(a, 'I19').owner === seatOf(a, 'I18').owner, 'same phone, same owner id');
  assert.notStrictEqual(seatOf(a, 'I19').owner, seatOf(a, 'I12').owner);
  for (const res of [g, n]) for (const s of res.seats) { assert.ok(!('owner' in s)); assert.ok(!('link' in s)); }
});

test('T3 no response ever contains a raw phone key', () => {
  const run = setup();
  const all = [run.get(ADMIN), run.get(GUEST), admin(run, { op: 'move', seat: 'I12', to: 'I11' }), run.post({ action: 'tickets', token: ADMIN })];
  const text = JSON.stringify(all);
  for (const k of [ADMIN, GUEST, OTHER]) assert.ok(text.indexOf(k) === -1, 'leaked ' + k);
});

test('T4 admin moves a person to an open seat; their phone sees it as theirs', () => {
  const run = setup();
  const r = admin(run, { op: 'move', seat: 'I12', expect: 'Madi', to: 'I19', expectTo: 'Chrissie' });
  assert.ok(r.ok, r.message);
  // I19 was Chrissie's: that is a swap
  assert.strictEqual(seatOf(run.get(GUEST), 'I19').mine, true);
  assert.strictEqual(seatOf(run.get(GUEST), 'I19').name, 'Madi');
  assert.strictEqual(seatOf(run.get(OTHER), 'I12').name, 'Chrissie');
  assert.strictEqual(seatOf(run.get(OTHER), 'I12').mine, true);
  const r2 = admin(run, { op: 'move', seat: 'I19', to: 'I10' });
  assert.ok(r2.ok);
  assert.ok(!seatOf(r2, 'I19'));
  assert.strictEqual(seatOf(run.get(GUEST), 'I10').mine, true);
  assert.strictEqual(rowOf(run, 'I19')[3], '', 'old seat keeps no key');
});

test('T5 the guest\'s door ticket follows the seat', () => {
  const run = setup();
  let t = run.post({ action: 'tickets', token: GUEST });
  assert.deepStrictEqual(t.tickets.map(x => x.order), ['WKQJGCC']);
  admin(run, { op: 'move', seat: 'I12', to: 'I11' });
  t = run.post({ action: 'tickets', token: GUEST });
  assert.deepStrictEqual(t.tickets.map(x => x.order), ['WJ8H67Z']);
  assert.deepStrictEqual(t.tickets[0].mine, ['I11']);
});

test('T6 non-admins cannot use admin actions (stranger, guest, no key, a link code as key)', () => {
  const run = setup();
  for (const token of [STRANGER, GUEST, '', 'gift-0123456789abcdef0123456789abcdef']) {
    const r = run.post({ action: 'admin', op: 'open', token, film: 'dune', seat: 'I17' });
    assert.ok(!r.ok);
  }
  assert.strictEqual(rowOf(run, 'I17')[2], 'Heston Hill');
});

test('T7 stale view is refused: nothing changes if the seat changed since the admin looked', () => {
  const run = setup();
  let r = admin(run, { op: 'open', seat: 'I19', expect: 'Somebody else' });
  assert.strictEqual(r.error, 'changed');
  r = admin(run, { op: 'move', seat: 'I12', expect: 'Madi', to: 'I11', expectTo: 'Riley' });
  assert.strictEqual(r.error, 'changed');
  assert.strictEqual(rowOf(run, 'I19')[2], 'Chrissie'); assert.strictEqual(rowOf(run, 'I12')[2], 'Madi');
});

test('T8 open up and rename', () => {
  const run = setup();
  let r = admin(run, { op: 'open', seat: 'I18', expect: 'Josh' });
  assert.ok(r.ok); assert.ok(!seatOf(r, 'I18'));
  r = admin(run, { op: 'rename', seat: 'I19', name: 'Chrissie W' });
  assert.ok(r.ok); assert.strictEqual(seatOf(run.get(OTHER), 'I19').name, 'Chrissie W');
  assert.strictEqual(seatOf(run.get(OTHER), 'I19').mine, true, 'rename keeps the phone');
});

test('T9 give a seat to someone who already has one', () => {
  const run = setup();
  const owner = seatOf(run.get(ADMIN), 'I12').owner;
  const r = admin(run, { op: 'give', seat: 'I11', name: 'Riley', owner });
  assert.ok(r.ok, r.message);
  assert.strictEqual(seatOf(run.get(GUEST), 'I11').mine, true);
  const bad = admin(run, { op: 'give', seat: 'I10', name: 'X', owner: 'nobody00' });
  assert.strictEqual(bad.error, 'changed');
});

test('T10 give a seat to someone new: link, open it once, then it is used', () => {
  const run = setup();
  const r = admin(run, { op: 'give', seat: 'I10', name: 'Brayden' });
  assert.ok(r.ok); assert.match(r.link, /^gift-[0-9a-f]{32}$/);
  assert.strictEqual(seatOf(run.get(ADMIN), 'I10').link, r.link, 'admin can see the link again');
  assert.ok(!('link' in seatOf(run.get(GUEST), 'I10')));
  const a = run.post({ action: 'adopt', token: STRANGER, code: r.link });
  assert.ok(a.ok); assert.deepStrictEqual(a.adopted.map(x => x.seat), ['I10']);
  assert.strictEqual(seatOf(run.get(STRANGER), 'I10').mine, true);
  const again = run.post({ action: 'adopt', token: OTHER, code: r.link });
  assert.strictEqual(again.error, 'used');
  assert.strictEqual(seatOf(run.get(STRANGER), 'I10').mine, true);
  assert.strictEqual(run.post({ action: 'adopt', token: OTHER, code: 'notagiftcode-12345678' }).error, 'bad_link');
});

test('T11 bad seats and unknown admin actions change nothing', () => {
  const run = setup();
  assert.strictEqual(admin(run, { op: 'move', seat: 'Z99', to: 'I10' }).error, 'bad_seat'); // first call also adds missing seat rows, as before
  const before = JSON.stringify(run.book.getSheetByName('Seats').rows());
  assert.strictEqual(admin(run, { op: 'move', seat: 'I12', to: 'Z99' }).error, 'bad_seat');
  assert.strictEqual(admin(run, { op: 'move', seat: 'I10', to: 'I11' }).error, 'empty');
  assert.strictEqual(admin(run, { op: 'explode', seat: 'I10' }).error, 'bad_request');
  assert.strictEqual(admin(run, { op: 'give', seat: 'I10', name: '' }).error, 'bad_name');
  assert.strictEqual(JSON.stringify(run.book.getSheetByName('Seats').rows()), before);
});

test('T12 names that look like formulas are stored as text', () => {
  const run = setup();
  admin(run, { op: 'give', seat: 'I10', name: '=IMPORTXML(1)' });
  assert.strictEqual(seatOf(run.get(ADMIN), 'I10').name, '=IMPORTXML(1)');
});

test('T13 a link code cannot be used as a phone key (no ticket, no claim) before it is opened', () => {
  const run = setup();
  const link = admin(run, { op: 'give', seat: 'I10', name: 'Brayden' }).link;
  assert.strictEqual(run.post({ action: 'tickets', token: link }).ok, false);
  assert.strictEqual(run.post({ action: 'claim', token: link, film: 'dune', seat: 'I11', name: 'X' }).ok, false);
  assert.strictEqual(run.post({ action: 'release', token: link, film: 'dune', seat: 'I10' }).ok, false);
  assert.strictEqual(rowOf(run, 'I10')[2], 'Brayden');
});

test('T14 a long or oddly spaced name typed in the Sheet can still be moved', () => {
  const run = setup();
  const long = 'Bartholomew  Maximilian Fitzgerald-Worthington III';
  run.book.getSheetByName('Seats').cells[4][2] = long;   // I12, typed by hand
  const shown = seatOf(run.get(ADMIN), 'I12').name;
  const r = admin(run, { op: 'move', seat: 'I12', expect: shown.trim().slice(0, 30), to: 'I11', expectTo: '' });
  assert.ok(r.ok, r.message);
  assert.strictEqual(seatOf(run.get(GUEST), 'I11').mine, true);
});
