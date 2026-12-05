# Contact country / time zone and additional emails / phones

Owner, 2026-12: "The default should be as the sub-account's location, timezone." and "Additional Emails and Additional
Phones ... should be the associate fields of Primary phone and Primary email." Matches GoHighLevel: a blank country /
time zone never shows the viewer's own locale, and "Additional Emails" / "Additional Phones" are standard lists under
the primary Email / Phone, not custom fields.

## The rule (`src/lib/contactLocation.js` = `server/src/lib/contactLocation.js`)

**Time zone (owner, 2026-12-05):** a contact's time zone is the sub-account's time zone, whatever its country or state.
Only a value the contact already has wins: a mapped time zone column in an uploaded file, or a zone picked by hand.
State / country inference for the time zone is used only when the sub-account has no time zone.

A contact's effective country (and, without a sub-account zone, time zone), in order:

1. its own stored value (a zone written `GMT-5 US/Eastern (EST)` is read as `America/New_York`);
2. else inferred from its own address / phone: a US state (name or abbreviation) -> United States and the state's main
   zone (Florida -> America/New_York, Texas -> America/Chicago, California -> America/Los_Angeles, Arizona ->
   America/Phoenix); Canadian provinces and Australian states likewise; its own country -> that country's zone; a phone
   written with a country code -> that country;
3. else the sub-account's: `sub_accounts.timezone`, its country (`country`, else `phone_country_code`, else the
   country of its time zone).

Never the viewer's browser or locale (the 21-Nov "India-first defaults" for contacts are gone).

Where it is used: the contact page and the edit drawer (shown, marked "From the contact's state" / "Sub-account
default", saved only when the person picks a value), the contact list's Country / Timezone columns, and every create on
the server (`repo/contacts.js insertContact`: Add Contact, the public API, forms / surveys / lead ads, webhooks,
bookings, imports), which SAVES the effective values for blanks. Imports also fill the blanks of the contacts they
update and save new time zones by their IANA name. Filters, merge tags and exports read the stored values, so run the
backfill below once.

## Additional emails / phones (`src/lib/contactAdditional.js` = server copy)

- Import: the headers "Additional Emails" / "Additional Phones" (any case / spacing; also "Additional Email(s)",
  "Additional Phone(s)", "Other Emails", "Other Phones", "Secondary ...") auto-map to the standard fields. A cell holds
  several values separated by `,` `;` `|` or new lines (`/` too for phones). Values are trimmed, phones put in
  international form with the contact's effective country, once each, never equal to the primary, at most 10. A row
  without a primary takes its first additional value as the primary. Updating a contact merges the lists. Custom fields
  named like these are no longer offered in the mapping.
- Contact page: listed under the primary Email / Phone; "+" adds (up to 10), the star makes one primary (the old
  primary moves into the list), the bin removes.
- Search (server and small-account lists) finds a contact by an additional email or phone (migration
  `999zd_contact_additional_search.sql`). Duplicate matching stays primary-only.
- Export: "Additional Emails" / "Additional Phones" columns (comma-separated), so a re-import round-trips. A value still
  in one of the old custom fields is exported in that column too.

## One-off commands (`server/src/ops/contactDataFix.js`)

Dry run by default; `--apply` writes. One sub-account at a time, 5,000 contacts per transaction, idempotent, no outbox
events, `updated_at` untouched. `--account <id>` (repeatable) limits it; `--json` prints the report as JSON.

On the VPS (in `/opt/nirantar/deploy`):

```bash
# 1. Country / time zone backfill: report (per sub-account, and how many come from the state vs. the sub-account default)
docker compose -p nirantar exec -T worker node src/ops/contactDataFix.js location
docker compose -p nirantar exec -T worker node src/ops/contactDataFix.js location --apply

# 2. Move "Additional Emails" / "Additional Phones" custom field values into the built-in lists
docker compose -p nirantar exec -T worker node src/ops/contactDataFix.js additional
docker compose -p nirantar exec -T worker node src/ops/contactDataFix.js additional --apply

# 3. ONLY after the owner confirms: delete those custom field definitions (only ones no contact has a value in)
docker compose -p nirantar exec -T worker node src/ops/contactDataFix.js delete-additional-fields
docker compose -p nirantar exec -T worker node src/ops/contactDataFix.js delete-additional-fields --apply
```

`location` fills only blank country / time zone keys (the UPDATE re-checks they are still blank). It also lists
suspicious explicit values for the owner without changing them: a country whose time zone or state belongs to another
country, or a value that cannot be read (e.g. Your Road To Franchise's "Bahrain" / "Luxembourg" rows with US/Eastern).

`additional` empties the custom field values it moved; anything that is not an email / phone number (or past the 50 a
contact keeps) stays in the custom field, so nothing is lost. The custom field definitions are left alone until step 3.
