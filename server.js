'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const inventory = require('./inventory.js');
const currencyUtils = require('./currencies.js');
const db = require('./db.js');
const { createPaymentService } = require('./payment taker');
const { createPhoneService } = require('./phone-system.js');

const root = __dirname;
const paymentService = createPaymentService(db);
const phoneService = createPhoneService(db);
const ready = db.init();

const mailer = process.env.SMTP_HOST ? nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT || 587),
  secure: process.env.SMTP_SECURE === 'true' || Number(process.env.SMTP_PORT) === 465,
  auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || '' } : undefined
}) : null;

const sessionDuration = 1000 * 60 * 60 * 24 * 30;

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function nowIso() {
  return new Date().toISOString();
}

function publicUser(user) {
  return user ? { id: user.id, name: user.name, email: user.email, role: user.role || 'customer' } : null;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, key] = String(stored).split(':');
  if (!salt || !key) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(key, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

function parseCookies(header) {
  return String(header || '').split(';').reduce((cookies, part) => {
    const separator = part.indexOf('=');
    if (separator === -1) return cookies;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key) cookies[key] = decodeURIComponent(value);
    return cookies;
  }, {});
}

function sessionCookie(token, maxAge = sessionDuration / 1000) {
  const secure = process.env.COOKIE_SECURE === 'true' ? '; Secure' : '';
  return `future_session=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor(maxAge)}${secure}`;
}

async function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  await db.run('DELETE FROM sessions WHERE expires_at <= ?', [Date.now()]);
  await db.run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)', [token, userId, Date.now() + sessionDuration]);
  return token;
}

async function getSessionUser(req) {
  const token = parseCookies(req.headers.cookie).future_session;
  if (!token) return null;
  const user = await db.get(`
    SELECT u.id, u.name, u.email, u.password_hash, u.role
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token = ? AND s.expires_at > ?
  `, [token, Date.now()]);
  if (!user) {
    await db.run('DELETE FROM sessions WHERE token = ?', [token]);
    return null;
  }
  return user;
}

async function requireUser(req) {
  const user = await getSessionUser(req);
  if (!user) throw new ApiError(401, 'Please sign in to continue.');
  return user;
}

async function requirePlaceManager(req) {
  return requireUser(req);
}

async function requireBusinessUser(req) {
  const user = await requireUser(req);
  if (user.role !== 'business') throw new ApiError(403, 'A business account is required.');
  return user;
}

function sendJson(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...headers
  });
  res.end(body);
}

function sendText(res, status, message) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(message);
}

function sendTwiML(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'text/xml; charset=utf-8' });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (Buffer.byteLength(body) > 32768) {
        reject(new ApiError(413, 'Request body is too large.'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new ApiError(400, 'Invalid JSON body.'));
      }
    });
    req.on('error', reject);
  });
}

function readFormBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (Buffer.byteLength(body) > 32768) {
        reject(new ApiError(413, 'Request body is too large.'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(Object.fromEntries(new URLSearchParams(body))));
    req.on('error', reject);
  });
}

function phoneRequestUrl(req) {
  if (process.env.PHONE_PUBLIC_BASE_URL) return new URL(req.url, process.env.PHONE_PUBLIC_BASE_URL).toString();
  const protocol = req.headers['x-forwarded-proto'] || 'http';
  return `${protocol}://${req.headers.host}${req.url}`;
}

const phoneWebhookHandlers = {
  '/api/phone/incoming': body => phoneService.incoming(body),
  '/api/phone/menu': body => phoneService.menu(body),
  '/api/phone/booking-reference': body => phoneService.bookingReference(body),
  '/api/phone/booking-status': body => phoneService.bookingStatus(body),
  '/api/phone/message': body => phoneService.message(body),
  '/api/phone/voicemail/complete': body => phoneService.voicemailComplete(body)
};

function requiredText(value, label, maxLength = 120) {
  if (typeof value !== 'string' || !value.trim()) throw new ApiError(400, `${label} is required.`);
  const cleaned = value.trim();
  if (cleaned.length > maxLength) throw new ApiError(400, `${label} is too long.`);
  return cleaned;
}

