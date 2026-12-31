'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseAdapter } = require('./db.js');
const { createPhoneService } = require('./phone-system.js');

const timestamp = '2030-01-01T00:00:00.000Z';

async function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'future-phone-'));
  const previousDirectory = process.env.FUTURE_DATA_DIR;
  process.env.FUTURE_DATA_DIR = directory;
  const db = new DatabaseAdapter();
  await db.init();
  await db.run(`
    INSERT INTO users (id, name, email, password_hash, role, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, ['user-1', 'Test Business', 'business@example.com', 'hash', 'business', timestamp]);
  await db.run(`
    INSERT INTO bookings (
      id, reference, user_id, type, item_id, item_name, room_index, checkin, checkout,
      adults, children, rooms, first_name, last_name, email, phone, requests,
      total, total_minor, currency, status, payment_status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    'booking-1', 'FT-ABCD1234', 'user-1', 'stay', 'place-1', 'Test Place', 0,
    '2030-02-01', '2030-02-03', 2, 0, 1, 'Test', 'Guest', 'guest@example.com',
    '+15551234567', '', 100, 10000, 'USD', 'confirmed', 'pay_at_property', timestamp
  ]);
  return {
    db,
    service: createPhoneService(db, {
      now: () => timestamp,
      businessEmail: 'business@example.com',
      accountSid: 'AC-test',
      authToken: 'secret',
      fetchImpl: async () => ({
        ok: true,
        headers: { get: () => 'audio/mpeg' },
        arrayBuffer: async () => new TextEncoder().encode('recorded-audio').buffer
      })
    }),
    cleanup: async () => {
      await db.close();
      if (previousDirectory === undefined) delete process.env.FUTURE_DATA_DIR;
      else process.env.FUTURE_DATA_DIR = previousDirectory;
      fs.rmSync(directory, { recursive: true, force: true });
    }
  };
}

function twilioSignature(token, url, params) {
  const payload = Object.keys(params).sort().map(key => `${key}${params[key]}`).join('');
  return crypto.createHmac('sha1', token).update(url + payload).digest('base64');
}

test('phone service handles IVR, booking verification, messages, and voicemail', async t => {
  const context = await fixture();
  t.after(context.cleanup);
  const { service, db } = context;
  const call = { CallSid: 'CA-test', From: '+15551234567', To: '+15557654321', CallStatus: 'in-progress' };

  await t.test(' incoming call returns the DTMF menu', async () => {
    const xml = await service.incoming(call);
    assert.match(xml, /<Response>/);
    assert.match(xml, /input="dtmf"/);
    assert.match(xml, /booking status/);
  });

  await t.test('booking reference and phone number verify the booking', async () => {
    const referenceXml = await service.bookingReference({ ...call, SpeechResult: 'FT ABCD1234' });
    assert.match(referenceXml, /Enter the phone number/);
    const statusXml = await service.bookingStatus({ ...call, Digits: '15551234567#' });
    assert.match(statusXml, /FT-ABCD1234/);
    assert.match(statusXml, /Test Place/);
    assert.match(statusXml, /confirmed/);
    const rejectedXml = await service.bookingStatus({ ...call, Digits: '15559999999#' });
    assert.match(rejectedXml, /could not find a booking/);
  });

  await t.test('booking messages are linked when a reference is present', async () => {
    const xml = await service.message({ ...call, SpeechResult: 'Hello, I need help with FT-ABCD1234.' });
    assert.match(xml, /message has been sent/);
    const messages = await service.listMessages({ id: 'user-1', email: 'business@example.com' });
    const message = messages.find(item => item.kind === 'message');
    assert.equal(message.bookingReference, 'FT-ABCD1234');
    assert.equal(message.callerNumber, call.From);
    assert.deepEqual(await service.listMessages({ id: 'user-2' }), []);
  });

  await t.test('voicemail callback stores recording metadata', async () => {
    const recordXml = await service.menu({ ...call, CallSid: 'CA-voicemail', Digits: '3' });
    assert.match(recordXml, /<Record/);
    const xml = await service.voicemailComplete({
      ...call,
      CallSid: 'CA-voicemail',
      RecordingSid: 'RE-test',
      RecordingUrl: 'https://api.twilio.com/2010-04-01/Accounts/AC-test/Recordings/RE-test.json'
    });
    assert.match(xml, /Thank you/);
    const messages = await service.listMessages({ id: 'user-1', email: 'business@example.com' });
    const voicemail = messages.find(item => item.recordingId === 'RE-test');
    assert.equal(voicemail.status, 'recorded');
    assert.equal(voicemail.hasRecording, true);
    const recording = await service.getRecording(voicemail.id, { id: 'user-1', email: 'business@example.com' });
    assert.equal(recording.contentType, 'audio/mpeg');
    assert.equal(recording.body.toString(), 'recorded-audio');
  });

  await t.test('call records are persisted', async () => {
    const row = await db.get('SELECT * FROM phone_calls WHERE call_sid = ?', ['CA-test']);
    assert.equal(row.booking_reference, 'FTABCD1234');
  });
});

test('Twilio webhook signatures are validated when a token is configured', () => {
  const service = createPhoneService(null, { authToken: 'secret' });
  const url = 'https://example.com/api/phone/incoming';
  const params = { CallSid: 'CA-test', From: '+15551234567' };
  const signature = twilioSignature('secret', url, params);
  assert.equal(service.validateRequest(signature, url, params), true);
  assert.equal(service.validateRequest('invalid', url, params), false);
  assert.equal(createPhoneService(null, { allowInsecure: true }).validateRequest('', url, params), true);
  assert.equal(createPhoneService(null, { allowInsecure: false }).validateRequest('', url, params), false);
});
