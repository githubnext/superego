// The profiles that ship with the app: the `app` scope, after the user's own (see @superego/daemon's profiles.ts). This
// folder is laid out as a profile source's, each profile in `<name>/profile.ts`, importing only 'superego',
// 'superego/ui', react and Node's built-ins, as any user's profile may. A build copies the profiles to out/profiles,
// beside out/main (@superego/app's vite.ts), and the app's daemon serves them from there.
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const built = fileURLToPath(new URL('../profiles/', import.meta.url))
const unpacked = built.replace(/\.asar([\\/])/, '.asar.unpacked$1')

/**
 * The app's profiles' folder: this one from source, out/profiles once built. In a packaged app it's unpacked from the
 * archive (`app.asar.unpacked/out/profiles`), where Node's own loader reads a profile's modules.
 */
export const APP_PROFILES_DIR = unpacked !== built && existsSync(unpacked) ? unpacked : built
