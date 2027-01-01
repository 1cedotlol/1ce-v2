# Admin portal API (T193, T231, T235)

The admin site (`apps/admin`, `ADMIN_ORIGIN`) talks to `/api/admin/*` only, with
the 1CE session cookie. Anyone who is not named in `ADMIN_USER_IDS` or
`ADMIN_EMAILS` gets `404 {error:"Not found"}` on every route, as before. API
keys and 1CE Desktop tokens never reach these routes.

Dates are ISO strings. Errors are `{error, code?}`; show `error`, decide on `code`.
Sizes are bytes. `null` means not stored or not known, never zero.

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

The same answer also has (T231):

```json
{"active":{"inPeriod":8,"previousPeriod":6,"lastUseOnly":1},
 "stopped":{"total":2,"users":[{"userId":4,"name":"Lia","username":"lia","email":"a@b.co","lastActiveAt":"…"}]},
 "loginAlerts":{"inPeriod":1,"previousPeriod":0,"recent":[{"id":"12","at":"…","reason":"account","moreThan":50,"minutes":60,
  "account":{"userId":4,"name":"Lia","username":"lia","email":"a@b.co"}}]},
 "storage":{"usedBytes":0,"files":0,"publicMp3Bytes":0,
  "topUsers":[{"userId":4,"name":"Lia","username":"lia","email":"a@b.co","usedBytes":0,"quotaBytes":10737418240}]}}
```

1CE does not record visits. These numbers come from what it does record:

- **Active**: the account has at least one dated record in the period: a web or
  Desktop sign-in, a beat, pack, share link or post it created, or an action by a
  connected app. Uploads that arrived through an upload link do not count. The rule
  is the same for both periods. It is a minimum: someone who signed in before the
  period and only listened is not seen, and logging out deletes that sign-in.
- `lastUseOnly`: accounts not in `inPeriod` whose Desktop, API key or connected app
  was used in the period. These places keep only the latest use, so there is no
  honest number for the previous period. Do not add it to `inPeriod` in a comparison.
- **Stopped**: has access now, was active in the previous period, and has no record of
  any kind in this one, latest uses included. `users` has up to 10, most recent first.
  `null` when `days=7`: a web sign-in lasts 7 days and leaves no new record, so 7 quiet
  days prove nothing. With 30 or 90 days the person may still have looked around in the
  first 7 days of the period.
- `loginAlerts.recent`: up to 5 of the period, newest first. `account` is `null` when
  `reason` is `total`, or the account is gone. The exact number of failures is not stored.
- `storage.usedBytes` is what counts for the account limit: audio, stems and covers,
  the trash included, and uploads started less than 30 minutes ago. `publicMp3Bytes`
  (the MP3 copies 1CE makes for playing) is outside the limit. Profile pictures and
  temporary files of posts are in neither, because their sizes are not stored: this is
  not the storage bill. `topUsers` has up to 5 accounts that use something.

## Users

`GET /api/admin/users?q=&status=all&days=30&sort=newest&limit=50&before=`

- `q` (up to 100 characters): part of the e-mail, name or @username, or the exact user id.
- `status`: `all`, `active` (has access), `revoked` or `stopped`. `limit`: 1 to 100.
- `status=stopped` lists exactly the people of `stopped` in the panel numbers for the same
  `days` (30 or 90; any other value is a `400`). `days` means nothing to the other filters.
- `sort`, always the biggest or latest first: `newest` (the default: newest account),
  `last_use` (`lastActiveAt`, accounts without a record last) or `storage` (`usedBytes`).
  Equal values go by the newest account. Any other value is a `400 {error:"Invalid sort"}`.
- For the next page send `before` = `next` unchanged; `next:null` is the end. It is text and
  belongs to its `sort`: start again without it when `sort`, `q`, `status` or `days`
  changes. The cursor of another order is a `400 {error:"Invalid page"}`.
- Last use and storage move while someone pages. Nobody is listed twice while nothing
  changes; if it does, a row may come back or be missed, so keep rows by `userId`.

```json
{"total":1,"next":null,"users":[{"userId":4,"email":"a@b.co","name":"Lia","username":"lia","createdAt":"…",
 "status":"active","revokedAt":null,"admin":false,"invites":{"maxUses":3,"used":1},
 "beats":10,"packs":2,"sends":5,"opens":18,"usedBytes":0,"lastActiveAt":"…"}]}
```

