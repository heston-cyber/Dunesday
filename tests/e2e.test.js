// Browser tests: an admin phone and guest phones on the local test copy (tests/server.js).
// Run: node --test tests/e2e.test.js   (takes a few minutes: phones re-check every 20 s)
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { chromium } = require('playwright');
const { makeBook } = require('./gas');
const { start } = require('./server');

const ADMIN = 'admin-0000-1111-2222-333333333333';
const GUEST = 'guest-aaaa-bbbb-cccc-dddddddddddd';
const OTHER = 'other-eeee-ffff-0000-111111111111';
const NEWBIE = 'newbie-1234-5678-9abc-def012345678';
const FILM = 'doom';   // Saturday's movie, so nothing here counts as past

let srv, browser;
const book = makeBook({
  seats: [
    [FILM, 'I17', 'Lil Booty', OTHER, ''],
    [FILM, 'I16', 'Mya', OTHER, ''],
    [FILM, 'I15', 'Sam', GUEST, ''],
    [FILM, 'I12', 'Heston Hill', ADMIN, ''],
    [FILM, 'I11', '', '', ''],
    [FILM, 'I10', '', '', '']
  ],
  tickets: [
    [FILM, 'WSNZ2RR', 'I14, I15, I16, I17', 'Scan', '', ''],
    [FILM, 'WSW5N6S', 'I10, I11, I12, I13', 'Scan', '', ''],
    [FILM, 'WXX4B7N', 'I7, I8, I9', 'Scan', '', '']
  ],
  admins: [[ADMIN, 'Heston']]
});

async function phone(key) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());   // no outside requests (fonts, trailers)
  await ctx.addInitScript(k => { try { localStorage.setItem('seats.key', k); } catch (e) {} }, key);
  const page = await ctx.newPage();
  return page;
}
const seat = (page, id) => page.locator('button[aria-label^="Seat ' + id + ',"]').first();
const editor = page => page.locator('#editor');
async function select(page, id) {   // tap a seat so the editor shows it (a second tap on a selected seat clears it)
  await seat(page, id).click();
  if (!(await page.locator('#editor .ed-seat', { hasText: new RegExp('^' + id + '$') }).count())) await seat(page, id).click();
}
const sheetRow = id => book.getSheetByName('Seats').rows().find(r => r[0] === FILM && r[1] === id);
async function openFilm(page) {
  await page.goto(srv.url + '#/' + FILM);
  await page.locator('text=/of \\d+ (open|taken)/').first().waitFor();
}
async function ticketOrders(page) {
  const btn = page.locator('button[data-act="showtix"]:not([data-all])');
  try { await btn.first().waitFor({ timeout: 10000 }); } catch (e) { return []; }
  await btn.first().click();
  const text = await page.locator('.tix-card').allInnerTexts();
  await page.keyboard.press('Escape');
  return ['WSNZ2RR', 'WSW5N6S', 'WXX4B7N'].filter(o => text.join(' ').indexOf(o) !== -1);
}

test.before(async () => {
  srv = await start(book);
  browser = await chromium.launch();
});
test.after(async () => { await browser.close(); srv.server.close(); });

