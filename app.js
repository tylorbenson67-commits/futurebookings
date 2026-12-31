'use strict';

// Flights and cars use local sample data. Stays come from business-owned places.
const { flights, rentalCars } = window.FUTURE_INVENTORY;
let stays = [];

const amenityLabels = { wifi: 'Free WiFi', coffee: 'Coffee', breakfast: 'Breakfast', pool: 'Pool', parking: 'Parking' };
const currencyUtils = window.FUTURE_CURRENCIES;

const state = {
  mode: 'stays',
  destination: '',
  origin: '',
  checkin: '',
  checkout: '',
  adults: 2,
  children: 0,
  rooms: 1,
  maxPrice: 500,
  freeCancellation: false,
  breakfast: false,
  sort: 'recommended',
  currency: 'USD',
  favorites: new Set(),
  checkoutContext: null,
  pendingCheckout: null,
  currentUser: null,
  authMode: 'login',
  authAccountType: 'customer',
  pendingBusiness: false,
  businessPlaces: []
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
const searchForm = $('#searchForm');
const destinationInput = $('#destination');
const originInput = $('#origin');
const checkinInput = $('#checkin');
const checkoutInput = $('#checkout');
const resultsList = $('#resultsList');
const resultsTitle = $('#resultsTitle');
const resultsSubtitle = $('#resultsSubtitle');
const resultsEyebrow = $('#resultsEyebrow');
const resultCount = $('#resultCount');
const emptyState = $('#emptyState');
const filtersPanel = $('#filtersPanel');
const resultsLayout = $('#resultsLayout');
const mobileFilterButton = $('#mobileFilterButton');
const sortSelect = $('#sortSelect');
const priceRange = $('#priceRange');
const priceOutput = $('#priceOutput');
const modalBackdrop = $('#modalBackdrop');
const modalContent = $('#modalContent');
const modalCloseButton = $('#closeModal');
const guestPopover = $('#guestPopover');
const guestTrigger = $('#guestTrigger');
const toast = $('#toast');
let toastTimer;
let lastFocusedElement = null;

function icon(name, extraClass = '') {
  return `<svg class="icon ${extraClass}" aria-hidden="true"><use href="#icon-${name}"></use></svg>`;
}

function escapeHTML(value) {
  return String(value).replace(/[&<>'"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character]);
}

function phoneHref(phone) {
  const value = String(phone || '').trim();
  return `${value.startsWith('+') ? '+' : ''}${value.replace(/\D/g, '')}`;
}

function formatPrice(value) {
  return currencyUtils.format(Number(value) * currencyUtils.rates[state.currency], state.currency);
}

function populateCurrencies() {
  const select = $('#currencyButton');
  select.innerHTML = currencyUtils.codes.map(code => `<option value="${code}">${code}</option>`).join('');
  select.value = state.currency;
}

function localDateString(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function addDays(date, days) {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

function formatDate(value) {
  if (!value) return 'Flexible dates';
  return new Date(`${value}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function getNights() {
  if (!state.checkin || !state.checkout) return 1;
  const days = Math.round((new Date(`${state.checkout}T12:00:00`) - new Date(`${state.checkin}T12:00:00`)) / 86400000);
  return Math.max(1, days);
}

function getTravelers() {
  return state.adults + state.children;
}

function updateGuestUI() {
  $('#adultCount').textContent = state.adults;
  $('#childCount').textContent = state.children;
  $('#roomCount').textContent = state.rooms;
  const guestText = state.mode === 'flights'
    ? `${getTravelers()} traveler${getTravelers() === 1 ? '' : 's'}`
    : `${state.adults} adult${state.adults === 1 ? '' : 's'}${state.children ? ` · ${state.children} child${state.children === 1 ? '' : 'ren'}` : ''} · ${state.rooms} room${state.rooms === 1 ? '' : 's'}`;
  $('#guestsSummary').textContent = guestText;
  $$('[data-stepper]').forEach(button => {
    const key = button.dataset.stepper;
    const delta = Number(button.dataset.delta);
    const limits = { adults: [1, 10], children: [0, 8], rooms: [1, 5] };
    button.disabled = delta < 0 ? state[key] <= limits[key][0] : state[key] >= limits[key][1];
  });
}

function showToast(message) {
  window.clearTimeout(toastTimer);
  toast.textContent = message;
  toast.hidden = false;
  toastTimer = window.setTimeout(() => { toast.hidden = true; }, 3200);
}

async function apiRequest(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, { ...options, headers, credentials: 'same-origin' });
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  if (!response.ok) throw new Error(payload.error || 'The request could not be completed.');
  return payload;
}

async function loadInventory() {
  try {
    const data = await apiRequest('/api/inventory');
    stays = Array.isArray(data.stays) ? data.stays : [];
  } catch (error) {
    stays = [];
    showToast('Places could not be loaded');
  }
  const destinations = [...new Set([
    ...stays.flatMap(place => [place.city, place.country]),
    'Paris', 'Rome', 'Tokyo', 'Santorini', 'London', 'Bali'
  ])].filter(Boolean).sort();
  $('#destinationList').innerHTML = destinations.map(destination => `<option value="${escapeHTML(destination)}"></option>`).join('');
  renderResults();
}

function formatStoredPrice(minorAmount, currency) {
  return currencyUtils.format(currencyUtils.fromMinorUnits(minorAmount, currency), currency);
}

function updateAuthUI() {
  const button = $('#signinButton');
  button.textContent = state.currentUser ? state.currentUser.name.split(' ')[0] : 'Sign in';
  button.title = state.currentUser ? 'Open your Future account' : 'Sign in or create an account';
  const businessButton = $('#businessButton');
  if (businessButton) businessButton.textContent = state.currentUser ? 'Host dashboard' : 'List your place';
}

async function loadCurrentUser() {
  try {
    const data = await apiRequest('/api/auth/me');
    state.currentUser = data.user;
  } catch {
    state.currentUser = null;
    if (location.protocol === 'file:') showToast('Run npm start and open http://localhost:3000 for live bookings.');
  }
  updateAuthUI();
}

function renderStayCard(stay) {
  const favorite = state.favorites.has(stay.id);
  const amenities = (stay.amenities || []).slice(0, 3).map(amenity => `<span>${icon(amenity)}${amenityLabels[amenity]}</span>`).join('');
  const tags = stay.tags || [];
  return `<article class="property-card">
    <div class="property-image">
      <img src="${escapeHTML(stay.image)}" alt="${escapeHTML(stay.name)}" loading="lazy">
      <button class="favorite-button${favorite ? ' active' : ''}" type="button" data-favorite="${stay.id}" aria-label="${favorite ? 'Remove' : 'Add'} ${escapeHTML(stay.name)} ${favorite ? 'from' : 'to'} favorites" aria-pressed="${favorite}">${icon('heart')}</button>
      ${stay.businessName ? `<span class="property-badge">${escapeHTML(stay.businessName)}</span>` : ''}
    </div>
    <div class="property-info">
      <p class="property-kicker">${escapeHTML(stay.city)} · ${escapeHTML(stay.country)}</p>
      <h3>${escapeHTML(stay.name)}</h3>
      <p class="property-location">${icon('pin')}${escapeHTML(stay.location)}</p>
      ${stay.phone ? `<p class="property-location"><a href="tel:${escapeHTML(phoneHref(stay.phone))}">${escapeHTML(stay.phone)}</a></p>` : ''}
      <div class="amenity-list">${amenities}</div>
      <div class="room-highlight">${tags.includes('Free cancellation') ? '<strong>Free cancellation</strong> · ' : ''}from ${formatPrice(stay.price)} / night</div>
    </div>
    <div class="property-price">
      <div class="price-block"><strong>${formatPrice(stay.price)}</strong><span>per night</span></div>
      <button class="button button-dark" type="button" data-view-stay="${stay.id}">View availability</button>
      <small class="cancellation-note">${tags.includes('Free cancellation') ? 'Free cancellation available' : 'Listed by a business'}</small>
    </div>
  </article>`;
}

function renderFlightCard(flight) {
  const initials = flight.airline.split(' ').map(word => word[0]).join('').slice(0, 2);
  return `<article class="travel-card flight-card">
    <div class="travel-card-main">
      <div class="travel-card-top"><span class="airline-logo">${initials}</span><div><strong>${escapeHTML(flight.airline)} · ${flight.code}</strong><small>${escapeHTML(flight.cabin)} · ${escapeHTML(flight.badge)}</small></div></div>
      <div class="travel-route">
        <div class="route-point"><strong>${flight.depart}</strong><span>${escapeHTML(flight.from)}</span></div>
        <div class="route-line">${icon('plane')}<span>${flight.duration} · ${flight.stops}</span></div>
        <div class="route-point"><strong>${flight.arrive}</strong><span>${escapeHTML(flight.to)}</span></div>
      </div>
      <div class="travel-meta"><span>${icon('clock')}${flight.duration}</span><span>${icon('check')}${flight.stops}</span><span>${icon('users')}${getTravelers()} traveler${getTravelers() === 1 ? '' : 's'}</span></div>
    </div>
    <div class="travel-card-side">
      <div class="travel-price"><strong>${formatPrice(flight.price)}</strong><span>per traveler</span></div>
      <button class="button button-dark" type="button" data-view-flight="${flight.id}">View flight</button>
    </div>
  </article>`;
}

function renderCarCard(car) {
  return `<article class="travel-card car-card">
    <div class="car-visual">${icon('car')}</div>
    <div class="travel-card-main">
      <div class="travel-card-top"><span class="airline-logo">RD</span><div><strong>${escapeHTML(car.name)}</strong><small>${escapeHTML(car.supplier)} · ${escapeHTML(car.type)}</small></div></div>
      <div class="travel-route"><div class="route-point"><strong>${escapeHTML(car.city)}</strong><span>Pick-up location</span></div></div>
      <div class="travel-meta"><span>${icon('check')}${escapeHTML(car.transmission)}</span><span>${icon('users')}${car.seats} seats</span><span>${icon('parking')}${car.bags} bags</span><span>${icon('card')}${escapeHTML(car.fuel)}</span></div>
    </div>
    <div class="travel-card-side">
      <div class="travel-price"><strong>${formatPrice(car.price)}</strong><span>per day</span></div>
      <button class="button button-dark" type="button" data-view-car="${car.id}">View car</button>
    </div>
  </article>`;
}

function getFilteredStays() {
  const query = state.destination.trim().toLowerCase();
  const filtered = stays.filter(stay => {
    const matchesDestination = !query || [stay.city, stay.country, stay.name, stay.businessName].some(value => String(value || '').toLowerCase().includes(query));
    const matchesPrice = state.maxPrice >= 500 || stay.price <= state.maxPrice;
    const matchesCancellation = !state.freeCancellation || (stay.tags || []).includes('Free cancellation');
    const matchesBreakfast = !state.breakfast || (stay.amenities || []).includes('breakfast');
    return matchesDestination && matchesPrice && matchesCancellation && matchesBreakfast;
  });
  return sortItems(filtered);
}

function getFilteredFlights() {
  const destination = state.destination.trim().toLowerCase();
  const origin = state.origin.trim().toLowerCase();
  const filtered = flights.filter(flight => {
    const matchesDestination = !destination || flight.to.toLowerCase().includes(destination);
    const matchesOrigin = !origin || flight.from.toLowerCase().includes(origin);
    return matchesDestination && matchesOrigin;
  });
  return sortItems(filtered);
}

function getFilteredCars() {
  const query = state.destination.trim().toLowerCase();
  const filtered = rentalCars.filter(car => {
    const matchesDestination = !query || car.city.toLowerCase().includes(query);
    const matchesType = !$('#carType').value || car.type === $('#carType').value;
    return matchesDestination && matchesType;
  });
  return sortItems(filtered);
}

function sortItems(items) {
  const sorted = [...items];
  if (state.sort === 'price-low') sorted.sort((a, b) => a.price - b.price);
  if (state.sort === 'price-high') sorted.sort((a, b) => b.price - a.price);
  return sorted;
}

function updateResultsCopy(count) {
  const dateLabel = state.checkin && state.checkout ? `${formatDate(state.checkin)} – ${formatDate(state.checkout)}` : 'Flexible dates';
  if (state.mode === 'stays') {
    resultsEyebrow.textContent = state.destination ? 'Your search, curated' : 'Curated for your trip';
    resultsTitle.textContent = state.destination ? `Stays in ${state.destination}` : 'Stay somewhere special';
    resultsSubtitle.textContent = `${state.destination ? `${state.destination} · ` : ''}${dateLabel} · ${getTravelers()} guest${getTravelers() === 1 ? '' : 's'}`;
    resultCount.textContent = `${count} place${count === 1 ? '' : 's'}`;
  } else if (state.mode === 'flights') {
    resultsEyebrow.textContent = 'Fly your way';
    resultsTitle.textContent = state.destination ? `Flights to ${state.destination}` : 'Find your next flight';
    resultsSubtitle.textContent = `${state.origin ? `${state.origin} to ` : ''}${state.destination || 'anywhere'} · ${dateLabel} · ${getTravelers()} traveler${getTravelers() === 1 ? '' : 's'}`;
    resultCount.textContent = `${count} flight${count === 1 ? '' : 's'}`;
  } else {
    resultsEyebrow.textContent = 'Hit the road';
    resultsTitle.textContent = state.destination ? `Cars in ${state.destination}` : 'Find your perfect ride';
    resultsSubtitle.textContent = `${state.destination || 'Any location'} · ${dateLabel} · Free cancellation on most cars`;
    resultCount.textContent = `${count} rental car${count === 1 ? '' : 's'}`;
  }
}

function renderResults() {
  const isStays = state.mode === 'stays';
  filtersPanel.hidden = !isStays;
  mobileFilterButton.hidden = !isStays;
  resultsLayout.classList.toggle('no-filters', !isStays);
  if (!isStays) filtersPanel.classList.remove('mobile-open');

  sortSelect.innerHTML = '<option value="recommended">Recommended</option><option value="price-low">Price: low to high</option><option value="price-high">Price: high to low</option>';
  if (!['recommended', 'price-low', 'price-high'].includes(state.sort)) state.sort = 'recommended';
  sortSelect.value = state.sort;

  const items = state.mode === 'stays' ? getFilteredStays() : state.mode === 'flights' ? getFilteredFlights() : getFilteredCars();
  updateResultsCopy(items.length);
  resultsList.innerHTML = items.map(item => state.mode === 'stays' ? renderStayCard(item) : state.mode === 'flights' ? renderFlightCard(item) : renderCarCard(item)).join('');
  resultsList.hidden = items.length === 0;
  emptyState.hidden = items.length !== 0;
  $('#resetSearch').textContent = `Show all ${state.mode === 'stays' ? 'stays' : state.mode === 'flights' ? 'flights' : 'cars'}`;
}

function setMode(mode) {
  state.mode = mode;
  state.sort = 'recommended';
  state.destination = destinationInput.value.trim();
  state.origin = originInput.value.trim();
  $$('.search-tab').forEach(tab => {
    const active = tab.dataset.mode === mode;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  const isFlights = mode === 'flights';
  const isCars = mode === 'cars';
  $('#originField').hidden = !isFlights;
  originInput.required = isFlights;
  $('#carField').hidden = !isCars;
  $('#guestsField').hidden = isCars;
  $('#destinationLabel').textContent = isCars ? 'Pick-up location' : 'Where to?';
  destinationInput.placeholder = isFlights ? 'Arrival city' : isCars ? 'City or airport' : 'City, destination or property';
  $('#checkinLabel').textContent = isFlights ? 'Depart' : isCars ? 'Pick-up' : 'Check-in';
  $('#checkoutLabel').textContent = isFlights ? 'Return' : isCars ? 'Drop-off' : 'Check-out';
  $('#guestsField .field-label').textContent = isFlights ? 'Travelers' : 'Guests & rooms';
  $('.search-button span').textContent = isFlights ? 'Find flights' : isCars ? 'Find cars' : 'Search';
  updateGuestUI();
  renderResults();
}

function resetFilters() {
  state.maxPrice = 500;
  state.freeCancellation = false;
  state.breakfast = false;
  priceRange.value = '500';
  $('#freeCancellation').checked = false;
  $('#breakfastFilter').checked = false;
  updateFilterUI();
}

function updateFilterUI() {
  priceOutput.textContent = `${formatPrice(state.maxPrice)}${state.maxPrice >= 500 ? '+' : ''}`;
}

function openModal(content) {
  lastFocusedElement = document.activeElement;
  modalContent.innerHTML = content;
  modalBackdrop.hidden = false;
  document.body.classList.add('modal-open');
  modalCloseButton.focus();
}

function closeDialog() {
  modalBackdrop.hidden = true;
  document.body.classList.remove('modal-open');
  modalContent.innerHTML = '';
  state.checkoutContext = null;
  if (lastFocusedElement && document.contains(lastFocusedElement)) lastFocusedElement.focus();
}

function openStayDetails(id) {
  const stay = stays.find(item => item.id === id);
  if (!stay) return;
  const rooms = (stay.rooms || []).map((room, index) => `<div class="room-option"><div><strong>${escapeHTML(room.name)}</strong><small>${escapeHTML(room.details)}</small><small>${escapeHTML(room.cancellation)}</small></div><div class="room-option-price"><strong>${formatPrice(room.price)}</strong><small>per night</small><button class="button button-dark" type="button" data-book-stay="${stay.id}" data-room-index="${index}">Select room</button></div></div>`).join('');
  openModal(`<div class="detail-hero"><img src="${escapeHTML(stay.image)}" alt="${escapeHTML(stay.name)}"><div class="detail-hero-label"><span>${escapeHTML(stay.city)} · ${escapeHTML(stay.country)}</span><h2 id="modalTitle">${escapeHTML(stay.name)}</h2></div></div><div class="detail-body"><div class="detail-subline"><span>${icon('pin')} ${escapeHTML(stay.location)}</span><span>Listed by ${escapeHTML(stay.businessName || 'a business')}</span></div>${stay.phone ? `<p class="detail-description"><a class="text-link" href="tel:${escapeHTML(phoneHref(stay.phone))}">Call ${escapeHTML(stay.phone)}</a></p>` : ''}<p class="detail-description">${escapeHTML(stay.description)}</p><div class="detail-amenities">${(stay.amenities || []).map(amenity => `<span>${icon(amenity)}${amenityLabels[amenity]}</span>`).join('')}</div><h3>Choose your room</h3><div class="room-list">${rooms}</div><p class="modal-footnote">${icon('shield')}Pay at property or test card · No real charge</p></div>`);
}

function openFlightDetails(id) {
  const flight = flights.find(item => item.id === id);
  if (!flight) return;
  const total = flight.price * getTravelers();
  openModal(`<div class="checkout-header"><p class="eyebrow">Flight details</p><h2 id="modalTitle">${escapeHTML(flight.from)} to ${escapeHTML(flight.to)}</h2></div><div class="detail-body"><div class="travel-card-top"><span class="airline-logo">${flight.airline.split(' ').map(word => word[0]).join('').slice(0, 2)}</span><div><strong>${escapeHTML(flight.airline)} · ${flight.code}</strong><small>${escapeHTML(flight.cabin)} · ${escapeHTML(flight.badge)}</small></div></div><div class="travel-route"><div class="route-point"><strong>${flight.depart}</strong><span>${escapeHTML(flight.from)}</span></div><div class="route-line">${icon('plane')}<span>${flight.duration} · ${flight.stops}</span></div><div class="route-point"><strong>${flight.arrive}</strong><span>${escapeHTML(flight.to)}</span></div></div><div class="travel-meta"><span>${icon('calendar')}${formatDate(state.checkin)}</span><span>${icon('clock')}${flight.duration}</span><span>${icon('users')}${getTravelers()} traveler${getTravelers() === 1 ? '' : 's'}</span></div><div class="checkout-total"><div><span>Total for ${getTravelers()} traveler${getTravelers() === 1 ? '' : 's'}</span><small>Server-confirmed price</small></div><strong>${formatPrice(total)}</strong></div><button class="button button-dark" type="button" data-select-flight="${flight.id}">Continue to booking</button><p class="modal-footnote">${icon('shield')}Pay at property or test card · No real charge</p></div>`);
}

function openCarDetails(id) {
  const car = rentalCars.find(item => item.id === id);
  if (!car) return;
  const days = getNights();
  openModal(`<div class="checkout-header"><p class="eyebrow">Rental car details</p><h2 id="modalTitle">${escapeHTML(car.name)}</h2></div><div class="detail-body"><div class="travel-card-top"><span class="airline-logo">RD</span><div><strong>${escapeHTML(car.supplier)}</strong><small>${escapeHTML(car.city)} · ${escapeHTML(car.type)}</small></div></div><div class="detail-amenities"><span>${icon('check')}${escapeHTML(car.transmission)}</span><span>${icon('users')}${car.seats} seats</span><span>${icon('parking')}${car.bags} bags</span><span>${icon('card')}${escapeHTML(car.fuel)}</span></div><p class="detail-description">A convenient ${escapeHTML(car.type.toLowerCase())} rental in ${escapeHTML(car.city)}, with flexible pick-up and drop-off options.</p><div class="checkout-total"><div><span>Total for ${days} day${days === 1 ? '' : 's'}</span><small>Basic protection included</small></div><strong>${formatPrice(car.price * days)}</strong></div><button class="button button-dark" type="button" data-select-car="${car.id}">Continue to booking</button><p class="modal-footnote">${icon('shield')}Pay at property or test card · No real charge</p></div>`);
}

function getBookingDetails(type, id, roomIndex = 0) {
  if (type === 'stay') {
    const stay = stays.find(item => item.id === id);
    const room = stay.rooms[roomIndex];
    const quantity = getNights() * state.rooms;
    return { title: stay.name, subtitle: `${room.name} · ${getNights()} night${getNights() === 1 ? '' : 's'} · ${state.rooms} room${state.rooms === 1 ? '' : 's'}`, image: stay.image, iconName: 'bed', total: room.price * quantity, unit: 'stay' };
  }
  if (type === 'flight') {
    const flight = flights.find(item => item.id === id);
    return { title: `${flight.from} to ${flight.to}`, subtitle: `${flight.airline} · ${flight.code} · ${formatDate(state.checkin)}`, image: null, iconName: 'plane', total: flight.price * getTravelers(), unit: 'flight' };
  }
  const car = rentalCars.find(item => item.id === id);
  return { title: car.name, subtitle: `${car.city} · ${getNights()} day${getNights() === 1 ? '' : 's'} · ${car.type}`, image: null, iconName: 'car', total: car.price * getNights(), unit: 'car' };
}

function updatePaymentFields(form) {
  const isCard = form.elements.paymentMethod.value === 'card';
  form.querySelector('#cardFields').hidden = !isCard;
  ['cardName', 'cardNumber', 'cardExpMonth', 'cardExpYear', 'cardCvc'].forEach(name => {
    form.elements.namedItem(name).required = isCard;
  });
}

function openCheckout(type, id, roomIndex = 0) {
  if (!state.currentUser) {
    state.pendingCheckout = { type, id, roomIndex };
    openSignin('login');
    showToast('Sign in or create an account to complete your booking');
    return;
  }
  const details = getBookingDetails(type, id, roomIndex);
  state.checkoutContext = { type, id, roomIndex };
  const summaryVisual = details.image ? `<img src="${details.image}" alt="">` : `<span class="airline-logo">${icon(details.iconName)}</span>`;
  const nameParts = state.currentUser.name.split(' ');
  const firstName = nameParts.shift() || '';
  const lastName = nameParts.join(' ');
  const nextYear = new Date().getFullYear() + 1;
  openModal(`<div class="checkout-header"><p class="eyebrow">Secure checkout</p><h2 id="modalTitle">Complete your booking</h2></div><div class="checkout-body"><div class="checkout-summary">${summaryVisual}<div><strong>${escapeHTML(details.title)}</strong><span>${escapeHTML(details.subtitle)}</span></div></div><form id="checkoutForm"><div class="form-grid"><div class="form-field"><label for="firstName">First name</label><input id="firstName" name="firstName" autocomplete="given-name" value="${escapeHTML(firstName)}" required></div><div class="form-field"><label for="lastName">Last name</label><input id="lastName" name="lastName" autocomplete="family-name" value="${escapeHTML(lastName)}" required></div><div class="form-field full"><label for="checkoutEmail">Email address</label><input id="checkoutEmail" name="email" type="email" autocomplete="email" value="${escapeHTML(state.currentUser.email)}" required></div><div class="form-field full"><label for="checkoutPhone">Phone number</label><input id="checkoutPhone" name="phone" type="tel" autocomplete="tel" placeholder="+1 555 000 0000" required></div><div class="form-field full"><label for="checkoutRequests">Special requests <span class="optional">(optional)</span></label><textarea id="checkoutRequests" name="requests" placeholder="Anything we should know?"></textarea></div><div class="form-field full"><label for="paymentMethod">Payment method</label><select id="paymentMethod" name="paymentMethod"><option value="pay_at_property">Pay at property</option><option value="card">Test card payment</option></select></div><div class="form-field full" id="cardFields" hidden><div class="form-grid"><div class="form-field full"><label for="cardName">Cardholder name</label><input id="cardName" name="cardName" autocomplete="cc-name" value="${escapeHTML(state.currentUser.name)}"></div><div class="form-field full"><label for="cardNumber">Test card number</label><input id="cardNumber" name="cardNumber" inputmode="numeric" autocomplete="cc-number" placeholder="4242 4242 4242 4242" maxlength="19"></div><div class="form-field"><label for="cardExpMonth">Expiry month</label><input id="cardExpMonth" name="cardExpMonth" type="number" inputmode="numeric" min="1" max="12" placeholder="12"></div><div class="form-field"><label for="cardExpYear">Expiry year</label><input id="cardExpYear" name="cardExpYear" type="number" inputmode="numeric" min="${new Date().getFullYear()}" max="${new Date().getFullYear() + 30}" value="${nextYear}"></div><div class="form-field"><label for="cardCvc">Security code</label><input id="cardCvc" name="cardCvc" type="password" inputmode="numeric" autocomplete="cc-csc" placeholder="123" maxlength="4"></div><div class="form-field"><button class="text-link" type="button" data-fill-test-card>Fill test card</button></div><p class="secure-note full">Test mode only · Use 4242 4242 4242 4242 · No real charge</p></div></div></div><div class="checkout-total"><div><span>Total</span><small>Choose pay at property or test card</small></div><strong>${formatPrice(details.total)}</strong></div><button class="button button-dark" type="submit">Confirm booking</button><p class="secure-note">${icon('shield')}Your booking is saved to your Future account. Card details are never stored.</p></form></div>`);
  updatePaymentFields($('#checkoutForm'));
}

function openSignin(mode = 'login', accountType = 'customer') {
  if (state.currentUser) {
    openAccount();
    return;
  }
  state.authMode = mode;
  state.authAccountType = accountType;
  const registering = mode === 'register';
  const business = accountType === 'business';
  const registrationFields = registering ? `<div class="form-field"><label for="signinName">Name or business name</label><input id="signinName" name="name" autocomplete="name" placeholder="Your name or business" required></div><div class="form-field"><label for="signinAccountType">Account type</label><select id="signinAccountType" name="accountType"><option value="customer"${business ? '' : ' selected'}>Customer</option><option value="business"${business ? ' selected' : ''}>Business / host</option></select></div>` : '';
  openModal(`<div class="signin-content"><p class="eyebrow">${registering ? (business ? 'For businesses' : 'Join Future') : 'Welcome back'}</p><h2 id="modalTitle">${registering ? (business ? 'List your place' : 'Create your account') : 'Sign in to Future'}</h2><p>${registering ? (business ? 'Create a business account to add and manage your own places.' : 'Save trips and manage bookings in one place.') : 'Keep your trips and bookings together.'}</p><form id="signinForm">${registrationFields}<div class="form-field"><label for="signinEmail">Email address</label><input id="signinEmail" name="email" type="email" autocomplete="email" placeholder="you@example.com" required></div><div class="form-field"><label for="signinPassword">Password</label><input id="signinPassword" name="password" type="password" autocomplete="${registering ? 'new-password' : 'current-password'}" minlength="8" placeholder="At least 8 characters" required></div><button class="button button-dark" type="submit">${registering ? 'Create account' : 'Sign in'}</button></form><p class="auth-switch">${registering ? 'Already have an account?' : 'New to Future?'} <button class="text-link" type="button" data-auth-switch="${registering ? 'login' : 'register'}" data-account-type="${state.authAccountType}">${registering ? 'Sign in' : 'Create an account'}</button></p><p class="secure-note">${icon('shield')}Secure account access</p></div>`);
}

function openBusinessDashboard() {
  if (!state.currentUser) {
    state.pendingBusiness = true;
    openSignin('register', 'customer');
    return;
  }
  openModal(`<div class="signin-content business-content"><p class="eyebrow">Host dashboard</p><h2 id="modalTitle">Your places & bookings</h2><p>List places in any city or country and manage incoming reservations.</p><h3>Your places</h3><div id="businessPlaces" class="account-bookings"><p>Loading your places...</p></div><button class="button button-dark" type="button" data-add-place>Add a place</button><h3>Incoming bookings</h3><div id="hostBookings" class="account-bookings"><p>Loading incoming bookings...</p></div><h3>Phone messages</h3><div id="phoneMessages" class="account-bookings"><p>Loading phone messages...</p></div><button class="button button-outline" type="button" data-logout>Sign out</button></div>`);
  loadBusinessPlaces();
  loadPhoneMessages();
}

async function loadBusinessPlaces() {
  const container = $('#businessPlaces');
  const bookingsContainer = $('#hostBookings');
  if (!container) return;
  try {
    const [placeData, bookingData] = await Promise.all([apiRequest('/api/business/places'), apiRequest('/api/host/bookings')]);
    state.businessPlaces = placeData.places;
    container.innerHTML = state.businessPlaces.length ? state.businessPlaces.map(place => `<article class="account-booking"><div><strong>${escapeHTML(place.name)}</strong><span>${escapeHTML(place.city)}, ${escapeHTML(place.country)} · ${formatPrice(place.price)} / night</span></div><span class="account-status">Host listed</span><button class="text-link" type="button" data-edit-place="${place.id}">Edit</button><button class="text-link" type="button" data-delete-place="${place.id}">Remove</button></article>`).join('') : '<p class="account-empty">No places yet. Add your first place to appear in search.</p>';
    if (bookingsContainer) bookingsContainer.innerHTML = bookingData.bookings.length ? bookingData.bookings.map(booking => {
      const guest = booking.guest;
      const guestName = `${guest.firstName} ${guest.lastName}`;
      return `<article class="account-booking host-booking"><div><strong>${escapeHTML(booking.placeName)}</strong><span>${escapeHTML(booking.reference)} · ${escapeHTML(formatDate(booking.checkin))} – ${escapeHTML(formatDate(booking.checkout))}</span><span>${escapeHTML(guestName)} · ${escapeHTML(guest.email)} · ${escapeHTML(guest.phone)}</span><span>${booking.adults + booking.children} guests · ${escapeHTML(formatStoredPrice(booking.totalMinor, booking.currency))} · ${escapeHTML(booking.paymentStatus.replace(/_/g, ' '))}</span>${guest.requests ? `<span>Requests: ${escapeHTML(guest.requests)}</span>` : ''}</div><span class="account-status">${escapeHTML(booking.status)}</span>${booking.status === 'confirmed' ? `<button class="text-link" type="button" data-host-booking-status="${booking.id}" data-status="completed">Complete</button><button class="text-link" type="button" data-host-booking-status="${booking.id}" data-status="cancelled">Cancel</button>` : ''}</article>`;
    }).join('') : '<p class="account-empty">No incoming bookings yet.</p>';
  } catch (error) {
    container.innerHTML = `<p class="account-empty">${escapeHTML(error.message)}</p>`;
    if (bookingsContainer) bookingsContainer.innerHTML = `<p class="account-empty">${escapeHTML(error.message)}</p>`;
  }
}

async function loadPhoneMessages() {
  const container = $('#phoneMessages');
  if (!container) return;
  if (!state.currentUser || state.currentUser.role !== 'business') {
    container.innerHTML = '<p class="account-empty">Phone messages are available to business accounts.</p>';
    return;
  }
  try {
    const data = await apiRequest('/api/business/phone/messages');
    container.innerHTML = data.messages.length ? data.messages.map(message => {
      const booking = message.bookingReference ? `<span>Booking: ${escapeHTML(message.bookingReference)}${message.bookingItemName ? ` · ${escapeHTML(message.bookingItemName)}` : ''}</span>` : '';
      const audio = message.hasRecording ? `<audio controls preload="none" src="/api/business/phone/messages/${encodeURIComponent(message.id)}/recording"></audio>` : '';
      const created = new Date(message.createdAt).toLocaleString();
      return `<article class="account-booking phone-message"><div><strong>${message.kind === 'voicemail' ? 'Voicemail' : 'Booking message'} · ${escapeHTML(message.callerNumber)}</strong><span>${escapeHTML(created)}</span>${booking}<span>${escapeHTML(message.body || 'No message transcript')}</span>${audio}</div><span class="account-status">${escapeHTML(message.status.replace(/_/g, ' '))}</span></article>`;
    }).join('') : '<p class="account-empty">No phone messages yet.</p>';
  } catch (error) {
    container.innerHTML = `<p class="account-empty">${escapeHTML(error.message)}</p>`;
  }
}

function openPlaceForm(place = null) {
  const editing = Boolean(place);
  const room = place && place.rooms && place.rooms[0] ? place.rooms[0] : {};
  const currentAmenities = place && Array.isArray(place.amenities) ? place.amenities : [];
  const currentImage = place ? place.image : 'assets/santorini.svg';

  const currentFreeCancellation = place ? Boolean(place.freeCancellation || (place.tags || []).includes('Free cancellation')) : false;
  const images = ['assets/santorini.svg', 'assets/paris.svg', 'assets/tokyo.svg', 'assets/bali.svg', 'assets/azure-house.svg', 'assets/norra-paris.svg', 'assets/tokyo-stacker.svg', 'assets/casa-luma.svg', 'assets/ubud-cabin.svg', 'assets/northbank-house.svg', 'assets/city-nest.svg'];
  const imageOptions = images.map(image => `<option value="${image}"${currentImage === image ? ' selected' : ''}>${image.split('/').pop()}</option>`).join('');
  const amenityOptions = Object.entries(amenityLabels).map(([amenity, label]) => `<label class="check-row"><input type="checkbox" name="amenities" value="${amenity}"${currentAmenities.includes(amenity) ? ' checked' : ''}><span>${label}</span></label>`).join('');
  openModal(`<div class="signin-content"><p class="eyebrow">Host dashboard</p><h2 id="modalTitle">${editing ? 'Edit place' : 'Add a place'}</h2><p>Add a place anywhere in the world with clear details and pricing.</p><form id="placeForm" data-place-id="${place ? place.id : ''}"><div class="form-grid"><div class="form-field full"><label for="placeName">Place name</label><input id="placeName" name="name" value="${escapeHTML(place ? place.name : '')}" required></div><div class="form-field"><label for="placeCity">City / region</label><input id="placeCity" name="city" placeholder="e.g. Lisbon" value="${escapeHTML(place ? place.city : '')}" required></div><div class="form-field"><label for="placeCountry">Country</label><input id="placeCountry" name="country" placeholder="e.g. Portugal" value="${escapeHTML(place ? place.country : '')}" required></div><div class="form-field full"><label for="placeLocation">Location</label><input id="placeLocation" name="location" value="${escapeHTML(place ? place.location : '')}" placeholder="Neighborhood or address" required></div><div class="form-field full"><label for="placeDescription">Description</label><textarea id="placeDescription" name="description">${escapeHTML(place ? place.description : '')}</textarea></div><div class="form-field full"><label for="placePhone">Business phone number (optional)</label><input id="placePhone" name="phone" type="tel" autocomplete="tel" placeholder="+1 555 000 0000" value="${escapeHTML(place && place.phone ? place.phone : '')}"></div><div class="form-field"><label for="placePrice">Nightly base price (USD)</label><input id="placePrice" name="price" type="number" min="1" max="1000000" value="${place ? place.price : 100}" required></div><div class="form-field"><label for="placeImage">Image</label><select id="placeImage" name="image">${imageOptions}</select></div><div class="form-field full"><label for="placeRoomName">Room name</label><input id="placeRoomName" name="roomName" value="${escapeHTML(room.name || '')}" required></div><div class="form-field full"><label for="placeRoomDetails">Room details</label><input id="placeRoomDetails" name="roomDetails" value="${escapeHTML(room.details || '')}" placeholder="Size, beds, and other details"></div><div class="form-field full"><span class="field-label">Amenities</span><div class="amenity-options">${amenityOptions}</div></div><div class="form-field full"><label class="check-row"><input type="checkbox" name="freeCancellation"${currentFreeCancellation ? ' checked' : ''}><span>Free cancellation</span></label></div></div><button class="button button-dark" type="submit">${editing ? 'Save changes' : 'Publish place'}</button><button class="text-link" type="button" data-business-dashboard>Back to dashboard</button></form></div>`);
}

async function openAccount() {
  if (!state.currentUser) {
    openSignin();
    return;
  }
  const firstName = state.currentUser.name.split(' ')[0];
  openModal(`<div class="signin-content account-content"><p class="eyebrow">Your Future account</p><h2 id="modalTitle">Hi, ${escapeHTML(firstName)}.</h2><p>${escapeHTML(state.currentUser.email)}</p><div id="accountBookings" class="account-bookings"><p>Loading your bookings...</p></div><button class="button button-outline" type="button" data-business-dashboard>Manage places</button><button class="button button-outline" type="button" data-logout>Sign out</button></div>`);
  try {
    const [bookingData, paymentData] = await Promise.all([apiRequest('/api/bookings'), apiRequest('/api/payments')]);
    const container = $('#accountBookings');
    if (!container) return;
    const bookings = bookingData.bookings.length ? bookingData.bookings.map(booking => `<article class="account-booking"><div><strong>${escapeHTML(booking.itemName)}</strong><span>${escapeHTML(booking.reference)} · ${escapeHTML(formatDate(booking.checkin))} · ${escapeHTML(booking.paymentStatus.replace(/_/g, ' '))}</span></div><span class="account-status">${escapeHTML(booking.status)}</span>${booking.status === 'confirmed' ? `<button class="text-link" type="button" data-cancel-booking="${booking.id}">Cancel</button>` : ''}</article>`).join('') : '<p class="account-empty">No bookings yet. Your next adventure starts with a search.</p>';
    const payments = paymentData.payments.length ? paymentData.payments.map(payment => `<article class="account-booking"><div><strong>${escapeHTML(payment.description || 'Payment')}</strong><span>${escapeHTML(formatStoredPrice(payment.amount, payment.currency))} · ${escapeHTML(payment.cardBrand || 'Test payment')}${payment.cardLast4 ? ` ending ${escapeHTML(payment.cardLast4)}` : ''}</span></div><span class="account-status">${escapeHTML(payment.status.replace(/_/g, ' '))}</span>${payment.status === 'succeeded' ? `<button class="text-link" type="button" data-refund-payment="${payment.id}">Refund</button>` : ''}</article>`).join('') : '<p class="account-empty">No card payments yet.</p>';
    container.innerHTML = `${bookings}<h3>Payment history</h3>${payments}`;
  } catch (error) {
    const container = $('#accountBookings');
    if (container) container.innerHTML = `<p class="account-empty">${escapeHTML(error.message)}</p>`;
  }
}

function handleSearch(event) {
  event.preventDefault();
  if (checkoutInput.value && checkinInput.value && checkoutInput.value <= checkinInput.value) {
    checkoutInput.setCustomValidity('Drop-off or check-out must be after the start date.');
    checkoutInput.reportValidity();
    return;
  }
  checkoutInput.setCustomValidity('');
  state.destination = destinationInput.value.trim();
  state.origin = originInput.value.trim();
  state.checkin = checkinInput.value;
  state.checkout = checkoutInput.value;
  state.sort = 'recommended';
  renderResults();
  $('#results').scrollIntoView({ behavior: 'smooth', block: 'start' });
  const count = state.mode === 'stays' ? getFilteredStays().length : state.mode === 'flights' ? getFilteredFlights().length : getFilteredCars().length;
  showToast(`${count} ${state.mode === 'stays' ? 'stays' : state.mode === 'flights' ? 'flights' : 'rental cars'} ready to explore`);
}

// Search tabs and form.
$$('.search-tab').forEach(tab => tab.addEventListener('click', () => setMode(tab.dataset.mode)));
searchForm.addEventListener('submit', handleSearch);
checkinInput.addEventListener('change', () => {
  checkoutInput.setCustomValidity('');
  if (!checkinInput.value) return;
  const minimumCheckout = localDateString(addDays(new Date(`${checkinInput.value}T12:00:00`), 1));
  checkoutInput.min = minimumCheckout;
  if (!checkoutInput.value || checkoutInput.value <= checkinInput.value) checkoutInput.value = minimumCheckout;
});
checkoutInput.addEventListener('input', () => checkoutInput.setCustomValidity(''));

// Guest and room stepper.
guestTrigger.addEventListener('click', event => {
  event.stopPropagation();
  guestPopover.hidden = !guestPopover.hidden;
  guestTrigger.setAttribute('aria-expanded', String(!guestPopover.hidden));
});
$$('[data-stepper]').forEach(button => button.addEventListener('click', () => {
  const key = button.dataset.stepper;
  const delta = Number(button.dataset.delta);
  const limits = { adults: [1, 10], children: [0, 8], rooms: [1, 5] };
  state[key] = Math.min(limits[key][1], Math.max(limits[key][0], state[key] + delta));
  updateGuestUI();
}));
$('#applyGuests').addEventListener('click', () => {
  guestPopover.hidden = true;
  guestTrigger.setAttribute('aria-expanded', 'false');
});
document.addEventListener('click', event => {
  if (!event.target.closest('.guests-field')) {
    guestPopover.hidden = true;
    guestTrigger.setAttribute('aria-expanded', 'false');
  }
});

// Destination discovery cards.
$$('.destination-card').forEach(card => card.addEventListener('click', () => {
  state.destination = card.dataset.destination;
  destinationInput.value = state.destination;
  setMode('stays');
  renderResults();
  $('#results').scrollIntoView({ behavior: 'smooth', block: 'start' });
}));

// Filters and sorting.
priceRange.addEventListener('input', () => {
  state.maxPrice = Number(priceRange.value);
  updateFilterUI();
  renderResults();
});
$('#freeCancellation').addEventListener('change', event => { state.freeCancellation = event.target.checked; renderResults(); });
$('#breakfastFilter').addEventListener('change', event => { state.breakfast = event.target.checked; renderResults(); });
sortSelect.addEventListener('change', () => { state.sort = sortSelect.value; renderResults(); });
$('#clearFilters').addEventListener('click', () => { resetFilters(); renderResults(); showToast('Filters cleared'); });
mobileFilterButton.addEventListener('click', () => {
  const open = filtersPanel.classList.toggle('mobile-open');
  mobileFilterButton.setAttribute('aria-expanded', String(open));
});
$('#resetSearch').addEventListener('click', () => {
  destinationInput.value = '';
  originInput.value = '';
  state.destination = '';
  state.origin = '';
  resetFilters();
  setMode(state.mode);
});

// Result actions, including favorites and detail dialogs.
resultsList.addEventListener('click', event => {
  const favoriteButton = event.target.closest('[data-favorite]');
  if (favoriteButton) {
    const id = favoriteButton.dataset.favorite;
    const adding = !state.favorites.has(id);
    if (adding) state.favorites.add(id); else state.favorites.delete(id);
    favoriteButton.classList.toggle('active', adding);
    favoriteButton.setAttribute('aria-pressed', String(adding));
    showToast(adding ? 'Saved to your favorites' : 'Removed from your favorites');
    return;
  }
  const stayButton = event.target.closest('[data-view-stay]');
  const flightButton = event.target.closest('[data-view-flight]');
  const carButton = event.target.closest('[data-view-car]');
  if (stayButton) openStayDetails(stayButton.dataset.viewStay);
  if (flightButton) openFlightDetails(flightButton.dataset.viewFlight);
  if (carButton) openCarDetails(carButton.dataset.viewCar);
});

// Dialog actions and forms.
modalCloseButton.addEventListener('click', closeDialog);
modalBackdrop.addEventListener('click', event => { if (event.target === modalBackdrop) closeDialog(); });
modalContent.addEventListener('click', async event => {
  if (event.target.closest('[data-add-place]')) {
    openPlaceForm();
    return;
  }
  if (event.target.closest('[data-business-dashboard]')) {
    openBusinessDashboard();
    return;
  }
  const editPlace = event.target.closest('[data-edit-place]');
  if (editPlace) {
    openPlaceForm(state.businessPlaces.find(place => place.id === editPlace.dataset.editPlace));
    return;
  }
  const deletePlace = event.target.closest('[data-delete-place]');
  if (deletePlace) {
    const place = state.businessPlaces.find(item => item.id === deletePlace.dataset.deletePlace);
    if (!place || !window.confirm(`Remove ${place.name} from the site?`)) return;
    try {
      await apiRequest(`/api/business/places/${place.id}`, { method: 'DELETE' });
      await loadInventory();
      await openBusinessDashboard();
      showToast('Place removed');
    } catch (error) {
      showToast(error.message);
    }
    return;
  }
  const fillTestCard = event.target.closest('[data-fill-test-card]');
  if (fillTestCard) {
    const form = fillTestCard.closest('form');
    form.elements.paymentMethod.value = 'card';
    form.elements.cardName.value = state.currentUser.name;
    form.elements.cardNumber.value = '4242 4242 4242 4242';
    form.elements.cardExpMonth.value = '12';
    form.elements.cardExpYear.value = String(new Date().getFullYear() + 1);
    form.elements.cardCvc.value = '123';
    updatePaymentFields(form);
    showToast('Test card filled — no real charge');
    return;
  }
  const authSwitch = event.target.closest('[data-auth-switch]');
  if (authSwitch) {
    openSignin(authSwitch.dataset.authSwitch, authSwitch.dataset.accountType || 'customer');
    return;
  }
  if (event.target.closest('[data-logout]')) {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
      state.currentUser = null;
      updateAuthUI();
      closeDialog();
      showToast('Signed out');
    } catch (error) {
      showToast(error.message);
    }
    return;
  }
  const hostStatusButton = event.target.closest('[data-host-booking-status]');
  if (hostStatusButton) {
    try {
      await apiRequest(`/api/host/bookings/${hostStatusButton.dataset.hostBookingStatus}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: hostStatusButton.dataset.status })
      });
      await loadBusinessPlaces();
      showToast(`Booking marked ${hostStatusButton.dataset.status}`);
    } catch (error) {
      showToast(error.message);
    }
    return;
  }
  const refundButton = event.target.closest('[data-refund-payment]');
  if (refundButton) {
    try {
      await apiRequest(`/api/payments/${refundButton.dataset.refundPayment}/refund`, { method: 'POST' });
      showToast('Test refund completed');
      await openAccount();
    } catch (error) {
      showToast(error.message);
    }
    return;
  }
  const cancelButton = event.target.closest('[data-cancel-booking]');
  if (cancelButton) {
    try {
      await apiRequest(`/api/bookings/${cancelButton.dataset.cancelBooking}/cancel`, { method: 'POST' });
      showToast('Booking cancelled');
      await openAccount();
    } catch (error) {
      showToast(error.message);
    }
    return;
  }
  const stayButton = event.target.closest('[data-book-stay]');
  const flightButton = event.target.closest('[data-select-flight]');
  const carButton = event.target.closest('[data-select-car]');
  if (stayButton) openCheckout('stay', stayButton.dataset.bookStay, Number(stayButton.dataset.roomIndex));
  if (flightButton) openCheckout('flight', flightButton.dataset.selectFlight);
  if (carButton) openCheckout('car', carButton.dataset.selectCar);
  if (event.target.closest('[data-close-dialog]')) closeDialog();
});
modalContent.addEventListener('change', event => {
  if (event.target.id === 'paymentMethod') updatePaymentFields(event.target.form);
});
modalContent.addEventListener('submit', async event => {
  event.preventDefault();
  if (event.target.id === 'placeForm') {
    const form = event.target;
    const data = Object.fromEntries(new FormData(form));
    const id = form.dataset.placeId;
    const submit = form.querySelector('[type="submit"]');
    const payload = {
      ...data,
      price: Number(data.price),
      amenities: $$('input[name="amenities"]:checked', form).map(input => input.value),
      freeCancellation: form.elements.freeCancellation.checked
    };
    submit.disabled = true;
    try {
      await apiRequest(id ? `/api/business/places/${id}` : '/api/business/places', {
        method: id ? 'PUT' : 'POST',
        body: JSON.stringify(payload)
      });
      await loadInventory();
      openBusinessDashboard();
      showToast(id ? 'Place updated' : 'Place published');
    } catch (error) {
      showToast(error.message);
      submit.disabled = false;
    }
    return;
  }
  if (event.target.id === 'signinForm') {
    const mode = state.authMode;
    const data = Object.fromEntries(new FormData(event.target));
    const submit = event.target.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      const payload = await apiRequest(`/api/auth/${mode === 'register' ? 'register' : 'login'}`, { method: 'POST', body: JSON.stringify(data) });
      state.currentUser = payload.user;
      updateAuthUI();
      const pending = state.pendingCheckout;
      const wantsBusiness = state.pendingBusiness || data.accountType === 'business';
      state.pendingCheckout = null;
      state.pendingBusiness = false;
      if (pending) {
        openCheckout(pending.type, pending.id, pending.roomIndex);
        showToast('Account ready — complete your booking');
      } else if (wantsBusiness) {
        openBusinessDashboard();
        showToast('Host dashboard ready — add your first place');
      } else {
        closeDialog();
        showToast(mode === 'register' ? 'Account created — welcome to Future' : 'Welcome back');
      }
    } catch (error) {
      showToast(error.message);
      submit.disabled = false;
    }
    return;
  }
  if (event.target.id === 'checkoutForm' && state.checkoutContext) {
    const context = { ...state.checkoutContext };
    const data = Object.fromEntries(new FormData(event.target));
    const submit = event.target.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      const payload = await apiRequest('/api/bookings', {
        method: 'POST',
        body: JSON.stringify({
          type: context.type,
          itemId: context.id,
          roomIndex: context.roomIndex,
          checkin: state.checkin,
          checkout: state.checkout,
          adults: state.adults,
          children: state.children,
          rooms: state.rooms,
          currency: state.currency,
          paymentMethod: data.paymentMethod,
          card: data.paymentMethod === 'card' ? {
            name: data.cardName,
            number: data.cardNumber,
            expMonth: data.cardExpMonth,
            expYear: data.cardExpYear,
            cvc: data.cardCvc
          } : undefined,
          contact: {
            firstName: data.firstName,
            lastName: data.lastName,
            email: data.email,
            phone: data.phone,
            requests: data.requests
          }
        })
      });
      const booking = payload.booking;
      const paymentMessage = payload.payment ? `Test payment successful · ${payload.payment.cardBrand} ending ${payload.payment.cardLast4}` : 'Pay at property';
      openModal(`<div class="success-state"><span class="success-icon">${icon('check')}</span><h2 id="modalTitle">You're all set!</h2><p>Your <strong>${escapeHTML(booking.itemName)}</strong> is confirmed and saved to your Future account.</p><div class="booking-reference">${escapeHTML(booking.reference)}</div><p class="booking-total">${formatStoredPrice(booking.totalMinor, booking.currency)} · ${escapeHTML(paymentMessage)}</p><button class="button button-dark" type="button" data-close-dialog>Done</button></div>`);
      showToast(payload.payment ? 'Test payment successful — booking confirmed' : 'Booking confirmed');
    } catch (error) {
      showToast(error.message);
      submit.disabled = false;
    }
  }
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (!modalBackdrop.hidden) closeDialog();
    guestPopover.hidden = true;
    guestTrigger.setAttribute('aria-expanded', 'false');
  }
  if (event.key === 'Tab' && !modalBackdrop.hidden) {
    const focusable = $$('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]', modalBackdrop).filter(element => element.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
});

