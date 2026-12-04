---
title: Managing contacts
nav: Managing contacts
description: Add and edit contacts, filter and sort the list, save smart lists, merge duplicates, work with companies and tasks, and restore deleted contacts.
---
# Managing contacts

Open **Contacts** in the sidebar. The page has these tabs: **Contacts**, **Smart Lists**, **Duplicates**, **Bulk Actions**, **Custom Fields**, **Tasks**, **Companies** and **Recycle Bin** (shown to people allowed to delete contacts).

## Add a contact

1. Click **Add Contact**.
2. Only the first name is required. Add more emails and phone numbers if needed and mark one of each as **Default**.
3. Optionally fill in Business Name, Job Title, Contact Type, Source, [Tags](/contacts/tags/) and your [custom fields](/settings/sub-account-settings/#custom-fields).
4. Save.

If a contact with the same email already exists, that contact is updated instead (a new phone number replaces the old one, which is kept as an additional phone). If only the phone number matches an existing contact, that contact is opened and left unchanged. The same rule applies to imports, forms, lead ads and the API.

To add many contacts at once, [import a CSV file](/contacts/importing-contacts/).

## Find contacts

- **Search** by name, email or phone.
- **Sort**: Newest First, Oldest First, Name A-Z / Z-A, Business A-Z, Recent Activity, Least Recent Activity.
- **Quick filters**: Status (Prospect, Customer, Churned, Unqualified) and Source.
- **Advanced Filter Rules**: combine fields, operators and nested groups.
- **Visible Columns**: choose from about 50 columns. Name, Phone, Email, Business, Created, Last Activity and Tags show by default.

> [!NOTE]
> In sub-accounts with many contacts (more than 2,000), only the rows on screen are loaded and search runs on the server. The first search can take a little longer; you may see "Looking through N contacts..." or "Counting..." while it works.

## Smart lists

A smart list is a saved set of filters, such as "Customers tagged VIP who were active this month".

1. Filter the list the way you want.
2. Save it as a smart list. Names must be unique.
3. Open it later from the chips above the list or from the **Smart Lists** tab, where you can also **Edit**, **Duplicate** or **Delete** it.

## Duplicates

The **Duplicates** tab groups contacts that share an email address or phone number, email first: a contact joins the group of an older contact with its email, and only when no older contact has its email, the group of one with its phone number. Open a group to merge it into one contact. You can also select 2 to 11 contacts and use **More > Merge Contacts**.

## The contact page

Click a contact to open its page. Tabs: **Activity**, **Conversation**, **Tasks**, **Notes**, **Appointments**, **Workflows**, **Documents**, **Payments** and **Associations**.

**Add Follower** lets teammates follow a contact; they are notified about its replies, missed calls, appointments and opportunities.

## Companies and tasks

- **Companies** - a list of businesses with website, location and linked contacts. Use **Link Contact** to attach people. Companies can be imported from CSV.
- **Tasks** - every task in the sub-account: All Tasks, Due Today, Overdue, Upcoming. Filter by assignee, status, due date and what the task is linked to, and **Export to CSV**.

## Delete and restore

Deleted contacts go to the **Recycle Bin** for **30 days**. Restoring a contact also brings back its conversations, notes, tasks and opportunities. **Restore All** undoes a whole bulk delete. **Delete Forever** and **Empty Recycle Bin** cannot be undone.

## Export

Use the **...** menu next to **Add Contact** and choose **Export All Contacts**, or select contacts and choose **Export**.
