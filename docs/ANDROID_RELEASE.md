# Android release runbook — PRISM+ Technician

Package / application ID: `ai.prismplus.technician` (approved and final, Nov 17, 2026, 2:05 PM PT).
Slug: `prismplus-technician`. Scheme: `prismplus`.

This document is the operator runbook for EAS Android builds and Play submissions. It does not create accounts, store listings, or EAS projects. Do not run `eas` commands that talk to Expo servers until Platform has set the Expo owner and `extra.eas.projectId`, and Bryan has finished the steps in `/workspace/prism/android-publishing-bryan-steps.md`.

When this app lives in the Prism monorepo, these files are under `apps/mobile/`.

## What is already in the repo

- `eas.json` build profiles:
  - `development` — Expo dev client, internal distribution, `credentialsSource: remote`.
  - `preview` — internal APK, `credentialsSource: remote`. Runtime `EXPO_PUBLIC_API_BASE_URL` is `https://stage-api.prismplus.ai` (bare origin; Bryan approved Dec 1, 2026). This host will not resolve until Platform deploys the stage API. Do not use `https://stage.prismplus.ai` — that is the old Next web app, and `/v1/me` returns 404 there.
  - `production` — Android App Bundle (AAB), `autoIncrement: versionCode`, `credentialsSource: remote`. Runtime `EXPO_PUBLIC_API_BASE_URL` is `https://api.prismplus.ai` (bare origin; Platform confirmed Dec 1, 2026).
- The env var name the app actually reads (branch B and later) is `EXPO_PUBLIC_API_BASE_URL`. Platform called this value `EXPO_PUBLIC_API_URL`. Keep using `EXPO_PUBLIC_API_BASE_URL` in `eas.json` and in app code so the client picks it up. These values are public origins, not secrets.
- Path joining: the API client (`resolveApiUrl`) joins paths such as `/v1/me` onto this base. Bases must be bare origins (no `/v1` or `/api/v1` suffix), or every request would become `…/v1/v1/…`.
- `eas.json` submit profile `production` — Google Play `internal` track, `releaseStatus: draft`. There is no `serviceAccountKeyPath` in the repo. EAS Submit uses the Google service account key uploaded under **eas credentials > Android > Google Service Account key for submissions**.
- CI workflow (GitHub Actions syntax) at `ci/monorepo-root/.github/workflows/mobile-android.yml`. Copy it to the monorepo root as `.github/workflows/mobile-android.yml`.

Expo owner and EAS `projectId` stay TODOs, tracked in `docs/IDENTITY_TODOS.md` (not in the shipped manifest). Platform confirms them before any EAS or store record is created.

## Origin CI

The Prism monorepo is Origin-hosted. Origin does not natively execute `.github/workflows` files. Origin CI goes through **Depot or Buildkite**. Both run GitHub Actions-style workflows and publish checks on Origin pull requests (Depot can also place copies under `.depot/workflows/`). Enter secrets on that CI app; they do not sync from GitHub. The current monorepo has no CI config yet.

Platform should:

1. Copy `ci/monorepo-root/.github/workflows/mobile-android.yml` to the monorepo root `.github/workflows/mobile-android.yml`.
2. Connect Depot or Buildkite from the Origin repository Apps tab.
3. Enter the single CI secret on that app: `EXPO_TOKEN`, bound to the `mobile-android-production` environment (or the Depot/Buildkite equivalent). The workflow references it only on the token-check, `eas build`, and `eas submit` steps of the `eas-production-android` job (`EXPO_TOKEN: ${{ secrets.EXPO_TOKEN }}` at step level), never at workflow or job level and never on the `verify` job, so neither PR-controlled `npm ci` / jest nor the EAS job's own `npm ci` see the token. That line can be swapped for the Origin CI equivalent. TODO (needs Bryan later, Security N4): before creating the CI secret, configure that environment with required reviewers and a `main`-only deployment branch policy, and store `EXPO_TOKEN` as an environment secret (not a repository secret).
4. On pull requests and on pushes to `main` that touch `apps/mobile/**` (and on `workflow_dispatch`), the `verify` job runs `npm run lint --if-present`, `npx jest --ci --passWithNoTests`, and `npx expo export --platform android`. It has `permissions: contents: read` and no secrets.
5. The `eas-production-android` job is currently disabled (`if: false`) until Bryan sets up the Expo/EAS and Play accounts (the Android build is dropped). When re-enabled, it must use `needs: verify` and the dispatch-only allowlist `if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'` (manual dispatch on `main` only; a push to `main` must not start a production EAS build). Do not use a denylist such as `github.event_name != 'pull_request'` (that expression is also true for `pull_request_target`). Do not use `pull_request_target`, and do not check out PR head in that job. Optional `eas submit` runs when the workflow input `submit` is true. It uploads a **draft** to the Play **internal** track and uses the service account key already stored in EAS — it does not roll out to production.

Do not re-enable or trigger the EAS job until owner and projectId are set and Bryan has approved EAS/Play setup.

## Where secrets live

Source of truth for CI and signing materials is AWS Secrets Manager, plus EAS for credentials it manages.

