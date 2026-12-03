# Receive-only WhatsApp leads with Baileys

**Active integration:** Baileys runs on Linux. Vercel deploys the signed bridge and email delivery; Meta source is dormant and excluded.

The Baileys worker receives **direct text messages, one lead per message**. It does not send WhatsApp text, buttons, reactions, media, or confirmation/edit prompts. Its only volunteer-facing WhatsApp action is a read receipt after Vercel explicitly confirms the lead was saved.

```mermaid
sequenceDiagram
    participant W as Volunteer
    participant B as Linux Baileys worker
    participant V as Vercel API
    participant S as Google Sheets
    W->>B: Direct text lead
    B->>B: Persist in local queue
    B->>V: Signed POST /api/whatsapp/bridge (ingest)
    V->>S: Commit lead + processing receipt atomically
    S-->>V: Success
    V-->>B: saved: true + matching message ID
    B->>W: Read receipt (blue tick)
    B->>V: Signed POST (email)
    V->>W: Gmail confirmation email
```

## Standalone test without the application

To test WhatsApp reception alone, stop the application worker if it is running and use:

```bash
cd /home/saurabh/DevEnv/aolf.club
pnpm install --frozen-lockfile
pnpm whatsapp:install
pnpm whatsapp:standalone
```

No `.env.local`, Vercel URL, shared secret, Google Sheets, or Gmail configuration is needed. Scan the QR code using the receiving phone's **WhatsApp → Linked Devices → Link a Device**. Once the terminal says `Connected`, send a new direct text message from a different WhatsApp account to that receiving number. The sender identifier, name, message ID, timestamp, and text print as JSON in the terminal. A sender identifier ending in `@lid` is a WhatsApp identifier rather than a phone number.

The test sends no replies or read receipts, and makes no application or email calls. Groups, media, and own messages are ignored. Messages need not follow a lead format. Terminal output contains the incoming text, so use a simple test message such as `Hello test`.

Press Ctrl+C to stop. The separate session is retained under `.whatsapp-baileys/standalone/auth/`, so restarting normally does not require scanning again. Linking this test does not configure the application worker. `pnpm whatsapp:standalone --check` only checks that the dependencies load; it does not connect to WhatsApp.

Both receivers fetch the current WhatsApp protocol version using Baileys' version helper when creating a socket, including on reconnect. They need HTTPS access to `raw.githubusercontent.com` as well as WhatsApp. The bundled protocol version can become outdated and cause a `405` rejection before any QR code is generated. If the version lookup fails, the receiver stops with a network hint rather than retrying that outdated fallback. Connection failures include a status code. The standalone test stops after five transient retries; the application worker retries transient connection failures with a capped delay. An expected `515` pairing restart creates a new socket immediately without consuming that retry budget.

## 1. Configure Vercel

Keep the existing Google Sheets service account, spreadsheet IDs, and session settings. Add these **server-side** environment variables to the intended Vercel environment:

```dotenv
WHATSAPP_BRIDGE_SECRET=YOUR_RANDOM_SECRET
APP_DATA_MODE=sheets
GMAIL_USER=aolnagawara@gmail.com
GMAIL_APP_PASSWORD=YOUR_GOOGLE_APP_PASSWORD
```

Generate a random secret locally using `openssl rand -hex 32`. Use the same secret on Vercel and in the worker. Do not put it in a `VITE_` variable, source control, URLs, or chat messages.

