import assert from 'node:assert/strict';
import test from 'node:test';

import { buildQrPayload } from '../../tools/js/utilities-core.js';

test('keeps raw QR text exact and validates web URLs', () => {
  assert.equal(buildQrPayload('raw', { text: '  exact\n' }), '  exact\n');
  assert.equal(buildQrPayload('url', { url: 'https://example.com/a b' }), 'https://example.com/a%20b');
  assert.throws(() => buildQrPayload('url', { url: 'javascript:alert(1)' }), /http/);
});

test('escapes Wi-Fi and vCard delimiters', () => {
  assert.equal(
    buildQrPayload('wifi', { security: 'WPA', ssid: 'Lab;5G', password: 'a:b,c', hidden: true }),
    'WIFI:T:WPA;S:Lab\\;5G;P:a\\:b\\,c;H:true;;',
  );
  const vcard = buildQrPayload('vcard', { given: 'Ada', family: 'Lovelace', organization: 'Math; Lab', email: 'ada@example.com' });
  assert.match(vcard, /^BEGIN:VCARD\r\nVERSION:3\.0/);
  assert.match(vcard, /N:Lovelace;Ada;;;/);
  assert.match(vcard, /ORG:Math\\; Lab/);
  assert.match(vcard, /END:VCARD$/);
});

test('builds email, SMS and calendar payloads with validation', () => {
  assert.equal(buildQrPayload('email', { email: 'a@example.com', subject: 'Hello world' }), 'mailto:a@example.com?subject=Hello+world');
  assert.equal(buildQrPayload('sms', { phone: '+49123', message: 'On my way' }), 'sms:+49123?body=On+my+way');
  const event = buildQrPayload('event', { title: 'Demo', start: '2026-09-20T10:00', end: '2026-09-20T11:00', location: 'Room 1' });
  assert.match(event, /DTSTART:20260920T100000/);
  assert.match(event, /SUMMARY:Demo/);
  assert.throws(() => buildQrPayload('event', { title: 'Backwards', start: '2026-09-20T12:00', end: '2026-09-20T11:00' }), /End must be after start/);
});