`lastActiveAt` is the latest use that is still stored (`lastUse.at` below). `null`: no
record is left, which does not mean the account was never used. `usedBytes` is the same
number as `storage.usedBytes` below.

Revoke, restore and the invite limit keep their current routes.

## Invite message

`GET /api/admin/beta-requests/:id/message` (T235) answers `{email, message}`: the text that
`approve` answers, for the admin to send by hand. It only reads: the request stays as it
is, nothing goes to the audit log and no e-mail is sent. `:id` is the request id, which is
`inviteId` in `invited` of `GET /api/admin/beta-accounts`.

`409 not_approved` when the request is pending, declined or revoked;
`404 request_not_found` when it does not exist.

## One account

`GET /api/admin/users/:id` (`:id` is the `userId`). Read-only, like its lists: names, dates,
counts and sizes. Never audio, a file or link address, an invite code, an IP address or
anything about the people who received a link.

```json
{"generatedAt":"…","timeZone":"America/Sao_Paulo",
 "user":{"…":"the same row as in the list"},
 "invitedBy":{"userId":1,"name":"Owner","username":null,"email":"o@b.co"},
 "lastUse":{"at":"…","webSignIn":"…","desktop":null,"apiKey":null,"connectedApp":null,"action":"…"},
 "storage":{"usedBytes":0,"quotaBytes":10737418240,"files":0,"publicMp3Bytes":0},
 "totals":{"sharedProjects":0,"plays":0,"downloads":0,"comments":0,"posts":0,"invited":0,"trash":{"beats":0,"packs":0}},
 "beats":{"total":0,"limit":10,"next":null,"items":[]},"packs":{},"links":{},"invited":{},"activity":{}}
```

An admin who asks for an account that does not exist gets `404` with
`code:"account_not_found"`. Anyone who may not be here gets the plain `404`, without a
`code`, whether the account exists or not.

- `invitedBy`: whose invite code the account used. `null`: none, or that account is gone.
- `lastUse.webSignIn`: the last web **sign-in** still stored, not the last visit.
  `desktop`: the last time 1CE Desktop talked to the server; the open app does that by
  itself. `apiKey`, `connectedApp`: a script or app acting for the account. `action`: the
  last beat, pack, link or post the account created. `at`: the latest of them.
- `storage`: as in the panel numbers. `quotaBytes` is the limit of the account's plan.
- `totals.plays`, `downloads`, `comments`: by other people, through links and invitations.
  After 90 days 1CE forgets who a visitor was, so an old download the owner made through
  their own link then counts too.
- `totals.posts`: posts created, in any state. `user.beats` and `user.packs` leave out the
  trash, which is in `totals.trash`.
- `user.sends`: links that still exist. Moving a project to the trash deletes its links.
- `user.invites.used` counts uses of the code, `totals.invited` the people in the list.

The sheet has the first 10 items of each list. For the rest:

`GET /api/admin/users/:id/beats|packs|links|invited|activity?limit=50&before=`

It answers only that list, `{total, limit, next, items}`, newest first. Send `before` =
`next` unchanged, also the `next` of the sheet; `next:null` is the end. `limit`: 1 to 100.
`total` is always `null` in `activity`, which is not counted. `400 {error:"Invalid page"}`
for anything else.

| List | Item |
| --- | --- |
| `beats` | `{id,title,type:"beat"\|"song",createdAt,fromPortal,audioBytes,stemsBytes}` |
| `packs` | `{id,title,createdAt,fromPortal,beats}` |
| `links` | one per shared project: `{kind:"beat"\|"pack",projectId,title,links,lastLinkAt,active,opens}`; `active:false`: the owner turned its links off |
| `invited` | `{name,invitedAt,status,joined,userId}`; `userId` once the person has an account |
| `activity` | `{type,at,title,kind,projectId}` |

`fromPortal`: it arrived through an upload link, sent by someone else. `activity` has only
what the account itself did: `web_sign_in`, `desktop_sign_in`, `beat_added`,
`pack_created`, `link_created`, `post_created`, and `app_used` (a connected app acted on
the account, or was connected or disconnected; `title` is the app's name).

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
