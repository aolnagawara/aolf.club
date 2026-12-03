# Active Baileys integration

The Linux worker receives direct text messages and forwards signed requests to `https://aolf.club/api/whatsapp/bridge`. Vercel automatically saves valid leads, then acknowledges the commit. Only after that acknowledgement does the worker send a read receipt. No WhatsApp text, mobile-number summaries, Confirm/Edit prompts, or other replies are sent. Vercel emails the submitting volunteer through Gmail, with separate retries for email failures.

Start with [SETUP.md](SETUP.md) for Vercel configuration, local pairing, LID matching/registration, retries, and systemd/Oracle migration notes.

## Quick start

```bash
cd /home/saurabh/DevEnv/aolf.club
pnpm install --frozen-lockfile
pnpm whatsapp:install
cp integrations/whatsapp-baileys/.env.example integrations/whatsapp-baileys/.env.local
chmod 600 integrations/whatsapp-baileys/.env.local
```

Edit the worker file with the deployed bridge URL and the same secret configured in Vercel. Then:

```bash
pnpm whatsapp:check
pnpm whatsapp:start
```

Scan the QR using the receiving phone: WhatsApp → Linked Devices → Link a Device. The number must be usable in the phone app first; this worker does not release Meta registrations.

`pnpm whatsapp:standalone` remains a separate local print-only test, with no app calls, saves, read receipts or emails.

## Deployment separation

- `api/_lib/whatsapp/`: active Vercel bridge, automatic lead saves, volunteer identity matching, and Gmail delivery.
- `shared/whatsapp/`: request/response validation, LID/registration parsing, and HMAC signing shared with the worker.
- This directory: local receiver only, using its own package and lockfile. Baileys and session credentials are not deployed to Vercel.
- `integrations/whatsapp-meta/`: dormant Meta implementation, excluded from production uploads and bundles. Environment variables cannot enable it.

Only the backend's Nodemailer dependency is installed with the website; Baileys is installed explicitly with `pnpm whatsapp:install`. Worker state under `.whatsapp-baileys/` stays ignored by Git. Exactly one connected worker must run at a time.
