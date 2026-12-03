# AOLF Connect — Fresh Installation Guide

This README is only for setting up a **new AOLF Connect installation on Vercel**.

**Active WhatsApp integration: Baileys.** The receive-only Linux worker forwards messages to an authenticated Vercel bridge. Valid leads save automatically; only then does the worker send a blue tick. Confirmations and validation errors go by email. [Linux setup and Vercel configuration](integrations/whatsapp-baileys/SETUP.md). [Meta is dormant](integrations/whatsapp-meta/README.md), excluded from production functions and CLI uploads, and cannot be activated by environment variables.

AOLF Connect uses:

- **GitHub** for the application source code
- **Vercel** for hosting the website and backend
- **Vercel Blob** for course activity images
- **Google OAuth** for volunteer sign-in
- **Google Sheets** for application data
- **Baileys on Linux** for WhatsApp reception, with Vercel saving leads and sending Gmail confirmations

---

## 1. Prerequisites

Before starting, prepare the following accounts:

- GitHub account
- Vercel account
- Google account
- A Linux machine with Node.js 22.12+ for the Baileys receiver
- A WhatsApp phone account with Linked Devices available

### Recommended ownership

For an organization or community installation, it is best to use:

- a **dedicated organization email address**
- a **dedicated WhatsApp phone number**

Use organization-controlled email and WhatsApp accounts so another administrator can take over later.

### Dedicated WhatsApp number

A **dedicated WhatsApp number is required** for this setup.

Do not use a volunteer's normal personal WhatsApp number.

The dedicated number should remain under the control of the organization so that the setup can be handed over later if administrators or volunteers change.

The receiving number must work in the WhatsApp phone app and support Linked Devices. The worker does not change Meta registrations or release a number locked in an API account.

---

## 2. Architecture

```mermaid
flowchart TD
    U[Volunteer / Website User]
    W[WhatsApp Volunteer]
    V[Vercel<br/>AOLF Connect Website + API]
    G[Google OAuth<br/>Volunteer Sign-in]
    S[Google Sheets<br/>Campaigns / Leads / Members / Activities / CourseTemplates / ShortUrls / Config / AllowedUsers]
    M[Linux Baileys worker]

    U -->|Open website / Seva workspace| V
    V -->|Sign in| G
    G -->|Verified identity| V
    V <-->|Read / update data| S

    W -->|Send lead message| M
    M -->|Signed REST request| V
    V -->|Save lead and processing receipt| S
    V -->|Saved acknowledgement| M
    M -->|Blue tick after save| W
    V -->|Gmail confirmation| W
```

In simple terms:

**Vercel runs the website, lead bridge, and email delivery. The persistent WhatsApp connection runs on Linux. Google Sheets stores leads, volunteer LIDs, and processing receipts.**

---

## 3. Prepare the GitHub repository

Open the AOLF Connect repository:

```text
https://github.com/aolnagawara/aolf.club
```

If this is a new independent installation, use **Fork** in GitHub so the new installation has its own copy of the code.

If you already own and manage the repository, you can continue using it directly.

You do not need to download the source code to your computer.

Vercel will deploy directly from GitHub.

---

## 4. Create the Google Sheet

The easiest setup is to use **one Google spreadsheet** for everything.

In the GitHub repository, locate:

```text
docs/templates/aolf-sheets-template.xlsx
```

Download that Excel template from GitHub.

Then:

1. Open Google Drive.
2. Upload `aolf-sheets-template.xlsx`.
3. Open it using Google Sheets.
4. Save/convert it as a Google Sheet if required.

The spreadsheet should contain these tabs:

- `Campaigns`
- `Leads`
- `Members`
- `Activities`
- `CourseTemplates`
- `ShortUrls`
- `Config`
- `AllowedUsers`

### Add the first volunteer

Open the `AllowedUsers` tab.

The header is:

```text
email,name,mobile
```

Add the Google email address of the first volunteer who should be allowed to sign in.

At minimum, enter the volunteer's email address.

### Activities tab

Installations need `Activities`, `CourseTemplates`, and `ShortUrls` tabs. Run `pnpm run sheets:doctor:fix` or add them by hand.

`Activities` header:

```text
id,activityType,courseType,programCode,title,whatsappTemplate,imageFileId,imageMimeType,isActive,createdAt,updatedAt,createdBy,updatedBy
```

For existing installations, update the `Activities` header from the old `pamphletFileId,pamphletMimeType` columns to `imageFileId,imageMimeType`. You can do this manually in Google Sheets or run:

```bash
pnpm run sheets:doctor:fix
```

`CourseTemplates` header:

