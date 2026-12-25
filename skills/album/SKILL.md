---
name: album
description: Open Vibe Album to browse images from the current local conversation.
---

Use the plugin's `open_album` MCP tool when asked to open the conversation album. Pass the conversation UUID when it is supplied by the host or user. If the UUID is unavailable, call without arguments so the user can pick a conversation or use the recent activity marker. For an explicit request to open an independent window, call `open_album_window`. Keep the tool response concise.
