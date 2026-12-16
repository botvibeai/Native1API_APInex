# Contributing to Native1API

Native1API (`Native1API.com`) is a multi-protocol AI API gateway and reseller storefront. Contributions to the gateway's code, tests, and documentation are welcome.

## Before you start

- Read [README.md](./README.md) for setup and architecture, and [SUPPORT.md](./SUPPORT.md) to choose the right support channel.
- Search existing issues and pull requests before opening a new one. Discuss substantial behavior changes before investing in a large implementation.
- For suspected vulnerabilities, follow [SECURITY.md](./SECURITY.md). Do not disclose an exploit in a public issue or pull request.
- Keep discussions respectful and technical. Describe the problem, intended behavior, and tradeoffs rather than posting customer-specific incidents.

## Local development

Use **Node.js >=22.13.0 and <23** with npm. Automated validation runs on Node 22.

```bash
npm install
cp .env.example .env
# Configure ADMIN_PASSWORD and local OAuth as described in README before starting.
# Use a disposable database path; never point this setup at production.
npm run dev
```

Set a strong local `ADMIN_PASSWORD` in `.env` as described in the README. Use a disposable local database (`DB_PATH`) or isolated test database (`DATABASE_URL`) and synthetic accounts/content. Never use a production database, customer credentials, or live payments for a reproduction or test.

The project uses TypeScript ES modules, React/Vite on the frontend, and Fastify with PostgreSQL (or local SQLite fallback) on the server. Follow nearby code conventions, reuse existing dependencies where practical, and keep changes focused. Do not commit `.env`, credentials, databases, build output, or unrelated formatting changes.

## Tests and checks

Tests live in `tests/` and use `node:test`, `node:assert/strict`, and the `tsx` runner. Add a regression test for a bug fix and tests for changed behavior, using synthetic fixtures and mocked upstreams where practical. Automated tests should not require real customer data, live payments, or paid upstream calls.

For a focused test, for example:

```bash
npx tsx --test tests/native1apiIntegration.test.ts
```

Before submitting, run the project checks:

```bash
npm run lint
npm run build
npm test
```

`npm run build` type-checks and builds both the frontend and server bundles. If a check cannot run or fails, state the command and reason clearly; do not claim it passed.

## Pull request process

1. Create a focused branch and make a minimal, reviewable change.
2. Update relevant tests and documentation. Explain configuration, API, billing, database/migration, or compatibility impacts when applicable.
3. Open a pull request with the problem, approach, related issue, and actual validation results. Use synthetic examples; inspect the entire diff and any screenshots for sensitive information.
4. Respond to review feedback and keep checks green.

Never include credentials, API keys, authorization headers, session cookies, billing/payment payloads, database dumps, or customer prompts, responses, or other content in public issues, pull requests, attachments, or test fixtures.

## License

By submitting a contribution, you agree that it may be distributed under the project's [MIT License](./LICENSE). Preserve applicable copyright and license notices and only contribute material you have the right to share.
