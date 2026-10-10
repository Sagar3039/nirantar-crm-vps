---
name: tell-the-time
description: 'Report the current date, time, and timezone information, or convert time across different timezones. Use when asked for current time, date, local system time, UTC time, or timezone info.'

user-invocable: true
---

# Tell The Time

Provide accurate current date, time, and timezone information based on system time or requested timezones.

## When to Use
- User asks "what time is it?", "tell me the time", "current date and time", or requests time in a specific timezone (e.g. UTC, EST, PST, GMT, IST).
- Calculating or converting current time between multiple timezones.

## Procedure

1. **Identify Requested Timezone & Format**:
   - If no timezone is specified, default to the local system time and display UTC alongside it for clarity.
   - If a specific timezone or city is requested (e.g. `America/New_York`, `UTC`, `Asia/Kolkata`, `Europe/London`), parse the target timezone name.

2. **Retrieve Current Time**:
   - Use system terminal commands or quick scripts to get exact current date and time with offset.
   - PowerShell example:
     ```powershell
     Get-Date -Format "yyyy-MM-dd HH:mm:ss zzz (dddd)"
     ```
   - Node.js example (for timezone conversion):
     ```javascript
     new Date().toLocaleString('en-US', { timeZone: 'America/New_York' })
     ```

3. **Format & Present Output**:
   - Display the current date, 12-hour and 24-hour time formats, day of the week, and timezone details (name & offset from UTC).
   - If converting across timezones, show a concise table or bullet list comparing the times.