```text
courseType,template
```

### ShortUrls tab

The `ShortUrls` tab powers links like:

```text
https://aolf.club/go/tu/rp
```

`ShortUrls` header:

```text
slug,destinationUrl,isActive
```

Example rows:

```text
tu/rp,https://example.com/full-registration-link,true
hp,https://example.com/happiness-program,true
```

The `slug` is the part after `/go/`. It may include `/`, such as `tu/rp`. `destinationUrl` must start with `http://` or `https://`. Set `isActive` to `false` to disable a short link without deleting the row.

Activity Management stores Course and Event activities for preformatted WhatsApp text messages. Course rows use `courseType` and optional IP `programCode`; Event rows use `title` as the event name. Dates, time, venue, and registration belong in the WhatsApp template. `/courses` displays every active Course activity as a tab, including the uploaded high-resolution activity image. Program-specific links such as `/courses?program=ip-j` open the same page with the matching tab selected. Deleting a Course activity also deletes its Vercel Blob image files.

Images are uploaded from Activity Management (JPEG, PNG, or WebP, under 3 MB). They are stored in a **public Vercel Blob** store. When a Seva workspace user opens WhatsApp for a matching activity, the app sends only the text message and attempts to copy the associated image to the clipboard so it can be pasted after the text is sent. A separate image-share button is always visible next to the WhatsApp action and uses the native share sheet when available.

The `Config` tab should include `centerWhatsappNumber` in international format without `+`, such as `918884560660`. The public website uses this number for its WhatsApp links.

### Save the Spreadsheet ID

The Google Sheet URL looks similar to:

```text
https://docs.google.com/spreadsheets/d/SPREADSHEET_ID/edit
```

Copy the value between `/d/` and `/edit`.

You will later save this in Vercel as:

```text
GOOGLE_SHEETS_DATA_SPREADSHEET_ID
```

---

## 5. Create the Google Cloud project

1. Open Google Cloud Console.
2. Create a new project for AOLF Connect.
3. Open **APIs & Services → Library**.
4. Search for **Google Sheets API**.
5. Enable it.

It is recommended that the Google Cloud project is owned by the dedicated organization Google account rather than a volunteer's personal account.

---

## 6. Create the Google Service Account

The Service Account allows the AOLF Connect backend on Vercel to read and update Google Sheets.

1. In Google Cloud Console, open **IAM & Admin → Service Accounts**.
2. Click **Create Service Account**.
3. Give it a recognizable name such as:

```text
aolf-connect
```

4. Open the newly created Service Account.
5. Open **Keys**.
6. Choose **Add Key → Create new key**.
7. Select **JSON**.
8. Download the JSON file and keep it private.

Inside the JSON file you need two values:

```text
client_email
private_key
```

They will become:

```text
GOOGLE_SERVICE_ACCOUNT_EMAIL
GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY
```

> Never upload this JSON file or the private key to GitHub.

### Share the Google Sheet

Return to the Google Sheet.

1. Click **Share**.
2. Paste the Service Account `client_email`.
3. Give it **Editor** access.

Without this sharing permission, Vercel will not be able to read or update the Sheet.

---

## 7. Configure Google sign-in

Google OAuth is used to identify the volunteer signing in to the private `/seva` workspace.

AOLF Connect only needs basic identity information such as:

- name
- email
- Google profile identity

### Create the OAuth client

1. In the same Google Cloud project, open **Google Auth Platform**.
2. Configure the app information.
3. Configure the audience appropriate for your users.
4. Create an **OAuth Client ID**.
5. Choose **Web application**.
6. Add your production callback URL:

```text
https://YOUR-DOMAIN/api/auth/callback
```

For example:

```text
https://aolf.club/api/auth/callback
```

Save these two values:

```text
GOOGLE_CLIENT_ID
GOOGLE_CLIENT_SECRET
```

You will add them to Vercel later.

### Important: OAuth branding

**OAuth brand verification is not a must just to set up and test the application with a limited group of users.**

Do not add unnecessary Google API permissions.

AOLF Connect should use only the basic identity permissions it needs.

If you later make the OAuth application broadly public, Google's current production or brand-verification requirements may apply.

Keep the following information accurate:

- application name
- support email
- homepage
- privacy policy
- terms
- authorized domain

---

## 8. Prepare the Baileys receiver

Use a receiving number that works in the WhatsApp phone app. The worker runs on your local Linux machine; Vercel runs only the authenticated REST bridge, Google Sheets writes, and Gmail delivery.

Follow [the complete Baileys setup guide](integrations/whatsapp-baileys/SETUP.md). Configure the shared secret and Gmail App Password on Vercel, deploy the API, then configure and pair the Linux worker. No `META_*` credentials or Meta webhook subscriptions are used.

