# API Examples — iivent (Build 4)

Start the server first:

```bash
npm start
```

All mutating endpoints require an `x-user-id` header until Build 7 adds login. Every error response uses the uniform shape `{"error":{"code":"...","message":"..."}}`.

---

## 1. Health check

```bash
curl -s http://localhost:3000/health
```

## 2. Create a draft event (Organizer)

```bash
curl -s -X POST http://localhost:3000/api/events \
  -H "Content-Type: application/json" \
  -H "x-user-id: org-1" \
  -d '{
    "title": "Lagos Tech Meetup",
    "city": "Lagos",
    "venue": "Yaba Hub",
    "startsAt": "2026-12-20T18:00:00Z"
  }'
```

*(Save the returned `event.id` as `EVENT_ID`.)*

## 3. Add a ticket tier to the event (Organizer)

```bash
curl -s -X POST http://localhost:3000/api/events/<EVENT_ID>/tiers \
  -H "Content-Type: application/json" \
  -H "x-user-id: org-1" \
  -d '{
    "name": "General",
    "priceCents": 500000,
    "capacity": 50
  }'
```

*(Save the returned `tier.id` as `TIER_ID`.)*

## 4. Publish the event (Organizer)

```bash
curl -s -X POST http://localhost:3000/api/events/<EVENT_ID>/publish \
  -H "x-user-id: org-1"
```

*(To hide it again, call `POST /api/events/<EVENT_ID>/unpublish`.)*

## 5. Search, filter, and sort published events (Attendee)

```bash
curl -s "http://localhost:3000/api/events?q=tech&city=lagos&maxPriceCents=600000&onlyAvailable=true&sortBy=price"
```

## 6. Book tickets (Attendee)

```bash
curl -s -X POST http://localhost:3000/api/bookings \
  -H "Content-Type: application/json" \
  -H "x-user-id: user-1" \
  -d '{
    "tierId": "<TIER_ID>",
    "quantity": 2
  }'
```

*(Save the returned `booking.reference` as `BOOKING_REF`.)*

## 7. Pay for a booking — declined mock payment (Attendee)

```bash
curl -s -X POST http://localhost:3000/api/bookings/<BOOKING_REF>/pay \
  -H "Content-Type: application/json" \
  -H "x-user-id: user-1" \
  -d '{
    "outcome": "decline"
  }'
```

## 8. Pay for a booking — approved mock payment (Attendee)

```bash
curl -s -X POST http://localhost:3000/api/bookings/<BOOKING_REF>/pay \
  -H "Content-Type: application/json" \
  -H "x-user-id: user-1" \
  -d '{
    "outcome": "success"
  }'
```

## 9. Cancel an unpaid booking (Attendee)

```bash
curl -s -X POST http://localhost:3000/api/bookings/<OTHER_PENDING_REF>/cancel \
  -H "x-user-id: user-1"
```

## 10. Join waitlist for a sold-out tier (Attendee)

```bash
curl -s -X POST http://localhost:3000/api/waitlist \
  -H "Content-Type: application/json" \
  -H "x-user-id: user-2" \
  -d '{
    "tierId": "<TIER_ID>",
    "quantity": 1
  }'
```

