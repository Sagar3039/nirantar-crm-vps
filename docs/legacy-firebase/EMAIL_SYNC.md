> **Legacy (Firebase era).** Written for Cloud Functions and Firestore. The mailbox now runs on the VPS API; see [docs/vps/CONVERSATIONS.md](../vps/CONVERSATIONS.md).

# Email Synchronization (Gmail & Outlook / Microsoft 365)

This document explains the Email Synchronization implementation in Nirantar CRM, including backend architecture, OAuth 2.0 configuration for Google and Microsoft, security practices, and testing instructions.

---

## 1. Overview & Architecture

### Core Behavior
- **Decoupled Login vs. Sending Identity**: A user's Nirantar authentication email (e.g. `sanatan@outlook.com`) does **not** dictate outgoing email identity.
- **Synchronized Mailbox as `From:`**: When a user connects their Gmail or Outlook mailbox (e.g. `sanata@outlook.com` or `sanatan@gmail.com`), every email composed and sent by that user through Nirantar's email feature (Conversations, Contact Detail, and Bulk Email) is transmitted through that provider's native API (**Gmail API** or **Microsoft Graph API**).
- **Recipient Experience**: The recipient receives the email directly from the synchronized mailbox address (`From: sanata@outlook.com`), exactly like GoHighLevel.
- **SendGrid Preservation**: Twilio SendGrid remains untouched and continues to handle automated system / transactional notifications and serves as the fallback when no mailbox is synchronized.

---

## 2. Security Architecture

1. **No Passwords Requested or Stored**: Users authenticate through standard OAuth 2.0 consent screens hosted by Google and Microsoft.
2. **Secrets Never Exposed to Browser**:
   - OAuth Client Secrets reside exclusively in Cloud Functions Secrets (`defineSecret`).
   - The browser never handles authorization codes, client secrets, or refresh tokens.
3. **Encrypted at Rest (`tokenCrypto.js`)**:
   - Long-lived refresh tokens and access tokens are encrypted using **AES-256-GCM** before being saved to the `OAuthConnections` Firestore collection.
   - The encryption key is managed securely via `MAILBOX_TOKEN_ENCRYPTION_KEY`.
4. **Backend Firestore Rules**:
   - Direct client read and write access to `OAuthConnections` and `OAuthStates` is denied (`allow read, write: if false;`). Only Cloud Functions (Admin SDK) can access them.
5. **Backend Token Refresh**:
   - Access tokens are automatically refreshed server-side prior to sending if expired or near expiration.
6. **Clean Revocation & Disconnection**:
   - Disconnecting a Google mailbox calls Google's revocation endpoint (`https://oauth2.googleapis.com/revoke`) and deletes stored tokens from Firestore.

---

## 3. Environment Variables & Cloud Secrets

### Firebase Cloud Functions Secrets
Set these using the Firebase CLI:

```bash
# 1. Encryption key for OAuth tokens (any secure random string >= 16 chars)
firebase functions:secrets:set MAILBOX_TOKEN_ENCRYPTION_KEY

# 2. Google OAuth Client Secret
firebase functions:secrets:set GOOGLE_OAUTH_CLIENT_SECRET

# 3. Microsoft Azure OAuth Client Secret
firebase functions:secrets:set MICROSOFT_OAUTH_CLIENT_SECRET
```

### Firebase Cloud Functions Environment Configuration
Configure these in `functions/.env` or Google Cloud Run / Functions environment:

```env
# Google OAuth Client ID (from Google Cloud Console)
GOOGLE_OAUTH_CLIENT_ID=your-google-client-id.apps.googleusercontent.com

# Microsoft Azure OAuth Client ID (Application ID from Azure Portal)
MICROSOFT_OAUTH_CLIENT_ID=your-azure-app-client-id-uuid

# Microsoft Tenant (defaults to 'common' for multi-tenant / personal + work accounts)
MICROSOFT_OAUTH_TENANT=common

# Allowed frontend redirect origins (comma-separated, for production domains)
APP_ALLOWED_ORIGINS=https://nirantarcrm.web.app,https://nirantarcrm.firebaseapp.com,https://yourdomain.com
```

---

## 4. Google Cloud Console Configuration (Gmail)

