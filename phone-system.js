'use strict';

const crypto = require('crypto');
const twilio = require('twilio');

class PhoneError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function escapeXml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;'
  })[character]);
}

function say(text) {
  return `<Say>${escapeXml(text)}</Say>`;
}

function twiml(content) {
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${content}</Response>`;
}

function normalizePhone(value) {
  return String(value || '').replace(/\D/g, '');
}

function normalizeReference(value) {
  const compact = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return /^\d{8}$/.test(compact) ? `FT${compact}` : compact;
}

function phoneMatches(bookingPhone, enteredPhone) {
  const expected = normalizePhone(bookingPhone);
  const actual = normalizePhone(enteredPhone);
  if (expected.length < 7 || actual.length < 7) return false;
  if (expected === actual) return true;
  if (expected.length === 11 && expected.startsWith('1')) return expected.slice(1) === actual;
  if (actual.length === 11 && actual.startsWith('1')) return actual.slice(1) === expected;
  return false;
}

function createPhoneService(db, options = {}) {
  const config = {
    businessName: options.businessName || process.env.PHONE_BUSINESS_NAME || 'Future',
    businessId: options.businessId || process.env.PHONE_BUSINESS_ID || '',
    businessEmail: options.businessEmail || process.env.PHONE_BUSINESS_EMAIL || '',
    accountSid: options.accountSid || process.env.TWILIO_ACCOUNT_SID || '',
    authToken: options.authToken || process.env.TWILIO_AUTH_TOKEN || '',
    allowInsecure: options.allowInsecure !== undefined
      ? options.allowInsecure
      : process.env.NODE_ENV !== 'production' || process.env.PHONE_ALLOW_INSECURE_WEBHOOKS === 'true',
    fetchImpl: options.fetchImpl || globalThis.fetch,
    now: options.now || (() => new Date().toISOString())
  };

  function callSid(body) {
    return String(body.CallSid || body.call_sid || `local-${crypto.randomUUID()}`);
  }

  async function ensureCall(body) {
    const sid = callSid(body);
    const timestamp = config.now();
    const fromNumber = String(body.From || body.from || 'unknown');
    const toNumber = String(body.To || body.to || 'unknown');
    const status = String(body.CallStatus || body.call_status || 'in-progress');
    await db.run(`
      INSERT OR IGNORE INTO phone_calls (
        call_sid, from_number, to_number, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `, [sid, fromNumber, toNumber, status, timestamp, timestamp]);
    await db.run(`
      UPDATE phone_calls SET from_number = ?, to_number = ?, status = ?, updated_at = ?
      WHERE call_sid = ?
    `, [fromNumber, toNumber, status, timestamp, sid]);
    return sid;
  }

  function menuResponse(prefix = '') {
    const prompt = `Welcome to ${config.businessName}. Press 1 for booking status, 2 to leave a booking message, or 3 to leave a voicemail.`;
    return twiml(`
      ${prefix ? say(prefix) : ''}
      <Gather action="/api/phone/menu" method="POST" input="dtmf" numDigits="1" timeout="5">
        ${say(prompt)}
      </Gather>
      ${say('Goodbye.')}
    `);
  }

  function bookingReferencePrompt() {
    return twiml(`
      <Gather action="/api/phone/booking-reference" method="POST" input="speech" timeout="6" speechTimeout="auto" language="en-US">
        ${say('Please say your booking reference. It starts with F T, followed by eight letters or numbers.')}
      </Gather>
      ${say('We did not hear a booking reference.')}
      <Redirect method="POST">/api/phone/menu</Redirect>
    `);
  }

  function phoneNumberPrompt() {
    return twiml(`
      <Gather action="/api/phone/booking-status" method="POST" input="dtmf" numDigits="15" finishedOnKey="#" timeout="8">
        ${say('Thank you. Enter the phone number used for your booking, followed by the pound sign.')}
      </Gather>
      ${say('We did not receive a phone number.')}
      <Redirect method="POST">/api/phone/menu</Redirect>
    `);
  }

  function messagePrompt() {
    return twiml(`
      <Gather action="/api/phone/message" method="POST" input="speech" timeout="8" speechTimeout="auto" language="en-US">
        ${say('Please leave your name, booking reference if you have one, and how our team can help.')}
      </Gather>
      ${say('We did not hear a message.')}
      <Redirect method="POST">/api/phone/menu</Redirect>
    `);
  }

  async function findBooking(reference) {
    const compact = normalizeReference(reference);
    if (!compact) return null;
    const candidates = [String(reference || '').trim().toUpperCase()];
    if (/^\d{8}$/.test(compact)) candidates.push(`FT-${compact}`);
    if (compact.startsWith('FT') && compact.length === 10) candidates.push(`FT-${compact.slice(2)}`);
    for (const candidate of candidates) {
      const row = await db.get('SELECT * FROM bookings WHERE reference = ?', [candidate]);
      if (row) return row;
    }
    return db.get(`
      SELECT * FROM bookings
      WHERE UPPER(REPLACE(REPLACE(reference, '-', ''), ' ', '')) = ?
      LIMIT 1
    `, [compact]);
  }

  function bookingSpeech(booking) {
    const status = String(booking.status || 'confirmed').replace(/_/g, ' ');
    const payment = String(booking.payment_status || 'pay at property').replace(/_/g, ' ');
    return `Your booking ${booking.reference} for ${booking.item_name} is ${status}. It runs from ${booking.checkin} to ${booking.checkout}. Payment status is ${payment}.`;
  }

  async function configuredBusiness() {
    if (config.businessId) return { id: config.businessId };
    if (!config.businessEmail) return null;
    return db.get('SELECT id, email FROM users WHERE email = ?', [config.businessEmail.toLowerCase()]);
  }

  async function insertMessage({ sid, callerNumber, kind, text = '', bookingId = null, status = 'new' }) {
    const id = crypto.randomUUID();
    const timestamp = config.now();
    const business = await configuredBusiness();
    await db.run(`
      INSERT INTO phone_messages (
        id, call_sid, booking_id, business_id, kind, caller_number, body, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [id, sid, bookingId, business ? business.id : null, kind, callerNumber, text, status, timestamp, timestamp]);
    return id;
  }

  async function incoming(body) {
    await ensureCall(body);
    return menuResponse();
  }

  async function menu(body) {
    const sid = await ensureCall(body);
    const digits = String(body.Digits || '').trim();
    if (digits === '1') return bookingReferencePrompt();
    if (digits === '2') return messagePrompt();
    if (digits === '3') {
      await insertMessage({ sid, callerNumber: String(body.From || 'unknown'), kind: 'voicemail', status: 'recording' });
      return twiml(`
        ${say('Please leave your message after the tone.')}
        <Record action="/api/phone/voicemail/complete" method="POST" maxLength="120" timeout="5" playBeep="true" />
        ${say('Thank you for leaving a message. Goodbye.')}
      `);
    }
    return menuResponse(digits ? 'That option is not available.' : 'Please choose an option.');
  }

  async function bookingReference(body) {
    const sid = await ensureCall(body);
    const reference = String(body.SpeechResult || body.Digits || '').trim();
    if (!reference) return menuResponse('We did not hear a booking reference.');
    await db.run('UPDATE phone_calls SET booking_reference = ?, updated_at = ? WHERE call_sid = ?', [
      normalizeReference(reference), config.now(), sid
    ]);
    return phoneNumberPrompt();
  }

  async function bookingStatus(body) {
    const sid = await ensureCall(body);
    const call = await db.get('SELECT booking_reference FROM phone_calls WHERE call_sid = ?', [sid]);
    if (!call || !call.booking_reference) return menuResponse('Please start with your booking reference.');
    const booking = await findBooking(call.booking_reference);
    const enteredPhone = String(body.Digits || body.SpeechResult || '');
    if (!booking || !phoneMatches(booking.phone, enteredPhone)) {
      return menuResponse('We could not find a booking matching that reference and phone number.');
    }
    return twiml(say(bookingSpeech(booking)));
  }

  async function message(body) {
    const sid = await ensureCall(body);
    const text = String(body.SpeechResult || body.Digits || body.Message || '').trim();
    if (!text) return menuResponse('We did not hear a message.');
    const referenceMatch = text.toUpperCase().match(/FT[\s-]?([A-Z0-9]{8})/);
    const booking = referenceMatch ? await findBooking(`FT-${referenceMatch[1]}`) : null;
    await insertMessage({
      sid,
      callerNumber: String(body.From || 'unknown'),
      kind: 'message',
      text,
      bookingId: booking ? booking.id : null
    });
    return twiml(say(`Thank you. Your message has been sent to the ${config.businessName} team.`));
  }

  async function voicemailComplete(body) {
    const sid = await ensureCall(body);
    const recordingUrl = String(body.RecordingUrl || '').trim();
    const recordingSid = String(body.RecordingSid || '').trim();
    const timestamp = config.now();
    const status = recordingUrl ? 'recorded' : 'no_recording';
    const result = await db.run(`
      UPDATE phone_messages SET recording_sid = ?, recording_url = ?, status = ?, updated_at = ?
      WHERE call_sid = ? AND kind = 'voicemail'
    `, [recordingSid || null, recordingUrl || null, status, timestamp, sid]);
    if (!result.changes) {
      await insertMessage({
        sid,
        callerNumber: String(body.From || 'unknown'),
        kind: 'voicemail',
        status
      });
      await db.run(`
        UPDATE phone_messages SET recording_sid = ?, recording_url = ?, status = ?, updated_at = ?
        WHERE call_sid = ? AND kind = 'voicemail'
      `, [recordingSid || null, recordingUrl || null, status, timestamp, sid]);
    }
    return twiml(say('Thank you for leaving a message. Goodbye.'));
  }

  function messageDto(row) {
    return {
      id: row.id,
      kind: row.kind,
      callerNumber: row.caller_number,
      body: row.body,
      status: row.status,
      recordingId: row.recording_sid,
      hasRecording: Boolean(row.recording_url),
      bookingReference: row.booking_reference || null,
      bookingItemName: row.booking_item_name || null,
      createdAt: row.created_at
    };
  }

  async function listMessages(user) {
    const business = await configuredBusiness();
    if (!business) throw new PhoneError(503, 'Set PHONE_BUSINESS_EMAIL or PHONE_BUSINESS_ID for the phone inbox.');
    const userId = typeof user === 'string' ? user : user && user.id;
    if (business.id !== userId) return [];
    const rows = await db.all(`
      SELECT m.*, b.reference AS booking_reference, b.item_name AS booking_item_name
      FROM phone_messages m LEFT JOIN bookings b ON b.id = m.booking_id
      WHERE m.business_id = ?
      ORDER BY m.created_at DESC LIMIT 100
    `, [business.id]);
    return rows.map(messageDto);
  }

  function validateRequest(signature, url, params) {
    if (!config.authToken) return config.allowInsecure;
    return Boolean(signature && twilio.validateRequest(config.authToken, signature, url, params));
  }

  async function getRecording(messageId, user) {
    const business = await configuredBusiness();
    if (!business) throw new PhoneError(503, 'Set PHONE_BUSINESS_EMAIL or PHONE_BUSINESS_ID for the phone inbox.');
    const userId = typeof user === 'string' ? user : user && user.id;
    if (business.id !== userId) return null;
    const row = await db.get('SELECT * FROM phone_messages WHERE id = ? AND business_id = ?', [messageId, business.id]);
    if (!row || !row.recording_url) return null;
    if (!config.accountSid || !config.authToken || !config.fetchImpl) {
      throw new PhoneError(503, 'Twilio recording access is not configured.');
    }
    let url;
    try {
      url = new URL(row.recording_url);
    } catch {
      throw new PhoneError(502, 'The voicemail recording URL is invalid.');
    }
    if (url.protocol !== 'https:' || url.hostname !== 'api.twilio.com') {
      throw new PhoneError(502, 'The voicemail recording URL is not trusted.');
    }
    if (url.pathname.endsWith('.json')) url.pathname = `${url.pathname.slice(0, -5)}.mp3`;
    const authorization = Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64');
    const result = await config.fetchImpl(url.toString(), {
      headers: { Authorization: `Basic ${authorization}` }
    });
    if (!result.ok) throw new PhoneError(502, 'The voicemail recording could not be retrieved.');
    return {
      body: Buffer.from(await result.arrayBuffer()),
      contentType: result.headers.get('content-type') || 'audio/mpeg'
    };
  }

  return {
    incoming,
    menu,
    bookingReference,
    bookingStatus,
    message,
    voicemailComplete,
    listMessages,
    getRecording,
    validateRequest
  };
}

module.exports = {
  createPhoneService,
  PhoneError,
  normalizePhone,
  normalizeReference,
  phoneMatches
};
