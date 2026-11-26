# Sell UniGo bus tickets inside your app

**For:** developers integrating UniGo Transport into a third-party app.
**You will need:** a publishable API key from UniGo, and a deep link scheme for your app.

---

## What you get

Your users search routes, pick a seat, and pay — **without leaving your app**, except for the
payment page itself. UniGo handles inventory, payment, and the ticket. You handle the UI.

Money settles to **UniGo**. Every booking you create is tagged as yours, and you earn commission
on it, which you can see any time from your partner dashboard.

```
Your app                          UniGo                        Hubtel
────────                          ─────                        ──────
browse routes      ──────────▶    GET  /trips
show seat map      ──────────▶    GET  /trips/:id/seats
collect passenger
reserve seats      ──────────▶    POST /bookings          ←── seats held 5 min
start payment      ──────────▶    POST /bookings/:ref/pay ──▶ checkout page
                                                              user pays
open checkout ─────────────────────────────────────────────▶
                   ◀──────────    deep link back to your app
confirm            ──────────▶    GET  /bookings/:ref
show ticket        ──────────▶    GET  /bookings/:ref/ticket.pdf
```

---

## 1. Credentials

UniGo issues you two keys.

| Key | Where it goes | What it can do |
|---|---|---|
| **Publishable** `pk_live_…` | Inside your app — safe to ship in a binary | Browse trips, create bookings, start payment, read back **your own** bookings |
| **Secret** `sk_live_…` | Your server only — never in an app | Read your commission/earnings |

Send the publishable key as a header on every request:

```
X-Partner-Key: pk_live_yourslug_xxxxxxxxxxxxxxxx
```

The publishable key is deliberately safe to ship. It cannot see other partners' data, cannot hold
a seat without paying, and cannot move money. Even so, if it leaks, ask UniGo to rotate it.

**The secret key is shown once, at creation, and is stored only as a hash** — nobody at UniGo can
recover it. If you lose it, ask for a rotation.

### Your partner dashboard

UniGo will send you a link like:

```
https://<unigo-dashboard>/partner/<token>
```

It shows your orders, seats sold, gross collected, commission owed vs settled, and your
publishable key. No login required — **the link is the credential, so treat it like a password.**
Ask UniGo to revoke and reissue if it leaks.

### Before you go live: register your deep link

Tell UniGo your app's URL scheme (e.g. `yourapp://`) and the path you want payment to return to.
UniGo adds it to the payment bridge. **Until this is done, users will not get back to your app
after paying.** See §4.

---

## 2. Base URL and conventions

```
https://<unigo-api-host>/api/partner/v1
```

Every response is JSON:

```jsonc
{ "success": true,  "data": { ... } }
{ "success": false, "error": "A sentence you can show the user." }
```

`error` is written to be displayed as-is. Show it rather than inventing your own copy — it tells
the user what actually happened and what to do.

Amounts are **GHS**, always with 2 decimals. Timestamps are ISO 8601 UTC.

---

## 3. Browse and book

### Get the route options

```bash
curl -H "X-Partner-Key: $PK" "$BASE/locations"
```
```jsonc
{ "success": true, "data": {
  "origins":      ["KNUST-Gaza/Wilkado", "KNUST-Parade Grounds", "KNUST-Ultimate/Bomso"],
  "destinations": ["Accra Circle", "Adenta/Madina", "Kasoa/Ablekuma", "Tema/Ashiaman", "Spintex/Nungua"],
  "all":          [ ... ]
}}
```

**Use these, don't hardcode a list.** They're derived from trips actually on sale, and UniGo's
exact labels are what `/trips` matches on. A hardcoded list silently returns zero results the day
a label changes.

### Search trips

```bash
curl -H "X-Partner-Key: $PK" "$BASE/trips?from=KNUST-Gaza/Wilkado&to=Accra%20Circle"
```
```jsonc
{ "success": true, "data": [{
  "id": "bus-1786324468100",
  "name": "VIP", "type": "Premium",
  "from": "KNUST-Parade Grounds", "to": "Accra Circle",
  "departureTime": "12:30 pm", "pickupDate": "2026-09-04",
  "price": 215,
  "totalSeats": 34, "seatsAvailable": 33
}]}
```

`from`, `to` and `date` are all optional filters. `seatsAvailable` already excludes seats someone
else is mid-checkout on.

### Get the seat map

```bash
curl -H "X-Partner-Key: $PK" "$BASE/trips/bus-1786324468100/seats"
```
```jsonc
{ "success": true, "data": {
  "trip": { ... },
  "seats": [
    { "id": "seat-1", "number": 1, "status": "available" },
    { "id": "seat-2", "number": 2, "status": "held"      },
    { "id": "seat-3", "number": 3, "status": "booked"    }
  ]
}}
```

