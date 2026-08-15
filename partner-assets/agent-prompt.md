# Task: add UniGo bus ticket booking to this app

You are implementing an integration against the **UniGo Transport Partner API**. This file is the
complete specification — it is self-contained, so do not go looking for other documentation.

Read the whole thing before writing code. §7 is the part integrations usually get wrong.

---

## 0. What you need from the human first

Ask for these before starting, and stop if you don't have them:

| Value | Looks like | Where it goes |
|---|---|---|
| API base URL | `https://<host>/api/partner/v1` | Config |
| Publishable key | `pk_live_slug_xxxxxxxx…` | Client config — safe to ship in the app binary |
| App deep link scheme | `yourapp://` | Must already be registered with UniGo (§5) |

Also ask: **is this a mobile app or a website?** The payment return works differently (§5).

Do **not** ask for the secret key. It is server-only and this integration does not need it.

---

## 1. What you are building

Users search bus routes, choose a seat, enter passenger details, and pay — all inside this app,
except for the payment page itself, which is hosted by the payment provider.

The five screens you need:

1. **Search** — pick origin + destination, list matching trips
2. **Seat map** — pick one or more seats on a trip
3. **Passenger details** — name, phone, optional email
4. **Payment** — show the price breakdown, open checkout, confirm the result
5. **Ticket** — show the confirmed ticket; let the user save the official PDF

Plus a **trips list** so the user can get back to a ticket later.

---

## 2. Conventions

Every request sends the publishable key as a header:

```
X-Partner-Key: pk_live_...
```

Every response is JSON, shaped one of two ways:

```jsonc
{ "success": true,  "data": { ... } }
{ "success": false, "error": "A sentence written to show the user." }
```

**Always surface `error` verbatim.** It is written as end-user copy and explains what happened and
what to do. Do not replace it with your own wording.

Amounts are GHS with 2 decimals. Timestamps are ISO 8601 UTC.

Write one small API client module with a shared request helper that attaches the header, parses the
envelope, and throws a typed error carrying the HTTP status. Every screen uses that client.

---

## 3. Browsing

### `GET /locations`

```jsonc
{ "success": true, "data": {
  "origins":      ["KNUST-Gaza/Wilkado", "KNUST-Parade Grounds"],
  "destinations": ["Accra Circle", "Adenta/Madina", "Kasoa/Ablekuma"],
  "all":          ["..."]
}}
```

Populate the origin/destination pickers from this. **Do not hardcode a location list** — these are
the exact labels `/trips` matches on, and a hardcoded list silently returns nothing when a label
changes.

### `GET /trips?from=&to=&date=`

```jsonc
{ "success": true, "data": [{
  "id": "bus-1786324468100",
  "name": "VIP", "type": "Premium",
  "from": "KNUST-Parade Grounds", "to": "Accra Circle",
  "departureTime": "12:30 pm", "pickupDate": "2026-09-04",
  "price": 215, "totalSeats": 34, "seatsAvailable": 33
}]}
```

All filters optional. `seatsAvailable` already excludes seats another customer is mid-checkout on.

### `GET /trips/:busId/seats`

```jsonc
{ "success": true, "data": {
  "trip": { "...": "same shape as above" },
  "seats": [
    { "id": "seat-1", "number": 1, "status": "available" },
    { "id": "seat-2", "number": 2, "status": "held"      },
    { "id": "seat-3", "number": 3, "status": "booked"    }
  ]
}}
```

| Status | Render as |
|---|---|
| `available` | Selectable |
| `held` | Not selectable, visually distinct from sold — someone is paying for it and it may free up |
| `booked` | Not selectable, sold |

**Fetch this immediately before rendering the seat map.** Do not reuse a seat array from the trips
response or a cached trip object — UniGo sells the same seats through its own website and at the
bus station, so availability changes underneath you.

---

## 4. Creating a booking

### `POST /bookings`

