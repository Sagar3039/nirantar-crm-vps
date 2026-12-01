---
title: Media storage and trigger links
nav: Media storage and trigger links
description: Upload and organise images, videos and documents in Media Storage, and track clicks with trigger links that can start workflows.
---
# Media storage and trigger links

## Media storage

**Media Storage** in the sidebar holds the images, videos, audio and documents you use in emails, messages, sites, courses and documents. Every builder opens the same library when you pick a file.

### Upload and organise

- **Upload** files or a whole folder, or import from a URL.
- Create folders with **New folder**, open them from the breadcrumb, and drag files between folders.
- Search, sort, filter by type, and switch between grid and list views.
- Rename, move, tag, download, or **replace** a file while keeping its link, so every place that uses it shows the new version.
- The storage meter shows how much space you use.

### Size limits

| File type | Largest file |
|---|---|
| Images, GIFs, documents | 50 MB |
| Video | 500 MB |
| Audio | 100 MB |
| Import from URL | 100 MB |

> [!NOTE]
> Stock images, AI images, and imports from Google Drive and Canva need setup by your platform administrator and may not be available yet. If a source is not set up, the library explains what is needed.

## Trigger links

A trigger link is a tracked link. When a contact clicks it, Inasuitcase records the click on that contact and can start a workflow (trigger **Trigger link clicked**), for example to tag people who clicked "Book a demo".

### Create a trigger link

1. Go to **Conversations > Trigger Links** (also under **Marketing**).
2. Add a **Name** and the **Destination URL**.
3. Use **Copy merge tag** to get `{{trigger_link.<key>}}`. Paste it into an SMS, email or workflow message; each contact gets a personal link.

**Copy tracked URL** gives a plain link for places without a contact (a social post, for example). Its clicks are counted but not tied to anyone.

### Results

The list shows clicks and unique clicks per link. Analytics show **Clicks per Day** for 30 days, clicks by link and recent clicks. Link scanners and bots are ignored.
