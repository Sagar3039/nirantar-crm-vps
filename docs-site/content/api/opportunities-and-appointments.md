---
title: Opportunities, pipelines and appointments API
nav: Opportunities and appointments
description: List, create, update and delete opportunities, read pipelines and stages, and list appointments by date with the Inasuitcase API.
---
# Opportunities, pipelines and appointments API

Read the [API overview](/api/overview/) first for keys, headers and errors.

## Pipelines

```
GET /v1/pipelines
```

Scope `opportunities.read`. Returns up to 100 pipelines (not paginated), the default first. Each has `id`, `name`, `is_default`, `lost_reasons` and `stages`; each stage has `id`, `name`, `order`, `color` and `probability` (win chance).

Use it to find the `pipeline_id` and `stage_id` values for the calls below.

## List opportunities

```
GET /v1/opportunities
```

Scope `opportunities.read`. Filters (combine as needed):

| Parameter | Meaning |
|---|---|
| `limit`, `cursor` | Paging, see the overview. |
| `pipeline_id`, `stage_id` | Only this pipeline or stage. |
| `owner_id`, `contact_id` | Only this owner or contact. |
| `status` | `open`, `won`, `lost` or `abandoned`. |
| `created_after`, `created_before` | ISO dates. `created_after` includes the date given; `created_before` does not. |

Each opportunity includes `title`, `value`, `currency`, `pipeline_id`, `stage_id`, `stage`, `status`, `probability`, `close_date`, `owner_id`, `lost_reason`, `source`, `tags`, the contact (`contact_id`, `contact_name`, `contact_email`, `contact_phone`), `created_at`, `updated_at`, `won_at` and `lost_at`.

`GET /v1/opportunities/{id}` returns one opportunity.

## Create an opportunity

```
POST /v1/opportunities
```

Scope `opportunities.write`. Returns `201`.

| Field | Rules |
|---|---|
| `title` | Required, up to 300 characters. |
| `value` | A number, 0 or more. Uses the sub-account's currency. |
| `pipeline_id` | Defaults to the default pipeline. |
| `stage_id` or `stage` | A stage id, or the stage name (capital letters ignored). Defaults to the first stage. |
| `status` | `open`, `won`, `lost` or `abandoned`. Won and lost dates are set for you. |
| `owner_id` | An active team member with access to the sub-account. |
| `contact_id`, `contact_email` or `contact_phone` | Links an existing contact. If no contact matches you get `404 contact_not_found`; create it first with the [contacts API](/api/contacts/#create-a-contact). |
| `probability` | 0 to 100, or `null` to use the stage's win chance. |
| `close_date` | ISO date. |
| `source`, `lost_reason` | Text. `source` defaults to `API`. |

```bash
curl -X POST https://crm.inasuitcase.com/api/v1/opportunities \
  -H "Authorization: Bearer $INASUITCASE_KEY" -H "X-Sub-Account-Id: $SUB_ACCOUNT_ID" \
  -H "Content-Type: application/json" \
  -d '{"title":"Website redesign","value":45000,"stage":"Proposal Sent","contact_email":"priya@example.com"}'
```

An unknown stage name returns `invalid_stage` with the pipeline's stages in the message.

## Update an opportunity

```
PATCH /v1/opportunities/{id}
```

Send only the fields to change (same fields as above). Moving it to another pipeline without a stage puts it in that pipeline's first stage. Other fields are refused with `unknown_fields`.

## Delete an opportunity

```
DELETE /v1/opportunities/{id}
```

Returns `{ "data": { "id": "...", "deleted": true } }`. This cannot be undone.

## Appointments

```
GET /v1/appointments
```

Scope `appointments.read`. Read only.

| Parameter | Meaning |
|---|---|
| `from`, `to` | ISO 8601 date-times. With either one, appointments are sorted by start time and `to` is included. |
| `limit`, `cursor` | Paging. With `from` / `to`, `next_cursor` is the start time of the last appointment; pass it back as `cursor`. |

Appointments without a start time are left out when you filter by date.
