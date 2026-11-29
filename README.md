<h1 align="center">TradingGoose Market</h1>
<p align="center">
  <b>Canonical market reference data platform for TradingGoose</b>
</p>

<p align="center">
  Market data cockpit for canonical listings, exchanges, currencies, and trading hours.
</p>

<p align='center'>
  <a href="https://discord.gg/wavf5JWhuT" target="_blank" rel="noopener noreferrer"><img src="https://img.shields.io/badge/Discord-Join%20Server-5865F2?logo=discord&logoColor=white" alt="Discord"></a>
</p>

<p align='center'>
  <a href="https://google.com/ai?q=I+am+using+TradingGoose-Market+from+https%3A%2F%2Fgithub.com%2FTradingGoose%2FTradingGoose-Market.+How+do+I+manage+canonical+market+reference+data+with+this+project" target="_blank" rel="noopener noreferrer"><img src="https://img.shields.io/badge/ASK%20google%20AI-8E75B2?style=for-the-badge&logo=google%20gemini&logoColor=white" alt="Gemini"></a>
  <a href="https://perplexity.ai?q=I+am+using+TradingGoose-Market+from+https%3A%2F%2Fgithub.com%2FTradingGoose%2FTradingGoose-Market.+How+do+I+manage+canonical+market+reference+data+with+this+project" target="_blank" rel="noopener noreferrer"><img src="https://img.shields.io/badge/ASK%20perplexity-088F8F?style=for-the-badge&logo=perplexity&logoColor=000000" alt="Perplexity"></a>
</p>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="https://github.com/user-attachments/assets/94f9af3c-0fc4-4bbc-9a19-fe6fa0314b24">
  <source media="(prefers-color-scheme: dark)" srcset="https://github.com/user-attachments/assets/b5ce6a54-6986-4a6a-afa7-df341bb35bdf">
  <img alt="Project Screenshot" src="https://github.com/user-attachments/assets/94f9af3c-0fc4-4bbc-9a19-fe6fa0314b24" width="2559">
</picture>

---

## What is TradingGoose Market?

TradingGoose Market is the canonical source of truth for market reference data used across TradingGoose. It stores and serves listings, exchanges, cryptocurrencies, currencies, countries, cities, time zones, blockchain networks, market groups, and trading hours through a Next.js admin UI and a versioned public API.

