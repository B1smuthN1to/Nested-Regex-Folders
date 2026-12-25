# Regex Nested Folders

`Pack/HUD/Bars` makes a lot more sense as three folders than one long name. This extension turns paths into a folder tree you can switch on or off in Lumiverse’s **Regex Scripts** tab. Prefer to leave the saved paths alone? Choose virtual folders.

## Before and after

```text
Flat list:                 Nested view:
  Pack/HUD/Bars              Pack
  Pack/HUD/Tooltips            HUD
  Pack/Audio/Alerts              Bars
                                 Tooltips
                               Audio
                                 Alerts
```

## Features

- **Toggleable Nested View**: Switch the folder tree on or off from the compact toolbar at the top of the Regex Scripts panel (or via the Command Palette).
- **Native Menus & Controls**: Keeps Lumiverse’s folder menus, inline renaming, click-to-expand, preset bindings, and script execution order without reparenting React DOM nodes.
- **Configurable Path Delimiters**: Nest automatically on `/` and `\` by default, with optional toggles for `>` / `›`, `::`, ` - ` (spaced dash), ` · ` (middle dot), ` | ` (spaced pipe), or any custom delimiter.
- **Parent Subtree Context Menu**: Right-click (or long-press on mobile) any parent folder to expand/collapse descendants, create subfolders, rename or move the subtree, or batch enable/disable all scripts in that subtree.
- **Tree Organizer Modal**: Inspect folders across `All`, `Global`, `Character`, and `Chat` scopes, multi-select flat folders to group them under a parent, or assign uncategorized scripts to nested folders.

## What gets saved?

- **Virtual folders (`virtual` mode):** Stores parent grouping in extension settings only. Script `folder` strings are left alone.
- **Script path updates (`script_folder` mode):** Writes nested paths (such as `Parent/Child`) onto matching scripts that are writable.
- **Automatic mode (`auto`, default):** Writes script paths only when every affected script is writable (either individually mutable via `can_mutate` or allowed via `regex_scripts_unrestricted`) **and** unversioned (`folder_version` is empty). Otherwise, it falls back to virtual grouping.

## Installation & Requirements

Install as a Lumiverse Spindle extension from this repository (`spindle.json` identifier: `regex_nested_folders`).

- **Minimum Lumiverse version:** `1.0.0` (declared in `spindle.json`).
- **Build from source:**

```sh
npm install
npm run build
```

The built entrypoints are `dist/backend.js` and `dist/frontend.js`.

## Permissions

| Permission | Reason |
| --- | --- |
| `ui_panels` | Renders the tree toggle, subtree menus, and Tree Organizer UI inside the Regex Scripts tab. |
| `regex_scripts` | Reads scripts and updates writable scripts when script-path updates are allowed. |
| `regex_scripts_unrestricted` | Optional broader write permission used when moving or batch-updating scripts that are not individually marked `can_mutate`. |
