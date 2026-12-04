---
title: Importing contacts
nav: Importing contacts
description: Import contacts from a CSV file - map columns and custom fields, choose create or update, handle duplicates and review problem rows.
---
# Importing contacts

Imports run on the server. Once the file has uploaded you can close the tab, switch sub-accounts or go offline; the import carries on.

## Before you start

- Save your spreadsheet as **CSV** (in Excel or Google Sheets: File > Download > CSV). The limit is **30 MB** per file.
- **Create the custom fields first.** A column can only be mapped to a custom field that already exists. See [custom fields](/settings/sub-account-settings/#custom-fields).
- Every new contact needs at least one of: First Name, Full Name, Email or Phone.
- Phone numbers work best with the country code (for example +91...). Numbers without one use the sub-account's default country code.

## Import step by step

Go to **Contacts > Import**. The wizard has four steps.

1. **Start** - choose **Contacts** (or **Companies**). Download the sample CSV if you want a template.
2. **Upload** - pick your file.
3. **Map** - match each column to a contact field. Use **Create custom field** and **Refresh fields** without leaving the wizard. Choose the **date format** of your file: day first (DD/MM/YYYY) or month first (MM/DD/YYYY).
4. **Verify** - choose what to do, then start the import:
   - **Create contacts** - only add new contacts; rows that match an existing contact are skipped.
   - **Create and update contacts** - add new ones and update matches.
   - **Update contacts** - only update existing contacts.
   - **Don't update empty values** - empty cells never overwrite data you already have.

Optional extras on the last step:

- **Create a Smartlist** for the contacts this import creates.
- **Add imported contacts to a workflow**.
- **Add tags** to every imported contact. Tags follow the [tag rules](/contacts/tags/): "Lead" and "lead" are the same tag.

## How matching works

Rows match an existing contact by **Contact ID**, then **Email**, then **Phone**:

- **Same email** (not case-sensitive): it is the same contact. **Create and update** / **Update** update it; a different phone number becomes its phone and the old number is kept under **additional phones**, so it is never lost. **Create contacts** skips the row as a duplicate.
- **No email match, same phone** (the last 10 digits, so +91 98765 43210 and 098765 43210 are one number): the existing contact **stays as it is**. Nothing is changed, not even a missing email, and no second contact is made. The row is reported as "Matched existing contact by phone - left unchanged".
- **Neither**: a new contact (except in **Update contacts**, which skips it).

Running the same file twice is safe: rows already imported are recognised and never added twice. If an import was interrupted, simply run it again.

## After the import

A message tells you how many contacts were created, updated by email and left unchanged by a phone match, and how many rows were skipped. Open the **Bulk Actions** tab to see every row that was skipped or failed, with the reason, and **Download Problems (CSV)** to fix and re-import them.

> [!TIP]
> Opportunities are imported from **Opportunities > Import**, not from Contacts. See [importing opportunities](/opportunities/pipelines-and-opportunities/#import-opportunities).
