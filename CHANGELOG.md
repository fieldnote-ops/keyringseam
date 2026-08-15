# Changelog

## 0.2.0-rc.1 — 2026-08-15

- Published the Agent-isolation release candidate for macOS 13 or newer.
- Replaced the legacy file-Keychain helper with the Developer ID-signed and notarized Broker app.
- Added explicit device-owner authentication for `get`, `set`, and `unset`.
- Added universal `arm64` and `x86_64` Broker verification, quarantine launch checks, and DSH consumer smoke tests.
- Kept `v0.1.3` available as the legacy storage-only rollback path.
- External three-machine/24-hour acceptance and independent security review remain deferred.
