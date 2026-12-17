const SHEET_NAME = 'Seats';
const MOVIES_URL = 'http://hillmovienights.wranglerportal.com/movies.json';
const MAX_PER_DEVICE = 1000; // no real limit (Heston, Dec 17): one phone can hold any number of seats
const HEADERS = ['Movie', 'Seat', 'Name', 'Owner key (leave alone)', 'Updated'];
const LEGACY_IDS = { 'doomsday': 'doom', 'avengers: doomsday': 'doom' };
const ARCADE_SHEET = 'Arcade';
const ARCADE_HEADERS = ['Name', 'Distance (m)', 'When'];
// Door tickets. These tabs stay private in the sheet: the script hands a phone
// only the orders that cover seats it holds, and every order to admin phones.
const TICKETS_SHEET = 'Tickets';
const TICKET_HEADERS = ['Movie', 'Order / confirmation #', 'Seats it covers', 'How to get in (scan or box office)', 'Code in the QR (blank = same as order #)', 'Note shown with the ticket'];
const ADMINS_SHEET = 'Admins';
const ADMIN_HEADERS = ['Owner key (a phone that can see every ticket)', 'Who'];
// Seats an admin gives to someone who hasn't opened the site yet are held under a
// one-time link code (the key starts with this) until that person opens the link.
const GIFT_PREFIX = 'gift-';

function setupSheet() {
  const sh = getSheet_();
  syncRows_(sh, catalog_(true));
}

function doGet(e) {
  const token = cleanKey_(e && e.parameter && e.parameter.token);
  const sh = getSheet_();
  return json_({ ok: true, admin: isAdmin_(token), seats: listing_(readRows_(sh), token), arcade: arcadeTop_() });
}

