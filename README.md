# Regex Nested Folders

A Lumiverse Spindle extension that adds toggleable, multi-level nested folder hierarchies to the built-in **Regex Scripts** tab. It is quite the beautiful introduction to a world of convenience and customization.

## Features

- **Toggleable Nested View**: Turn folder nesting on or off directly from the compact toolbar at the top of the Regex Scripts panel (or via the Command Palette).
- **Zero-Crash Native Integration**: Preserves native Lumiverse click-to-expand, right-click folder menus, inline renaming, preset bindings, and script execution order without reparenting React DOM nodes.
- **Configurable Path Delimiters**: Nest automatically on `/` and `\` by default, with optional toggles for `>` / `›`, `::`, ` - ` (spaced dash), ` · ` (middle dot), ` | ` (spaced pipe), or any custom delimiter.
- **Virtual & Path-Based Organization**:
  - **Virtual Overlay**: Group existing or extension-versioned folders into parent folders without altering underlying `folder` strings.
  - **Script Path Updates**: Optionally write nested paths (`Parent/Child`) directly onto scripts when `regex_scripts_unrestricted` is granted.
- **Parent Subtree Context Menu**: Right-click (or long-press on mobile) any parent folder to expand/collapse descendants, create subfolders, rename or move the subtree, or batch enable/disable all scripts in that subtree.
- **Tree Organizer Modal**: Inspect folders across `All`, `Global`, `Character`, and `Chat` scopes, multi-select flat folders to group them under a parent, or assign uncategorized scripts to nested folders.