The Meta implementation is preserved under `integrations/whatsapp-meta/` and excluded from Vercel. Switching back requires source and deployment changes; `WHATSAPP_PROVIDER` has no effect.

---

## 9. Create the Vercel project

1. Sign in to Vercel.
2. Click **Add New → Project**.
3. Connect GitHub if it is not already connected.
4. Select the AOLF Connect repository or your fork.
5. Import the project.

Vercel should detect the project from the repository.

Do not deploy permanently until the environment variables below are added.

---

## 10. Add the Vercel environment variables

In Vercel:

1. Open the AOLF Connect project.
2. Open **Settings → Environment Variables**.
3. Add the following values.

### Application mode

```text
VITE_APP_MODE=api
APP_DATA_MODE=sheets
```

### Google OAuth

```text
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_REDIRECT_URI=https://YOUR-DOMAIN/api/auth/callback
```

### Session

Create a long random value of at least 32 characters for `SESSION_SECRET`.

```text
SESSION_SECRET=
SESSION_COOKIE_NAME=aolf_session
```

Do not reuse your Google, Meta, Facebook, or email password.

### Google Sheets

```text
GOOGLE_SHEETS_DATA_SPREADSHEET_ID=
GOOGLE_SERVICE_ACCOUNT_EMAIL=
GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY=
```

For the recommended single-spreadsheet installation, leave this unset:

```text
GOOGLE_SHEETS_ACCESS_SPREADSHEET_ID
```

### Vercel Blob (course images)

In the Vercel project:

1. Open **Storage**.
2. Create a **Blob** store.
3. Set access to **Public** so `/courses` can display uploaded activity images.
4. Connect the store to **Production** (and Preview if you use it).
5. Confirm this environment variable was added:

```text
BLOB_READ_WRITE_TOKEN=
```

If you create an activity without an image, Blob is not used. Uploading an image requires this token.

### WhatsApp / Baileys bridge

```text
WHATSAPP_BRIDGE_SECRET=
GMAIL_USER=aolnagawara@gmail.com
GMAIL_APP_PASSWORD=
```

Generate the secret with `openssl rand -hex 32`; use the identical value in the worker. Gmail needs an App Password. Keep `APP_DATA_MODE=sheets`. Remove unused `META_*`, `WHATSAPP_PROVIDER`, and `WHATSAPP_PENDING_TTL_SECONDS` values from Vercel to avoid confusion; stale values cannot enable Meta.

### Service Account private key

Paste the complete Google Service Account private key.

It begins and ends similar to:

```text
-----BEGIN PRIVATE KEY-----
...
-----END PRIVATE KEY-----
```

If the environment-variable screen stores it as one line, preserve the line breaks using `\n`.

---

## 11. Connect the domain in Vercel

1. Open the Vercel project.
2. Open **Settings → Domains**.
3. Add your domain.
4. Follow the DNS instructions shown by Vercel.
5. Wait until Vercel confirms that the domain is correctly configured.

Once the final domain works, update/check:

### Google callback

```text
https://YOUR-DOMAIN/api/auth/callback
```

This exact URL must be configured in:

- Google Cloud OAuth Client
- `GOOGLE_REDIRECT_URI` in Vercel

### WhatsApp bridge

The Linux worker forwards messages to:

```text
https://YOUR-DOMAIN/api/whatsapp/bridge
```

---

## 12. Configure the Linux WhatsApp worker

After deploying the Vercel environment variables, follow [SETUP.md](integrations/whatsapp-baileys/SETUP.md) to install the isolated worker dependencies and create `integrations/whatsapp-baileys/.env.local`:

```dotenv
WHATSAPP_BRIDGE_URL=https://YOUR-DOMAIN/api/whatsapp/bridge
WHATSAPP_BRIDGE_SECRET=THE_SAME_SECRET_AS_VERCEL
```

Run `pnpm whatsapp:check`, then `pnpm whatsapp:start`, and link the receiving phone by scanning the terminal QR code. Keep exactly one connected worker running. A volunteer may send `REGISTER` or `REGISTER Full Name` to bind their LID to an existing AllowedUsers entry. No WhatsApp text replies are sent.

---

## 13. Deploy on Vercel

After all environment variables are configured:

1. Open **Deployments** in Vercel.
2. Redeploy the latest version.
3. Wait until the production deployment shows:

```text
Ready
```

No local build or local testing is required.

If Vercel reports a deployment error, open that deployment and read the build/function logs.