1. Open [Google Cloud Console](https://console.cloud.google.com/).
2. Select your Firebase project (`nirantarcrm` or target project).
3. Navigate to **APIs & Services** &rarr; **Library**:
   - Search for **Gmail API** and click **Enable**.
4. Navigate to **APIs & Services** &rarr; **OAuth consent screen**:
   - User Type: **External**.
   - App name: `Nirantar CRM`.
   - User support email: Select your admin email.
   - Authorized domains: Add your hosting domains (`firebaseapp.com`, `web.app`, or custom domain).
   - Scopes to add:
     - `.../auth/userinfo.email`
     - `.../auth/userinfo.profile`
     - `openid`
     - `https://www.googleapis.com/auth/gmail.send` (Send email on your behalf)
5. Navigate to **APIs & Services** &rarr; **Credentials**:
   - Click **Create Credentials** &rarr; **OAuth client ID**.
   - Application type: **Web application**.
   - Name: `Nirantar Mailbox Integration`.
   - **Authorized JavaScript origins**:
     - `https://nirantarcrm.web.app`
     - `https://nirantarcrm.firebaseapp.com`
     - `http://localhost:5173` (for local development)
   - **Authorized redirect URIs**:
     - `https://us-central1-nirantarcrm.cloudfunctions.net/mailboxOAuthCallback`
     - `https://nirantarcrm.web.app/oauth/mailbox/callback`
     - `https://nirantarcrm.firebaseapp.com/oauth/mailbox/callback`
6. Copy the **Client ID** into `GOOGLE_OAUTH_CLIENT_ID` and **Client Secret** into `GOOGLE_OAUTH_CLIENT_SECRET`.

---

## 5. Microsoft Azure App Registration Configuration (Outlook / Microsoft 365)

1. Open the [Microsoft Entra Admin Center / Azure Portal](https://portal.azure.com/).
2. Navigate to **App registrations** &rarr; **New registration**:
   - Name: `Nirantar CRM Email Sync`.
   - Supported account types:
     - Select: **Accounts in any organizational directory (Any Microsoft Entra ID / Multitenant) and personal Microsoft accounts (e.g. Skype, Xbox, Outlook.com)**.
   - Redirect URI:
     - Platform: **Web**.
     - URI: `https://us-central1-nirantarcrm.cloudfunctions.net/mailboxOAuthCallback` (and/or `https://nirantarcrm.web.app/oauth/mailbox/callback`).
3. Click **Register**.
4. In **Certificates & secrets** &rarr; **Client secrets**:
   - Click **New client secret**.
   - Description: `Nirantar Backend Secret`.
   - Copy the secret **Value** immediately into `MICROSOFT_OAUTH_CLIENT_SECRET`.
5. In **API permissions**:
   - Click **Add a permission** &rarr; **Microsoft Graph** &rarr; **Delegated permissions**:
     - `User.Read`
     - `offline_access`
     - `Mail.Send` (Send mail as a user)
   - Click **Add permissions**.
6. Copy the **Application (client) ID** from the Overview tab into `MICROSOFT_OAUTH_CLIENT_ID`.

---

## 6. OAuth Redirect URLs Summary

| Provider | Redirect URI |
|---|---|
| **Direct Cloud Function** | `https://us-central1-YOUR_PROJECT.cloudfunctions.net/mailboxOAuthCallback` |
| **Hosting Rewrite Proxy** | `https://YOUR_DOMAIN/oauth/mailbox/callback` |

---

## 7. Files Changed

### Backend (`functions/`)
- [`functions/src/lib/tokenCrypto.js`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/functions/src/lib/tokenCrypto.js): AES-256-GCM encryption & decryption for OAuth tokens, PKCE S256 challenge generation.
- [`functions/src/mailbox.js`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/functions/src/mailbox.js): OAuth 2.0 flow handling for Google & Microsoft, backend token refresh, MIME email builder, Gmail API sending (`users/me/messages/send`), and Microsoft Graph API sending (`/me/sendMail`).
- [`functions/src/email.js`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/functions/src/email.js): Updated `sendEmail` to automatically resolve connected user mailbox, route via Gmail/Graph with the synchronized email as `From:`, and log actual sender in `Activity`. Preserves SendGrid fallback.
- [`functions/index.js`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/functions/index.js): Exported `startMailboxOAuth`, `listMailboxConnections`, `setDefaultMailbox`, `disconnectMailbox`, and `mailboxOAuthCallback`.
- [`functions/test/mailbox.test.js`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/functions/test/mailbox.test.js): Unit test suite verifying token encryption, decryption, PKCE challenges, MIME headers, and origin security.
- [`firestore.rules`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/firestore.rules): Added deny-all rules for `OAuthConnections` and `OAuthStates`.
- [`firebase.json`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/firebase.json): Added hosting rewrite for `/oauth/mailbox/callback`.

### Frontend (`src/`)
- [`src/lib/mailboxService.js`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/src/lib/mailboxService.js): Client service invoking backend callables for listing mailboxes, starting OAuth redirect, disconnecting, and setting default.
- [`src/hooks/useConnectedMailboxes.js`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/src/hooks/useConnectedMailboxes.js): React hook providing real-time synchronized mailbox state and selection tracking across all composer views.
- [`src/components/settings/EmailSynchronizationSection.jsx`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/src/components/settings/EmailSynchronizationSection.jsx): Dedicated UI section showing Gmail and Outlook connection status, connected email addresses, connect/disconnect buttons, and default account selector.
- [`src/lib/emailService.js`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/src/lib/emailService.js): Updated `sendEmail` signature to support `mailboxProvider` and `transport`.
- [`src/pages/Settings.jsx`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/src/pages/Settings.jsx): Integrated `EmailSynchronizationSection` into `MyProfile`.
- [`src/pages/account/AccountSettings.jsx`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/src/pages/account/AccountSettings.jsx): Enabled `email-sync` tab for sub-account staff and users.
- [`src/components/SubAccountLayout.jsx`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/src/components/SubAccountLayout.jsx): Added navigation link and avatar dropdown shortcut to Email Synchronization.
- [`src/components/conversations/ChatThread.jsx`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/src/components/conversations/ChatThread.jsx): Replaced hardcoded From email with dynamic mailbox selector showing the connected email and provider badge.
- [`src/pages/account/Conversations.jsx`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/src/pages/account/Conversations.jsx): Passed selected `mailboxProvider` into `sendEmail`.
- [`src/components/contacts/ConversationPanel.jsx`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/src/components/contacts/ConversationPanel.jsx): Forwarded `mailboxProvider` and selection handler.
- [`src/pages/account/ContactDetail.jsx`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/src/pages/account/ContactDetail.jsx): Passed `mailboxProvider` into `sendEmail`.
- [`src/components/contacts/BulkEmailModal.jsx`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/src/components/contacts/BulkEmailModal.jsx): Displayed synchronized mailbox in "Sending From" section with provider selection and passed `mailboxProvider` during bulk dispatch.
- [`src/components/settings/EmailServicesSettings.jsx`](file:///C:/Users/Sagar%20Karmakar/Downloads/nirantar-crm-with-call-recording/src/components/settings/EmailServicesSettings.jsx): Added informative banner guiding users to Email Synchronization, and forced `transport: "sendgrid"` for the SendGrid connection test.

---

## 8. Verification & Testing Steps

### A. Testing Gmail Synchronization
1. Sign in to Nirantar with any account (e.g. `sanatan@outlook.com`).
2. Go to **Settings** &rarr; **My Profile** (or click your avatar &rarr; **Email Synchronization**).
3. Under **Email Synchronization**, locate the **Gmail** card. It displays **Not connected**.
4. Click **Connect Gmail**.
5. You are redirected to the Google consent screen:
   - Select the Google account you want to send from (e.g. `sanatan@gmail.com`).
   - Grant permission to **Send email on your behalf**.
6. Google redirects back through `mailboxOAuthCallback` to Nirantar.
7. You receive a success notification: `Successfully connected Gmail (sanatan@gmail.com)!`.
8. The Gmail card now shows:
   - Status: **Connected** (green badge).
   - Connected email: `sanatan@gmail.com`.
   - Action: **Disconnect** button.

### B. Testing Outlook / Microsoft 365 Synchronization
1. On the **Email Synchronization** section, locate the **Outlook / Microsoft 365** card.
2. Click **Connect Outlook**.
3. You are redirected to the Microsoft identity platform login & consent screen.
4. Sign in with the Outlook/Office 365 mailbox you want to send from (e.g. `sanata@outlook.com`).
5. Grant permission to **Send mail as a user** and **Read profile**.
6. Microsoft redirects back through `mailboxOAuthCallback` to Nirantar.
7. You receive a success notification: `Successfully connected Outlook (sanata@outlook.com)!`.
8. The card updates to **Connected** showing `sanata@outlook.com`.

### C. Testing Multiple Connected Mailboxes & Default Account Selection
1. With both Gmail (`sanatan@gmail.com`) and Outlook (`sanata@outlook.com`) connected:
2. An interactive **Default Outgoing Mailbox** selector appears on the profile page.
3. Click to select `Outlook (sanata@outlook.com)` as the default.
4. Open the email composer in **Conversations** or **Contact Detail**:
   - The `From:` header displays: `From: [ sanata@outlook.com (Outlook) ▼ ]`.
   - Open the dropdown: both connected mailboxes are selectable.
   - Switch to `sanatan@gmail.com (Gmail)`: outgoing emails will now route through Gmail API.

### D. Testing Sending from Synchronized Mailbox (GoHighLevel Behavior)
1. In **Conversations** or **Contact Detail**, select a contact with an email address.
2. Select the **Email** tab.
3. Verify that the `From:` field displays your synchronized mailbox (e.g. `sanata@outlook.com`), **not** your login email (`sanatan@outlook.com`).
4. Enter Subject and Message, then click **Send**.
5. The email is transmitted via the provider API.
6. Check the recipient's inbox:
   - Header: `From: "Your Name" <sanata@outlook.com>`.
   - SPF/DKIM passes according to the connected provider (Google/Microsoft).
7. In Nirantar, check the contact's **Activity Timeline**:
   - The email entry displays `from_email: sanata@outlook.com` and `email_provider: microsoft`.

### E. Testing SendGrid System Emails Still Work
1. Navigate to **Settings** &rarr; **Email Services** (or sub-account settings &rarr; Email Services).
2. Enter a test recipient address and click **Send Test Email**.
3. The test email is dispatched directly via SendGrid with `transport: "sendgrid"`.
4. Message ID is returned and verified, confirming SendGrid operates independently without conflict.