test('B1-B8 admin reassigns; the guest phone and ticket follow', { timeout: 300000 }, async () => {
  const admin = await phone(ADMIN), guest = await phone(GUEST);
  await openFilm(admin); await openFilm(guest);

  // B1 the guest sees their seat and their ticket
  assert.match(await seat(guest, 'I15').innerText(), /Sam/);
  assert.deepStrictEqual(await ticketOrders(guest), ['WSNZ2RR'], 'B1 guest starts on WSNZ2RR');

  // B2 a guest gets no admin controls on someone else's seat
  await select(guest, 'I17');
  assert.match(await editor(guest).innerText(), /Taken\. Ask Heston/, 'B2 no admin panel for guests');
  assert.strictEqual(await guest.locator('[data-act="admovestart"]').count(), 0);

  // B3 the admin moves the guest from I15 to the open I11
  assert.match(await admin.locator('.ro-note').innerText(), /Admin: tap anyone/, 'B3 admin note');
  await select(admin, 'I15');
  await admin.locator('[data-act="admovestart"]').click();
  await seat(admin, 'I11').click();
  await admin.locator('[data-act="admove"]').click();
  await admin.locator('#toast', { hasText: 'moved to I11' }).waitFor();
  assert.strictEqual(sheetRow('I11')[2], 'Sam'); assert.strictEqual(sheetRow('I11')[3], GUEST); assert.strictEqual(sheetRow('I15')[2], '');

  // B4 within ~25 s the guest's phone shows the new seat, says so, and its ticket switches order
  await guest.locator('#toast', { hasText: 'is now I11' }).waitFor({ timeout: 40000 });
  await select(guest, 'I11');
  assert.match(await editor(guest).innerText(), /Your seat/, 'B4 the guest phone holds I11');
  assert.deepStrictEqual(await ticketOrders(guest), ['WSW5N6S'], 'B4 guest now on WSW5N6S');

  // B5 swap: the guest (I11) and Mya (I16) trade places
  await select(admin, 'I11');
  await admin.locator('[data-act="admovestart"]').click();
  await seat(admin, 'I16').click();
  assert.match(await editor(admin).innerText(), /Swap Sam \(I11\) and Mya \(I16\)/);
  await admin.locator('[data-act="admove"]').click();
  await admin.locator('#toast', { hasText: 'Swapped' }).waitFor();
  assert.strictEqual(sheetRow('I16')[3], GUEST); assert.strictEqual(sheetRow('I11')[3], OTHER);
  await guest.locator('#toast', { hasText: 'is now I16' }).waitFor({ timeout: 40000 });

  // B6 rename keeps the phone
  await select(admin, 'I16');
  await admin.locator('#ed-in').fill('Sam Groeschel');
  await admin.locator('[data-act="adrename"]').click();
  await admin.locator('#toast', { hasText: 'Name saved' }).waitFor();
  assert.deepStrictEqual(sheetRow('I16').slice(2, 4), ['Sam Groeschel', GUEST]);

  // B7 give an open seat to someone new, who opens the link on their own phone
  await select(admin, 'I10');
  await admin.locator('#editor [data-act="adgive"]').click();
  await admin.locator('#ad-name').fill('Brayden');
  await admin.locator('[data-act="adgivego"]').click();
  const link = await admin.locator('#ad-link').inputValue();
  assert.match(link, /#\/claim\/gift-[0-9a-f]{32}$/);
  const newbie = await phone(NEWBIE);
  await newbie.goto(link.replace(/^https?:\/\/[^/]+\//, srv.url));
  await newbie.locator('#toast', { hasText: 'in I10' }).waitFor();
  assert.ok(newbie.url().endsWith('#/' + FILM));
  assert.strictEqual(sheetRow('I10')[3], NEWBIE);
  assert.deepStrictEqual(await ticketOrders(newbie), ['WSW5N6S'], 'B7 new person sees their ticket');

  // B8 open up the guest's seat: their phone says so and the ticket goes away
  await admin.bringToFront();
  await select(admin, 'I16');
  admin.once('dialog', d => d.accept());
  await admin.locator('[data-act="adopen"]').click();
  await admin.locator('#toast', { hasText: 'open again' }).waitFor();
  await guest.bringToFront();   // a phone in your hand is the page on screen (a background tab stops checking)
  await guest.locator('#toast', { hasText: 'no longer have a seat' }).waitFor({ timeout: 40000 });
  assert.strictEqual(await guest.locator('button[data-act="showtix"]').count(), 0, 'B8 no ticket left');
});

test('B9 give a seat to someone who already has one (pick them from the list)', { timeout: 120000 }, async () => {
  const admin = await phone(ADMIN);
  await openFilm(admin);
  await select(admin, 'I13');
  await admin.locator('#editor [data-act="adgive"]').click();
  const opts = await admin.locator('#ad-who option').allInnerTexts();
  const pick = opts.find(o => /Brayden/.test(o));
  assert.ok(pick, 'Brayden is in the list: ' + opts.join(' | '));
  await admin.locator('#ad-who').selectOption({ label: pick });
  assert.strictEqual(await admin.locator('#ad-name').inputValue(), 'Brayden', 'name fills in');
  await admin.locator('[data-act="adgivego"]').click();
  await admin.locator('#toast', { hasText: 'Brayden has I13' }).waitFor();
  assert.strictEqual(sheetRow('I13')[3], NEWBIE);
});

test('B10 a guest still claims, moves and gives up their own seat (no admin controls)', { timeout: 120000 }, async () => {
  const guest = await phone('fresh-1111-2222-3333-444444444444');
  const errors = [];
  guest.on('pageerror', e => { if (!/localStorage/.test(e.message)) errors.push(e.message); });
  await openFilm(guest);
  await select(guest, 'I9');
  await guest.locator('#ed-in').fill('Cam');
  await guest.locator('[data-act="claim"]').click();
  await guest.locator('#toast', { hasText: 'Cam is in I9' }).waitFor();
  assert.strictEqual(await guest.locator('[data-act="adgive"]').count(), 0, 'no admin give button for guests');
  await select(guest, 'I9');
  await guest.locator('[data-act="move"]').click();
  await seat(guest, 'I8').click();
  await guest.locator('[data-act="domove"]').click();
  await guest.locator('#toast', { hasText: 'Moved to I8' }).waitFor();
  assert.strictEqual(sheetRow('I8')[2], 'Cam');
  await select(guest, 'I8');
  guest.once('dialog', d => d.accept());
  await guest.locator('[data-act="release"]').click();
  await guest.locator('#toast', { hasText: 'I8 is open again' }).waitFor();
  assert.deepStrictEqual(errors, []);
});
