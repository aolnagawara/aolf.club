# Dormant Meta WhatsApp integration

Meta Cloud API code and its tests are retained here for future use. No production route imports this directory. It is excluded from Vercel CLI uploads and function bundles. Neither META_* credentials nor WHATSAPP_PROVIDER can enable it.

- `webhook.ts`: previous Meta handler with signature verification and Confirm/Edit replies.
- `server/`: preserved Meta parser, lead service, pending confirmations, token signing and configuration.
- `tests/`: preserved regression tests; run `pnpm test:meta` from the repository root.
- `.env.example`: historical Meta configuration; do not configure these for Baileys.

Restoring Meta requires an intentional source/routing change, tests, and deployment. These snapshots can share general app helpers, but must never be imported from production code while Baileys is active.
