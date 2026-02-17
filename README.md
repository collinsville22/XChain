# Xchain

A cross-chain Web3 domain marketplace that lets you discover, compare, and register blockchain domain names across five networks — all from a single interface, with a single payment.

Xchain combines an AI naming agent powered by Claude with a unified payment pipeline built on [HOT Pay](https://hot-labs.org/) and [Defuse Protocol](https://defuse.org/). Users pay once in any supported cryptocurrency, and the platform handles the rest: currency conversion, cross-chain token swaps, and on-chain registration.

## Demo

[![Xchain Demo](https://img.youtube.com/vi/YnAzo1h4xFM/maxresdefault.jpg)](https://www.youtube.com/watch?v=YnAzo1h4xFM)

> Watch the full walkthrough — from AI-powered name discovery to cross-chain registration in a single payment.

## Supported Chains

| Chain | TLD | Registry | Registration Model |
|-------|-----|----------|-------------------|
| Ethereum | `.eth` | [ENS](https://ens.domains/) | Commit-reveal (60s wait) |
| Base | `.base.eth` | [Basenames](https://www.base.org/names) | Direct registration |
| Arbitrum | `.arb` | [Space ID](https://space.id/) | Commit-reveal (10s wait) |
| Solana | `.sol` | [Bonfida SNS](https://www.sns.id/) | Serialized transaction |
| NEAR | `.near` | [NEAR Protocol](https://near.org/) | Account creation |

## Architecture

### High-Level Overview

```
┌─────────────────────────────────────────────────────────────────┐
│                         Frontend (Next.js 16)                   │
│  ┌──────────────┐  ┌──────────────┐  ┌───────────────────────┐ │
│  │  AI Chat      │  │  Search      │  │  Order Tracking       │ │
│  │  (Claude)     │  │  (Manual)    │  │  (Real-time polling)  │ │
│  └──────┬───────┘  └──────┬───────┘  └───────────┬───────────┘ │
└─────────┼──────────────────┼──────────────────────┼─────────────┘
          │                  │                      │
          ▼                  ▼                      ▼
┌─────────────────────────────────────────────────────────────────┐
│                        API Layer (Next.js Routes)               │
│  /api/chat    /api/domains/check    /api/orders    /api/webhooks│
└────────────────────────────┬────────────────────────────────────┘
                             │
          ┌──────────────────┼──────────────────┐
          ▼                  ▼                  ▼
┌──────────────┐  ┌──────────────────┐  ┌──────────────────────┐
│   SQLite     │  │  HOT Pay         │  │  Blockchain RPCs     │
│   (Orders)   │  │  (Payments)      │  │  (5 chains)          │
└──────────────┘  └────────┬─────────┘  └──────────┬───────────┘
                           │                       │
                           ▼                       ▼
                  ┌──────────────────┐  ┌──────────────────────┐
                  │  intents.near    │  │  Defuse 1-Click      │
                  │  (wSOL deposit)  │  │  (Cross-chain swaps) │
                  └──────────────────┘  └──────────────────────┘
```

### Payment and Registration Flow

This is the core pipeline that makes Xchain work. A single user payment triggers an automated sequence: payment verification, cross-chain token swap, and on-chain domain registration.

```
User selects domain (e.g. "myname.eth")
  │
  ▼
POST /api/orders
  ├── Validate name format + wallet address
  ├── Verify on-chain availability
  ├── Calculate USD price + $1 processing fee
  ├── Create order in SQLite (status: PENDING_PAYMENT)
  └── Generate HOT Pay payment URL
  │
  ▼
User pays via HOT Pay (any supported crypto)
  │
  ▼
HOT Pay converts payment to SOL
  │
  ▼
wSOL deposited to intents.near
  │   (implicit account = hex of merchant's Solana public key)
  │
  ▼
Payment detected (webhook or polling verification)
  ├── Webhook: POST /api/webhooks/hotpay
  └── Polling: GET /api/orders/:id (checks every 10s)
  │
  ▼
Order status → PAYMENT_CONFIRMED
  │
  ▼
┌─────────────────────────────────┐
│  Is target chain Solana?        │
│  YES → Skip swap, pay directly  │
│  NO  → Continue to swap         │
└───────────┬─────────────────────┘
            ▼
  Estimate wSOL needed
    (domain price + gas budget + 20% buffer)
    Gas budgets: ETH=$5, Base=$0.50, ARB=$0.50, NEAR=$1
            │
            ▼
  Request quote from Defuse 1-Click API
    POST https://1click.chaindefuser.com/v0/quote
    ├── originAsset: nep141:sol.omft.near
    ├── destinationAsset: chain-specific token
    ├── depositType: INTENTS
    └── Returns: depositAddress + amounts
            │
            ▼
  Sign IntentTransfer with Solana keypair
    ├── Payload: { signer_id, deadline, nonce, intents }
    ├── Signature: Ed25519 detached (tweetnacl)
    └── Publish to solver relay
            │
            ▼
  Poll swap status until SUCCESS (max 5 min)
            │
            ▼
  Destination chain tokens arrive in platform wallet
            │
            ▼
  Chain-specific registration
    ├── ENS: commit → 65s wait → register (2 transactions)
    ├── Base: register with struct (1 transaction)
    ├── Arbitrum: commit → 15s wait → registerWithConfig (2 transactions)
    ├── Solana: Bonfida serialized tx → sign → confirm
    └── NEAR: create_account on "near" registrar
            │
            ▼
  Order status → REGISTERED
  (txHash + swapTxHash stored in database)
```

### How HOT Pay Works in Xchain

HOT Pay is the payment gateway that makes the "pay with any crypto" experience possible. Here is how it integrates:

**Payment URL Generation**

When a user creates an order, the server builds a HOT Pay payment link:
- Fetches the current SOL/USD price from CoinGecko (cached for 60 seconds)
- Converts the domain's USD price to SOL
- Constructs a URL with `item_id` (merchant identifier), `amount` (in native SOL), `memo` (order ID for tracking), and `redirect_url` (callback to the app)

**What Happens When the User Pays**

1. The user opens the HOT Pay widget and pays with any supported token from any supported wallet
2. HOT Pay accepts the user's token and converts it to SOL (the merchant's configured receiving token)
3. HOT Pay deposits the SOL as wSOL (wrapped SOL) into the `intents.near` contract on NEAR Protocol
4. The deposit lands under an implicit NEAR account derived from the merchant's Solana public key (`hex(solana_pubkey_bytes)`)
5. HOT Pay sends a webhook notification to `/api/webhooks/hotpay` with the payment status and NEAR transaction hash

**Payment Verification**

The app verifies payments through two complementary mechanisms:
- **Webhook**: HOT Pay sends a `PAYMENT_STATUS_UPDATE` event. The app validates the payload schema, verifies the payment against the HOT Pay API, and only processes verified payments.
- **Polling**: The order tracking page polls `GET /api/orders/:id` every 3 seconds. The server checks the HOT Pay API at most once every 10 seconds to avoid rate limiting. If a verified payment is found, it triggers registration automatically.

**Why wSOL on intents.near?**

The wSOL on `intents.near` is the starting point for cross-chain swaps via Defuse Protocol. From there, the platform can swap to ETH, NEAR, Base ETH, or Arbitrum ETH using gasless intents — the Defuse solver network handles gas on all destination chains. For Solana name registrations, the merchant's Solana wallet pays directly with native SOL (the wSOL accumulates on intents.near for future swaps).

### Defuse Gasless Intent Flow

The cross-chain swap uses Defuse Protocol's intent-based architecture. No bridging, no manual gas management.

```
intents.near (wSOL balance)
  │
  ▼
Sign intent with Solana keypair (Ed25519)
  ├── standard: "raw_ed25519"
  ├── public_key: "ed25519:<base58 solana address>"
  ├── signature: nacl.sign.detached(payload, secretKey)
  └── payload: { signer_id, verifying_contract, deadline, nonce, intents }
  │
  ▼
Publish to solver relay
  POST https://solver-relay-v2.chaindefuser.com/rpc
  method: "publish_intent"
  │
  ▼
Solver network executes the swap
  (handles gas on destination chain)
  │
  ▼
Tokens arrive on destination chain
  └── Platform wallet receives ETH/NEAR/etc.
```

### Database Schema

```sql
orders
  ├── id (primary key, nanoid)
  ├── domain, tld, chain, years
  ├── price_usd, payment_amount
  ├── status (PENDING_PAYMENT → PAYMENT_CONFIRMED → SWAPPING → REGISTERING → REGISTERED)
  ├── owner_address (user's destination wallet)
  ├── hotpay_trx_hash, swap_tx, registration_tx
  └── created_at, updated_at, paid_at, registered_at

order_events
  ├── order_id (foreign key)
  ├── event_type (status changes, progress updates, errors)
  └── payload (JSON metadata)
```

### Project Structure

```
src/
├── app/                           # Next.js App Router
│   ├── api/
│   │   ├── chat/                  # AI naming agent endpoint
│   │   ├── domains/check/         # Multi-chain availability check
│   │   ├── domains/pricing/       # Pricing information
│   │   ├── orders/                # Order CRUD + payment polling
│   │   └── webhooks/hotpay/       # Payment webhook handler
│   ├── checkout/[orderId]/        # Payment page
│   ├── order/[orderId]/           # Order tracking with live timeline
│   ├── search/                    # Manual search results
│   └── payment/callback/          # HOT Pay redirect handler
│
├── components/
│   ├── chat/                      # AI chat interface
│   ├── search/                    # Domain search and results
│   ├── checkout/                  # Order summary + payment button
│   ├── order/                     # Timeline + status tracking
│   └── ui/                        # Button, Badge, Card, Input, Spinner
│
├── lib/
│   ├── ai/                        # Claude system prompt + tools
│   ├── db/                        # SQLite setup + schema
│   ├── hotpay/                    # Payment URL builder + verification
│   ├── naming/                    # Chain configs, availability checks, pricing
│   ├── registration/              # ENS, Base, Solana, NEAR, Arbitrum modules
│   ├── swap/                      # Defuse 1-Click quotes + intent signing
│   ├── wallets/                   # EVM (viem), Solana, NEAR key management
│   └── utils/                     # Crypto, errors, validation, formatting
│
└── types/                         # TypeScript interfaces
```

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Framework | Next.js 16 (App Router, React 19) |
| Language | TypeScript (strict mode) |
| Styling | Tailwind CSS v4 |
| Database | SQLite via better-sqlite3 |
| AI | Claude Sonnet 4 via Anthropic AI SDK |
| EVM | viem (Ethereum, Base, Arbitrum) |
| Solana | @solana/web3.js + tweetnacl |
| NEAR | @near-js/accounts + @near-js/crypto |
| Payments | HOT Pay (hot-labs.org) |
| Swaps | Defuse Protocol 1-Click API |
| Validation | Zod |

## Getting Started

### Prerequisites

- Node.js 18+
- npm

### Installation

```bash
git clone https://github.com/collinsville22/XChain.git
cd XChain
npm install
```

### Environment Setup

Copy the example environment file and fill in your credentials:

```bash
cp .env.example .env.local
```

| Variable | Description |
|----------|-------------|
| `HOTPAY_ITEM_ID` | Your HOT Pay merchant item ID |
| `HOTPAY_JWT_TOKEN` | JWT token from HOT Pay dashboard for payment verification |
| `MERCHANT_SOL_MNEMONIC` | 12-word mnemonic for the Solana merchant wallet |
| `NEAR_SEED_PHRASE` | 12-word seed phrase for the NEAR merchant wallet |
| `PLATFORM_EVM_PRIVATE_KEY` | Private key (0x-prefixed) for Ethereum, Base, and Arbitrum |
| `ANTHROPIC_API_KEY` | Claude API key for the AI naming agent |
| `DATABASE_PATH` | Path to SQLite database file (default: `./data/xchain.db`) |

### Running

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

### Wallet Setup

The platform uses three wallets that handle registration payments on behalf of users:

1. **Solana wallet** — Derived from `MERCHANT_SOL_MNEMONIC` using BIP44 path `m/44'/501'/0'/0'`. Used for Solana SNS registration and as the signing key for Defuse intents.

2. **EVM wallet** — A single private key (`PLATFORM_EVM_PRIVATE_KEY`) shared across Ethereum, Base, and Arbitrum. Funds arrive via Defuse swaps before each registration.

3. **NEAR wallet** — Derived from `NEAR_SEED_PHRASE`. Used for NEAR account creation. The account ID is resolved via FastNEAR API or falls back to the implicit hex account.

### HOT Pay Setup

1. Create a merchant account on [HOT Pay](https://hot-labs.org/)
2. Create a payment item linked to your Solana wallet address
3. Copy the item ID and JWT token to your `.env.local`
4. The `memo` field in each payment maps to the Xchain order ID, which is how the app tracks which payment belongs to which order

## Pricing

All prices are in USD. A $1.00 processing fee is added to every registration.

| Chain | 5+ chars | 4 chars | 3 chars | 2 chars | 1 char | Period |
|-------|----------|---------|---------|---------|--------|--------|
| Ethereum (.eth) | $8 | $160 | $640 | $640 | $640 | Per year |
| Arbitrum (.arb) | $8 | $160 | $640 | $640 | $640 | Per year |
| Base (.base.eth) | $0.10 | $10 | $100 | $100 | $100 | Per year |
| Solana (.sol) | $20 | $160 | $640 | $700 | $750 | One-time |
| NEAR (.near) | $0.50 | $0.50 | $0.50 | $0.50 | $0.50 | One-time |

## API Reference

### `GET /api/domains/check?names=name.eth,name.sol,...`

Check availability of one or more domain names across chains. Returns an array of results with availability, pricing, and premium status.

### `POST /api/orders`

Create a new registration order. Body: `{ name, chain, ownerAddress }`. Returns the order ID and a HOT Pay payment URL.

### `GET /api/orders/:orderId`

Get order status and event history. Automatically verifies pending payments against the HOT Pay API.

### `POST /api/orders/:orderId/retry`

Retry a failed registration. Only works on orders with status `REGISTRATION_FAILED`.

### `POST /api/webhooks/hotpay`

Receives payment status updates from HOT Pay. Validates the payload, verifies the payment, and triggers the registration pipeline.

### `POST /api/chat`

Streaming AI chat endpoint. Claude suggests domain names and checks availability in real time using the `checkDomains` tool.

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE) for details.