It exists because of a problem we ran into while building [TradingGoose Studio](https://github.com/TradingGoose/TradingGoose-Studio): once Studio needed to support more than one market data provider, symbol identity stopped being simple. The same asset could be spelled differently across Yahoo Finance, Alpaca, Finnhub, Alpha Vantage, and other sources, which made cross-provider support harder than it should have been.

> **Early Stage Notice**
>
> TradingGoose Market is still under active development. Expect rough edges, schema changes, and occasional breaking updates while the platform evolves.

## Why It Exists

TradingGoose Market was built to give TradingGoose Studio a shared market identity layer instead of pushing provider-specific symbol logic into every connector. Market keeps the canonical records and market metadata. Studio can then apply provider-specific symbol formatting rules on top of that shared context.

If you want the full background, see:

- [TradingGoose Studio repository](https://github.com/TradingGoose/TradingGoose-Studio)
- [Blog post: why and how we built TradingGoose Market](https://www.tradinggoose.ai/blog/building-tradinggoose-market#how-rule-resolution-works)

## Core Capabilities

- Canonical management of market reference data.
- Versioned API for public market data reads and private rank updates.
- Admin UI for browsing, creating, editing, and exporting market data.
- Customer signup and operator-granted admin access.
- Unkey API keys with usage tracking and optional spending limits for public keys.
- Icon upload support with local filesystem, Vercel Blob, or Azure Blob storage.

## Tech Stack

| Layer | Technology |
| --- | --- |
| Runtime | Bun |
| Framework | Next.js (App Router) |
| Database | PostgreSQL + Drizzle ORM |
| Auth | Better Auth + Unkey API keys |
| UI | Radix UI, shadcn/ui, Tailwind CSS, TanStack Table |
| Storage | Local filesystem, Vercel Blob, or Azure Blob |
| Integrations | Redis, Resend, Stripe PAYG billing |
| Language | TypeScript |

## Quick Start

### Requirements

- Bun 1.3+
- Docker or an existing PostgreSQL instance
- PostgreSQL 17 recommended

### Setup

1. Copy the environment template.

   ```bash
   cp .env.example .env
   ```

2. Install dependencies.

   ```bash
   bun install
   ```

3. Start PostgreSQL with an empty Market database.

   ```bash
   docker run -d --name tradinggoose-market-db -p 5432:5432 \
     -e POSTGRES_PASSWORD=password \
     -e POSTGRES_DB=tradinggoose_market \
     postgres:17
   ```

4. Fill in the required values in `.env`.

5. Build the database package, run migrations, and apply the current schema.

   ```bash
   bun run db:build
   bun run db:migrate
   bun run db:push
   ```

6. Start the app.

   ```bash
   bun run dev
   ```

7. With `REGISTRATION_MODE=open`, create a customer account at `http://localhost:3000/signup`. Verify your email if verification is enabled.

A database operator grants admin access with `bun run admin:manage add --user-id <user-id>`. That user can then open `http://localhost:3000/admin`.

### Environment

Required for a normal local setup:

- `DATABASE_URL` - PostgreSQL connection URL for the app and migrations.
- `NEXT_PUBLIC_APP_URL` and `BETTER_AUTH_URL` - use the same origin for the app and auth. Production requires HTTPS.
- `BETTER_AUTH_SECRET` - auth and session secret. For production, generate 64 lowercase hexadecimal characters with `openssl rand -hex 32`.
- `REGISTRATION_MODE` - `open` allows new signups and `close` disables them.
- `RESEND_API_KEY` - server-side key for email delivery.
- `BILLING_ENABLED` - `true` or `false`. Both modes require `PAYG_USD_PER_1000_READS`, a positive USD rate per 1,000 reads with up to six decimal places.
- `UNKEY_API_ID` - the API ID (`api_...`) from the Market keyspace settings.
- `UNKEY_ROOT_KEY` - server-side root key with keyspace read and key read, create, update, delete, and verify permissions.

Optional or integration-specific:

- `EMAIL_VERIFICATION_ENABLED` - set to `true` to require email verification at signup. Defaults to `false`.
- `EMAIL_DOMAIN` - defaults to `tradinggoose.ai`. Mail comes from `noreply@<EMAIL_DOMAIN>` unless you set `RESEND_FROM_EMAIL` to a complete sender on a verified domain.
- `RESEND_AUDIENCE_ID` - Resend audience for verified contacts.
- `ONBOARDING_ALLOWANCE_USD` - one-time personal signup grant and initial spending limit. Accepts a non-negative USD amount with up to nine decimal places and defaults to `0`.
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `PAYG_STRIPE_PRICE_ID` - set all three for billing or webhook synchronization. With billing disabled, you can also omit all three or use the secret key alone for customer provisioning.
- `PAYG_INVOICE_THRESHOLD_USD` - positive USD amount at which to invoice usage. Required when billing is enabled.
- `ANONYMOUS_RATE_LIMIT` and `ANONYMOUS_RATE_LIMIT_DURATION_SECONDS` - set both to positive integers and set `UNKEY_ANONYMOUS_NAMESPACE_ID` to enable the anonymous limiter. The root key needs limit permission on that namespace.
- `REDIS_URL` - Redis connection string for the response cache.

### Storage

Set `STORAGE_SERVICE` to `LOCAL`, `VERCEL`, or `AZURE` to select a provider. Vercel uses `BLOB_READ_WRITE_TOKEN`. Azure uses `AZURE_STORAGE_CONTAINER_NAME` with either `AZURE_CONNECTION_STRING` or both `AZURE_ACCOUNT_NAME` and `AZURE_ACCOUNT_KEY`. If you omit `STORAGE_SERVICE`, the app selects the sole cloud provider with complete credentials. It uses local storage when both or neither are configured.

## Project Layout

```text
app/
  (auth)/           Login and signup pages
  admin/            Admin UI pages and CRUD screens
  api/              Auth, health, search, get, update, uploads, and export routes
lib/
  auth/             Better Auth server and client config
  db/               Database client and transaction locks
  market-api/       API auth, rate limiting, billing, and versioned handlers
  ui/               Shared UI utilities
packages/
  db/               Drizzle schema, client, and migrations package
uploads/            Storage abstraction for local, Vercel Blob, and Azure Blob
scripts/            Operator CLI for managing admin access
```

## API

Each Search, Get, and Update request requires exactly one `version=v1` query parameter.

Search and Get accept `GET` and `HEAD`, anonymously or with a public key in the `x-api-key` header. Rank updates require a private key in the same header.

### Search

| Endpoint | Description |
| --- | --- |
| `GET /api/search?version=v1` | Universal search across listings, cryptos, and currencies |
| `GET /api/search/listings?version=v1` | Search listings with filters |
| `GET /api/search/cryptos?version=v1` | Search cryptocurrencies with chain and pair filters |
| `GET /api/search/currencies?version=v1` | Search currencies by code or name |
| `GET /api/search/exchanges?version=v1` | Search exchanges by MIC or name |
| `GET /api/search/countries?version=v1` | Search countries by code or name |
| `GET /api/search/cities?version=v1` | Search cities by name or country |

### Get

| Endpoint | Description |
| --- | --- |
| `GET /api/get/listing?version=v1` | Fetch listings by `listing_id` (up to 200 IDs) |
| `GET /api/get/crypto?version=v1` | Fetch cryptocurrencies by `crypto_id` (up to 200 IDs) |
| `GET /api/get/currency?version=v1` | Fetch currencies by `currency_id` (up to 200 IDs) |
| `GET /api/get/timezone?version=v1` | Fetch time zone info |
| `GET /api/get/market-hours?version=v1` | Fetch trading hours by `listing_id` and `listingType` |

### Update

| Endpoint | Description |
| --- | --- |
| `POST /api/update/listing-rank?version=v1` | Increment listing rank |
| `POST /api/update/listing-rank/decay?version=v1` | Decay listing ranks |
| `POST /api/update/crypto-rank?version=v1` | Increment crypto rank |
| `POST /api/update/crypto-rank/decay?version=v1` | Decay crypto ranks |
| `POST /api/update/currency-rank?version=v1` | Increment currency rank |
| `POST /api/update/currency-rank/decay?version=v1` | Decay currency ranks |

Anonymous public reads are unlimited by default. When the anonymous limiter is configured, all anonymous reads share one service-wide bucket.

## Admin CRUD Endpoints

These routes require a system admin session. The table applies to `listings`, `cryptos`, `currencies`, `exchanges`, `countries`, `cities`, `chains`, `markets`, and `time-zones`. For `market-hours`, use the list, delete, and export routes.

| Method | Path | Description |
| --- | --- | --- |
| `GET`, `HEAD` | `/api/{entity}` | List with pagination and filters |
| `POST` | `/api/{entity}` | Create |
| `PATCH` | `/api/{entity}/{id}` | Update |
| `DELETE` | `/api/{entity}/{id}` | Delete |
| `GET`, `HEAD` | `/api/{entity}/export` | Export all as JSON |

## Scripts

| Command | Description |
| --- | --- |
| `bun run dev` | Start the development server |
| `bun run build` | Create a production build |
| `bun run start` | Start the production server |
| `bun run lint` | Run ESLint |
| `bun run type-check` | Run TypeScript type checking |
| `bun run db:build` | Build the database package |
| `bun run db:generate` | Generate Drizzle migration files |
| `bun run db:migrate` | Apply database migrations |
| `bun run db:push` | Apply the current schema to the database |
| `bun run admin:manage <action> --user-id <user-id>` | Grant (`add`) or revoke (`remove`) admin access |

## License

TradingGoose Market is licensed under Apache-2.0. See the [LICENSE](LICENSE) file for details.