function optionalText(value, label, maxLength = 1000) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new ApiError(400, `${label} is invalid.`);
  const cleaned = value.trim();
  if (cleaned.length > maxLength) throw new ApiError(400, `${label} is too long.`);
  return cleaned;
}

function validEmail(value) {
  const email = requiredText(value, 'Email', 160).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, 'Enter a valid email address.');
  return email;
}

function optionalPhone(value) {
  const phone = optionalText(value, 'Phone number', 40);
  if (!phone) return '';
  const digits = phone.replace(/\D/g, '');
  if (!/^\+?[\d\s().-]+$/.test(phone) || digits.length < 7 || digits.length > 15) {
    throw new ApiError(400, 'Enter a valid phone number.');
  }
  return phone;
}

function integerValue(value, label, minimum, maximum) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < minimum || number > maximum) {
    throw new ApiError(400, `${label} must be between ${minimum} and ${maximum}.`);
  }
  return number;
}

function validDate(value, label) {
  const date = requiredText(value, label, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ApiError(400, `${label} must be a valid date.`);
  const parsed = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new ApiError(400, `${label} must be a valid date.`);
  }
  return date;
}

const placeImages = new Set([
  'assets/santorini.svg', 'assets/paris.svg', 'assets/tokyo.svg', 'assets/bali.svg',
  'assets/azure-house.svg', 'assets/norra-paris.svg', 'assets/tokyo-stacker.svg',
  'assets/casa-luma.svg', 'assets/ubud-cabin.svg', 'assets/northbank-house.svg', 'assets/city-nest.svg'
]);
const placeAmenities = new Set(['wifi', 'coffee', 'breakfast', 'pool', 'parking']);

function placeInput(input) {
  input = input && typeof input === 'object' ? input : {};
  const freeCancellation = input.freeCancellation === true || input.freeCancellation === 'true' || input.freeCancellation === 'on';
  const price = integerValue(input.price, 'Nightly price', 1, 1000000);
  const image = input.image || 'assets/santorini.svg';
  if (!placeImages.has(image)) throw new ApiError(400, 'Choose a supported place image.');
  const amenities = Array.isArray(input.amenities)
    ? [...new Set(input.amenities.filter(amenity => placeAmenities.has(amenity)))]
    : [];
  return {
    name: requiredText(input.name, 'Place name', 120),
    city: requiredText(input.city, 'City', 100),
    country: requiredText(input.country, 'Country', 100),
    location: requiredText(input.location, 'Location', 160),
    description: optionalText(input.description, 'Description'),
    phone: optionalPhone(input.phone),
    image,
    freeCancellation,
    amenities,
    rooms: [{
      name: requiredText(input.roomName, 'Room name', 120),
      details: optionalText(input.roomDetails, 'Room details', 240),
      price,
      cancellation: freeCancellation ? 'Free cancellation' : 'Contact the business for cancellation options'
    }]
  };
}

function placeDto(row) {
  if (!row) return null;
  let rooms = [];
  let amenities = [];
  try { rooms = JSON.parse(row.rooms); } catch { rooms = []; }
  try { amenities = JSON.parse(row.amenities); } catch { amenities = []; }
  const freeCancellation = Boolean(row.free_cancellation);
  return {
    id: row.id,
    businessId: row.business_id,
    businessName: row.business_name || '',
    name: row.name,
    city: row.city,
    country: row.country,
    location: row.location,
    description: row.description,
    phone: row.phone || '',
    image: row.image,
    price: rooms[0] ? rooms[0].price : 0,
    rooms,
    amenities,
    tags: [
      ...(freeCancellation ? ['Free cancellation'] : []),
      ...(amenities.includes('breakfast') ? ['Breakfast included'] : [])
    ],
    freeCancellation
  };
}

async function findPlace(id) {
  const row = await db.get(`
    SELECT p.*, u.name AS business_name
    FROM places p JOIN users u ON u.id = p.business_id
    WHERE p.id = ?
  `, [id]);
  return placeDto(row);
}

async function listPlaces(businessId = null) {
  const rows = businessId
    ? await db.all(`
        SELECT p.*, u.name AS business_name
        FROM places p JOIN users u ON u.id = p.business_id
        WHERE p.business_id = ? ORDER BY p.created_at DESC
      `, [businessId])
    : await db.all(`
        SELECT p.*, u.name AS business_name
        FROM places p JOIN users u ON u.id = p.business_id
        ORDER BY p.created_at DESC
      `);
  return rows.map(placeDto);
}