| Secret | Where it lives | Who creates it | Notes |
| --- | --- | --- | --- |
| Expo account / org, and EAS `projectId` | Expo (expo.dev), then `app.json` `owner` / `extra.eas.projectId` once Platform confirms | Bryan creates the account/org and project; Platform writes the IDs into the app config | Not invented in this branch. Not committed until confirmed. |
| `EXPO_TOKEN` (EAS robot token) | **Source of truth:** AWS Secrets Manager `prismplus/ci/EXPO_TOKEN`. Also entered as the single secret on the Origin CI app (Depot or Buildkite). | Bryan generates it (or Platform, if Bryan delegates token creation after the Expo org exists); never paste it in chat | The only CI secret. Used by `eas build` and `eas submit`. |
| Play Console service-account JSON | **EAS** (eas credentials > Android > Google Service Account key for submissions). **Backup:** AWS Secrets Manager `prismplus/ci/GOOGLE_PLAY_SA_JSON`. | Bryan creates the Google Cloud service account and key, then uploads the JSON into EAS or hands it to Platform to upload. Never paste it in chat. | Not a CI secret. `eas submit` uses the key stored in EAS. Never commit the JSON. |
| EAS-managed Android upload keystore | EAS remote credentials (`credentialsSource: remote`), used with **Play App Signing**. **Encrypted backup:** AWS Secrets Manager `prismplus/ci/ANDROID_UPLOAD_KEYSTORE`. | EAS generates the upload keystore on the first Android build after the project exists. Platform downloads an encrypted upload-keystore backup to that Secrets Manager path. | The upload key is not the Play app signing key. See keystore handling below. |
| Future `SENTRY_AUTH_TOKEN` | EAS secret env var (not a CI secret, not this repo) | Platform, when Sentry is wired up | Mentioned for later; do not add it to the workflow now. |
| Preview (stage) and production API base URLs | `eas.json` `build.*.env.EXPO_PUBLIC_API_BASE_URL` | Production `https://api.prismplus.ai` (confirmed). Preview `https://stage-api.prismplus.ai` (Bryan approved; will not resolve until Platform deploys the stage API). | Public, not secrets. Must be HTTPS bare origins (no `/v1`). |

## Keystore handling and Play App Signing

1. Keep `credentialsSource` as `remote`. EAS stores the upload keystore. Do not generate a local keystore for production, and do not put one in the repo (`.gitignore` already excludes `*.jks`, `*.keystore`, `*.p12`, and service-account JSON).
2. The EAS-managed remote keystore is the **upload** key. **Play App Signing** holds the app signing key.
3. After EAS has created the remote keystore (first Android build on this project), Platform downloads an **encrypted** upload-keystore backup and stores it at AWS Secrets Manager `prismplus/ci/ANDROID_UPLOAD_KEYSTORE`.
4. When creating the Play app entry (Bryan / Platform together, after the first AAB exists or using the first upload):
   - Enroll the app in **Play App Signing**. Let Google hold the app signing key.
   - Prefer letting Play generate the app signing key (the default). Do not export the app signing key into this repo.
5. If an upload key is ever compromised, use Play Console's "Request upload key reset" and register a new upload key from a fresh EAS keystore. The app signing key on Play stays the same, so users keep receiving updates.

## First release sequence (after Bryan's account steps are done)

1. Platform sets Expo `owner` and `extra.eas.projectId` in `apps/mobile/app.json`. Preview already uses `https://stage-api.prismplus.ai`; that host will not resolve until Platform deploys the stage API.
2. Platform stores `EXPO_TOKEN` at `prismplus/ci/EXPO_TOKEN`, enters that same value as the Origin CI app secret, uploads the Play service-account JSON into EAS, and keeps a backup at `prismplus/ci/GOOGLE_PLAY_SA_JSON`.
3. When the EAS job is re-enabled, trigger the production EAS build only via `workflow_dispatch` on `main` or a logged-in workstation. CI command: `npx --yes eas-cli@27.11.0 build --platform android --profile production --non-interactive`.
4. Platform downloads the encrypted upload-keystore backup to `prismplus/ci/ANDROID_UPLOAD_KEYSTORE`.
5. Enroll Play App Signing if not already done, then create a draft internal-track release with `eas submit --platform android --profile production --non-interactive`. EAS uses its stored Google service account key. The submit profile is already `track: internal` and `releaseStatus: draft`.
6. Nothing is shipped to production or promoted out of draft until Bryan approves a public release.

## Local and CI commands (do not run against Expo servers until owner and projectId are set)

```bash
# From apps/mobile (or this repo root in the standalone clone)
npx jest --ci --passWithNoTests
npx expo export --platform android

# After Platform has filled owner and projectId, and the EAS job is re-enabled. workflow_dispatch on main only in CI:
npx --yes eas-cli@27.11.0 build --platform android --profile development --non-interactive
npx --yes eas-cli@27.11.0 build --platform android --profile preview --non-interactive
npx --yes eas-cli@27.11.0 build --platform android --profile production --non-interactive
npx --yes eas-cli@27.11.0 submit --platform android --profile production --non-interactive
```

Never put a service-account JSON path or keystore in the repository. Never commit those files.
