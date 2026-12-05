# Tags from columns and fields

GoHighLevel can only put tags on contacts from one "Tags" column, or add the same tags to every imported contact.
Inasuitcase also makes tags from the data: a column's own values, or a field's values on contacts that already exist.

## 1. Re-uploading GoHighLevel exports (the main path)

A GoHighLevel export has one **Tags** column. Each cell holds that contact's own tags, separated by commas:
`"vip, Lead, Website Form"`. The values differ from row to row.

1. Contacts → **Import** → choose the exported CSV.
2. In **Map columns**, the `Tags` column maps to the **Tags** field by itself. `Tag`, `tags` and `Contact Tags` map
   the same way. To map a column by hand, pick **Tags** in the field list, the same way you would pick Email or State.
   Under the field, the step shows what the column will make, for example
   *"Each contact gets its own tags from this column (split on commas). Will create 37 tags, e.g. Lead (5,120), …"*.
3. Choose **Create and update** so that contacts already in the CRM get their tags too. Contacts are matched by
   Contact ID, then email, then phone.

How a Tags cell is read:

| Rule | Example |
| --- | --- |
| Split on `,` and also on `;`, `|` and line breaks | `VIP; Lead|Hot` → VIP, Lead, Hot |
| Trimmed, inner spaces collapsed, spaces inside a tag kept | `  New   York  List ` → `New York List` |
| Quotes around a value dropped, empty values dropped | `"Hot", , 'Cold'` → Hot, Cold |
| Case-insensitive, one tag per spelling | `Lead, lead, LEAD` → Lead |
| An existing tag keeps its spelling in the sub-account | the file says `lead` and the tag list has `Lead`: the contact gets `Lead` |
| A new tag is spelled as it first appears in the file and joins the tag list straight away | it can be used in filters and smart lists at once |
| Updating a contact only **adds** tags | the contact had `Lead, Keep Me` and the file says `keep me, Extra`: the contact now has `Lead, Keep Me, Extra` |
| Maximum length | 100 characters per tag and 200 tags per contact |

A periods-as-separator form (`a. b`) is not split, because tags such as `St. Louis` contain periods.

Large files work the same way. A 166,000-row file is read in slices in the browser and imported by the server job
in chunks of 250 rows. You can close the tab, and progress shows under **Bulk Actions**.

The **Add tags to imported contacts** option (step 4) still adds the same tags to every row, on top of each row's own
tags.

## 2. "Also add value as a tag" on any column

In **Map columns**, every column has **Also add value as a tag**. The column can still go to a field, such as State,
or to no field at all, such as Industry. When the box is ticked:

* each contact gets one tag from its own cell (`Florida`). An empty cell adds nothing;
* **Prefix (optional)** puts text in front, so `State:` turns `Florida` into `State: Florida`. There is no prefix by
  default;
* **Split on commas** makes one tag per value in a multi-value cell (`Food, Retail`). It is off by default, so the
  whole cell is one tag;
* the preview shows what the column makes: *"Will create 12 tags, e.g. Florida (320), Texas (210), Ohio (40)…"*.
  `florida ` and `Florida` count as one tag.

A column used only for tagging counts as "mapped" for **Continue**.

## 3. Tagging lists that already exist

* **Add Tags on a whole list.** Filter the contacts or open a smart list, then click **Select All N** and choose **Add
  Tags**. The job is sent with the list's filter, not an id list. The server tags every match, including all 166,000
  in a large sub-account. Before this change, Select All sent the ids and stopped at 100,000.
* **Tag everyone in this list.** In **New Smart List** or **Edit Smart List**, tick **Tag everyone in this list** and
  enter one or more tags. When you save, a bulk job adds them to every contact the list matches.
* **Tag by Field Value.** Under Bulk Actions → **More** → **Tag by Field Value**, pick a field and, if you want, a prefix
  and **Split values on commas**. Standard fields are State, City, Country, Postal Code, Time Zone, Contact Source,
  Contact Type, Business Name and Job Title. Any contact custom field works too; a multi-select field gives one tag per
  item. Each contact gets a tag from its own value. Before anything is written, a dry run shows *"2,310 of 2,481
  contacts have a State. Will create 41 tags: Florida (884) …"* and marks the tags that already exist. For each tag,
  the spelling is the one in the sub-account's tag list; for a new tag, it is the spelling most contacts use, so
  `Texas` ×232 and `texas` ×34 become `Texas`. The work runs as a server job in chunks. You can cancel it and follow it
  under Bulk Actions. Running it again changes nothing. Contacts that already have the tag are not written, so their
  `updated_at` and version stay the same. A field with more than 5,000 different values, such as Email, is refused.

Tags are only ever added. Nothing in this feature removes a tag.

## Where it lives

* Splitting and normalising: `src/lib/tagNames.js` (`splitTagCell`, `tagFromValue`, `tagCounts`) and the server copy
  in `server/src/lib/tags.js`. `tests/tags-from-data.test.js` checks that the two give the same results.
* Import: `src/lib/contactImportModel.js` (the Tags field, `tagColumns`), `src/components/contacts/ImportWizard.jsx`
  (the mapping step) and `server/src/jobs/handlers.js` (`withAccountTagSpelling`: the sub-account's spelling, union
  on update).
* Tag by Field Value: `server/src/jobs/tagFieldHandlers.js` (SQL for values, preview and chunk), the endpoint
  `POST /v1/accounts/:a/contacts/tag-from-field/preview`, the job op `tag_from_field` on `POST /v1/accounts/:a/jobs/contacts`,
  and `src/components/contacts/TagByFieldModal.jsx`.
* Whole-list bulk jobs: `spec` on `POST /v1/accounts/:a/jobs/contacts` (`server/src/app.js` `selectionFilters`).
* Tests: `server/test/tags-from-data.test.js` and the "tags:" checks in `tests/integration/contacts-import.integration.mjs`.
