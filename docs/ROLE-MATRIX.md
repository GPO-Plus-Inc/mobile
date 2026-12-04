# Role matrix: what the Technician app offers each role

Bryan's decision (Dec 1): **Dispatch Manager** and **Billing Manager** may use the Technician app. Each has an
explicit allowlist entry and its own matrix. Unknown roles still get the lockout screen (Sign out + Delete account).

**Final rules (Bryan, Dec 4) — these replace the earlier "Dispatch Manager is view-only, assigned jobs only" default:**

- **Dispatch Manager** sees **all company jobs** in the app, **read-only** (every edit happens in the web admin). The
  **only** action open to them is **Start on UNASSIGNED jobs** (no assignees).
- **Admin** may also **Start unassigned jobs**, in addition to what Admin already has. Admin's job *list* is unchanged
  (assigned-only; see decision A below).
- **Billing Manager**: only jobs assigned to them, view-only, unchanged.
- **Technician / DSD Driver**: Start/Restart stays assignee-only (that logic belongs to PR #25, d2ca576, unmerged).
- The API logs who started each job, so the app does no client-side logging of it.
- **Fail closed**: unknown/missing role, missing user id, or missing assignee data means no Start. A job counts as
  unassigned only when assignee data is present **and empty**. Role names are exact match; look-alikes stay locked out.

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
(Technician, DSD Driver, Admin, Sales Manager, Dispatcher/Office Dispatcher keep their existing name matching;
Sales Manager and Office Dispatcher are view-only since Dec 4, see gap 7.)

**View-only roles and tabs (Dec 4, QA Low / Security R3):** Dispatch Manager, Billing Manager, Sales Manager and Office
Dispatcher get exactly Home / Jobs / Settings. `/v1/me` permission strings (`photos*`, `dsd*`, `scanner*`, `sales*`)
never add a Photos, Scanner or Sales tab for them (`VIEW_ONLY_ROLES` in staffAccess.js; a test keeps it in step with
the capability matrix).

## Server permissions (seed)

| Role | Keys |
|---|---|
| Technician | job.view.assigned, job.update.assigned, attendance.clock, tracking.report |
| DSD Driver | Technician's + inventory.view.scoped, stock.load/deliver/return |
| Dispatch Manager | job.view, job.create, job.assign, job.update, account.view, client.view, inventory.view, web.access |
| Admin | all keys (org-wide job.view / job.update, attendance.clock, tracking.report) |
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
| Job list: which jobs | assigned to me | assigned to me | **ALL company jobs** (`scope=company`, Prism API #44 planned; assigned-only fallback) | assigned to me |
| View jobs: GET /v1/jobs, /v1/jobs/:id, checklist, attachments, signatures, activity | yes | yes | **yes** | **yes** (assigned only) |
| Start job on an **unassigned** job: PUT /v1/jobs/:id in_progress | no | no | **yes** (office start: no clock-in, no personal timer) | no |
| Start / pause / restart job (assigned) | yes (assignee-only: #25) | yes (assignee-only: #25) | **no** | no (API 403) |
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

Admin: all actions as before, plus Start on an unassigned job (office start, no clock-in/timer). Admin's Start on
assigned jobs is unchanged by this PR (see #25).

## API contract for the final rules: Prism API #44 (planned, not on the server yet)

The app is built against Prism API's planned #44 shape (relayed Dec 4). It ships safe before #44 lands: no company
list (assigned-only fallback) and no Start button on any job (no assignee data).

A. **Company job list.** `GET /v1/jobs?scope=company&date=all` lists every job in the caller's org for Admin and
   Dispatch Manager. `date=all` means no date filter. Paging is the same as today's list (`limit`/`offset`, `hasMore`).
   Other roles get `403 SCOPE_NOT_ALLOWED`; without `scope` the list is unchanged (assigned only). The app sends it from
   **one function**, `v1.listCompanyJobs` (src/api/v1.js), for Dispatch Manager only, through
   `useJobs.fetchJobsPage` for both the first page and Load more. On **403, 400 or 422** it falls back to the
   assigned-only list (never anything wider). Any other failure is shown as a failure.
B. **Assignees.** Every job object gets `assignee_ids: string[]` (user ids), and `[]` means unassigned. This is the **only**
   field the app reads (`jobAssigneeIds`). If it is absent, not an array, or has a non-string or empty entry, the
   assignees are unknown and the app shows no Start button (fail closed).
C. **Start on an unassigned job.** `PUT /v1/jobs/:id {status:"in_progress"}` by Admin or Dispatch Manager is allowed with no
   clock-in, returns 200 with the updated job, and the server writes a `job_activity` row with the actor's id and role
   (so the app does no client logging). The other answers:
   - `409 INVALID_STATUS_TRANSITION`: the job is not startable.
   - `403`: other roles.
   - Assigned techs keep their rules (`409 NOT_CLOCKED_IN`, `409 ALREADY_ON_BREAK`).

   On `403` or `INVALID_STATUS_TRANSITION` the app shows a short message ("Can't start this job"), refetches the job and
   does not retry. Status changes are never queued offline, and the queue's `classify` drops 403/409 if one were ever replayed.
   Prism API has asked Grokbot to confirm that Dispatch Manager may Start (Bryan's final rule says yes). If the answer is no,
   the server returns 403 to Dispatch and the app handles it as above.
D. **Decision: Admin's list scope.** #44 allows `scope=company` for Admin, but the app keeps Admin's list assigned-only
   because the final rules gave the company list to Dispatch Manager only. Changing it is one line: `admin.listCompanyJobs`.
E. **Overlap with PR #25 (d2ca576, unmerged).** #25 owns assignee-only Start for technicians/DSD. 7e0ae47 has no
   assignee-based Start gating, so this branch adds a small role helper (`jobAssigneeIds`, `isUnassignedJob`,
   `canStartJob` in `roleCapabilities.js`) and uses it only for the unassigned-start path; technician/DSD behavior is
   unchanged here. #25's follow-up should call `canStartJob` for the assignee side instead of copying this logic.

## API gaps and ambiguities (decisions needed)

1. **No org-wide job list for mobile.** `GET /v1/jobs` always filters `assignedTechnician = caller` even for
   `job.view` (full) holders, and Dispatch Manager is only allowed to pick Technician / DSD Driver as assignees
   (`usersByRoleScope`). **Superseded by the final rule + #44 contract A**: Dispatch Manager's list is company-wide
   once the API supports it; until then it falls back to assigned-only (normally empty). Billing stays assigned-only.
2. **Dispatch Manager job writes are ambiguous.** `job.update` is org-wide on the server, so the API would accept
   PUT status / checklist / complete / uploads / notes on any job. Final rule: view-only except Start on unassigned
   jobs. Reasons for view-only: a status change on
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
7. **Legacy roles: now VIEW-ONLY (Dec 4, QA Low; product call for Bryan).** Before, both resolved to full field actions.
   - **Sales Manager** is an API seed role with `job.view` (plus client/estimate/account) and **no** `job.update(.assigned)`,
     `attendance.clock` or `tracking.report`, so every field write, clock-in and GPS call would be 403.
   - **Office Dispatcher** (`dispatcher`, `office_dispatcher`, ...) is **not** an API seed role; the manual's
     "Office dispatcher" is the seed **Dispatch Manager**. A custom role with that name has unknown keys.
   - Choice: fail closed to **view-only** (the Billing Manager matrix: assigned list, view jobs, no actions; tabs
     Home/Jobs/Settings; no permission-based tabs), rather than lockout. Both stay staff, so existing users keep
     Settings, Sign out and in-app Delete account, and the QA 0024 Settings tests still hold. Office Dispatcher does
     **not** inherit Dispatch Manager's company list or unassigned Start (that stays exact-match `Dispatch Manager`).
   - Alternative if Bryan prefers: lockout screen for both (remove them from `DEFAULT_TABS_BY_ROLE`).
8. Role name casing: the allowlist is exact-case. If the API renames a role or changes its case, those users are
   locked out (fail closed) until the app is updated.
