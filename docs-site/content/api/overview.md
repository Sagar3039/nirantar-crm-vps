---
title: Public API overview
nav: Overview and authentication
description: Use the Inasuitcase REST API from your own scripts and apps - API keys, the sub-account header, scopes, pagination, rate limits and errors.
---
# Public API overview

The public API lets your own scripts and other apps read and write **contacts**, **opportunities** and **pipelines**, and read **appointments**, in your sub-accounts.

## Base URL

```
https://crm.inasuitcase.com/api/v1
```

All requests and responses are JSON over HTTPS. Send `Content-Type: application/json` with a body.

## API keys

1. As the agency owner, open **Agency Settings > Developers > API Keys**.
2. Click **Create Key**, give it a name (for example "Zapier" or "Website") and click **Create Key**.
3. **Copy the key now.** It is shown once and cannot be seen again. Keys look like `nnt_live_` followed by 48 characters.

The list shows each key's name, the start and last four characters, and when it was created. **Revoke** a key to stop it immediately; apps using it stop working and this cannot be undone.

> [!WARNING]
> A key gives access to every sub-account in your agency. Keep it on your server, never in a web page or mobile app, and revoke it if it leaks.

## Authenticate a request

Send the key as a bearer token, and say which sub-account you are working in:

```
Authorization: Bearer nnt_live_...
X-Sub-Account-Id: <sub-account id>
```

The sub-account id is the part after `/account/` in the app's address when the sub-account is open. You can send it as the query parameter `?sub_account_id=` instead of the header.

```bash
curl https://crm.inasuitcase.com/api/v1/contacts?limit=10 \
  -H "Authorization: Bearer $INASUITCASE_KEY" \
  -H "X-Sub-Account-Id: $SUB_ACCOUNT_ID"
```

### Scopes

Keys can be limited to scopes: `contacts.read`, `contacts.write`, `opportunities.read`, `opportunities.write`, `appointments.read`, `appointments.write` (or `contacts.*` and so on). Keys created in the app have full access (`*`). A request outside the key's scopes gets `403 insufficient_scope`.

## Responses and pagination

A single record comes back as `{ "data": { ... } }`. Lists come back as:

```json
{ "data": [ ... ], "next_cursor": "abc123" }
```

Use `limit` (1 to 100, default 25). When `next_cursor` is not `null`, pass it back as `?cursor=` to get the next page.

## Rate limit

Each key can make **120 requests per minute**. Above that you get `429 rate_limited` with a `Retry-After` header (seconds to wait).

## Errors

Errors have a code you can check in your code and a message for people:

```json
{ "error": { "code": "invalid_email", "message": "..." } }
```

| Status | Codes |
|---|---|
| 400 | `missing_sub_account`, `invalid_body`, `invalid_field`, `invalid_cursor`, and field-specific codes such as `invalid_email` |
| 401 | `missing_api_key`, `invalid_api_key`, `revoked_api_key` |
| 403 | `insufficient_scope`, `sub_account_forbidden`, `sub_account_inactive` (paused or deleted), `agency_suspended` |
| 404 | `not_found`, `sub_account_not_found`, `contact_not_found` |
| 409 | `duplicate_contact` |
| 429 | `rate_limited` |
| 500 | `internal` |

## Endpoints

| Method and path | Scope |
|---|---|
| `GET /v1/contacts`, `GET /v1/contacts/{id}` | `contacts.read` |
| `POST /v1/contacts`, `PATCH /v1/contacts/{id}` | `contacts.write` |
| `GET /v1/opportunities`, `GET /v1/opportunities/{id}`, `GET /v1/pipelines` | `opportunities.read` |
| `POST /v1/opportunities`, `PATCH /v1/opportunities/{id}`, `DELETE /v1/opportunities/{id}` | `opportunities.write` |
| `GET /v1/appointments` | `appointments.read` |

Details: [contacts](/api/contacts/), [opportunities, pipelines and appointments](/api/opportunities-and-appointments/).

Changes made through the API are recorded in the audit log and start workflows, just like changes made in the app.

To send data into Inasuitcase without an API key, you can also use a workflow's [inbound webhook](/workflows/triggers-and-actions/#inbound-webhooks).
