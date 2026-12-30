'use strict';

// Flights and cars remain sample inventory. Stays are loaded from business-owned places.
const inventory = {
  "flights": [
    {
      "id": "nw-paris",
      "airline": "Northwind Air",
      "code": "NW 204",
      "from": "London",
      "to": "Paris",
      "depart": "08:30",
      "arrive": "10:45",
      "duration": "1h 15m",
      "stops": "Direct",
      "price": 89,
      "cabin": "Economy",
      "badge": "Best value"
    },
    {
      "id": "nw-tokyo",
      "airline": "Northwind Air",
      "code": "NW 882",
      "from": "London",
      "to": "Tokyo",
      "depart": "11:20",
      "arrive": "07:10",
      "duration": "13h 50m",
      "stops": "Direct",
      "price": 548,
      "cabin": "Economy",
      "badge": "Great choice"
    },
    {
      "id": "atlas-rome",
      "airline": "Atlas Airways",
      "code": "AT 418",
      "from": "Paris",
      "to": "Rome",
      "depart": "09:15",
      "arrive": "11:05",
      "duration": "1h 50m",
      "stops": "Direct",
      "price": 74,
      "cabin": "Economy",
      "badge": "Low fare"
    },
    {
      "id": "sky-santorini",
      "airline": "Skyline",
      "code": "SK 216",
      "from": "London",
      "to": "Santorini",
      "depart": "13:40",
      "arrive": "17:25",
      "duration": "3h 45m",
      "stops": "1 stop",
      "price": 196,
      "cabin": "Economy",
      "badge": "Flexible fare"
    },
    {
      "id": "atlas-paris",
      "airline": "Atlas Airways",
      "code": "AT 102",
      "from": "Paris",
      "to": "London",
      "depart": "16:05",
      "arrive": "17:20",
      "duration": "1h 15m",
      "stops": "Direct",
      "price": 82,
      "cabin": "Economy",
      "badge": "Great choice"
    },
    {
      "id": "sky-bali",
      "airline": "Skyline",
      "code": "SK 740",
      "from": "London",
      "to": "Bali",
      "depart": "10:00",
      "arrive": "07:35",
      "duration": "17h 35m",
      "stops": "1 stop",
      "price": 612,
      "cabin": "Economy",
      "badge": "Flexible fare"
    }
  ],
  "rentalCars": [
    {
      "id": "drive-paris-compact",
      "name": "Fiat 500 or similar",
      "supplier": "Future Drive",
      "city": "Paris",
      "type": "Compact",
      "price": 42,
      "transmission": "Automatic",
      "seats": 5,
      "bags": 2,
      "fuel": "Petrol",
      "badge": "Great value"
    },
    {
      "id": "drive-rome-suv",
      "name": "Jeep Renegade or similar",
      "supplier": "Future Drive",
      "city": "Rome",
      "type": "SUV",
      "price": 68,
      "transmission": "Automatic",
      "seats": 5,
      "bags": 3,
      "fuel": "Diesel",
      "badge": "Popular"
    },
    {
      "id": "drive-london-compact",
      "name": "VW Polo or similar",
      "supplier": "Future Drive",
      "city": "London",
      "type": "Compact",
      "price": 39,
      "transmission": "Manual",
      "seats": 5,
      "bags": 2,
      "fuel": "Petrol",
      "badge": "Low fare"
    },
    {
      "id": "drive-bali-van",
      "name": "Toyota Innova or similar",
      "supplier": "Future Drive",
      "city": "Bali",
      "type": "Van",
      "price": 55,
      "transmission": "Automatic",
      "seats": 7,
      "bags": 5,
      "fuel": "Diesel",
      "badge": "Group favorite"
    },
    {
      "id": "drive-paris-luxury",
      "name": "BMW 3 Series or similar",
      "supplier": "Future Drive",
      "city": "Paris",
      "type": "Luxury",
      "price": 96,
      "transmission": "Automatic",
      "seats": 5,
      "bags": 3,
      "fuel": "Petrol",
      "badge": "Premium pick"
    }
  ]
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = inventory;
}
if (typeof window !== 'undefined') {
  window.FUTURE_INVENTORY = inventory;
}