function doPost(e) {
  let req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'bad_request', message: 'That request didn\u2019t make sense.' });
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return json_({ ok: false, error: 'busy', message: 'Lots of people are picking right now. Try again in a moment.' });
  }

  try {
    if (req.action === 'score') return arcadeScore_(req);
    // a link code is not a phone: it can only be handed in with 'adopt', never used as a key
    if (cleanKey_(req.token).indexOf(GIFT_PREFIX) === 0) {
      return json_({ ok: false, error: 'bad_request', message: 'This browser is missing its seat key. Reload the page and try again.' });
    }
    if (req.action === 'tickets') return tickets_(cleanKey_(req.token));
    const sh = getSheet_();
    const token = cleanKey_(req.token);
    const film = String(req.film || '').toLowerCase();
    const now = new Date();
    const extra = {};

    let cat;
    try {
      cat = catalog_(false);
    } catch (err) {
      return fail_('setup', 'The movie list couldn\u2019t be loaded. Try again in a minute.', readRows_(sh), token);
    }

    syncRows_(sh, cat);
    const rows = readRows_(sh);

    if (token.length < 16) return fail_('bad_request', 'This browser is missing its seat key. Reload the page and try again.', rows, token);
    if (!cat[film] && req.action !== 'adopt') return fail_('bad_request', 'That movie isn\u2019t on the list.', rows, token);

    const valid = function (seat) { return !!cat[film] && cat[film].seats.indexOf(String(seat || '').toUpperCase()) !== -1; };
    const find = function (seat) {
      const s = String(seat || '').toUpperCase();
      return rows.filter(function (r) { return r.film === film && r.seat === s; })[0] || null;
    };
    const heldByMe = function () {
      return rows.filter(function (r) { return r.film === film && r.name && r.key === token; }).length;
    };

    if (req.action === 'claim') {
      const name = cleanName_(req.name);
      const r = valid(req.seat) ? find(req.seat) : null;
      if (!name) return fail_('bad_name', 'Type a name first.', rows, token);
      if (!r) return fail_('bad_seat', 'That seat isn\u2019t one of ours.', rows, token);
      if (r.name && r.key !== token) return fail_('taken', r.seat + ' was just taken by ' + r.name + '.', rows, token);
      if (!r.name && heldByMe() >= MAX_PER_DEVICE) {
        return fail_('limit', 'One phone can hold up to ' + MAX_PER_DEVICE + ' seats per movie.', rows, token);
      }
      write_(sh, r, name, token, now);

    } else if (req.action === 'release') {
      const r = valid(req.seat) ? find(req.seat) : null;
      if (!r) return fail_('bad_seat', 'That seat isn\u2019t one of ours.', rows, token);
      if (r.name) {
        if (r.key !== token) return fail_('not_yours', 'Only the phone that picked ' + r.seat + ' can give it up.', rows, token);
        write_(sh, r, '', '', now);
      }

    } else if (req.action === 'move') {
      const from = valid(req.from) ? find(req.from) : null;
      const to = valid(req.seat) ? find(req.seat) : null;
      if (!from || !to) return fail_('bad_seat', 'That seat isn\u2019t one of ours.', rows, token);
      if (!from.name || from.key !== token) return fail_('not_yours', 'Only the phone that picked ' + from.seat + ' can move it.', rows, token);
      if (from !== to) {
        if (to.name) {
          const msg = to.key === token ? 'You already hold ' + to.seat + '.' : to.seat + ' was just taken by ' + to.name + '.';
          return fail_('taken', msg, rows, token);
        }
        const name = cleanName_(req.name) || from.name;
        write_(sh, to, name, token, now);
        write_(sh, from, '', '', now);
      }

    } else if (req.action === 'adopt') {
      // someone opened the link an admin texted them: the seats held under that
      // link's code become this phone's
      const code = cleanKey_(req.code);
      if (code.indexOf(GIFT_PREFIX) !== 0 || code.length < 16) return fail_('bad_link', 'That link isn\u2019t right. Ask Heston to send it again.', rows, token);
      const gifts = rows.filter(function (r) { return r.name && r.key === code; });
      if (!gifts.length) return fail_('used', 'That link was already used, or the seat has changed. Ask Heston to send a new one.', rows, token);
      gifts.forEach(function (r) { write_(sh, r, r.name, token, now); });
      extra.adopted = gifts.map(function (r) { return { film: r.film, seat: r.seat, name: r.name }; });

    } else if (req.action === 'admin') {
      if (!isAdmin_(token)) return fail_('not_admin', 'Only an admin phone can change other people\u2019s seats.', rows, token);
      const op = String(req.op || '');
      const seat = valid(req.seat) ? find(req.seat) : null;
      if (!seat) return fail_('bad_seat', 'That seat isn\u2019t one of ours.', rows, token);
      // the admin saw who sat where; if that changed since, stop rather than move the wrong person
      const stale = function (r, expect) {
        if (expect === undefined || expect === null) return false;
        // phones show at most 30 characters of a name, so a longer name typed in the sheet matches by its start
        const have = sameName_(r.name), saw = sameName_(expect);
        return !(have === saw || (String(expect).length >= 30 && have.indexOf(saw) === 0));
      };
      if (stale(seat, req.expect)) return fail_('changed', seat.seat + ' changed since you looked. Check the seats and try again.', rows, token);

      if (op === 'move') {
        // move the person in `seat` to `to`; if `to` is taken, the two swap
        const to = valid(req.to) ? find(req.to) : null;
        if (!to) return fail_('bad_seat', 'That seat isn\u2019t one of ours.', rows, token);
        if (stale(to, req.expectTo)) return fail_('changed', to.seat + ' changed since you looked. Check the seats and try again.', rows, token);
        if (!seat.name) return fail_('empty', 'Nobody is in ' + seat.seat + ' to move.', rows, token);
        if (to !== seat) {
          const a = { name: seat.name, key: seat.key };
          write_(sh, seat, to.name, to.name ? to.key : '', now);
          write_(sh, to, a.name, a.key, now);
        }

      } else if (op === 'open') {
        if (seat.name) write_(sh, seat, '', '', now);

      } else if (op === 'rename') {
        const name = cleanName_(req.name);
        if (!name) return fail_('bad_name', 'Type a name first.', rows, token);
        if (!seat.name) return fail_('empty', seat.seat + ' is open. Give it to someone instead.', rows, token);
        write_(sh, seat, name, seat.key, now);

      } else if (op === 'give') {
        // give the seat to someone who already has a seat (by their owner id),
        // or to someone new, who gets a one-time link to text them
        const name = cleanName_(req.name);
        if (!name) return fail_('bad_name', 'Type their name first.', rows, token);
        let key = '';
        if (req.owner) {
          const who = rows.filter(function (r) { return r.name && r.key && ownerId_(r.key) === String(req.owner); })[0];
          if (!who) return fail_('changed', 'That person no longer holds a seat. Pick someone else.', rows, token);
          key = who.key;
        } else {
          key = GIFT_PREFIX + Utilities.getUuid().replace(/-/g, '');
        }
        write_(sh, seat, name, key, now);
        if (key.indexOf(GIFT_PREFIX) === 0) extra.link = key;

      } else {
        return fail_('bad_request', 'Unknown admin action.', rows, token);
      }

    } else {
      return fail_('bad_request', 'Unknown action.', rows, token);
    }

    SpreadsheetApp.flush();
    return json_(Object.assign({ ok: true, admin: isAdmin_(token), seats: listing_(readRows_(sh), token) }, extra));
  } finally {
    lock.releaseLock();
  }
}

