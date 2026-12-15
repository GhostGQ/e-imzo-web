# Changelog

## Unreleased

### Added

- `encoding: 'base64'` sign option (`SignOptions`) for `sign()` and
  `signWithUsbToken()` on the core and the mock. The base64 data is sent to
  E-IMZO as is, so the exact bytes of a file (e.g. a PDF) are signed as an
  attached PKCS#7. The default `'utf8'` behavior is unchanged.
- `INVALID_DATA` error code. Whitespace in base64 input (e.g. MIME line breaks)
  is stripped. Malformed input (empty, `data:` URL prefix, invalid characters or
  length) and unknown encodings are rejected before E-IMZO is called.
- `MISSING_CHALLENGE` error code, returned by `signIn()` and
  `signWithUsbToken()` when the hook has no `getChallenge`.
- React `signData(cert, data, options?)` and
  `signDataWithUsbToken(data, options?)` sign data without a challenge, with the
  same lock, progress flags, cancellation and `SignOutcome` as `signIn()`.

### Changed

- `getChallenge` is optional. `signIn()` and `signWithUsbToken()` without it
  return a `MISSING_CHALLENGE` error.
- Exhaustive `switch` statements over `EImzoErrorCode` should handle the new
  `INVALID_DATA` and `MISSING_CHALLENGE` codes.
- `IEImzoCore.sign()` and `signWithUsbToken()` take an optional `options`
  parameter. Custom `IEImzoCore` implementations still type-check but must
  handle `options.encoding`; otherwise base64 data is signed as text.

### Deprecated

- `documentToSign` and `isOnlyChallenge`. Fetch the challenge yourself and call
  `signData(cert, JSON.stringify({ ...doc, challenge }))`. Both remain fully
  supported.

## 1.0.0

### Changed

- React signing methods return a `SignOutcome` discriminated union. Callers
  that typed these methods as `Promise<void>` should update to
  `Promise<SignOutcome>`. Event handlers can continue using the optional
  callbacks and ignoring the returned outcome.
- `getChallenge` receives an `AbortSignal`. Existing zero-argument callbacks
  still work. Pass the signal to `fetch` to cancel work on navigation or
  selection changes.
- Exhaustive switches over `EImzoErrorCode` should handle
  `INVALID_CERTIFICATE` and `SIGNING_IN_PROGRESS`. Switches over
  `CertStatus` should handle `invalid`.
- The real core rejects missing or invalid certificate metadata and certificates
  outside their validity window before invoking E-IMZO. Refresh the selection
  when a certificate is replaced or removed.

### Fixed

- Isolated the key handle cache by certificate and source. Legacy owner-based
  entries are discarded on use. An unidentified cached-handle failure reloads
  the key on the next explicit signing action.
- Enabled retries after script loading fails and prevented stale initialization,
  certificate and signing results from updating the current React state.
- Blocked simultaneous certificate and USB signing flows for hooks sharing a core.
- Corrected CommonJS type exports and shared the same error class across the
  core, React, and mock entry points within each module format.

### Release checks

- CI and the publish hook verify the builds, regression tests, and imports from
  an installed npm tarball.
- Short-lived branches merge into `main` after **Package checks**. A matching
  stable version tag on `main` triggers npm publication via Trusted Publishing.
- Vendor script digests are pinned in the build. Upstream SDK licensing and
  redistribution terms still require confirmation.
