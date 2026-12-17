# Tests

Nothing here touches the live Sheet or site.

- `node --test tests/script.test.js` runs the Sheet script (`apps-script/Code.gs`) against a stand-in Sheet (`tests/gas.js`): 12 checks.
- `node --test tests/e2e.test.js` serves a local copy of the site with that script behind it (`tests/server.js`) and drives phones in Chromium: an admin phone, guest phones, and someone opening a text-me link. Takes about a minute and a half, since phones re-check every 20 seconds.

`apps-script/Code.original.gs` is the live script before this change, for rollback.