function catalog_(force) {
  const cache = CacheService.getScriptCache();
  const props = PropertiesService.getScriptProperties();
  if (!force) {
    const hit = cache.get('catalog');
    if (hit) return JSON.parse(hit);
  }
  try {
    const res = UrlFetchApp.fetch(MOVIES_URL + '?t=' + Date.now(), { muteHttpExceptions: true, followRedirects: true });
    if (res.getResponseCode() !== 200) throw new Error('movies.json returned ' + res.getResponseCode());
    const data = JSON.parse(res.getContentText());
    const cat = {};
    (data.movies || []).forEach(function (m) {
      if (!m || !m.id) return;
      // a movie can hold seats in more than one row (rows: [{row, seats}]); older entries use row + seats
      const groups = Array.isArray(m.rows) && m.rows.length ? m.rows : [{ row: m.row, seats: m.seats }];
      const seats = [];
      groups.forEach(function (g) {
        if (!g || !g.row || !Array.isArray(g.seats)) return;
        const row = String(g.row).toUpperCase();
        g.seats.forEach(function (n) { seats.push(row + n); });
      });
      if (seats.length) cat[String(m.id).toLowerCase()] = { seats: seats };
    });
    if (!Object.keys(cat).length) throw new Error('movies.json has no movies');
    const text = JSON.stringify(cat);
    cache.put('catalog', text, 300);
    props.setProperty('catalog', text);
    return cat;
  } catch (err) {
    const saved = props.getProperty('catalog');
    if (saved) return JSON.parse(saved);
    throw err;
  }
}

function arcadeSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(ARCADE_SHEET);
  if (!sh) sh = ss.insertSheet(ARCADE_SHEET);
  if (sh.getLastRow() < 1) {
    sh.getRange(1, 1, 1, ARCADE_HEADERS.length).setValues([ARCADE_HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function arcadeTop_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ARCADE_SHEET);
  if (!sh || sh.getLastRow() < 2) return null;
  let top = null;
  sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r) {
    const score = Math.floor(Number(r[1]));
    const name = String(r[0]).trim();
    if (name && score > 0 && (!top || score > top.score)) top = { name: name, score: score };
  });
  return top;
}

function arcadeScore_(req) {
  const name = cleanName_(req.name).slice(0, 20);
  const score = Math.floor(Number(req.score));
  if (!name) return json_({ ok: false, error: 'bad_name', message: 'Add a name first.', arcade: arcadeTop_() });
  if (!(score > 0 && score < 100000)) return json_({ ok: false, error: 'bad_score', message: 'That score didn\u2019t look right.', arcade: arcadeTop_() });
  const current = arcadeTop_();
  if (current && score <= current.score) return json_({ ok: true, newTop: false, arcade: current });
  const sh = arcadeSheet_();
  const safe = /^[=+\-@]/.test(name) ? "'" + name : name;
  sh.getRange(sh.getLastRow() + 1, 1, 1, 3).setValues([[safe, score, new Date()]]);
  SpreadsheetApp.flush();
  return json_({ ok: true, newTop: true, arcade: { name: name, score: score } });
}

/* ---------- door tickets ---------- */

function tabWith_(name, headers) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function adminKeys_() {
  const sh = tabWith_(ADMINS_SHEET, ADMIN_HEADERS);
  const n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, 1).getValues().map(function (r) { return cleanKey_(r[0]); }).filter(function (k) { return k.length >= 16; });
}

