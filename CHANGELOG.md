# Changelog

## Unreleased

- Improve transcript and streaming responsiveness by isolating committed history, completed Markdown blocks, syntax highlighting, and file-path link lookups from streaming and background thread updates.

- Fix a terminal pane showing the previous terminal's screen under its own after switching threads, and terminals breaking after one that showed an emoji like 👋🏽 was closed.
- Redesign Thread details (⌘I) as a compact utility rail on the window's ground with active thread surfaces (Canvas, Board, Processes, open panes), related/referenced threads, and collapsible Files touched, Tools called, and Metadata sections.
- Add Delete project… to a project's right-click menu and Edit project, with an opt-in checkbox to also delete its folder(s) from disk.
- Terminal panes: press Escape twice quickly to release keyboard capture back to Superego (Return re-enters the terminal).
- Lead's board now opens automatically only when lanes, a plan, or a decision appear instead of opening empty on every project click.
- Superego for Linux: an AppImage and a tar.gz, for x64 and arm64, beside the Mac app in each release.
- On Linux, the AppImage updates itself.
- On Linux, Check for Updates… is in the Help menu, and an AppImage kept in a folder it can't write to (like /opt) says to move it instead of updating.
- On Linux, updates are signed with Superego's own key, and one that isn't is refused.
- Ask to allow another machine's installed extension UI in its threads, in a pane it would add, and in Settings → Machines; `superego profile allow-ui` takes its name too.
- On Linux, the Window menu no longer offers macOS's Zoom, which did nothing there.
- On Linux, the window's minimise, maximise and close buttons sit in its title bar, and the app menu opens from a button at its start.
- On Linux and Windows, the app menu's button sits over the collapsed sidebar's column, and the sidebar's button no longer hangs over the thread's edge or moves as the sidebar collapses.
- On Linux, the windows show Superego's icon in the taskbar and window switcher, not Electron's.
- On Linux, Show in tray is off by default, and closing the last window quits Superego where the desktop has no tray.
- Signing in to an MCP server or provider now ends on a clear “Signed in to …” line with Done, and an MCP server signed in to reads Ready instead of Stopped, without a stale “session ended” error.