| Status | Meaning | Show it as |
|---|---|---|
| `available` | Bookable | Selectable |
| `held` | Someone is paying for it right now | Not selectable — it may free up, so don't call it "sold" |
| `booked` | Sold | Not selectable |

Fetch this **immediately before** showing the seat map, not from a cached trip object. UniGo sells
the same seats on its own website and at the bus station, so availability moves.

### Create the booking

```bash
curl -X POST -H "X-Partner-Key: $PK" -H "Content-Type: application/json" \
  -d '{
        "busId": "bus-1786324468100",
        "seatIds": ["seat-1", "seat-2"],
        "passenger": { "name": "Ama Boateng", "email": "ama@example.com", "phone": "0244000000" },
        "partnerUserId": "your-internal-user-id"
      }' \
  "$BASE/bookings"
```
```jsonc
{ "success": true, "data": {
  "groupRef": "HOST_1786796097944_JZEC",
  "partnerRef": "HO-XN66T8",
  "status": "pending",
  "holdExpiresAt": "2026-08-15T12:19:57Z",
  "pricing": { "unitPrice": 215, "seatCount": 2, "subtotal": 430,
               "fee": 8.39, "total": 438.39, "currency": "GHS" }
}}
```

- `name` and `phone` are **required**. `email` is optional but is where the ticket is sent.
- `partnerUserId` is your own user id. It scopes `GET /bookings`, so **use something unguessable**
  — a UUID or Firebase uid is fine, a sequential integer is not.
- `groupRef` identifies the booking in every later call. `partnerRef` (`HO-XN66T8`) is the short,
  human-readable one — show that to your user.
- **Display `pricing` verbatim.** `fee` is UniGo's 1.95% processing fee. Anything you compute
  yourself will disagree with what Hubtel charges.

**No seat is held until this call succeeds, and the hold lasts about 5 minutes.** See §6.

---

## 4. Payment

### Open the checkout

```bash
curl -X POST -H "X-Partner-Key: $PK" "$BASE/bookings/HOST_1786796097944_JZEC/pay"
```
```jsonc
{ "success": true, "data": {
  "groupRef": "HOST_1786796097944_JZEC",
  "checkoutUrl": "https://checkout.hubtel.com/...",
  "checkoutDirectUrl": "https://checkout.hubtel.com/.../direct",
  "holdExpiresAt": "2026-08-15T12:24:57Z",
  "total": 438.39
}}
```

Open `checkoutDirectUrl` (falling back to `checkoutUrl`) in an **in-app browser**, not a WebView —
Mobile Money and 3-D Secure flows misbehave in embedded WebViews.

This call also **re-asserts the seat hold and restarts the clock**, so it's what you call to resume
an abandoned checkout too (§6).

### Getting back to your app

When payment finishes, Hubtel returns to a UniGo bridge page, which immediately redirects to your
scheme:

```
yourapp://<your-configured-path>/<groupRef>
```

Cancellations come back the same way with `?cancelled=1`.

> Hubtel only accepts `https` return URLs, which is why the bridge exists. **UniGo must add your
> scheme to it before this works** — send them your scheme early.

React Native example:

```js
import * as WebBrowser from "expo-web-browser";

await WebBrowser.openAuthSessionAsync(checkoutDirectUrl, "yourapp://trips/booking");
// resolves when the deep link fires OR the user dismisses the sheet
await confirm(groupRef);   // ← always confirm; see below
```

### Confirming — do not skip this

**The browser closing is not proof of payment.** The user may have cancelled, or the sheet may have
been dismissed. Always ask UniGo:

```bash
curl -H "X-Partner-Key: $PK" "$BASE/bookings/HOST_1786796097944_JZEC?fresh=1"
```
```jsonc
{ "success": true, "data": {
  "groupRef": "HOST_...", "partnerRef": "HO-XN66T8",
  "status": "success",
  "total": 438.39, "seatCount": 2, "seatNumbers": [1, 2],
  "from": "KNUST-Parade Grounds", "to": "Accra Circle",
  "departureTime": "12:30 pm",
  "passenger": { "name": "Ama Boateng", "email": "...", "phone": "..." },
  "paidAt": "2026-08-15T12:22:11Z"
}}
```

`?fresh=1` forces UniGo to reconcile directly with the payment provider instead of waiting for the
webhook — use it on return from checkout.

| `status` | Meaning | Do |
|---|---|---|
| `success` | Paid and confirmed | Show the ticket |
| `pending` | Not confirmed yet | Poll ~6× at 2s. Still pending? Tell the user it may take a moment — **never say it failed** |
| `partial` | Some seats paid | Contact UniGo |
| `failed` | Payment failed | Offer to retry (§6) |
| `expired` | Never paid in time | Offer to retry (§6) |

Poll a handful of times, then stop and let the user refresh. A booking that pays late still resolves.

---

## 5. Tickets

Once `status` is `success`:

**Build your own ticket** from the confirmation response above — route, seat numbers, passenger,
`partnerRef`, and a QR encoding `groupRef`. That QR is the same value on UniGo's official ticket,
so both scan identically at the terminal.

**Or download the official PDF:**

```bash
curl -H "X-Partner-Key: $PK" -o ticket.pdf \
  "$BASE/bookings/HOST_1786796097944_JZEC/ticket.pdf"
```

Returns `409` if the booking isn't paid. The PDF is co-branded with your name and carries the QR.

> **Do not rely on email.** Make the ticket reachable inside your app — a "my trips" list, a
> download, or both. Treat the ticket as something the user pulls, not something that arrives.

### The user's trips list

```bash
curl -H "X-Partner-Key: $PK" "$BASE/bookings?partnerUserId=your-internal-user-id"
```

Returns that user's bookings, newest first. Expired and failed checkouts are excluded.

---

## 6. Seats are held for 5 minutes — design for it

This is the part most integrations get wrong.

A seat is **not** yours when the user taps it. It's reserved when `POST /bookings` succeeds, and
only for about **5 minutes**. If payment doesn't complete in that window, the booking expires and
the seat goes back on sale. UniGo sells the same seats on its own website and at the station, so
this is real contention, not a formality.

**What to build:**

1. **Show the deadline.** `holdExpiresAt` comes back on create and on pay. A visible countdown
   ("Seat held — 4:12 left") converts far better than silence.
2. **Handle `409` at any point.** Someone else got the seat. Show the `error` message and send the
   user back to the seat map — don't retry the same seat.
3. **Offer a way to finish paying.** Payments get cut off constantly: network drops mid-MoMo, the
   app is killed, the sheet is dismissed. `POST /bookings/:groupRef/pay` works on a `pending`,
   `failed` **or** `expired` booking — it reclaims the seats if they're still free and restarts the
   clock. If they're gone, you get `409`.
4. **Free seats when the user backs out:**
   ```bash
   curl -X POST -H "X-Partner-Key: $PK" "$BASE/bookings/HOST_.../cancel"
   ```
   Optional, but it puts the seat back immediately instead of after the timeout. Good manners on a
   filling bus.

**Don't show a QR code, booking reference, or seat number until `status` is `success`.** They imply
a confirmed seat, and an unpaid booking hasn't got one.

---

## 7. Errors

| Code | Means | Do |
|---|---|---|
| `401` | Missing or invalid `X-Partner-Key` | Check the header. Rotated keys invalidate old ones immediately |
| `404` | Unknown trip or booking — or a booking that isn't yours | Don't retry |
| `409` | Seat taken/held, or booking already paid | Show `error`, send back to the seat map |
| `429` | Rate limited | Back off; see below |
| `503` | UniGo dependency unavailable | Retry with backoff |

Always surface `error` — it's written for end users.

### Rate limits (per key, per minute)

| Endpoint group | Limit |
|---|---|
| Trips, seat map, booking reads | 120 |
| Locations, your bookings list, earnings | 60 |
| Create booking, start payment | 20 |
| Cancel, ticket PDF | 30 |

Fetch the seat map on demand, not on a timer.

---

## 8. Earnings (server-side)

```bash
curl -H "X-Partner-Secret: $SK" "$BASE/earnings?from=2026-08-01&to=2026-08-31"
```
```jsonc
{ "success": true, "data": {
  "partner": { "slug": "yourslug", "name": "Your Company" },
  "currency": "GHS",
  "seatsSold": 128, "bookings": 96,
  "gross": 5824.00, "commission": 582.40,
  "commissionByStatus": { "unpaid": 320.00, "invoiced": 150.40, "settled": 112.00 }
}}
```

**Secret key only — never call this from your app.** Commission is fixed at the rate in force when
each booking was paid, so changing your rate later never rewrites history.

Same numbers appear in your partner dashboard link (§1).

---

## 9. Going live

- [ ] Publishable key in your app; secret key on your server only
- [ ] Your deep link scheme registered with UniGo, and tested end to end
- [ ] Route dropdowns fed from `/locations`, not a hardcoded list
- [ ] Seat map fetched fresh before display
- [ ] `pricing` displayed verbatim, including the fee
- [ ] Confirmation step after checkout — never trust the browser closing
- [ ] Countdown or deadline shown while a booking is unpaid
- [ ] `409` sends the user back to the seat map
- [ ] Resume-payment path for interrupted checkouts
- [ ] No QR, reference or seat shown before `status: success`
- [ ] Ticket reachable from inside your app, not only by email
- [ ] One real GHS 1 booking end to end, plus one cancelled at checkout

---

## 10. Support

Contact UniGo for: key rotation, your portal link, registering your deep link scheme, commission
terms, `partial` bookings, and refunds.

Quote the **`partnerRef`** (`HO-XN66T8`) — UniGo can trace a booking's full history from it.