async function calculateBooking(input) {
  const type = requiredText(input.type, 'Travel type', 20);
  const itemId = requiredText(input.itemId, 'Listing', 120);
  const checkin = validDate(input.checkin, 'Start date');
  const checkout = validDate(input.checkout, 'End date');
  const today = new Date().toISOString().slice(0, 10);
  if (checkin < today) throw new ApiError(400, 'Start date cannot be in the past.');
  const days = Math.round((Date.parse(`${checkout}T00:00:00Z`) - Date.parse(`${checkin}T00:00:00Z`)) / 86400000);
  if (days < 1 || days > 30) throw new ApiError(400, 'The booking must be between 1 and 30 days.');
  const adults = integerValue(input.adults, 'Adults', 1, 10);
  const children = integerValue(input.children, 'Children', 0, 8);
  const rooms = integerValue(input.rooms, 'Rooms', 1, 5);
  const currency = requiredText(input.currency || 'USD', 'Currency', 3).toUpperCase();
  if (!currencyUtils.isSupportedCurrency(currency)) throw new ApiError(400, 'Unsupported currency.');

  let item;
  let itemName;
  let unitPrice;
  let quantity;
  let roomIndex = null;
  if (type === 'stay') {
    item = await findPlace(itemId);
    if (!item) throw new ApiError(404, 'That place is not available.');
    roomIndex = integerValue(input.roomIndex || 0, 'Room', 0, item.rooms.length - 1);
    const room = item.rooms[roomIndex];
    itemName = `${item.name} — ${room.name}`;
    unitPrice = room.price;
    quantity = days * rooms;
  } else if (type === 'flight') {
    item = inventory.flights.find(flight => flight.id === itemId);
    if (!item) throw new ApiError(404, 'That flight is not available.');
    itemName = `${item.from} to ${item.to} — ${item.airline} ${item.code}`;
    unitPrice = item.price;
    quantity = adults + children;
  } else if (type === 'car') {
    item = inventory.rentalCars.find(car => car.id === itemId);
    if (!item) throw new ApiError(404, 'That rental car is not available.');
    itemName = `${item.name} — ${item.city}`;
    unitPrice = item.price;
    quantity = days;
  } else {
    throw new ApiError(400, 'Travel type must be stay, flight, or car.');
  }

  let totalMinor;
  try {
    totalMinor = currencyUtils.toMinorUnits(unitPrice * quantity * currencyUtils.rates[currency], currency);
  } catch {
    throw new ApiError(400, 'The booking total could not be calculated in that currency.');
  }
  const total = currencyUtils.fromMinorUnits(totalMinor, currency);
  const contact = input.contact && typeof input.contact === 'object' ? input.contact : {};
  return {
    type,
    itemId,
    itemName,
    roomIndex,
    checkin,
    checkout,
    days,
    adults,
    children,
    rooms,
    currency,
    unitPrice,
    quantity,
    total,
    totalMinor,
    contact: {
      firstName: requiredText(contact.firstName, 'First name', 80),
      lastName: requiredText(contact.lastName, 'Last name', 80),
      email: validEmail(contact.email),
      phone: requiredText(contact.phone, 'Phone number', 40),
      requests: optionalText(contact.requests, 'Special requests')
    }
  };
}

function bookingDto(row) {
  const totalMinor = row.total_minor ?? Math.round(row.total * (10 ** currencyUtils.minorUnitDigits(row.currency)));
  return {
    id: row.id,
    reference: row.reference,
    type: row.type,
    itemId: row.item_id,
    itemName: row.item_name,
    roomIndex: row.room_index,
    checkin: row.checkin,
    checkout: row.checkout,
    adults: row.adults,
    children: row.children,
    rooms: row.rooms,
    total: row.total,
    totalMinor,
    currency: row.currency,
    status: row.status,
    paymentStatus: row.payment_status,
    createdAt: row.created_at
  };
}

function hostBookingDto(row) {
  return {
    ...bookingDto(row),
    placeId: row.item_id,
    placeName: row.place_name || row.item_name,
    guest: {
      firstName: row.first_name,
      lastName: row.last_name,
      email: row.email,
      phone: row.phone,
      requests: row.requests
    }
  };
}

