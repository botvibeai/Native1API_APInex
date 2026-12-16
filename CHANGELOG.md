# Changelog

## 1.0.1 — 2026-12-16

### Changed

- Rebranded storefront, developer documentation, metadata schemas, repository docs, and deployment guides to **Native1API** (`Native1API.com`).
- Updated marketing and pricing calculator savings positioning to **up to 8× cheaper**.
- Added Neon PostgreSQL (`DATABASE_URL`) persistence with automatic schema bootstrap and seeding alongside a local SQLite fallback for tests and local previews.
- Preserved verified Google `@gmail.com` customer authentication and PayPal checkout / webhook processing.

### Added

- One-time API key secret reveal modal immediately after key generation, with verified persistence across customer sign-out and sign-in sessions.
- End-to-end integration and API test suite covering gateway endpoints (`/v1/*`, `/api/*`), authentication flows, metadata/documentation schemas, and `Native1API.com` domain consistency.
- Production VPS deployment guide (`docs/DEPLOYMENT.md`) using Caddy HTTPS and systemd.
