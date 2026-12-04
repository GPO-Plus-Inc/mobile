# PRISM+ Technician: identity TODOs (not shipped)

These notes used to live in `app.json` under `extra.prismIdentityTodos`, which put internal TODO
text into the shipped app manifest (Security finding F11 / PR #2). They live here instead; nothing in
this file is read by the app or bundled into a build.

## Identity status

APPROVED AND FINAL. Bryan approved on Nov 17, 2026 (2:05 PM PT): ios.bundleIdentifier and android.package are ai.prismplus.technician, slug is prismplus-technician, and scheme is prismplus. These are not provisional.

## Expo owner

TODO: Platform & DevOps must set the Expo owner / org after Bryan creates the Expo account or org. Not specified in the Master Build Plan. Do not invent an account ID. Platform confirms this value before any EAS or store record is created.

## EAS project id

TODO: Platform & DevOps must set extra.eas.projectId after the EAS project exists. Not specified in the Master Build Plan. Do not invent an account ID. Platform confirms this value before any EAS or store record is created.

Once Platform & DevOps has the real values, set `expo.owner` and `expo.extra.eas.projectId` in
`app.json` (the project id is not a secret) and delete the matching TODO above.
