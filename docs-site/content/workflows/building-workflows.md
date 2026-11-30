---
title: Building workflows
nav: Building workflows
description: Create, test and publish workflows, organise them in folders, export and import them, and check enrolment history and execution logs.
---
# Building workflows

A workflow runs steps automatically when something happens: a form is submitted, a tag is added, an appointment is booked. Open **Automation** in the sidebar.

## The workflow list

- **Create Workflow** - **Start From Scratch**, **Start From a Recipe** or **Import From File**.
- Filter by status (**Published**, **Draft**, **Unpublished Changes**) and search by name, trigger or folder.
- Columns show how many contacts were **Enrolled**, are **Active**, **Completed**, reached the **Goal** or **Failed**.
- **New folder** - folders can be nested. Move workflows between them.
- A workflow's menu: **Publish**, **Unpublish**, **Execution Logs**, **Duplicate**, **Move to Folder**, **Export to File**, **Delete**.
- Deleted workflows can be restored from the **Deleted** filter.

## Build a workflow

1. Create a workflow and give it a name.
2. Add one or more **triggers** - what starts it. See [triggers](/workflows/triggers-and-actions/#triggers).
3. Add **actions** below the trigger - send a message, add a tag, wait, branch with If / Else. See [actions](/workflows/triggers-and-actions/#actions).
4. Check the **Issues** panel: it lists anything to fix before publishing.
5. Use **Test Workflow** to try it on a contact.
6. Click **Publish**.

The builder saves as you work. A published workflow you edit shows **Unpublished changes** until you click **Publish changes** (or **Discard changes**). **Version history** keeps earlier versions, which you can name.

### Settings

On the **Settings** tab:

- **Allow re-entry** - let a contact go through the workflow more than once.
- **Stop on response** - remove a contact when they reply.
- **Time window** - only send between set hours in a chosen time zone.

## Enrolment history and logs

- **Enrollment history** - every contact that entered, how they entered and their status. **Retry** a failed run, **Remove** a waiting contact, or **Add contacts** by hand.
- **Execution logs** - each step that ran, with errors explained.

## Export and import

**Export to File** saves workflows as a JSON file you can import into another sub-account with **Import From File** (up to 50 workflows and 2 MB per file).

> [!NOTE]
> A few steps are not available in every workspace yet. If a step cannot run, the execution log explains that it is not available yet. See [triggers and actions](/workflows/triggers-and-actions/#availability).
