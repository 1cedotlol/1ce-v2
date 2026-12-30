# User dashboard API (T221)

`/app/dashboard` shows a signed-in person the numbers and events of their own
links and projects. It is not the admin portal (`docs/admin-api.md`).

Session cookie only: API keys and 1CE Desktop tokens never reach these routes.
Everything is read only and about the signed-in account; no parameter names
another account. Errors are `{error}`: `401` without a session, `400` for a
parameter that is not valid.

What counts, in all three routes:

- Share links, @username invites and the upload portal. Not public profile plays
  or downloads, and not World likes or comments.
- Other people only. The owner's own actions, robots and link previews do not count.
- A pack downloaded as a ZIP counts one download per track.
- Events of projects in the trash still count. Purging a project removes its events.
- People are names only, never e-mails. Beta requests are not here (admin portal).

## Numbers

`GET /api/dashboard?days=30` (`days`: 7, 30 or 90; 30 when absent)

```json
{"days":30,"timeZone":"America/Sao_Paulo",
 "totals":{"opens":90,"plays":41,"listenedSeconds":3120,"downloads":12,"comments":3,"uploads":1,"contacts":5},
 "previous":{"opens":70,"plays":30,"listenedSeconds":null,"downloads":9,"comments":0,"uploads":0,"contacts":2},
 "daily":[{"date":"2026-12-26","opens":9,"plays":4,"downloads":1}],
 "projects":[{"kind":"pack","id":"…","title":"…","active":true,"notify":true,
  "opens":40,"plays":22,"downloads":6,"comments":1,"uploads":0,"lastAt":"…"}]}
```

- Days are São Paulo days. The period includes today, which is not over yet;
  `previous` is the `days` full days just before it.
- `daily`: exactly `days` rows, oldest first, with zeros.
- `listenedSeconds`: real listening time, measured since 2026-12-26 (T198). `null`
  when there were plays but none was measured. Do not compare it with a period
  before that date.
- `contacts`: names left to download (T200) in the period.
- `comments`: comments made. Deleting one does not lower the number.
- `projects`: up to 20 with events in the period, most events first, without the
  ones in the trash.

`active` and `notify` change with the route that already exists,
`PATCH /api/sharing/:kind/:id` `{active?, notify?}`. `active:false` also takes
back access that people got through the link, so ask before. `notify:false` only
silences the bell; events still count.

## Activity

`GET /api/dashboard/activity?type=&kind=&projectId=&cursor=&limit=`

| Parameter | Values |
| --- | --- |
| `type` | `open`, `play`, `download`, `comment`, `upload` |
| `kind` | `beat`, `pack` |
| `projectId` | A project id, together with `kind` |
| `limit` | 1 to 50, 20 when absent |
| `cursor` | `nextCursor` of the page before, as it came |

```json
{"items":[{"id":"812","event":"play","kind":"pack","projectId":"…","projectTitle":"…","beatId":"…","beatTitle":"…",
  "seconds":50,"duration":100,"listenedSeconds":70,"viewer":{"username":"nina","name":"Nina"},"recipient":null,
  "contact":{"name":"Leo"},"createdAt":"…"}],
 "nextCursor":"…"}
```

- Items have the format of the bell (`GET /api/notifications`), newest first.
  `nextCursor` is `null` on the last page. New events never repeat or skip an item.
- `projectTitle` and `beatTitle` are `null` when the project or beat is gone.
- `viewer`, `recipient` and `contact` can all be `null`: a visitor without a name,
  or an event older than 90 days (T198).

`GET /api/dashboard/activity/:id` answers `{item}`, for the page a notification
opens. The id is the one in the bell. Missing, deleted and someone else's event
give the same `404 {error:"Activity not found"}`. `beta-…` ids of the bell are
not here.
