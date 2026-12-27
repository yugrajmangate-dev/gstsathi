import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startKeepAwake } from '../src/server/keepAwake.js';

const UNTIL = '2027-01-08T12:30:00Z';

test('keep-awake visits /api/health inside the window and stops at the end', async () => {
  let clock = Date.parse('2026-12-27T14:00:00Z');
  const visits: string[] = [];
  const keep = startKeepAwake({ url: 'https://gstsathi.onrender.com', until: UNTIL, now: () => clock, fetch: async (url) => { visits.push(url); } });
  assert.ok(keep);
  assert.equal(keep.target, 'https://gstsathi.onrender.com/api/health');
  assert.equal(await keep.tick(), true);
  clock = Date.parse(UNTIL);
  assert.equal(await keep.tick(), false);
  assert.deepEqual(visits, ['https://gstsathi.onrender.com/api/health']);
});

test('a failed visit does not throw', async () => {
  const keep = startKeepAwake({ url: 'https://gstsathi.onrender.com', until: UNTIL, now: () => Date.parse('2026-12-27T14:00:00Z'), fetch: async () => { throw new Error('502'); } });
  assert.equal(await keep!.tick(), true);
  keep!.stop();
});

test('keep-awake is off without an address, without an end time, or after the end time', () => {
  const now = () => Date.parse('2027-01-09T00:00:00Z');
  assert.equal(startKeepAwake({ url: undefined, until: UNTIL }), undefined);
  assert.equal(startKeepAwake({ url: 'https://gstsathi.onrender.com', until: undefined }), undefined);
  assert.equal(startKeepAwake({ url: 'https://gstsathi.onrender.com', until: 'soon' }), undefined);
  assert.equal(startKeepAwake({ url: 'https://gstsathi.onrender.com', until: UNTIL, now }), undefined);
});