If the log says **No more than 12 Serverless Functions can be added to a Deployment on the Hobby plan**, this repo stays at or below 12 API entry files by combining course update/delete and image serving into existing routes. Redeploy this revision. Do not add a new file under `api/` (outside `_lib`) without folding it into an existing handler.

---

## 14. Test the live installation

All testing should be done on the Vercel production URL.

### Test 1 — Public website

Open:

```text
https://YOUR-DOMAIN/
```

The public website should load normally.

### Test 2 — Volunteer sign-in

Open:

```text
https://YOUR-DOMAIN/seva
```

1. Click **Continue with Google**.
2. Sign in with an email already present in `AllowedUsers`.
3. Confirm that the Seva workspace opens.

Then test with a Google email that is not in `AllowedUsers`.

It should not receive volunteer access.

### Test 3 — Google Sheets

From the live Seva workspace:

1. Open a campaign.
2. Edit a test lead.
3. Save it.
4. Open Google Sheets.
5. Confirm that the corresponding row changed.

### Test 4 — WhatsApp

Using an allowed volunteer phone number:

1. Send a test lead message to the dedicated AOLF Connect WhatsApp number.
2. Confirm that the worker logs a queued message and Vercel acknowledges it as saved.
3. Confirm that the lead was added or updated in Google Sheets before the blue tick.
4. Check the volunteer's AllowedUsers email for the confirmation.
5. Confirm that WhatsApp receives no text or Confirm/Edit reply.

---

## 15. Troubleshooting from Vercel

For WhatsApp, check both the Linux worker output and Vercel runtime logs.

If something does not work, start with **Vercel → Project → Deployments / Logs**.

### Google Sheets not loading

Check:

- `GOOGLE_SHEETS_DATA_SPREADSHEET_ID`
- `GOOGLE_SERVICE_ACCOUNT_EMAIL`
- `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY`
- that the Google Sheet is shared with the Service Account as **Editor**

### Google sign-in not working

Check:

- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `GOOGLE_REDIRECT_URI`
- the Authorized Redirect URI in Google Cloud

The URLs must match exactly.

### WhatsApp not working

Check:

- the receiving phone can use WhatsApp and Linked Devices
- exactly one `pnpm whatsapp:start` worker is running and connected
- `WHATSAPP_BRIDGE_URL` points to the deployed `/api/whatsapp/bridge`
- `WHATSAPP_BRIDGE_SECRET` matches on the worker and Vercel
- `APP_DATA_MODE=sheets`, Sheets credentials, and service-account Editor access
- AllowedUsers identity matching and a unique Leads campaign for the message month
- `GMAIL_USER` and `GMAIL_APP_PASSWORD` for email delivery

The bridge logs `message_processed` with a receipt ID and status, without lead text or phone numbers. HTTP 401 means bridge authentication failed, 503 means configuration/storage needs attention, and GET returns 405 because the bridge accepts signed POST requests only. See [the setup and retry guide](integrations/whatsapp-baileys/SETUP.md).

### Course image upload fails

Check:

- a **public** Vercel Blob store exists on the project
- `BLOB_READ_WRITE_TOKEN` is set for Production
- the store access is **Public**, not Private

Then redeploy and try the upload again.

### Environment variable changed but app still behaves the old way

Redeploy the application in Vercel after changing environment variables.

---

## 16. Final installation checklist

- [ ] Dedicated organization email/account prepared
- [ ] Dedicated WhatsApp number prepared and controlled by the organization
- [ ] GitHub repository or fork prepared
- [ ] Google Sheet created from the supplied template
- [ ] First volunteer added to `AllowedUsers`
- [ ] Google Sheets API enabled
- [ ] Google Service Account created
- [ ] Google Sheet shared with the Service Account as Editor
- [ ] Google OAuth client created
- [ ] OAuth production callback URL configured
- [ ] Baileys worker installed and paired with the receiving WhatsApp phone
- [ ] Vercel project created from GitHub
- [ ] Public Vercel Blob store created and `BLOB_READ_WRITE_TOKEN` added
- [ ] All required Vercel environment variables added
- [ ] Domain connected to Vercel
- [ ] Latest Vercel production deployment shows **Ready**
- [ ] Bridge secret matches on Linux and Vercel
- [ ] Gmail App Password configured on Vercel
- [ ] AllowedUsers includes volunteer emails, names, mobiles and LIDs
- [ ] Google sign-in tested with an allowed user
- [ ] Non-allowed Google user denied access
- [ ] Google Sheet read/write tested from the live app
- [ ] WhatsApp lead capture tested from the live app

Once all items above pass, the fresh AOLF Connect installation is ready for use.
