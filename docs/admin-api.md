# Admin portal API (T193)

The admin site (`apps/admin`, `ADMIN_ORIGIN`) talks to `/api/admin/*` only, with
the 1CE session cookie. Anyone who is not named in `ADMIN_USER_IDS` or
`ADMIN_EMAILS` gets `404 {error:"Not found"}` on every route, as before. API
keys and 1CE Desktop tokens never reach these routes.

Dates are ISO strings. Errors are `{error, code?}`; show `error`, decide on `code`.

## Two-step sign-in

Time-based codes (RFC 6238: SHA-1, 6 digits, 30 s), for any authenticator app.

`GET /api/admin/me` always answers an admin, even before the second step:

```json
{"admin":true,"userId":1,"twoFactor":{"enabled":true,"verified":false,"required":false,"recoveryCodesLeft":10}}
```

- `enabled`: this admin finished the setup.
- `verified`: this browser session passed the second step (lasts 12 hours, ends on log out).
- `required`: the server demands two-step sign-in from every admin (`ADMIN_2FA_REQUIRED=true`).

What the screen shows:

| State | Screen |
| --- | --- |
| `enabled && !verified` | Ask for the code |
| `!enabled && required` | Setup, nothing else |
| `!enabled && !required` | The panel, with an invitation to turn it on |
| `enabled && verified` | The panel |

Every other admin route answers `403` with `code:"two_factor_required"` (ask for
the code) or `code:"two_factor_setup_required"` (go to setup). This can also
happen in the middle of use, when the 12 hours end.

| Route | Body | 200 answer |
| --- | --- | --- |
| `POST /api/admin/two-factor/setup` | `{}` | `{secret, otpauthUrl}` |
| `POST /api/admin/two-factor/confirm` | `{code}` | `{verifiedUntil, recoveryCodes:[10 strings]}` |
| `POST /api/admin/two-factor/verify` | `{code}` | `{verifiedUntil, recoveryCodesLeft}` |
| `POST /api/admin/two-factor/recovery-codes` | `{code}` | `{recoveryCodes:[10 strings]}` |
| `POST /api/admin/two-factor/disable` | `{code}` | `{ok:true}` |

- `setup` starts over each time until `confirm`. Draw the QR code from
  `otpauthUrl` inside the page; never send it to an outside QR service. Show
  `secret` for typing by hand.
- `recoveryCodes` (`XXXXX-XXXXX`) are shown once. Each works once, only in `verify`.
- `recovery-codes` and `disable` need a fresh code from the app and a verified session.
- A code works once. Wait for the next one before a second action.
- Errors: `400 invalid_code`; `409 two_factor_enabled` (setup or confirm when
  already on); `409 two_factor_not_enabled`; `409 two_factor_setup_missing`
  (confirm without setup, or setup older than 15 minutes);
  `409 two_factor_mandatory` (disable while `required`);
  `429 too_many_attempts` (10 tries in 15 minutes);
  `503 two_factor_unavailable` (the server cannot read or protect the secret).

## Panel numbers

`GET /api/admin/stats?days=30` (`days`: 7, 30 or 90)

```json
{"generatedAt":"…","days":30,"timeZone":"America/Sao_Paulo",
 "users":{"total":12,"withAccess":11,"revoked":1,"inPeriod":3,"previousPeriod":2,"pendingRequests":4},
 "sends":{"total":80,"inPeriod":21,"previousPeriod":15},
 "opens":{"total":300,"inPeriod":90,"previousPeriod":70},
 "series":[{"date":"2026-12-26","users":1,"sends":2,"opens":9}]}
```

- `sends`: share links created. 1CE does not know if a link was really sent to someone.
- `opens`: opens of share links by anyone but the owner.
- `previousPeriod`: the same number of days just before, for a comparison.
- `series`: one row per day, oldest first, today last, days with zero included.

## Users

`GET /api/admin/users?q=&status=all&limit=50&before=`

- `q` (up to 100 characters): part of the e-mail, name or @username, or the exact user id.
- `status`: `all`, `active` or `revoked`. `limit`: 1 to 100.
- Newest first. For the next page send `before` = `next`; `next:null` is the end.

```json
{"total":1,"next":null,"users":[{"userId":4,"email":"a@b.co","name":"Lia","username":"lia","createdAt":"…",
 "status":"active","revokedAt":null,"admin":false,"invites":{"maxUses":3,"used":1},
 "beats":10,"packs":2,"sends":5,"opens":18}]}
```

Revoke, restore and the invite limit keep their current routes.

## Audit log

`GET /api/admin/audit?action=&limit=50&before=` (newest first, same paging)

```json
{"next":null,"entries":[{"id":"9","at":"…","action":"account.revoke",
 "admin":{"userId":1,"name":"Owner","email":"o@b.co"},
 "target":{"type":"account","id":"4","label":"a@b.co"},"details":{}}]}
```

| `action` | `target.type` | `details` |
| --- | --- | --- |
| `invite.approve`, `invite.decline` | `invite` | `{from}` (earlier status) |
| `account.revoke`, `account.restore` | `account`, or `invite` when the person never signed in | `{}` |
| `invite_limit.change` | `account` | `{from,to}` |
| `two_factor.enable`, `two_factor.disable`, `two_factor.recovery_codes` | `null` | `{}` |
| `two_factor.verify` | `null` | `{method:"app"}` or `{method:"recovery"}` |
| `two_factor.failed` | `null` | `{}` |
| `login.account_failures` | `account` | `{moreThan,minutes}`: more failed sign-ins on it than this |
| `login.total_failures` | `null` | `{moreThan,minutes}`: the same, over all accounts |

The two `login.*` entries are written by the system, so their `admin` is `null`.

`label` is read when the list is opened and is `null` if the account or request
is gone; the log itself stores ids, not e-mails. An action and its entry are saved
together: if the entry cannot be written, the action does not happen. The
database refuses changes to and deletion of entries.

## Failed sign-in alerts

`GET /api/notifications` has `alerts` for admins only (others do not get the field):

```json
{"unread":0,"items":[],"alerts":[{"id":"login-12","reason":"account",
 "moreThan":50,"minutes":60,"createdAt":"…","unread":true}]}
```

- `reason`: `account` (over 50 failures in an hour on one account) or `total`
  (over 200 in an hour, all accounts). At most one alert per reason per hour.
- `unread` clears with `POST /api/notifications/seen`, like the rest. Alerts are
  not in `items` and not in the top `unread` count: add them on the screen.
- Which account it was is in the audit log (`action=login.account_failures`). No
  alert or entry holds an e-mail, an address or a password.

## Operations

- Turn-on order: publish the API, publish the screen, each admin sets up, then
  `ADMIN_2FA_REQUIRED=true` on Railway. Until setup, an admin works as today.
- An admin who lost the phone and the recovery codes: after confirming who is
  asking, someone with database access deletes that admin's row in
  `v2_admin_two_factor`. The admin then sets up again.
- The authenticator secret is encrypted with the same key as the connected social
  accounts (`publishingConfig`: `PUBLISH_TOKEN_KEY`, else the Google client secret).
  Setting `PUBLISH_TOKEN_KEY` for the first time keeps everything working (T228,
  see `.env.example`). Changing or removing it later means every admin sets up
  again, like the connected accounts.