function ticketRows_() {
  const sh = tabWith_(TICKETS_SHEET, TICKET_HEADERS);
  const n = sh.getLastRow() - 1;
  if (n < 1) return [];
  return sh.getRange(2, 1, n, TICKET_HEADERS.length).getDisplayValues().map(function (r) {
    const raw = String(r[0]).trim().toLowerCase();
    const order = String(r[1]).trim();
    const seats = String(r[2]).toUpperCase().split(/[^A-Z0-9]+/).filter(function (x) { return /^[A-Z]+\d+$/.test(x); });
    return {
      film: LEGACY_IDS[raw] || raw,
      order: order,
      seats: seats,
      kind: /box|pick/i.test(r[3]) ? 'pickup' : 'scan',
      code: String(r[4]).trim() || order,
      note: String(r[5]).trim()
    };
  }).filter(function (t) { return t.film && t.seats.length && t.code; });
}

function tickets_(token) {
  if (token.length < 16) return json_({ ok: false, error: 'bad_request', message: 'This browser is missing its seat key. Reload the page and try again.' });
  const admin = adminKeys_().indexOf(token) !== -1;
  const held = {};
  readRows_(getSheet_()).forEach(function (r) { if (r.name && r.key === token) held[r.film + '|' + r.seat] = true; });
  const out = [];
  ticketRows_().forEach(function (t) {
    const mine = t.seats.filter(function (s) { return held[t.film + '|' + s]; });
    if (admin || mine.length) out.push({ film: t.film, order: t.order, seats: t.seats, kind: t.kind, code: t.code, note: t.note, mine: mine });
  });
  return json_({ ok: true, admin: admin, tickets: out });
}

function getSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) sh = ss.insertSheet(SHEET_NAME);
  if (sh.getLastRow() < 1) {
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function syncRows_(sh, cat) {
  const have = {};
  readRows_(sh).forEach(function (r) { have[r.film + '|' + r.seat] = true; });
  const add = [];
  Object.keys(cat).forEach(function (id) {
    cat[id].seats.forEach(function (seat) {
      if (!have[id + '|' + seat]) add.push([id, seat, '', '', '']);
    });
  });
  if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, HEADERS.length).setValues(add);
}

function readRows_(sh) {
  const count = sh.getLastRow() - 1;
  if (count < 1) return [];
  return sh.getRange(2, 1, count, HEADERS.length).getValues().map(function (r, i) {
    const raw = String(r[0]).trim().toLowerCase();
    return {
      row: i + 2,
      film: LEGACY_IDS[raw] || raw,
      seat: String(r[1]).trim().toUpperCase(),
      name: String(r[2]).trim(),
      key: String(r[3]).trim()
    };
  });
}

function listing_(rows, token) {
  // admin phones also get, per seat, a short id of the phone that holds it (to
  // group a person's seats and give a seat to the same person), and the link
  // code of seats given to someone who hasn't opened their link yet. Raw phone
  // keys never leave the sheet.
  const admin = isAdmin_(token);
  return rows.filter(function (r) { return r.film && r.name; }).map(function (r) {
    const out = { film: r.film, seat: r.seat, name: r.name, mine: !!token && r.key === token };
    if (admin) {
      if (r.key.indexOf(GIFT_PREFIX) === 0) out.link = r.key;
      else if (r.key) out.owner = ownerId_(r.key);
    }
    return out;
  });
}

let ADMIN_KEYS_ = null;
function isAdmin_(token) {
  if (!token || token.length < 16 || token.indexOf(GIFT_PREFIX) === 0) return false;
  if (!ADMIN_KEYS_) ADMIN_KEYS_ = adminKeys_();
  return ADMIN_KEYS_.indexOf(token) !== -1;
}

function ownerId_(key) {
  const d = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'hmn-owner|' + key, Utilities.Charset.UTF_8);
  return d.slice(0, 6).map(function (b) { return ((b + 256) % 256).toString(16).padStart(2, '0'); }).join('');
}

function write_(sh, r, name, key, when) {
  const safe = /^[=+\-@]/.test(name) ? "'" + name : name;
  sh.getRange(r.row, 3, 1, 3).setValues([[safe, key, name ? when : '']]);
  r.name = name;
  r.key = key;
}

function cleanName_(v) {
  return String(v || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 30);
}

function sameName_(v) {
  return String(v || '').replace(/\s+/g, ' ').trim();
}

function cleanKey_(v) {
  return String(v || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 64);
}

function fail_(code, message, rows, token) {
  return json_({ ok: false, error: code, message: message, seats: listing_(rows, token) });
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
