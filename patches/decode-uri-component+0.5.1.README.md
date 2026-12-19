# patches/decode-uri-component+0.5.1.patch

Security spec 1.9 S30/E7 (runtime dependency advisories). decode-uri-component 0.5.1 fixes
**GHSA-qr28-fpjm-wq7f** (CVE-2026-118664, high; vulnerable <= 0.5.0) and GHSA-vcc3-ghjq-m6fr
(CVE-2026-45822, moderate; vulnerable <= 0.4.2). The older CVE-2022-38900 was already fixed in 0.2.1.

## Regenerating this patch

This patch also edits decode-uri-component's `package.json` (it drops `"type": "module"` and adds `"main"`,
so `require()` works). patch-package excludes `package.json` changes by default, so regenerate it with an
empty exclude:

```sh
npx patch-package decode-uri-component --exclude '^$'
```

Regenerating with the default options would drop the `package.json` hunk, leave `"type": "module"`, and
`require("decode-uri-component")` from query-string (expo-router) would fail.

Applying the patch needs no extra option: `postinstall` runs `patch-package --error-on-fail` as before.
This note is a `.md` file, so patch-package ignores it (it only reads `*.patch`).
