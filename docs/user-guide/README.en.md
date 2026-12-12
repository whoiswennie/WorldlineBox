# User Guide

Use WorldlineBox on Windows to run DSH, work with companions or manage local assets. See also the [Chinese guide](https://github.com/whoiswennie/WorldlineBox/blob/main/docs/user-guide/README.md).

- [Install](installation.en.md) — Windows installation and upgrades, build notes for other platforms
- [Basics](basics.en.md) — libraries, importing, workspace tabs, custom folder/collection appearance, browsing layouts, tags, collections, and the viewer
- [DSH launcher](dsh-launcher.md) (Chinese) — runtimes, instances, plugins, backups and recovery
- [Companions](companions.en.md) — chat, profiles, growth, relationships, journals, dreams, desktop companions and DSH tasks
- [Built-in browser](browser.en.md) — tabs, bookmarks, session storage, downloads, and built-in asset capture
- [Search and filters](search-and-filters.en.md) — advanced query syntax, filter dimensions, and Shift multi-select
- [WebDAV cloud sync](sync.en.md) — server configuration, library binding, auto-sync, opening remote synced libraries
- [AI analysis](ai.en.md) — supported assets, automatic/manual analysis, jobs, and privacy
- [Browser extension](browser-extension.en.md) — save images, video and audio from Chrome or Edge
- [Using plugins](plugins.en.md) — install, enable, update, and uninstall plugins
- [Automation](automation.en.md) — automation scripts and MCP client connections
- [Troubleshooting](troubleshooting.en.md) — common problems and fixes

## Quick start

After [installation](installation.en.md), choose a section in the left sidebar.

- **Launcher** — Wait for the built-in **WorldlineBox DSH** instance, then open the web workbench or terminal.
- **Companions** — Configure chat in **Settings → Global model**. Choose a companion in **Directory** or use the plus button to create one. To continue on your phone, [pair the Android client](companions.en.md#continue-on-android).
- **Assets** — Create or open a local library and drop in files or folders. Double-click to preview an item or right-click for more actions. See [WebDAV sync](sync.en.md) to sync your library across devices.

## Interface at a glance

The launcher and companions work without a library. Open **Settings** at the bottom of the sidebar or press `Ctrl+,`. In **Assets**, the library navigation is on the left, the canvas is in the middle and the details panel is on the right. Use the top toolbar to import, search, filter and sort.

![WorldlineBox library overview](../assets/ui/WorldlineBox-Preview.png)

See [Basics](basics.en.md) for the complete workflow.

```mermaid
flowchart LR
    A[Create library] --> B[Import files or folders]
    B --> C[Browse masonry canvas]
    C --> D{Organize}
    D --> E[Tags and collections]
    D --> F[Folders and metadata]
    C --> G[Search and filter]
    C --> H[Open viewer]
    H --> I[Inspect or edit metadata]
    C --> J[Trash and restore]
    C --> K[AI analysis]
```

## Documentation status

This directory describes the current user-facing product. See [desktop releases](https://github.com/whoiswennie/WorldlineBox/releases) for changes between releases.
