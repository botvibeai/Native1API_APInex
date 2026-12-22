# Native1API (Native1API.com)

**Multi-protocol AI API gateway storefront with customer wallets, subscriptions, vouchers, developer docs, and an admin control plane — built for Native1API.com.**

Native1API combines a multi-protocol LLM proxy (`/v1/chat/completions`, `/v1/messages`, `/v1/responses`, `/v1/decisions`, `/v1/models`) with a customer portal, usage accounting, interactive pricing calculator, CLI/IDE setup scripts, and an admin console.

## Features

- **Multi-Protocol AI Gateway**
  - `POST /v1/chat/completions` (OpenAI Chat Completions compatible)
  - `POST /v1/messages` (Anthropic Messages compatible)
  - `POST /v1/responses` (OpenAI Responses compatible)
  - `POST /v1/decisions` (Typed Decisions compatible)
  - `GET /v1/models` (OpenAI model list)
  - `GET /v1/balance`, `GET /v1/subscription`, `GET /v1/rpm` (Gateway account endpoints)
  - SSE streaming, tool/function calling, reasoning tokens, and typed decisions.
- **Upstream Catalog & Pricing Import**
  - Connect upstream provider keys in **Admin → Providers** and import models & pricing in **Admin → Models**.
  - Set custom retail input/output `$ / 1M` prices.
- **Customer Portal & Usage Accounting**
  - Paid models charge the customer's local USD wallet; `free/*` models use their local subscription pool or daily allowance.
  - Configure RPM plans, subscriptions, promo codes, referrals, and balance/subscription vouchers.
  - White-label branding defaults to **Native1API** (`https://native1api.com` / `https://native1api.com/v1`), customizable via `SITE_NAME`, `SITE_URL`, `API_BASE_URL`, `API_ORIGIN`, and `CONTACT_EMAIL`.

## Supported API Endpoints

Customers authenticate with a **Native1API-issued customer key**, using `Authorization: Bearer sk-...` or `x-api-key: sk-...`:

| Endpoint | Protocol | Description |
| --- | --- | --- |
| `GET /v1/models` | OpenAI | Active models in your local catalog |
| `GET /v1/balance` | Gateway | Spendable local USD balance and API key spend limits |
| `GET /v1/subscription` | Gateway | Local subscription pool or daily allowance |
| `GET /v1/rpm` | Gateway | Active local account RPM limit and tier |
| `POST /v1/chat/completions` | OpenAI Chat | Chat completions, streaming, tools, reasoning |
| `POST /v1/messages` | Anthropic | Messages format, streaming, tools |
| `POST /v1/responses` | OpenAI Responses | Responses format, streaming, tools |
| `POST /v1/decisions` | Decisions | Structured decision evaluation |

## Environment Configuration

Copy `.env.example` to `.env` and configure:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Unified server port (serves API + frontend) |
| `HOST` | `0.0.0.0` | Listen address |
| `DB_PATH` | `./data/gateway.sqlite` | SQLite database path |
| `ADMIN_PASSWORD` | _(required)_ | Password to sign in at `/admin` |
| `SITE_NAME` | `Native1API` | Public display brand name |
| `SITE_URL` | `https://native1api.com` | Public storefront origin |
| `API_BASE_URL` | `https://native1api.com/v1` | Customer-facing API base URL |
| `API_ORIGIN` | `https://native1api.com` | Customer-facing API origin |
| `ADMIN_ALLOWED_HOSTS` | `admin.native1api.com,native1api.com,www.native1api.com` | Allowed admin console hostnames |
| `CORS_ORIGINS` | `https://native1api.com,https://www.native1api.com,https://admin.native1api.com` | Trusted credentialed `/api/*` browser origins |
| `COOKIE_DOMAIN` | _(auto-derived `.native1api.com`)_ | Optional customer session cookie domain override |
| `CONTACT_EMAIL` | `support@native1api.com` | Public contact email |
| `GOOGLE_CLIENT_ID` | _(optional)_ | Google OAuth client ID for customer login |
| `GOOGLE_CLIENT_SECRET` | _(optional)_ | Google OAuth client secret |
| `GOOGLE_REDIRECT_URI` | _(auto-derived from `SITE_URL`)_ | Defaults to `https://native1api.com/api/user/auth/google/callback` |

## Commands

```bash
npm run dev      # Start unified Fastify + Vite server on port 3000
npm run build    # Type-check, compile backend, and build frontend bundle
npm start        # Run production server serving API + built dist/ on port 3000
npm run lint     # Run oxlint
npm test         # Run unit and security test suite
```
