# Server email setup

OTP verification and password-reset messages are sent through the Gmail API.

## Required environment variables

Configure these in the server environment (for example, Render) or in a local
`.env` file:

- `GMAIL_CLIENT_ID`
- `GMAIL_CLIENT_SECRET`
- `GMAIL_REFRESH_TOKEN`
- `GMAIL_USER` — the Gmail or Google Workspace address authorized by the token
- `SENDER_NAME` — optional; defaults to `Connekt`
- `BASE_URL` — frontend origin used in password-reset links (for example,
  `https://appconnekt.vercel.app`).

Never commit real OAuth credentials or refresh tokens.

## Google OAuth setup

1. In Google Cloud, enable the Gmail API. In Google Auth Platform, add the
   sending Gmail account as a test user if the app is in Testing.
2. Open **Google Auth Platform → Clients** and edit the Web OAuth client.
   Add `https://developers.google.com/oauthplayground` as an authorized
   redirect URI, then save.
3. Open [OAuth 2.0 Playground](https://developers.google.com/oauthplayground/).
   Open its settings, enable **Use your own OAuth credentials**, and enter the
   OAuth client ID and secret. Enable offline access / force consent if those
   options are shown.
4. In Step 1, enter `https://www.googleapis.com/auth/gmail.send`, click
   **Authorize APIs**, and sign in as the account that will send email.
5. In Step 2, exchange the authorization code for tokens. Store the returned
   refresh token as `GMAIL_REFRESH_TOKEN`; set `GMAIL_USER` to the same account.
6. Configure the variables in Render's server service, then redeploy.

Never put real credentials in `.env.example`, commit them, or paste them into
chat. Use `.env.example` as a template for an ignored local `.env` file.

If OAuth Playground does not return a refresh token, revoke the existing app
grant in the sender account's Google Account security settings, then repeat the
authorization with offline access and consent enabled. While the consent screen
is in Testing, Google can expire refresh tokens after seven days. Public use of
the `gmail.send` sensitive scope may require Google's OAuth verification.

## API authentication

Login returns a signed JWT that expires 12 hours after it is issued. The client
must send it on chat and profile API requests as `Authorization: Bearer <token>`.
The login cookie is configured for three days, but that does not extend the
JWT's 12-hour validity. Those routes reject missing, expired, invalid, or
deleted-account tokens. Signup, login, OTP, and password reset routes remain
public.

The client redirects to login when an authenticated HTTP request returns 401
or Socket.IO reports an expired or invalid session. It preserves the active
conversation and unsent text draft in tab session storage for restoration after
the user logs in again; an explicit logout clears those drafts.

For account and group operations, the server uses the identity in the verified
token and checks group membership or admin permissions where required. Do not
trust an email or sender identity supplied in a request body.

Socket.IO event authentication and room permissions are a separate step and
use the same login JWT in the Socket.IO handshake. The server derives the
sender from that verified identity, checks group membership before joining or
sending to a group, and disconnects the socket when its token expires.

Run the server authentication checks with `npm test` from the `server`
directory.

## Message storage

Direct and group message records are stored in the canonical `Message`
collection and retrieved through the paginated conversation-history endpoint.
User documents retain only chat summaries; the client coalesces chat-list
changes and automatically syncs at most once every 30 seconds. Pending changes
are flushed before logout. The summary endpoint filters out message arrays and
message text before storing them. Group documents do not embed messages.

Users can edit their own text messages in direct and group conversations.
Edits update the canonical message, mark it with an edit timestamp, update any
pending direct-message delivery, and are broadcast to connected participants.
File messages and deleted messages cannot be edited.

The authenticated chat API also supports conversation-scoped text search,
server-validated reply snapshots, and one reaction per user per message.
Messages can be soft-deleted by their sender or, in a group, by an admin;
deletion redacts matching reply previews and clears reactions. Users can
report messages. Group admins can review group reports, while direct-message
reports are stored without a platform-wide moderation inbox. Search uses a
MongoDB text index declared on the `Message` schema, so ensure schema indexes
are created in the production database.

Browser notifications are opt-in in the chat UI and require browser permission.
They are shown only while the app tab is hidden; in-app unread counts are
unchanged.
