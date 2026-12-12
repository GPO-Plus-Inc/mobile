# PRISM+ Technician: identity TODOs (not shipped)

These notes used to live in `app.json` under `extra.prismIdentityTodos`, which put internal TODO
text into the shipped app manifest (Security finding F11 / PR #2). They live here instead; nothing in
this file is read by the app or bundled into a build.

## Identity status

APPROVED AND FINAL. Bryan approved on Nov 17, 2026 (2:05 PM PT): ios.bundleIdentifier and android.package are ai.prismplus.technician, slug is prismplus-technician, and scheme is prismplus. These are not provisional.

## Expo owner

DONE (Dec 12, 2026): `expo.owner` is `gpoplus-prismplus`. Bryan picked the Expo account; Platform & DevOps
confirmed the value (item 91).

## EAS project id

DONE (Dec 12, 2026): `expo.extra.eas.projectId` is `f8bb91b9-38fb-4fed-a4a1-1f5753f3dcff` (EAS project
prismplus-technician under gpoplus-prismplus), confirmed by Platform & DevOps. The project id is not a secret.

No identity TODOs remain. Changing owner or projectId re-links the app to a different EAS project and
needs Platform & DevOps sign-off.
