# Android release runbook — PRISM+ Technician

Package / application ID: `ai.prismplus.technician` (approved and final, Nov 17, 2026, 2:05 PM PT).
Slug: `prismplus-technician`. Scheme: `prismplus`.

This document is the operator runbook for EAS Android builds and Play submissions. It does not create accounts, store listings, or EAS projects. Do not run `eas` commands that talk to Expo servers until Platform has set the Expo owner and `extra.eas.projectId`, and Bryan has finished the steps in `/workspace/prism/android-publishing-bryan-steps.md`.

When this app lives in the Prism monorepo, these files are under `apps/mobile/`.

## What is already in the repo

- `eas.json` build profiles:
  - `development` — Expo dev client, internal distribution, `credentialsSource: remote`.
  - `preview` — internal APK, `credentialsSource: remote`.
  - `production` — Android App Bundle (AAB), `autoIncrement: versionCode`, `credentialsSource: remote`. `env.EXPO_PUBLIC_API_BASE_URL` is a non-secret TODO (`TODO_REPLACE_WITH_HTTPS_PRODUCTION_API_BASE_URL`). Platform must replace it with the production HTTPS origin before the first production build. Do not put tokens or other secrets in `env`.
- `eas.json` submit profile `production` — Google Play `internal` track, `releaseStatus: draft`. The service account key path is the environment / secret reference `$GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH`, not a file in the repo.
- CI workflow (GitHub Actions syntax) at `ci/monorepo-root/.github/workflows/mobile-android.yml`. Copy it to the monorepo root as `.github/workflows/mobile-android.yml`.

Expo owner and EAS `projectId` stay TODOs in `app.json` (`extra.prismIdentityTodos`). Platform confirms them before any EAS or store record is created.

## Origin CI

The Prism monorepo is Origin-hosted. Origin does not natively execute `.github/workflows` files. Cursor Origin's marketplace CI apps — Depot and Buildkite — run existing GitHub Actions workflows and publish checks back onto Origin pull requests (Depot can also place copies under `.depot/workflows/`). The current monorepo has no CI config yet.

Platform should:

1. Copy `ci/monorepo-root/.github/workflows/mobile-android.yml` to the monorepo root `.github/workflows/mobile-android.yml`.
2. Connect Depot or Buildkite from the Origin repository Apps tab.
3. Enter CI secrets on that app (they do not sync from GitHub): `EXPO_TOKEN`, and `GOOGLE_PLAY_SERVICE_ACCOUNT_KEY` (the JSON body).
4. On pull requests that touch `apps/mobile/**`, the `verify` job runs `npm run lint --if-present`, `npx jest --ci --passWithNoTests`, and `npx expo export --platform android`.
5. A production EAS build runs only on manual `workflow_dispatch` or on a `mobile-android-v*` tag. Optional `eas submit` runs only when the workflow input `submit` is true. It uploads a **draft** to the Play **internal** track — it does not roll out to production.

Do not trigger the EAS job until owner, projectId, and the production API base URL TODO are set.

## Where secrets live

| Secret | Where it lives | Who creates it | Notes |
| --- | --- | --- | --- |
| Expo account / org, and EAS `projectId` | Expo (expo.dev), then `app.json` `owner` / `extra.eas.projectId` once Platform confirms | Bryan creates the account/org and project; Platform writes the IDs into the app config | Not invented in this branch. Not a git secret, but also not committed until confirmed. |
| `EXPO_TOKEN` | Platform's secrets manager, and the Origin CI app secret store | Bryan generates an Expo access token; hands it to Platform only through the secrets manager, never in chat | Used by `eas build` and `eas submit` in CI. |
| EAS-managed Android upload keystore | EAS (remote credentials), because `credentialsSource` is `remote` | EAS generates it on the first production/preview build after the project exists | Platform downloads a backup of the upload key and store it in the secrets manager. See keystore handling below. |
| Play Console service-account JSON | Platform's secrets manager, and CI secret `GOOGLE_PLAY_SERVICE_ACCOUNT_KEY` | Bryan creates the Google Cloud service account and key; hands the JSON to Platform only through the secrets manager, never in chat | CI writes it to a temp file at `$GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH` for `eas submit`, then deletes the file. Never commit the JSON, a `.jks`, or a `.keystore`. |
| Production API base URL | `eas.json` `build.production.env.EXPO_PUBLIC_API_BASE_URL` | Platform | Public, not a secret. Must be HTTPS. Replace the TODO before the first production build. |

## Keystore handling and Play App Signing

1. Keep `credentialsSource` as `remote`. EAS stores the upload keystore. Do not generate a local keystore for production, and do not put one in the repo (`.gitignore` already excludes `*.jks`, `*.keystore`, `*.p12`, and service-account JSON).
2. After EAS has created the remote keystore (first Android build on this project), Platform must:
   - In EAS / `eas credentials`, download a backup of the Android upload keystore and its password / key alias.
   - Store that backup only in Platform's secrets manager.
   - Keep a second offline backup per company policy. Losing the upload key without Play App Signing is not recoverable; with Play App Signing, Google can reset the upload key if you can prove ownership.
3. When creating the Play app entry (Bryan / Platform together, after the first AAB exists or using the first upload):
   - Enroll the app in **Play App Signing**. Let Google hold the app signing key. The EAS keystore is the *upload* key only.
   - Prefer letting Play generate the app signing key (the default). Do not export the app signing key into this repo.
4. If an upload key is ever compromised, use Play Console's "Request upload key reset" and register a new upload key from a fresh EAS keystore. The app signing key on Play stays the same, so users keep receiving updates.

## First release sequence (after Bryan's account steps are done)

1. Platform sets Expo `owner` and `extra.eas.projectId` in `apps/mobile/app.json`, and replaces `TODO_REPLACE_WITH_HTTPS_PRODUCTION_API_BASE_URL` in `eas.json`.
2. Platform stores `EXPO_TOKEN` and the Play service-account JSON in the secrets manager and in the Origin CI app.
3. From `apps/mobile`, with EAS logged in via `EXPO_TOKEN` (CI) or a human Expo login (a workstation, not this repo): `eas build --platform android --profile production --non-interactive`.
4. Backup the EAS upload keystore as above.
5. Enroll Play App Signing and create a draft internal-track release with `eas submit --platform android --profile production --non-interactive`, with `GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH` pointing at a temp file that is deleted afterwards. The submit profile is already `track: internal` and `releaseStatus: draft`.
6. Nothing is shipped to production or promoted out of draft until Bryan approves a public release.

## Local and CI commands (do not run against Expo servers until the TODOs are filled)

```bash
# From apps/mobile (or this repo root in the standalone clone)
npx jest --ci --passWithNoTests
npx expo export --platform android

# After Platform has filled owner, projectId, and the API URL TODO:
eas build --platform android --profile development --non-interactive
eas build --platform android --profile preview --non-interactive
eas build --platform android --profile production --non-interactive
GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH=/tmp/play-key.json eas submit --platform android --profile production --non-interactive
```

Never pass a service-account JSON path that lives inside the repository. Never commit that file.
