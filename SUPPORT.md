# Support

Native1API (`Native1API.com`) provides the gateway storefront, API documentation, and operator console. Choose the right channel for the system or account involved.

| Request | Where to go |
| --- | --- |
| API docs, quickstarts, and gateway endpoints | Review the [Native1API Documentation](https://native1api.com/docs) and [System Status](https://native1api.com/status). |
| Account, balance, invoice, PayPal billing, subscription, or API key question | Contact Native1API support at [support@native1api.com](mailto:support@native1api.com). |
| Suspected vulnerability or exposed secret | Use the private reporting route in [SECURITY.md](./SECURITY.md), never a public issue. |
| Gateway feature or documentation improvement | Follow [CONTRIBUTING.md](./CONTRIBUTING.md) when submitting changes. |
| Third-party upstream provider account or quota question | Use your configured upstream provider's admin/support portal managed in **Admin → Providers**. |

The official support email above is published alongside Native1API's [Terms of Service](https://native1api.com/terms) and [Privacy Policy](https://native1api.com/privacy). Configuration examples such as `support@example.com` or `info@localhost` in sample templates are placeholders, not official support addresses.

## Safe public reports

Public issues are for actionable software bugs and feature requests, not account support or private incidents. Include a version/commit, Node/npm versions, operating system, expected versus actual behavior, and short reproduction steps using synthetic data. Start with [README.md](./README.md) first.

Never post credentials, API keys (including prefixes or partial keys), authorization headers, session cookies, billing/payment payloads, database dumps, or customer prompts, responses, or other content. This applies to issue text, code snippets, logs, screenshots, attachments, and linked files. Do not upload production logs or request/response dumps; reconstruct only the relevant error using a disposable local setup and synthetic inputs.

## Operator responsibilities

Self-hosted gateway operators manage their own hosting, access control, secrets, backups, upgrades, incident response, and customer support. They configure retail prices, upstream provider keys, and payment credentials (`PAYPAL_*`, `DATABASE_URL`, `GOOGLE_*`) for their deployment.

Operators must publish accurate contact details and establish their own customer terms, privacy notices, retention practices, and compliance controls when operating an independent deployment.

## Expectations

Repository documentation and source code are provided under the [MIT License](./LICENSE).
