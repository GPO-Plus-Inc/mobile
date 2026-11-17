# Monorepo-root CI files

When this branch is opened as a PR on the Prism monorepo (where this app lives at `apps/mobile`), copy the contents of this directory to the monorepo root so the workflow is at:

`.github/workflows/mobile-android.yml`

Origin does not run this file by itself. Connect a CI app (Depot or Buildkite) from the Origin repo Apps tab. Both can run GitHub Actions-style workflows; Depot may later copy this file into `.depot/workflows/`. Re-enter CI secrets on that app — they do not sync from GitHub.

Do not put `EXPO_TOKEN` or the Play service-account JSON in this repo.