async function findHostBooking(id, userId) {
  const row = await db.get(`
    SELECT b.*, p.name AS place_name
    FROM bookings b JOIN places p ON p.id = b.item_id AND b.type = 'stay'
    WHERE b.id = ? AND p.business_id = ?
  `, [id, userId]);
  return row ? hostBookingDto(row) : null;
}

async function listHostBookings(userId) {
  const rows = await db.all(`
    SELECT b.*, p.name AS place_name
    FROM bookings b JOIN places p ON p.id = b.item_id AND b.type = 'stay'
    WHERE p.business_id = ? ORDER BY b.created_at DESC
  `, [userId]);
  return rows.map(hostBookingDto);
}

async function queueConfirmationEmail(emailId) {
  if (!mailer) return;
  try {
    const message = await db.get('SELECT * FROM email_outbox WHERE id = ?', [emailId]);
    if (!message) return;
    await mailer.sendMail({
      from: process.env.EMAIL_FROM || 'Future <hello@future.example>',
      to: message.to_email,
      subject: message.subject,
      text: message.body
    });
    await db.run("UPDATE email_outbox SET status = 'sent' WHERE id = ?", [emailId]);
  } catch (error) {
    await db.run("UPDATE email_outbox SET status = 'failed' WHERE id = ?", [emailId]).catch(() => {});
    console.error('Email delivery failed:', error.message);
  }
}

