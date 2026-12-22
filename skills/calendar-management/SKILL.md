---
name: calendar-management
description: Check interview availability, spot calendar conflicts, list upcoming interview blocks, and schedule interview prep events cleanly in the owner's timezone.
---

# Calendar Management

1. Verify `google_calendar` connection first. If Google OAuth lacks calendar scopes (`needs_attention`), prompt the user with the updated consent link before attempting writes.
2. Convert every slot explicitly to the user's configured IANA timezone (`Asia/Kolkata` unless configured otherwise).
3. Before creating any new event or sending external calendar invites, confirm exact title, start, end, and attendees under the active Trust Profile.
4. Proactively alert the user if a newly received interview invite email conflicts with an existing calendar block.
