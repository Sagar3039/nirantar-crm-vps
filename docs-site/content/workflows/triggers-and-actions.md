---
title: Workflow triggers, actions and waits
nav: Triggers, actions and waits
description: Every workflow trigger and action, the kinds of wait step, inbound webhooks, and which steps are not available everywhere yet.
---
# Workflow triggers, actions and waits

## Triggers

| Group | Triggers |
|---|---|
| Contact | Contact created, Contact changed, Contact field changed, Contact status changed, Contact tag added, Contact tag removed, Contact DND, Birthday reminder, Assigned user changed, Custom date reminder, Note added, Note changed |
| Tasks | Task added, Task completed, Task due reminder |
| Opportunities | Opportunity created, Pipeline stage changed, Opportunity status changed, Opportunity changed, Opportunity assigned, Stale opportunity, Opportunity deleted |
| Appointments | Appointment booked, Appointment status changed |
| Conversations | Customer replied, Call missed, Call completed |
| Forms | Form submitted, Facebook lead form submitted, Survey submitted |
| Payments | Payment received, Invoice paid, Invoice sent, Invoice overdue, Order submitted, Refund issued, Subscription started, Subscription cancelled |
| Memberships | Membership access granted, Membership access revoked, Lesson completed, Course completed |
| Reputation | Review received |
| Documents & Contracts | Document sent, Document viewed, Document signed, Document completed, Document declined |
| Marketing | Trigger link clicked, Email opened, Email link clicked, Email bounced |
| Events | Inbound webhook |
| Schedule | Scheduler (recurring, up to 5,000 contacts) |

Most triggers have filters, for example "Contact tag added" only for the tag `Webinar`.

## Actions

| Group | Actions |
|---|---|
| Communication | Send SMS, Send email, Send WhatsApp, Send WhatsApp template, Send social / chat message, Send internal notification, Send review request, Send one-time code |
| Contact | Create contact, Find contact, Add tag, Remove tag, Update contact field, Create task, Add note, Assign to user, Remove assigned user, Update Do Not Disturb, Math & formatter, Delete contact, Copy contact to sub-account |
| Opportunities & appointments | Create / update opportunity, Remove opportunity, Assign opportunity owner, Add / remove opportunity followers, Update appointment status |
| Payments & memberships | Send invoice / text-to-pay, Membership access |
| Documents | Send document / contract |
| Flow control | Wait, If / Else, A/B split, Goal event, Go to, Drip, End workflow, Add to workflow, Remove from workflow |
| AI & tools | AI: write text, Update custom value |
| Marketing | Add to campaign |
| Integrations | Webhook, Slack message, Add Google Sheets row |

Messages can use merge fields such as `{{contact.first_name}}`, and the AI button helps you write them.

## Wait steps

A **Wait** step pauses the contact until:

- a time span passes (minutes, hours, days),
- a set date and time,
- a time of day,
- something happens (for example a tag is added),
- a point before or after an appointment or a contact date,
- the contact replies, or
- the contact clicks a [trigger link](/marketing/media-storage-and-trigger-links/#trigger-links).

## Inbound webhooks

The **Inbound webhook** trigger gives you a unique URL. Send a `POST` with JSON to it from another app to start the workflow, and map the incoming fields to contact fields. The secret is part of the URL; rotate it if it leaks.

## Availability

Some steps are not available in every workspace yet. If one of these steps cannot run, the execution log explains that it is not available yet:

- Opportunity steps, Add to campaign, Copy contact to sub-account, Update custom value, Send one-time code, Membership access, Send invoice, and Create / Find / Delete contact.
- The Scheduler, Task due reminder, Invoice overdue, Review received and Stale opportunity triggers.
- **Send email** from workflows has no open or click tracking, unsubscribe link or attachments yet, so "Email opened" and "Email link clicked" work for campaign and bulk emails only.
