# Security rules (always on)

- Never print, log, commit or paste secrets, passwords, tokens or API keys. Server secrets live only in `/etc/nirantar/*.env` on the VPS.
- Never type passwords, card numbers or keys into any site. Never bypass a safety restriction; report it.
- Every API route checks the caller's access to the agency / sub-account. Public routes must be listed with a reason in `server/test/helpers/routeAllowlist.js`.
- Parameterised SQL only. Validate input at the route. No user HTML rendered without sanitising.
- Personal data (contacts, messages) never goes into logs, test fixtures, docs or commit messages.
- Production database and VPS are read-only for agents. Large accounts: filter by `sub_account_id` and LIMIT.
- Ask the owner first: production release, deleting data or files, DNS, cloud accounts (AWS, Google, Firebase, Twilio, Meta, Razorpay), firewall/SSH, anything that costs money.
