---
title: Contacts API
nav: Contacts
description: List, find, read, create and update contacts with the Inasuitcase API - fields, validation rules, duplicates and examples.
---
# Contacts API

Read the [API overview](/api/overview/) first for keys, headers and errors.

## List and find contacts

```
GET /v1/contacts
```

Scope `contacts.read`. Query parameters:

| Parameter | Meaning |
|---|---|
| `limit` | 1 to 100 (default 25). |
| `cursor` | The `next_cursor` from the previous page. |
| `email` | Exact email match (capital letters ignored). |
| `phone` | Exact phone match, for example `+919812345678`. |

Deleted contacts are not returned.

```bash
curl "https://crm.inasuitcase.com/api/v1/contacts?email=priya@example.com" \
  -H "Authorization: Bearer $INASUITCASE_KEY" -H "X-Sub-Account-Id: $SUB_ACCOUNT_ID"
```

## Get one contact

```
GET /v1/contacts/{id}
```

Returns the contact, including `first_name`, `last_name`, `full_name`, `email`, `phone`, `company`, `tags`, `source`, `status`, `assigned_to`, `dnd`, `custom_fields`, `created_date` and `updated_at`. Returns `404 not_found` if it doesn't exist.

## Create a contact

```
POST /v1/contacts
```

Scope `contacts.write`. Returns `201` with the new contact, or `200` with the existing contact it matched (see duplicates below).

| Field | Rules |
|---|---|
| `first_name`, `last_name` | Text, up to 200 characters. |
| `email` | A valid email address. |
| `phone` | Digits with optional `+`, spaces, brackets, dots or dashes (6 to 32 characters). Include the country code. |
| `company` | Text. |
| `tags` | Up to 50 tags of up to 100 characters. Tags follow the [usual tag rules](/contacts/tags/). |
| `source` | Text. Defaults to `API`. |
| `custom_fields` | An object of up to 100 keys (letters, digits, `_`, `-`, `.`); values are text, numbers, true/false or null. |

At least one of `first_name`, `last_name`, `email` or `phone` is required (`missing_identity`). Any other field is refused with `unknown_fields`.

Duplicates are decided by email first, then phone:

- **Same email** (not case-sensitive) as an existing contact: that contact is updated with the fields you sent and returned with `200` and `"matched": "email"`. A different `phone` becomes its phone; the old number is kept in `additional_phones`. Its status, source and owner are not changed, and tags are added to the ones it has.
- **No email match, same phone** (compared on the last 10 digits): the existing contact is returned unchanged with `200` and `"matched": "phone"`. Nothing is written, even if it has no email yet.
- **Neither**: a new contact, `201` and `"matched": null`.

```bash
curl -X POST https://crm.inasuitcase.com/api/v1/contacts \
  -H "Authorization: Bearer $INASUITCASE_KEY" -H "X-Sub-Account-Id: $SUB_ACCOUNT_ID" \
  -H "Content-Type: application/json" \
  -d '{"first_name":"Priya","last_name":"Sharma","email":"priya@example.com","phone":"+91 98123 45678","tags":["Website lead"]}'
```

Creating a contact starts workflows with the **Contact created** trigger.

## Update a contact

```
PATCH /v1/contacts/{id}
```

Scope `contacts.write`. Send only the fields to change; the same fields and rules as above apply. Keys in `custom_fields` are merged with the existing values, so other custom fields are kept. An empty body is refused with `empty_patch`.

> [!NOTE]
> Contacts cannot be deleted through the API.
