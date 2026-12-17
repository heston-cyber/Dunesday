// A small stand-in for the Google Apps Script services Code.gs uses, so the
// script can be run and tested in Node. Each call runs in a fresh context, like
// an Apps Script execution; the spreadsheet itself is shared between calls.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

class Sheet {
  constructor(name) { this.name = name; this.cells = []; }
  getLastRow() {
    for (let i = this.cells.length - 1; i >= 0; i--) {
      if ((this.cells[i] || []).some(v => v !== '' && v !== undefined && v !== null)) return i + 1;
    }
    return 0;
  }
  getRange(row, col, nr = 1, nc = 1) {
    const sh = this;
    const read = display => {
      const out = [];
      for (let r = 0; r < nr; r++) {
        const line = [];
        for (let c = 0; c < nc; c++) {
          let v = (sh.cells[row - 1 + r] || [])[col - 1 + c];
          if (v === undefined || v === null) v = '';
          if (display) v = v instanceof Date ? v.toISOString() : String(v);
          line.push(v);
        }
        out.push(line);
      }
      return out;
    };
    return {
      getValues: () => read(false),
      getDisplayValues: () => read(true),
      setValues(vals) {
        if (vals.length !== nr || vals.some(l => l.length !== nc)) throw new Error('setValues size mismatch');
        for (let r = 0; r < nr; r++) {
          sh.cells[row - 1 + r] = sh.cells[row - 1 + r] || [];
          for (let c = 0; c < nc; c++) {
            let v = vals[r][c];
            if (typeof v === 'string' && v[0] === "'") v = v.slice(1); // Sheets shows 'text as text
            sh.cells[row - 1 + r][col - 1 + c] = v;
          }
        }
        return this;
      },
      setFontWeight() { return this; }
    };
  }
  setFrozenRows() {}
  rows() { return this.cells.slice(1).map(r => (r || []).slice()); }
}

class Book {
  constructor() { this.sheets = {}; }
  getSheetByName(n) { return this.sheets[n] || null; }
  insertSheet(n) { return (this.sheets[n] = new Sheet(n)); }
}

function makeBook({ seats = [], tickets = [], admins = [] } = {}) {
  const book = new Book();
  const put = (name, headers, rows) => {
    const sh = book.insertSheet(name);
    sh.cells = [headers].concat(rows.map(r => r.slice()));
  };
  put('Seats', ['Movie', 'Seat', 'Name', 'Owner key (leave alone)', 'Updated'], seats);
  put('Tickets', ['Movie', 'Order / confirmation #', 'Seats it covers', 'How to get in (scan or box office)', 'Code in the QR (blank = same as order #)', 'Note shown with the ticket'], tickets);
  put('Admins', ['Owner key (a phone that can see every ticket)', 'Who'], admins);
  return book;
}

function makeRunner(book, opts = {}) {
  const codePath = opts.codePath || path.join(__dirname, '..', 'apps-script', 'Code.gs');
  const moviesPath = opts.moviesPath || path.join(__dirname, '..', 'movies.json');
  const code = fs.readFileSync(codePath, 'utf8');
  const cache = {}, props = {};
  let lockHeld = false;

  function context() {
    const ctx = {
      SpreadsheetApp: { getActiveSpreadsheet: () => book, flush() {} },
      LockService: { getScriptLock: () => ({ tryLock() { if (lockHeld) return false; lockHeld = true; return true; }, releaseLock() { lockHeld = false; } }) },
      CacheService: { getScriptCache: () => ({ get: k => (k in cache ? cache[k] : null), put(k, v) { cache[k] = v; } }) },
      PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in props ? props[k] : null), setProperty(k, v) { props[k] = v; } }) },
      UrlFetchApp: { fetch: () => ({ getResponseCode: () => 200, getContentText: () => fs.readFileSync(moviesPath, 'utf8') }) },
      ContentService: { MimeType: { JSON: 'json' }, createTextOutput: t => ({ text: t, setMimeType() { return this; } }) },
      Utilities: {
        getUuid: () => crypto.randomUUID(),
        DigestAlgorithm: { SHA_256: 'sha256' },
        Charset: { UTF_8: 'utf8' },
        computeDigest: (alg, s) => Array.from(crypto.createHash(alg).update(String(s), 'utf8').digest()).map(b => (b > 127 ? b - 256 : b))
      },
      console
    };
    vm.createContext(ctx);
    vm.runInContext(code, ctx, { filename: 'Code.gs' });
    return ctx;
  }
  const parse = out => JSON.parse(out.text);
  return {
    get(token) { return parse(context().doGet({ parameter: { token } })); },
    post(body) { return parse(context().doPost({ postData: { contents: JSON.stringify(body) } })); },
    book
  };
}

module.exports = { makeBook, makeRunner };
