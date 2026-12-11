// The profiles that ship with the app: the `app` scope, after the user's own (see @superegotools/daemon's profiles.ts). This
// folder is laid out as a profile source's, each profile in `<name>/profile.ts`, importing only 'superego',
// 'superego/ui', react and Node's built-ins, as any user's profile may. A build copies the profiles to out/profiles,
// beside out/main (@superegotools/app's vite.ts), and the app's daemon serves them from there.
import { existsSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

// From this module's own path, not `new URL('../profiles/', import.meta.url)`: Vite takes that for an asset of a page's
// (a test's in a DOM, through 'superego/testing') and makes it a URL that isn't a file's.
const built = join(dirname(fileURLToPath(import.meta.url)), '..', 'profiles') + sep
const unpacked = built.replace(/\.asar([\\/])/, '.asar.unpacked$1')

/**
 * The app's profiles' folder: this one from source, out/profiles once built. In a packaged app it's unpacked from the
 * archive (`app.asar.unpacked/out/profiles`), where Node's own loader reads a profile's modules.
 */
export const APP_PROFILES_DIR = unpacked !== built && existsSync(unpacked) ? unpacked : built