async function handleApi(req, res, url) {
  await ready;
  const { pathname } = url;
  if (pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, service: 'Future API' });
  }
  const phoneWebhook = phoneWebhookHandlers[pathname];
  if (phoneWebhook && req.method === 'POST') {
    const body = await readFormBody(req);
    if (!phoneService.validateRequest(req.headers['x-twilio-signature'], phoneRequestUrl(req), body)) {
      throw new ApiError(403, 'Invalid phone request signature.');
    }
    return sendTwiML(res, 200, await phoneWebhook(body));
  }
  if (pathname === '/api/currencies' && req.method === 'GET') {
    return sendJson(res, 200, { currencies: currencyUtils.codes, rates: currencyUtils.rates });
  }
  if (pathname === '/api/inventory' && req.method === 'GET') {
    return sendJson(res, 200, { ...inventory, stays: await listPlaces() });
  }
  if (pathname === '/api/places' && req.method === 'GET') {
    const country = url.searchParams.get('country');
    const city = url.searchParams.get('city');
    let places = await listPlaces();
    if (country) places = places.filter(place => place.country.toLowerCase() === country.toLowerCase());
    if (city) places = places.filter(place => place.city.toLowerCase() === city.toLowerCase());
    return sendJson(res, 200, { places });
  }
  if (pathname === '/api/auth/me' && req.method === 'GET') {
    return sendJson(res, 200, { user: publicUser(await getSessionUser(req)) });
  }
  if (pathname === '/api/auth/register' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const accountType = body.accountType === 'business' ? 'business' : 'customer';
    const name = requiredText(body.name, accountType === 'business' ? 'Business name' : 'Name', 80);
    const email = validEmail(body.email);
    const password = requiredText(body.password, 'Password', 128);
    if (password.length < 8) throw new ApiError(400, 'Password must be at least 8 characters.');
    if (await db.get('SELECT id FROM users WHERE email = ?', [email])) throw new ApiError(409, 'An account with that email already exists.');
    const user = { id: crypto.randomUUID(), name, email, passwordHash: hashPassword(password), role: accountType, createdAt: nowIso() };
    await db.run('INSERT INTO users (id, name, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)', [user.id, user.name, user.email, user.passwordHash, user.role, user.createdAt]);
    const token = await createSession(user.id);
    return sendJson(res, 201, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(token) });
  }
  if (pathname === '/api/auth/login' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const email = validEmail(body.email);
    const password = requiredText(body.password, 'Password', 128);
    const user = await db.get('SELECT * FROM users WHERE email = ?', [email]);
    if (!user || !verifyPassword(password, user.password_hash)) throw new ApiError(401, 'Email or password is incorrect.');
    const token = await createSession(user.id);
    return sendJson(res, 200, { user: publicUser(user) }, { 'Set-Cookie': sessionCookie(token) });
  }
  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    const token = parseCookies(req.headers.cookie).future_session;
    if (token) await db.run('DELETE FROM sessions WHERE token = ?', [token]);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }
  if (pathname === '/api/business/places' && req.method === 'GET') {
    const user = await requirePlaceManager(req);
    return sendJson(res, 200, { places: await listPlaces(user.id) });
  }
  if (pathname === '/api/business/places' && req.method === 'POST') {
    const user = await requirePlaceManager(req);
    const body = await readJsonBody(req);
    const input = placeInput(body);
    const id = crypto.randomUUID();
    const timestamp = nowIso();
    await db.run(`
      INSERT INTO places (
        id, business_id, name, city, country, location, description, phone, image,
        rooms, amenities, free_cancellation, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      id, user.id, input.name, input.city, input.country, input.location, input.description,
      input.phone, input.image, JSON.stringify(input.rooms), JSON.stringify(input.amenities),
      input.freeCancellation ? 1 : 0, timestamp, timestamp
    ]);
    return sendJson(res, 201, { place: await findPlace(id) });
  }
  const businessPlaceMatch = pathname.match(/^\/api\/business\/places\/([^/]+)$/);
  if (businessPlaceMatch && req.method === 'PUT') {
    const user = await requirePlaceManager(req);
    const body = await readJsonBody(req);
    const existing = await db.get('SELECT id FROM places WHERE id = ? AND business_id = ?', [businessPlaceMatch[1], user.id]);
    if (!existing) throw new ApiError(404, 'Place not found.');
    const input = placeInput(body);
    await db.run(`
      UPDATE places SET name = ?, city = ?, country = ?, location = ?, description = ?, phone = ?, image = ?,
        rooms = ?, amenities = ?, free_cancellation = ?, updated_at = ?
      WHERE id = ? AND business_id = ?
    `, [
      input.name, input.city, input.country, input.location, input.description, input.phone, input.image,
      JSON.stringify(input.rooms), JSON.stringify(input.amenities), input.freeCancellation ? 1 : 0,
      nowIso(), businessPlaceMatch[1], user.id
    ]);
    return sendJson(res, 200, { place: await findPlace(businessPlaceMatch[1]) });
  }
  if (businessPlaceMatch && req.method === 'DELETE') {
    const user = await requirePlaceManager(req);
    const result = await db.run('DELETE FROM places WHERE id = ? AND business_id = ?', [businessPlaceMatch[1], user.id]);
    if (!result.changes) throw new ApiError(404, 'Place not found.');
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/business/phone/messages' && req.method === 'GET') {
    const user = await requireBusinessUser(req);
    return sendJson(res, 200, { messages: await phoneService.listMessages(user) });
  }
  const phoneRecordingMatch = pathname.match(/^\/api\/business\/phone\/messages\/([^/]+)\/recording$/);
  if (phoneRecordingMatch && req.method === 'GET') {
    const user = await requireBusinessUser(req);
    const recording = await phoneService.getRecording(phoneRecordingMatch[1], user);
    if (!recording) throw new ApiError(404, 'Voicemail recording not found.');
    res.writeHead(200, {
      'Content-Type': recording.contentType,
      'Content-Length': recording.body.length,
      'Cache-Control': 'private, no-cache'
    });
    return res.end(recording.body);
  }
  if (pathname === '/api/payments' && req.method === 'GET') {
    const user = await requireUser(req);
    return sendJson(res, 200, { payments: await paymentService.listForUser(user.id) });
  }
  if (pathname === '/api/payments' && req.method === 'POST') {
    const user = await requireUser(req);
    const body = await readJsonBody(req);
    let booking = null;
    if (body.bookingId) {
      booking = await db.get('SELECT * FROM bookings WHERE id = ? AND user_id = ?', [body.bookingId, user.id]);
      if (!booking) throw new ApiError(404, 'Booking not found.');
      if (booking.payment_status === 'paid') throw new ApiError(409, 'This booking has already been paid.');
    }
    const payment = await paymentService.createIntent({
      bookingId: booking ? booking.id : null,
      userId: user.id,
      amount: booking ? booking.total_minor : body.amount,
      currency: booking ? booking.currency : body.currency,
      description: body.description
    });
    return sendJson(res, 201, { payment });
  }
  const paymentMatch = pathname.match(/^\/api\/payments\/([^/]+)$/);
  if (paymentMatch && req.method === 'GET') {
    const user = await requireUser(req);
    const payment = await paymentService.getForUser(paymentMatch[1], user.id);
    if (!payment) throw new ApiError(404, 'Payment not found.');
    return sendJson(res, 200, { payment });
  }
  const confirmPaymentMatch = pathname.match(/^\/api\/payments\/([^/]+)\/confirm$/);
  if (confirmPaymentMatch && req.method === 'POST') {
    const user = await requireUser(req);
    const body = await readJsonBody(req);
    const payment = await paymentService.confirm({ id: confirmPaymentMatch[1], userId: user.id, card: body.card });
    return sendJson(res, 200, { payment });
  }
  const refundPaymentMatch = pathname.match(/^\/api\/payments\/([^/]+)\/refund$/);
  if (refundPaymentMatch && req.method === 'POST') {
    const user = await requireUser(req);
    const payment = await paymentService.refund({ id: refundPaymentMatch[1], userId: user.id });
    return sendJson(res, 200, { payment });
  }
  if (pathname === '/api/host/bookings' && req.method === 'GET') {
    const user = await requireUser(req);
    return sendJson(res, 200, { bookings: await listHostBookings(user.id) });
  }
  const hostBookingStatusMatch = pathname.match(/^\/api\/host\/bookings\/([^/]+)\/status$/);
  if (hostBookingStatusMatch && req.method === 'POST') {
    const user = await requireUser(req);
    const body = await readJsonBody(req);
    const status = requiredText(body.status, 'Status', 20);
    if (!['confirmed', 'cancelled', 'completed'].includes(status)) throw new ApiError(400, 'Status must be confirmed, cancelled, or completed.');
    if (!await findHostBooking(hostBookingStatusMatch[1], user.id)) throw new ApiError(404, 'Booking not found.');
    await db.run('UPDATE bookings SET status = ? WHERE id = ?', [status, hostBookingStatusMatch[1]]);
    return sendJson(res, 200, { booking: await findHostBooking(hostBookingStatusMatch[1], user.id) });
  }
  if (pathname === '/api/bookings' && req.method === 'GET') {
    const user = await requireUser(req);
    const rows = await db.all('SELECT * FROM bookings WHERE user_id = ? ORDER BY created_at DESC', [user.id]);
    return sendJson(res, 200, { bookings: rows.map(bookingDto) });
  }
  if (pathname === '/api/bookings' && req.method === 'POST') {
    const user = await requireUser(req);
    const body = await readJsonBody(req);
    const booking = await calculateBooking(body);
    const paymentMethod = body.paymentMethod || 'pay_at_property';
    if (!['card', 'pay_at_property'].includes(paymentMethod)) throw new ApiError(400, 'Payment method must be card or pay_at_property.');
    const id = crypto.randomUUID();
    const reference = `FT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const createdAt = nowIso();
    const emailId = crypto.randomUUID();
    let payment = null;
    await db.transaction(async () => {
      if (paymentMethod === 'card') {
        payment = await paymentService.createIntent({
          userId: user.id,
          amount: booking.totalMinor,
          currency: booking.currency,
          description: `Future booking ${reference}`
        });
        payment = await paymentService.confirm({ id: payment.id, userId: user.id, card: body.card });
      }
      const paymentStatus = paymentMethod === 'card' ? 'paid' : 'pay_at_property';
      await db.run(`
        INSERT INTO bookings (
          id, reference, user_id, type, item_id, item_name, room_index, checkin, checkout,
          adults, children, rooms, first_name, last_name, email, phone, requests,
          total, total_minor, currency, status, payment_status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        id, reference, user.id, booking.type, booking.itemId, booking.itemName, booking.roomIndex,
        booking.checkin, booking.checkout, booking.adults, booking.children, booking.rooms,
        booking.contact.firstName, booking.contact.lastName, booking.contact.email, booking.contact.phone,
        booking.contact.requests, booking.total, booking.totalMinor, booking.currency, 'confirmed', paymentStatus, createdAt
      ]);
      if (payment) await db.run('UPDATE payments SET booking_id = ? WHERE id = ?', [id, payment.id]);
      const paymentDescription = payment ? `paid by test ${payment.cardBrand} card ending ${payment.cardLast4}` : 'pay at property';
      const emailBody = `Your Future booking is confirmed.\n\nReference: ${reference}\n${booking.itemName}\n${booking.checkin} to ${booking.checkout}\nTotal: ${currencyUtils.format(booking.total, booking.currency)}\nPayment: ${paymentDescription}\n\nThank you for traveling with Future.`;
      await db.run('INSERT INTO email_outbox (id, booking_id, to_email, subject, body, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
        emailId, id, booking.contact.email, `Your Future booking ${reference}`, emailBody, 'pending', createdAt
      ]);
    });
    const row = await db.get('SELECT * FROM bookings WHERE id = ?', [id]);
    queueConfirmationEmail(emailId);
    return sendJson(res, 201, { booking: bookingDto(row), payment: payment ? await paymentService.getForUser(payment.id, user.id) : null });
  }
  const cancelMatch = pathname.match(/^\/api\/bookings\/([^/]+)\/cancel$/);
  if (cancelMatch && req.method === 'POST') {
    const user = await requireUser(req);
    const row = await db.get('SELECT * FROM bookings WHERE id = ? AND user_id = ?', [cancelMatch[1], user.id]);
    if (!row) throw new ApiError(404, 'Booking not found.');
    if (row.status !== 'cancelled') {
      await db.run("UPDATE bookings SET status = 'cancelled' WHERE id = ?", [row.id]);
    }
    return sendJson(res, 200, { booking: bookingDto(await db.get('SELECT * FROM bookings WHERE id = ?', [row.id])) });
  }
  if (pathname === '/api/newsletter' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const email = validEmail(body.email);
    await db.run('INSERT OR IGNORE INTO subscribers (email, created_at) VALUES (?, ?)', [email, nowIso()]);
    return sendJson(res, 201, { ok: true });
  }
  throw new ApiError(404, 'API route not found.');
}

function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new ApiError(405, 'Method not allowed.');
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    throw new ApiError(400, 'Invalid path.');
  }
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.resolve(root, `.${pathname}`);
  const relative = path.relative(root, filePath).split(path.sep).join('/');
  const publicFile = ['index.html', 'guides.html', 'rome.html', 'london.html', 'barcelona.html', 'amsterdam.html', 'styles.css', 'app.js', 'inventory.js', 'currencies.js', 'robots.txt', 'sitemap.xml'].includes(relative);
  const publicAsset = relative.startsWith('assets/') && !relative.includes('..') && /\.(svg|png|jpe?g|webp)$/i.test(relative);
  if ((!publicFile && !publicAsset) || filePath.startsWith(`${root}${path.sep}`) === false) throw new ApiError(404, 'Not found.');
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw new ApiError(404, 'Not found.');
  }
  if (!stat.isFile()) throw new ApiError(404, 'Not found.');
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8' };
  res.writeHead(200, {
    'Content-Type': types[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache'
  });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(filePath).pipe(res);
}

function createServer() {
  return http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com 'unsafe-inline'; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data:; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      return serveStatic(req, res, url);
    } catch (error) {
      const status = error.status || 500;
      if (status >= 500) console.error(error);
      if (res.headersSent) return res.end();
      if (urlPathIsApi(req)) return sendJson(res, status, { error: status >= 500 ? 'Internal server error.' : error.message });
      return sendText(res, status, status >= 500 ? 'Internal server error.' : error.message);
    }
  });
}

function urlPathIsApi(req) {
  return String(req.url || '').startsWith('/api/');
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  ready.then(() => {
    const server = createServer();
    server.listen(port, '0.0.0.0', () => {
      console.log(`Future is running at http://localhost:${port}`);
      if (!mailer) console.log('SMTP is not configured; confirmation emails will remain in the outbox.');
    });
    const shutdown = async () => {
      server.close(async () => {
        await db.close();
        process.exit(0);
      });
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  }).catch(error => {
    console.error('Future could not initialize its database:', error);
    process.exit(1);
  });
}

module.exports = { createServer, calculateBooking, db, paymentService, phoneService, ready };
