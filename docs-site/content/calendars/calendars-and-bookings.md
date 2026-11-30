---
title: Calendars and bookings
nav: Calendars and bookings
description: Create calendars, set availability, share a booking page or embed it, send reminders and connect Google or Outlook calendars.
---
# Calendars and bookings

Open **Calendars** in the sidebar. Tabs: **Calendar View** (month, week and day), **Appointment List** and **Calendar Settings**. Calendar Settings opens **Settings > Calendars**, with the sub-tabs **Calendars**, **Preferences**, **Availability** and **Connections**.

## Calendar types

| Type | Use it for |
|---|---|
| Personal | One person's bookings. |
| Round robin | Spread bookings across a team: **Optimize for availability** or **Optimize for equal distribution**, with a priority per member. |
| Collective | Meetings where every selected member must be free. |
| Class | One time slot with several seats. |
| Service | Services with seats, such as appointments at a clinic. |

## Create a calendar

1. Go to **Settings > Calendars** and create a calendar.
2. **Details** - name, URL slug, description, duration, and the meeting format: video, phone or in person. A video link can be created with Google Meet or Microsoft Teams (Teams needs a work or school Microsoft 365 account).
3. **Team** - who takes the bookings.
4. **Availability** - use each member's own hours or custom hours, plus the time zone, date overrides, slot interval, buffers before and after, minimum notice, how many days ahead people can book, and a maximum number of bookings per day.
5. **Booking Form** - extra questions and a consent checkbox.
6. **Notifications** - email reminders, SMS confirmations and reminders (from the sub-account's number), notify the assigned user, and whether contacts may reschedule or cancel. Reminders can go from one week to 15 minutes before.

Each member sets their **Weekly Hours** and **Date-Specific Hours** under **Availability**. Admins can **Copy hours to the whole team**.

## Share the booking page

Every calendar has a public booking page at `https://<your app address>/book/<sub-account id>/<calendar slug>`. Visitors pick a date and time, enter their details and click **Confirm Booking**. They can add the booking to Google Calendar or Outlook, and reschedule or cancel from their confirmation.

To put the booking page on your own website, use the embed code: it shows the page in a frame (`?embed=true`). You can also add a Calendar block to a [site or funnel](/sites/funnels-and-websites/).

Every booking creates or updates the contact and can start a workflow with the **Appointment booked** trigger.

## Appointments

Appointments have a type (Video Meeting, Phone Call, In-Person, Product Demo, General Event, or Blocked Slot / Time Off) and a status (Scheduled, Confirmed, Completed, Cancelled, Rescheduled, No Show). Changing the status can start workflows with **Appointment status changed**. Use **Blocked Slot / Time Off** to block time on the calendar.

Two people cannot be booked into the same slot: the server checks before confirming.

## Connect Google or Outlook

Under **Settings > Calendars > Connections** you can connect Google Calendar or Outlook / Microsoft 365, choose the calendar new bookings go to, and the calendars whose busy times block your availability. Sync modes are two-way, one-way, or two-way without triggers. Cal.com and Calendly can be connected with an API key to import their bookings.

> [!NOTE]
> Calendar connections and automatic reminders may not be switched on for every workspace yet. If you don't see them, contact support. Booking confirmation emails do not include a calendar (.ics) file yet.