```jsonc
// request
{
  "busId": "bus-1786324468100",
  "seatIds": ["seat-1", "seat-2"],
  "passenger": { "name": "Ama Boateng", "email": "ama@example.com", "phone": "0244000000" },
  "partnerUserId": "<this app's own user id>"
}
// 201
{ "success": true, "data": {
  "groupRef": "HOST_1786796097944_JZEC",
  "partnerRef": "HO-XN66T8",
  "status": "pending",
  "holdExpiresAt": "2026-08-15T12:19:57Z",
  "pricing": { "unitPrice": 215, "seatCount": 2, "subtotal": 430,
               "fee": 8.39, "total": 438.39, "currency": "GHS" }
}}
```

Requirements:

- `name` and `phone` are required; `email` is optional but is where the ticket is sent.
- `partnerUserId` must be **unguessable** — a UUID or auth provider uid. It is what scopes the
  user's trips list. Never a sequential integer.
- Keep `groupRef` — it identifies the booking in every later call.
- Show `partnerRef` (`HO-XN66T8`) to the user; it is the short human-readable one.
- **Render `pricing` exactly as returned**, including `fee`. Do not recompute a total — anything you
  calculate will disagree with what the user is actually charged.

A `409` here means a seat was taken between the seat map loading and this call. Show `error` and
send the user back to the seat map.

---

## 5. Payment

### `POST /bookings/:groupRef/pay`

```jsonc
{ "success": true, "data": {
  "checkoutUrl": "https://checkout.../...",
  "checkoutDirectUrl": "https://checkout.../.../direct",
  "holdExpiresAt": "2026-08-15T12:24:57Z",
  "total": 438.39
}}
```

Open `checkoutDirectUrl`, falling back to `checkoutUrl`.

**Mobile:** open it in an in-app browser (`WebBrowser.openAuthSessionAsync` on Expo,
`SFSafariViewController` / Custom Tabs natively). **Do not use an embedded WebView** — Mobile Money
and 3-D Secure flows break inside them.

**Web:** redirect the whole page. Do not use a popup.

### Coming back

The payment provider only accepts `https` return URLs, so it returns to a UniGo bridge page which
immediately redirects into your app:

```
yourapp://<registered-path>/<groupRef>          // success
yourapp://<registered-path>/<groupRef>?cancelled=1
```

Your deep link handler must accept that path and route to the ticket screen for that `groupRef`.

> **This requires UniGo to have registered your scheme.** If they haven't, the user pays and never
> returns to the app. Confirm with the human that this is done.

### Confirming — mandatory

**The browser closing is not proof of payment.** The user may have cancelled or dismissed the sheet.
After the browser session resolves, always ask the API:

### `GET /bookings/:groupRef?fresh=1`

```jsonc
{ "success": true, "data": {
  "groupRef": "HOST_...", "partnerRef": "HO-XN66T8",
  "status": "success",
  "total": 438.39, "seatCount": 2, "seatNumbers": [1, 2],
  "from": "KNUST-Parade Grounds", "to": "Accra Circle",
  "departureTime": "12:30 pm",
  "passenger": { "name": "...", "email": "...", "phone": "..." },
  "paidAt": "2026-08-15T12:22:11Z",
  "expiresAt": null, "holdMinutes": 5
}}
```

`?fresh=1` forces reconciliation with the payment provider instead of waiting for its webhook. Use
it on return from checkout.

| `status` | Do |
|---|---|
| `success` | Show the ticket |
| `pending` | Poll ~6 times at 2s intervals. If still pending, tell the user it may take a moment and their ticket will appear shortly. **Never present this as a failure** |
| `partial` | Rare. Tell the user to contact support, quoting `partnerRef` |
| `failed` | Payment failed — offer retry (§7) |
| `expired` | Not paid in time — offer retry (§7) |

Implement this as one reusable "confirm" function. You will call it from the payment screen and from
the deep link handler, because the app may have been killed during payment.

---

## 6. Tickets

Once `status === "success"`:

**Render your own ticket** from the confirmation payload — route, `seatNumbers`, passenger,
`partnerRef`, and a QR code encoding `groupRef`. That value matches UniGo's official ticket, so both
scan identically when boarding.

**And offer the official PDF:**