// Header, currency, deal, and newsletter interactions.
$('#currencyButton').addEventListener('change', event => {
  state.currency = event.target.value;
  updateFilterUI();
  renderResults();
  showToast(`Prices now shown in ${state.currency}`);
});
$('#signinButton').addEventListener('click', () => state.currentUser ? openAccount() : openSignin());
if ($('#businessButton')) $('#businessButton').addEventListener('click', openBusinessDashboard);
$$('.share-button').forEach(button => button.addEventListener('click', async event => {
  event.preventDefault();
  const url = location.href.split('#')[0];
  const shareData = {
    title: 'Future — Fresh finds for your next escape',
    text: 'Discover host-listed stays, flights, and rental cars around the world with Future.',
    url
  };
  if (navigator.share) {
    try {
      await navigator.share(shareData);
      return;
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    showToast('Future link copied — share it with a friend');
  } catch {
    showToast(`Share Future: ${url}`);
  }
}));
$('#menuButton').addEventListener('click', () => {
  const nav = $('#mobileNav');
  const open = nav.hidden;
  nav.hidden = !open;
  $('#menuButton').setAttribute('aria-expanded', String(open));
  $('#menuButton').setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
});
$$('#mobileNav a').forEach(link => link.addEventListener('click', () => {
  $('#mobileNav').hidden = true;
  $('#menuButton').setAttribute('aria-expanded', 'false');
}));
$('#copyDeal').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText('FUTURE10');
    showToast('Code FUTURE10 copied');
  } catch (error) {
    showToast('Use code FUTURE10 at checkout');
  }
});
$('#newsletterForm').addEventListener('submit', async event => {
  event.preventDefault();
  const email = $('#newsletterEmail').value;
  try {
    await apiRequest('/api/newsletter', { method: 'POST', body: JSON.stringify({ email }) });
    event.target.reset();
    showToast('You’re on the list — travel inspiration coming soon');
  } catch (error) {
    showToast(error.message);
  }
});

// Initialize useful dates and the first results view.
const today = new Date();
const defaultCheckin = addDays(today, 14);
const defaultCheckout = addDays(today, 17);
checkinInput.min = localDateString(today);
checkinInput.value = localDateString(defaultCheckin);
checkoutInput.min = localDateString(addDays(defaultCheckin, 1));
checkoutInput.value = localDateString(defaultCheckout);
state.checkin = checkinInput.value;
state.checkout = checkoutInput.value;
const requestedDestination = new URLSearchParams(location.search).get('destination');
if (requestedDestination) destinationInput.value = requestedDestination.trim();
populateCurrencies();
updateFilterUI();
updateGuestUI();
updateAuthUI();
setMode('stays');
loadInventory();
loadCurrentUser();
