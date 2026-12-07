// Under WSLg (the Linux app on a Windows desktop, main/wslg.ts): what the windows are told, as the app's settings
// section `WSLG`'s data, registered only there.

/** The app's settings section whose data is `WslgInfo`: there only under WSLg. */
export const WSLG = 'wslg'

/** What failed of fitting the app to Windows (its fonts, its notifications), said in the windows. */
export type WslgInfo = { problems: string[] }

// Projects on Windows' drives: WSL reaches them over a file share, slow for an agent's many small reads and for Git,
// and without Linux's permissions. Where a project's folder is picked under WSLg, the app says so.

/** Whether `path` is on a Windows drive as WSL mounts them (`/mnt/c`, `/mnt/d/…`). */
export const onWindowsDrive = (path: string) => /^\/mnt\/[a-z](\/|$)/i.test(path.trim())
