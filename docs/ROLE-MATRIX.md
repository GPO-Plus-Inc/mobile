# Role matrix: what the Technician app offers each role

Bryan's decision (Dec 1): **Dispatch Manager** and **Billing Manager** may use the Technician app. Each has an
explicit allowlist entry and its own matrix. Unknown roles still get the lockout screen (Sign out + Delete account).

Rule: **the app never offers an action the API would reject for that role.** Where the API is ambiguous, the
app is **view-only** and the question is flagged below. The server still authorizes every call.

Source of truth read (read-only): API `config/rolePermissions.js` + `config/permission.js` (seed role map),
`config/routePermissions.js` (route -> any-of keys), `utils/jobAccess.js` (full key = org-wide, `.assigned` =
own jobs), `middleware/usersByRoleScope.js`, `api/mobile-v1-routes` d52eba7 (mobile job controller: list is
always "assigned to the caller"), contract `openapi.yaml` (`x-permission`). Code: `src/utils/roleCapabilities.js`,
`src/utils/staffAccess.js`; tests: `__tests__/role-matrix.test.js`.

## Allowlist (exact match)

| Raw role string (after trimming ASCII space/tab/CR/LF only) | Result |
|---|---|
| `Dispatch Manager`, `Billing Manager` | allowed (own matrix below) |
| `dispatch manager`, `DISPATCH MANAGER`, `Dispatch  Manager` (2 spaces), `Dispatch Manager2`, `Dispatch`, `DispatchManager`, `Dispatch_Manager`, `Billing Mgr`, NBSP / zero-width / BOM / Cyrillic look-alikes, ... | locked out (fail closed) |

No case folding, no inner-whitespace collapsing, no Unicode normalisation, no substring/prefix, no fallback.
(Technician, DSD Driver, Admin, Sales Manager, Dispatcher/Office Dispatcher keep their existing matching.)

## Server permissions (seed)

| Role | Keys |
|---|---|
| Technician | job.view.assigned, job.update.assigned, attendance.clock, tracking.report |
| DSD Driver | Technician's + inventory.view.scoped, stock.load/deliver/return |
| Dispatch Manager | job.view, job.create, job.assign, job.update, account.view, client.view, inventory.view, web.access |
| Billing Manager | invoice.view/create/update, account.view, job.view, estimate.view, web.access |

## Tabs

| Tab | Technician | DSD Driver | Dispatch Manager | Billing Manager |
|---|---|---|---|---|
| Home | yes | yes | yes (view-only summary, no clock card) | yes (view-only summary) |
| Jobs | yes | yes | yes | yes |
| Photos | yes | yes | no | no |
| Scanner | no | yes if `dsd` flag | no | no |
| Settings | yes | yes | yes (no GPS controls) | yes (no GPS controls) |
| Sales / Schedule | off in v1 | off | off | off |

## Actions

| Action (API call) | Technician | DSD Driver | Dispatch Manager | Billing Manager |
|---|---|---|---|---|
| View jobs: GET /v1/jobs, /v1/jobs/:id, checklist, attachments, signatures, activity | yes | yes | **yes** (see gap 1) | **yes** (see gap 1) |
| Start / pause job: PUT /v1/jobs/:id | yes | yes | **no** (gap 2) | no (API 403) |
| Complete job: POST /v1/jobs/:id/complete | yes | yes | **no** (gap 2) | no (API 403) |
| Checklist edit: PUT /v1/jobs/:id/checklist | yes | yes | **no** (gap 2) | no (API 403) |
| Photos: POST uploads / attachments | yes | yes | **no** (gap 2) | no (API 403) |
| Signature: POST signatures | yes | yes | **no** (gap 2) | no (API 403) |
| Notes: POST activity-log | yes | yes | **no** (gap 2) | no (API 403) |
| Line items / inventory / reports / invoices on a job (job.update) | yes | yes | **no** (gap 2) | no (API 403) |
| Notify on the way: POST notify-on-way | yes | yes | **no** (gap 2, gap 5) | no (API 403) |
| Clock in/out, lunch, break; GET /v1/work-sessions | yes | yes | no (API 403: no attendance.clock) | no (API 403) |
| GPS: POST /v1/location, /v1/location-batches, background task, GPS badge | yes | yes | no (API 403: no tracking.report) | no (API 403) |
| Sign out, Delete account (in-app) | yes | yes | yes | yes |
| Planogram (DSD only), DSD stock | DSD flag only | DSD flag only | no | no |

"no (API 403)": the API would reject the call, so the app never offers it.
"**no** (gap n)": the API would accept it, but the app is view-only on purpose, see the gap.

## API gaps and ambiguities (decisions needed)

1. **No org-wide job list for mobile.** `GET /v1/jobs` always filters `assignedTechnician = caller` even for
   `job.view` (full) holders, and Dispatch Manager is only allowed to pick Technician / DSD Driver as assignees
   (`usersByRoleScope`). So a Dispatch or Billing Manager's Jobs list will normally be empty; `GET /v1/jobs/:id`
   is org-wide if they ever have an id. If they should browse all jobs, the API needs an org-wide list for full-key
   holders (then the app adds an "All jobs" view).
2. **Dispatch Manager job writes are ambiguous.** `job.update` is org-wide on the server, so the API would accept
   PUT status / checklist / complete / uploads / notes on any job. Defaulted to view-only because a status change on
   someone else's job calls `timeEntries.onJobTransition` for the **assignee** (moves the technician's work segment),
   completion proof is meant for the assignee, and no product decision lists dispatch field work in the app.
   If Bryan wants Dispatch to act from the phone, API should state the intended rule (assigned-only or any job) and
   the matrix flips per action.
3. **Billing Manager** has `job.view` only: invoices/estimates have no mobile v1 route and v1 hides them; the app
   offers no billing UI. The contract has `GET /v1/jobs/:id/invoices` (job.view) if wanted later.
4. `GET /v1/work-sessions` (and `/v1/me`, `/v1/bootstrap`) are SELF (no key), so Dispatch/Billing could call them;
   the app skips the work-status query for roles without `attendance.clock` (avoids the 15 s poll). The `isClockedIn`
   endpoint is part of API v2 (not on the tree read).
5. `POST /v1/jobs/:id/notify-on-way` exists only in the contract/mock (`x-permission: job.update`); it is not
   implemented in the API tree read (36f7d674) or in `api/mobile-v1-routes`.
6. **Permissions are not read by the app.** `/v1/me` returns `permissions[]` (authoritative) but the matrix is by
   role name. If the API changes a seed role (e.g. gives Dispatch `attendance.clock`) the app stays view-only until
   updated; if a custom role reuses a name, the matrix may be wider than its keys. Follow-up: intersect the matrix
   with `/v1/me` permissions.
7. **Legacy roles unchanged (not part of this decision):** Sales Manager has only `job.view` on the server, but the
   app still offers it Technician actions; the legacy `Office Dispatcher` alias likewise. The API would 403 those
   calls. Recommend giving them the view-only matrix in a separate change.
8. Role name casing: the allowlist is exact-case. If the API renames a role or changes its case, those users are
   locked out (fail closed) until the app is updated.