```
GET /bookings/:groupRef/ticket.pdf     (sends X-Partner-Key; returns application/pdf)
```

Returns `409` if the booking is not paid. On mobile, download to a cache directory and hand it to
the system share sheet so the user can save it.

**Do not rely on email delivery.** Make the ticket reachable inside the app: a trips list, a saved
file, or both. Treat it as something the user pulls, never something that arrives.

### `GET /bookings?partnerUserId=<id>`

Returns that user's bookings, newest first, excluding expired and failed ones. Use it for the trips
list. Each entry has the same shape as the confirmation payload above.

---

## 7. Seat holds — read this section twice

**This is what integrations get wrong.**

A seat is not reserved when the user taps it. It is reserved when `POST /bookings` returns `201`,
and **only for about 5 minutes** (`holdExpiresAt` tells you exactly when). If payment isn't completed
in that window, the booking expires and the seat returns to sale. This is real contention: the same
seats sell through UniGo's website and at the bus station simultaneously.

You must build all four of these:

1. **A visible deadline.** Use `holdExpiresAt` to drive a countdown ("Seat held — 4:12 left"). Both
   `POST /bookings` and `POST /bookings/:groupRef/pay` return a fresh one.

2. **`409` handling everywhere.** Any call can return it. It means the seat is gone. Show `error`,
   return the user to the seat map, and never silently retry the same seat.

3. **Resume payment.** Payments get interrupted constantly — network drops mid-payment, the app is
   killed, the sheet is dismissed. `POST /bookings/:groupRef/pay` works on a booking that is
   `pending`, `failed` **or** `expired`: it reclaims the seats if still free and restarts the clock.
   Put a "Complete payment" action on any unpaid booking, in the trips list and on the ticket screen.
   A `409` means the seats went to someone else — tell the user to book again.

4. **Cancel on abandon.** `POST /bookings/:groupRef/cancel` frees the seats immediately rather than
   waiting for the timeout. Call it when the user explicitly backs out.

### What an unpaid booking must not show

Until `status === "success"`, do **not** display the QR code, the booking reference, the seat number,
or the passenger name. Every one of them implies a confirmed seat, and an unpaid booking does not
have one. Show the route, the amount due, the countdown, and a way to pay.

---

## 8. Errors

| Status | Meaning | Handling |
|---|---|---|
| `401` | Bad or missing `X-Partner-Key` | Config problem. Do not retry |
| `404` | Unknown trip/booking, or not yours | Do not retry |
| `409` | Seat taken/held, or already paid | Show `error`; return to seat map |
| `429` | Rate limited | Exponential backoff |
| `503` | Upstream unavailable | Retry with backoff |

Rate limits per minute: reads 120 · lists 60 · create-booking and pay 20 · cancel and ticket 30.
Fetch the seat map on demand, never on a timer.

---

## 9. Definition of done

- [ ] API client module with the key header and typed errors
- [ ] Locations from `/locations`, not hardcoded
- [ ] Seat map fetched fresh before render; `held` visually distinct from `booked`
- [ ] `pricing` rendered verbatim including `fee`
- [ ] Checkout opens in an in-app browser (mobile) or full redirect (web)
- [ ] Deep link handler routes `<groupRef>` to the ticket screen
- [ ] Confirm step after checkout, reused by the deep link handler
- [ ] `pending` never presented as failure
- [ ] Countdown shown on unpaid bookings
- [ ] Resume-payment action on unpaid bookings
- [ ] Cancel on explicit abandon
- [ ] No QR / reference / seat / passenger shown before `success`
- [ ] Ticket screen + official PDF download
- [ ] Trips list via `partnerUserId`
- [ ] `409` handled on every call

Then have the human run one real low-value booking end to end, and one cancelled at the payment page
to confirm it stays unpaid and offers a retry.

---

## 10. Style

Match this codebase's existing conventions — its HTTP layer, navigation, state management, component
patterns and naming. Reuse its existing UI components rather than introducing new dependencies.

Do not add an SDK for this. It is nine REST endpoints; a thin client module is the right size.
