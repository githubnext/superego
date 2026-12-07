// A Linux app on a Windows desktop through WSLg: WSLg's compositor gives its windows a scale of 1 whatever Windows'
// display scale is (Settings → Display → Scale), so on a 4K screen at 150% the app shows at two-thirds the size of the
// Windows apps beside it. Its own HiDPI setting (`WESTON_RDP_HI_DPI_SCALING` in .wslgconfig) only magnifies the
// window's pixels, blurred. So the app asks Windows for its scale as it starts and draws at that itself (Chromium's
// `--force-device-scale-factor`), sharp. It's Windows' scale as the user signed in (`AppliedDPI`, the main screen's):
// one for every screen, as X11 has, so a second screen at another scale shows the app at the main one's.

/** What reading the scale needs: the environment, whether a path is there, and running a Windows program. */
export type WslgIO = {
  env: NodeJS.ProcessEnv
  exists: (path: string) => boolean
  /** Run `program` (a Windows one, through WSL's interop) with `args`: what it prints. Throws if it can't. */
  run: (program: string, args: string[]) => string
}

/**
 * The scale to draw at under WSLg (1.5 for Windows at 150%), or undefined: not under WSLg, Windows at 100%, or no
 * answer from it (interop off: WSL can't run Windows programs). Throws only for an answer it can't read.
 */
export function wslgScale({ env, exists, run }: WslgIO): number | undefined {
  if (!env.WSL_DISTRO_NAME || !exists('/mnt/wslg')) return undefined
  let out: string
  try {
    out = run('reg.exe', ['query', 'HKCU\\Control Panel\\Desktop\\WindowMetrics', '/v', 'AppliedDPI'])
  } catch {
    // No interop, or no reg.exe on the PATH (`appendWindowsPath = false`): drawn at 1, as WSLg has it.
    return undefined
  }
  const dpi = /AppliedDPI\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(out)?.[1]
  if (!dpi) throw new Error(`Windows' display scale: reg.exe said ${JSON.stringify(out.trim())}`)
  const scale = parseInt(dpi, 16) / 96
  return scale > 1 ? scale : undefined
}
