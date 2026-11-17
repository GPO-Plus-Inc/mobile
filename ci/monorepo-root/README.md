# Monorepo-root CI files

When this branch is opened as a PR on the Prism monorepo (where this app lives at `apps/mobile`), copy the contents of this directory to the monorepo root so the workflow is at:

`.github/workflows/mobile-android.yml`

Origin CI goes through Depot or Buildkite, not natively. Connect one of those apps from the Origin repo Apps tab and enter secrets there — they do not sync from GitHub.

The workflow uses exactly one CI secret, `EXPO_TOKEN` (EAS robot token). The source of truth is AWS Secrets Manager `prismplus/ci/EXPO_TOKEN`. The Play service-account JSON is stored in EAS, not in CI. Do not put tokens or key files in this repo.