For `aolnagawara@gmail.com`, enable 2-Step Verification and create an [App Password](https://support.google.com/accounts/answer/185833) for AOLF Connect. Use that 16-character password, **not the account's ordinary password**. Spaces in the displayed app password are accepted and removed. If Google does not offer App Passwords for this account, this SMTP configuration will need a different authentication method before email can work. The existing Google sign-in credentials and Sheets service account do not authorize sending Gmail.

Deploy the updated application to Vercel after configuring these variables. Deployment is a separate step; editing this repository does not update the live endpoint. No Gmail credentials are required on the worker machine. Vercel connects to Gmail over TLS on port 465.

Use Vercel Fluid Compute for this deployment. `vercel.json` configures the shared WhatsApp function with a 120-second limit, within the current Fluid Compute Hobby limit. The public `/api/whatsapp/bridge` URL rewrites to the existing WhatsApp function, preserving the repository's six-function budget. See [Vercel duration configuration](https://vercel.com/docs/functions/configuring-functions/duration).

The bridge creates a hidden `WhatsAppInbox` tab in the **data spreadsheet** on first use. It inherits that spreadsheet's access permissions; hiding is not a separate access restriction. It records message identity, outcome, original message/metadata, parsed lead details, and email status. Do not delete, sort independently during processing, or edit its rows. Restrict spreadsheet access appropriately because it contains lead information. The service account needs Editor access. The `Leads` tab must remain distinct from `WhatsAppInbox`.

Ensure each volunteer has the correct `email`, `name`, `mobile`, and `lid` in `AllowedUsers`. Leave `lid` empty initially; the app adds this column to an existing sheet on the first successful identity binding if needed. Store full identifiers as text, such as `193376674648304@lid`, never as spreadsheet numbers. The service account needs Editor access to the access spreadsheet as well as the data spreadsheet. If you customized `allowedUsersRange`, make sure it includes the new column (the default `AllowedUsers!A:Z` does).

Vercel identifies the volunteer in this order:

1. An exact stored LID, ignoring a device suffix such as `:2`.
2. A unique registered phone number, if WhatsApp supplies one.
3. A unique exact full-name match against the incoming WhatsApp **sender display name**, not the lead's name in the message text. Names are normalized with Unicode NFKC, lowercase, and collapsed whitespace. There is no partial-name, initials, accent removal, punctuation removal, or fuzzy matching.

The selected volunteer's LID is stored or updated before a save can be acknowledged. Future messages can match by LID even if the display name changes or no phone mapping is available. Duplicate names, duplicate LIDs/phone numbers, conflicting LID and phone matches, and invalid volunteer email addresses are left unmatched with no automatic reassignment or blue tick. Use distinct full profile names matching the sheet; for duplicates, enter the correct LID manually or use a phone match.

**Name-only binding is explicitly enabled at the owner's request. WhatsApp display names are user-controlled and can be copied; a unique name match does not verify identity.** An unknown sender using a volunteer's exact full name can acquire that volunteer's mapping, including replacing an existing LID. Keep this risk in mind when deciding who may submit leads or receive email. The standalone command still prints messages only and never accesses `AllowedUsers`.

LIDs are per-user identifiers, not per group, according to [Baileys' v7 migration guide](https://baileys.wiki/migration/v7). Treat them as stable account identifiers rather than a lifetime guarantee: [LID refreshes following account-identity changes have been reported upstream](https://github.com/WhiskeySockets/Baileys/issues/2662). The full-name fallback can replace an obsolete LID under the matching policy above. This does not change the existing Google email sign-in rules.

Email recipients are looked up on Vercel. Existing Indian mobile normalization and lead merge rules are retained: an existing mobile is updated, its assignee and campaign are preserved, and a new lead is assigned to the submitting volunteer and matching monthly Leads campaign. Defaults are HP, Hot, and the original message's month in Asia/Kolkata. A missing or ambiguous campaign is rejected by email.

## Volunteer LID registration

Once the API is deployed and the app-connected worker is running, a volunteer can send either command to the receiving WhatsApp number:

```text
REGISTER
REGISTER Saurabh Jain
```

`REGISTER` uses the sender's WhatsApp display name when a LID/phone match is not already known. `REGISTER Full Name` supplies the exact full name in `AllowedUsers` when the profile uses a nickname. Commands are case-insensitive; `/register` is also accepted. The volunteer must already have an `AllowedUsers` entry with a valid email. Unknown or ambiguous names do not create new volunteers. A requested name that conflicts with an existing LID/phone match is not reassigned.

A successful command saves the LID, records a deduplicated registration receipt, sends the blue tick after Vercel confirms the sheet update, and queues a registration confirmation email. It does **not** create or update a lead and does not require a monthly Leads campaign. No WhatsApp text response is sent. If a phone-addressed message has no LID attached, the worker first attempts Baileys' phone-to-LID lookup. Registration is not acknowledged as successful if no LID is available; an identified volunteer receives a retry explanation by email.

The existing automatic name/phone fallback on lead messages remains enabled. Clearing a `lid` cell therefore does not revoke eligibility: a later registration or lead can bind it again. Remove the volunteer's entire `AllowedUsers` row to remove that volunteer's eligibility. As requested, there is no OTP or approval step; someone who knows another eligible volunteer's name could impersonate them, so this is not a strong identity-verification or attacker-blocking mechanism. The standalone test continues to print registration commands only and makes no sheet changes.

Deploy the updated API and restart the app-connected worker together, since registration introduces an explicit `registered` acknowledgement alongside ordinary lead-save acknowledgements.

## 2. Install locally on Linux

Use Node.js **22.12 or newer** and pnpm **12** (the repository was verified with Node 22.14 and pnpm 12). Baileys is isolated from the website dependencies and pinned to `baileys@7.0.0`; install both sets of dependencies:

```bash
cd /home/saurabh/DevEnv/aolf.club
pnpm install --frozen-lockfile
pnpm whatsapp:install
cp integrations/whatsapp-baileys/.env.example integrations/whatsapp-baileys/.env.local
chmod 600 integrations/whatsapp-baileys/.env.local
```

Edit `integrations/whatsapp-baileys/.env.local`:

```dotenv
WHATSAPP_BRIDGE_URL=https://YOUR-DOMAIN/api/whatsapp/bridge
WHATSAPP_BRIDGE_SECRET=THE_SAME_SECRET_AS_VERCEL
BAILEYS_STATE_DIR=.whatsapp-baileys
BAILEYS_PAIRING_PHONE=
```

Use the final HTTPS endpoint, not a redirecting hostname. For testing a locally running Vercel API, HTTP is allowed only on localhost. `pnpm dev` runs the frontend and does **not** start the Vercel API.

```bash
pnpm whatsapp:check
pnpm typecheck:whatsapp
pnpm whatsapp:start
```

`whatsapp:check` validates local configuration and package loading without connecting to WhatsApp or sending email. It does not validate Vercel credentials or Gmail delivery.

If it reports `WHATSAPP_BRIDGE_URL is missing or empty`, create and edit `integrations/whatsapp-baileys/.env.local` using the steps above. The worker reads this file relative to its source directory, even when launched from another directory; it does not read the repository root's `.env` or `.env.local`. Exported shell variables override file values, including empty values. Replace `YOUR-DOMAIN` and the example secret before running the check. Configuration errors show setup instructions without printing the supplied URL or secret.

When a QR code appears, open WhatsApp on the dedicated receiving account's phone, then **Linked Devices → Link a Device**, and scan it. Alternatively, set `BAILEYS_PAIRING_PHONE` to the receiving number in international digits, such as `918884560660`, and use the displayed pairing code. QR and pairing codes are authentication credentials; do not share terminal captures containing them.

The receiving number must be available in a WhatsApp phone app that supports Linked Devices. If the existing number is registered only with Meta Cloud API, verify its migration/coexistence eligibility separately before changing that registration. This implementation does not change Meta account registrations.

Enable **Settings → Privacy → Read receipts** on the receiving account. The worker waits rather than completing read acknowledgements while this setting is disabled. The sender's privacy settings can also affect whether blue ticks appear. Avoid manually opening the receiving chat on another linked device before processing, because that device can send read receipts independently.

Keep this process running and Linux awake with internet access. No inbound port, public IP, tunnel, or local HTTP server is required. Use Ctrl+C to stop; this preserves the linked session. Never run a second worker against the same deployment, even with another state directory. The local directory lock prevents two workers sharing one state folder.

## 3. Verify the flow

From a phone listed in `AllowedUsers`, send a message using a month for which exactly one Leads campaign exists:

```text
Sandip 9988776655 HP Hot Nov Call tomorrow
```

Check that:

1. The lead is created/updated in Sheets before the worker logs `read_receipt_sent`.
2. There is no WhatsApp reply, button, reaction, or other message from the receiver.
3. The submitting volunteer receives a confirmation from `aolnagawara@gmail.com` with the saved details.
4. Sending invalid lead text produces an error email and no worker read receipt.
5. A temporary Gmail failure leaves email pending while a successfully saved lead can still be marked read. After configuration is corrected, any remaining email attempts retry without saving the lead again. After three failed attempts, automatic email delivery stops.

Groups, status broadcasts, newsletters, own messages, media captions, audio, documents, contacts, edits, and reactions are ignored. Messages before the first worker start are not imported. Offline deliveries after that start can be processed on reconnection if WhatsApp still delivers them. Deleted/expired messages or events not delivered by WhatsApp cannot be recovered by this worker. Text over 12,000 characters is rejected by email; its receipt retains a truncated excerpt and the full payload hash.

## 4. Retries and persistence

- `.whatsapp-baileys/auth/` contains the linked device's credentials and Signal keys. It is sensitive and must persist across restarts.
- `.whatsapp-baileys/queue/` contains durable pending work, a first-start timestamp, a cooldown for uncertain HTTP requests, and compact completed-message markers. Pending files are written atomically and synchronized to disk. Completed markers discard local lead text and phone information.
- A lead write and its Vercel receipt are one atomic Sheets `spreadsheets.batchUpdate`. If the response is lost after commit, the next submission returns the stored receipt. Reusing the same account/chat/message ID with changed data is rejected.
- The worker serializes ingestion. Before calling Vercel, it persists a 150-second cooldown. A valid receipt clears it; a network/storage error retains it across restarts. Vercel's function limit is 120 seconds, and the HTTP client timeout is 135 seconds. Keep these values coordinated if changing them.
- Read-receipt failures retry without saving the lead again. Email is a separate authenticated Vercel action, with at most **three total requests per message** (the first attempt plus two retries). Attempts are persisted before each request and survive worker restarts. After the third failure, the worker logs `email_retry_limit_reached` and stops automatic email retries. Existing queued emails with three or more prior attempts stop without another request. This does not stop lead saves or read-receipt retries. The Sheets inbox can still show the email as pending; the worker retains `emailFailed` and the attempt count in its local completion marker. Fixing Gmail settings later does not automatically resend exhausted emails. The worker must remain running for retries, including email retries; no Vercel cron or background promise is used.
- Senders without a stored LID, phone match, or unique full-name match are ignored without a read receipt or email. Unresolved LIDs are sent to Vercel for sheet matching rather than waiting indefinitely for a phone mapping. LID digits are never interpreted as phone numbers. The queued envelope is frozen before its first HTTP submission, so later phone-mapping updates cannot change the payload of a retry after an uncertain save.
- Gmail acceptance is recorded as `sent`; it does not guarantee inbox delivery. SMTP is at-least-once: if Gmail accepts an email and the process fails before Sheets records `sent`, a retry may deliver a duplicate. A stable email Message-ID reduces duplication but cannot guarantee exactly-once delivery.

**Single-worker assumption:** Sheets has no unique-key transaction constraint. Durable receipts and the uncertainty cooldown support one worker, not distributed concurrent writers. Do not run local and Oracle workers simultaneously or send concurrent manual ingestion requests. Lead-row sorting/deletion or edits by another system during a read/write cycle also remain subject to the existing Sheets concurrency limitations. If distributed ingestion is needed later, use a transactional inbox/lock service.

Do not delete the queue or inbox to fix a connection problem: that removes retry/deduplication state. Normal logs contain event names and abbreviated receipt hashes, without message text, phone numbers, emails, or secrets. QR/pairing output is shown only while linking.

## 5. Start automatically with systemd (optional)

An example unit is provided at `integrations/whatsapp-baileys/aolf-whatsapp.service.example`. First complete interactive pairing. Then copy the example to `~/.config/systemd/user/aolf-whatsapp.service`, update `WorkingDirectory`, and replace `/absolute/path/to/node` with the output of `command -v node`.

```bash
mkdir -p ~/.config/systemd/user
cp integrations/whatsapp-baileys/aolf-whatsapp.service.example ~/.config/systemd/user/aolf-whatsapp.service
# Edit the copied file before enabling it.
systemctl --user daemon-reload
systemctl --user enable --now aolf-whatsapp.service
journalctl --user -u aolf-whatsapp.service -f
```

For startup without an active login, an administrator can enable lingering with `sudo loginctl enable-linger "$USER"`. If the service says the session requires attention, stop it, run the worker interactively, and relink as appropriate. Reset only `auth/` after logout; retain `queue/` and the inbox. Logs retained by systemd may contain a QR/pairing code if pairing occurs under the service.

## 6. Move to an Oracle VM later

Before a production VM deployment, replace the development `useMultiFileAuthState` helper with a database-backed `AuthenticationState`. This remains a local-testing implementation of auth persistence; Baileys explicitly advises against the file helper in production. A production store must persist both credentials and Signal keys before writes resolve, use `BufferJSON` for binary values, and preserve LID mappings. See [Baileys session-management guidance](https://baileys.wiki/authentication/session-management). The lead queue and Sheets inbox solve different persistence requirements and do not replace that auth store.

Use the same repository and runtime requirements on the VM. Stop the local worker **before** copying anything. Copy `.env.local` and the entire `.whatsapp-baileys/` directory securely, preserving permissions. Do not copy `node_modules` or the sibling `.whatsapp-baileys.lock/` directory. Run `pnpm install --frozen-lockfile` and `pnpm whatsapp:install` on the destination architecture, then start the worker there. If WhatsApp asks to relink, pair again; keep the copied queue.

Use a persistent disk and the systemd service with the VM's paths. The worker requires outbound HTTPS/WebSocket access; email still originates from Vercel. The API URL, shared secret, and Vercel data remain the same. Do not restart the local receiver while the VM receiver is active. Oracle tenancy capacity/free-tier allocation and VM provisioning are outside this code change.

## 7. Dormant Meta integration

The previous Meta handler, signature verification, parser, Confirm/Edit flow, environment example, and regression tests are preserved under `integrations/whatsapp-meta/`. Production code never imports them. Both `vercel.json` function exclusions and `.vercelignore` exclude the entire `integrations/` directory, including the Linux worker itself. Only `api/_lib/whatsapp/` and `shared/whatsapp/` are needed by Vercel.

The active endpoint is always the Baileys bridge. Old `META_*`, `WHATSAPP_PROVIDER`, and `WHATSAPP_PENDING_TTL_SECONDS` settings are unused and can be removed. An unsigned Meta POST is rejected, and a Meta GET challenge cannot verify this endpoint. Returning to Meta requires a deliberate source change, checks, and redeployment, rather than a provider flag.

## Upstream recommendation review — December 2, 2026

Reviewed the [official example at commit 74af8ee](https://github.com/WhiskeySockets/Baileys/blob/74af8eeee102e088d55bef3d1e181a8e548bcf32/Example/example.ts), [socket configuration](https://baileys.wiki/concepts/socket-config), and [pairing-code guidance](https://baileys.wiki/authentication/pairing-code). Both entry points now use `socketRuntime.ts` to keep connection policy consistent. Baileys is pinned to 7.0.0; package upgrades remain explicit rather than installing master automatically.

| Guidance            | Implementation                                                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Version selection   | Resolve a verified current protocol version before each socket; reject an unsuccessful helper fallback.                                                       |
| Signal key caching  | Wrap the persistent key store once; reuse its cache across reconnects.                                                                                        |
| Retry counters      | Keep a TTL-backed cache outside connection creation; retain counts across socket restarts; close caches on shutdown.                                          |
| Credential changes  | Serialize and await credential writes before reconnecting; retain the linked session on shutdown.                                                             |
| Pairing             | Render QR from connection events; request a code only when QR readiness is signaled and the device is unregistered. Reset the request guard for a new socket. |
| Disconnect handling | Restart on 515; back off on transient failures; stop on terminal session errors without automatically deleting auth data.                                     |
| Message batches     | Iterate every message; preserve the app's offline-delivery queue and standalone's live-message filter.                                                        |
| v7 identities       | Accept PN and LID chat IDs; use explicit phone metadata/mappings, never LID digits, to identify a volunteer or receiving account.                             |

The example also demonstrates optional sending, polls, link previews, groups, profile queries, history commands, and trace logging. Those features are outside this receive-only integration. `getMessage` deliberately returns `undefined`: this receiver has no outbound messages or polls to recover, and returning demo text or an incoming lead could cause a resend. Incoming lead text remains in the application queue, not an outbound resend store. Link-preview uploads and raw protocol trace logging stay disabled. Event-specific `.on` subscriptions are supported by Baileys; using `.ev.process` is an alternative batching API, not a requirement to enable unrelated events.

Local file auth is the explicit remaining production limitation described above. This review does not claim a database-backed auth store has already been implemented or that future upstream changes are automatically covered. After upgrading this checkout, stop the old receiver, run `pnpm whatsapp:install`, and restart it; retain the existing auth and queue directories.

## Switching this installation from Meta

1. Configure the Vercel bridge secret and Gmail variables listed above, retaining the existing Google and Sheets settings.
2. Deploy this checkout. No Meta handler is bundled. The public bridge is `/api/whatsapp/bridge`, rewritten to the existing WhatsApp function to keep six functions.
3. Install the worker with `pnpm whatsapp:install`; existing auth and queue directories are preserved.
4. Configure the worker `.env.local`, check it, and run `pnpm whatsapp:start`.
5. Link the receiving phone and send a new direct text from a volunteer listed in AllowedUsers.

The phone must already work in the WhatsApp phone app; this change does not release a number from Meta or remove account restrictions. The standalone test is independent of Vercel and does not save leads. Do not run it as the production receiver.

Verification: `pnpm test` covers the deployed bridge and deployment isolation; `pnpm test:whatsapp` covers the Linux receiver; `pnpm test:meta` covers dormant Meta behavior. No test sends real WhatsApp messages or email.
