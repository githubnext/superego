// Packaging the app, for the platform it's run on: on macOS `<name>.app` and a zip, on Linux an AppImage and a tar.gz,
// all in the app's dist/. Run after `electron-vite build`. Nothing is cross-built: the native modules the build copies
// into out/node_modules (node-pty) are this machine's, so each package is made on its own kind of machine (a Linux
// arm64 one on an arm64 box, the x64 one on an x64 box).
//
// The build bundles everything into out/ (native modules beside it, in out/node_modules, unpacked from the archive),
// so the app ships only out/, resources/ and a package.json with no dependencies: it's staged in dist/app and electron-builder packs that (never the workspace's node_modules), on the
// Electron already installed (nothing is downloaded). electron-builder runs through npx, outside the workspace, so its
// own dependencies stay out of the lockfile. The daemon runs from inside the bundle, on the app's own Electron as Node.
//
// The macOS icon: an Icon Composer document, resources/<id>.icon, is compiled with actool into an Assets.car that
// electron-builder copies into the bundle, named by CFBundleIconName, so macOS draws its light, dark, tinted and clear
// variants itself. resources/icon.icns is the fallback older macOS shows.
//
// Signing: with an identity ("Developer ID Application: …"), electron-builder signs every nested piece of code, inside
// out, with the hardened runtime and the entitlements Electron needs (its JIT, and the daemon on it as Node). Without
// one, the bundle is signed ad hoc, for this computer. Notarizing (which needs an identity) submits the signed app to
// Apple, waits for it, and staples the ticket into the bundle before it's zipped, so it opens offline too.
//
// Linux: the icon is resources/linux-icons, a PNG per size (<n>x<n>.png, made from resources/icon.png, as
// `magick icon.png -filter Lanczos -resize <n>x<n> -depth 8 -strip linux-icons/<n>x<n>.png`), installed into the
// hicolor theme. The desktop entry is named by the bundle id (`<bundleId>.desktop`), and the app's package.json says the
// same as `desktopName`: Electron takes its window class (X11) and app id (Wayland) from it, so the desktop ties the
// windows to the launcher, its name and icon. A release's Linux package has an `updateFeed` too: the folder of the
// release's files, where `latest-linux.yml` (`linuxUpdateFeed`) names its AppImage; the AppImage updates itself from it
// with electron-updater, which keeps what it downloads under the name app-update.yml gives it. The AppImage's name has
// no version in it: the update replaces the file in place.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { AppConfig } from '@superegotools/protocol'

/** How notarytool signs in: a profile it stored in the keychain (`notarytool store-credentials`), or an API key. */
export type NotaryAuth = { profile: string } | { key: string; keyId: string; issuer: string }

export type PackageOptions = {
  /** Reverse-DNS bundle id; defaults to `dev.superego.<id>`. */
  bundleId?: string
  /** Code signing identity ("Developer ID Application: …"); unset signs ad hoc, for this computer. */
  identity?: string | null
  /** Notarize and staple the signed app; needs `identity`. */
  notarize?: NotaryAuth | null
  /** The version the app says it is (and its zip is named by); defaults to the package.json's. */
  version?: string
  /**
   * Where the app looks for updates (a release's build: on macOS the app config's `updateFeed`, on Linux the folder it's
   * in); unset, it never updates itself.
   */
  updateFeed?: string
}

/**
 * Exactly this electron-builder: the Linux package relies on what its AppRun does (appimage.ts in @superegotools/daemon: the
 * lists it adds to, the `--no-sandbox` it adds), which a newer release may change. Check those again to move it on.
 */
const BUILDER = 'electron-builder@26.18.0'

/**
 * Electron's V8 writes executable memory, in the app and in the daemon it runs as Node; and a page in a Browser pane may use
 * the camera and microphone once the user allows it (and macOS does: the hardened runtime refuses them without these).
 */
const ENTITLEMENTS = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>com.apple.security.cs.allow-jit</key><true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
  <key>com.apple.security.device.camera</key><true/>
  <key>com.apple.security.device.audio-input</key><true/>
</dict></plist>
`

/** What macOS says as it first asks to let the app use the camera or microphone: for a site the user allowed in a Browser pane. */
const USAGE = {
  NSCameraUsageDescription: 'So a site you allow in a Browser pane can use the camera.',
  NSMicrophoneUsageDescription: 'So a site you allow in a Browser pane can use the microphone.',
}

/** The platforms there's a package for: the one it runs on makes its own. */
export type PackagePlatform = 'darwin' | 'linux'

export async function packageApp(root: string, app: AppConfig, options: PackageOptions = {}): Promise<string[]> {
  const platform = process.platform
  if (platform !== 'darwin' && platform !== 'linux') throw new Error(`No package for ${platform}: build it on macOS or Linux`)
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: string; description?: string }
  if (!existsSync(join(root, 'out/main/main.js'))) throw new Error('Nothing built: run electron-vite build first')
  if (options.notarize && !options.identity) throw new Error('Notarizing needs a signing identity')
  if (platform === 'linux' && (options.identity || options.notarize)) throw new Error('Signing and notarizing are for macOS: a Linux package is neither')
  const version = options.version ?? pkg.version ?? '0.0.0'
  const appId = options.bundleId ?? app.bundleId ?? `dev.superego.${app.id}`

  // Stage: what the app is, and nothing else (the icon sources are made into the package's own icons).
  const stage = join(root, 'dist/app')
  const output = join(root, 'dist')
  rmSync(stage, { recursive: true, force: true })
  mkdirSync(stage, { recursive: true })
  cpSync(join(root, 'out'), join(stage, 'out'), { recursive: true })
  if (existsSync(join(root, 'resources'))) cpSync(join(root, 'resources'), join(stage, 'resources'), { recursive: true, filter: (path) => !/\.icon(\/|$)|\/linux-icons\/(?!256x256\.png$)/.test(path) })
  writeFileSync(join(stage, 'package.json'), JSON.stringify(stagedPackageJson(platform, app, {
    version, description: pkg.description ?? app.name, appId, ...(options.updateFeed ? { updateFeed: options.updateFeed } : {}),
  }), null, 2))

  // The Electron this app runs on, as installed: its version and its unpacked dist.
  const electron = dirname(createRequire(join(root, 'package.json')).resolve('electron/package.json'))
  const electronVersion = (JSON.parse(readFileSync(join(electron, 'package.json'), 'utf8')) as { version: string }).version
  // Electron fetches its binary when first run, which a fresh install (a release's own worktree) hasn't been yet.
  if (!existsSync(join(electron, 'dist'))) execFileSync('node', ['install.js'], { cwd: electron, stdio: 'inherit' })
  const config = {
    appId,
    productName: app.name,
    electronVersion,
    electronDist: join(electron, 'dist'),
    directories: { output, buildResources: join(stage, 'resources') },
    // The author types (out/types) and TypeScript's compiler with its lib.*.d.ts (out/node_modules/@typescript) on
    // their own: electron-builder leaves every *.d.ts out of the app's files, but not out of a set of files from
    // elsewhere. A set's walk skips any node_modules it meets, so the compiler's starts inside.
    files: [
      'out/**', '!out/types{,/**}', '!out/node_modules/@typescript{,/**}', 'resources/**', 'package.json',
      { from: 'out', to: 'out', filter: ['types/**'] },
      { from: 'out/node_modules/@typescript', to: 'out/node_modules/@typescript', filter: ['**/*'] },
    ],
    asar: true,
    // Native modules (copied into out/node_modules by the build) are loaded from the disk, not the archive; the skill
    // (out/skill) is read there by agents, whose shells can't read the archive; the app's profiles (out/profiles) are
    // loaded by the daemon's Node loader, and read by agents too.
    asarUnpack: ['out/node_modules/**', 'out/skill/**', 'out/profiles/**'],
    npmRebuild: false,
    ...(platform === 'darwin' ? { mac: macConfig(root, stage, app, options) } : {
      linux: linuxConfig(root, stage, app, process.arch),
      // The AppImage's static runtime (type2-runtime): it mounts with any setuid fusermount, FUSE 3's or 2's, where the
      // default one needs FUSE 2's libfuse.so.2, which most distributions no longer install.
      toolsets: { appimage: '1.0.3' },
      appImage: { artifactName: linuxArtifactName(app, '${version}', process.arch, 'AppImage') },
    }),
  }
  writeFileSync(join(stage, 'electron-builder.json'), JSON.stringify(config, null, 2))
  execFileSync('npx', ['--yes', BUILDER, ...builderTarget(platform), '--projectDir', stage, '--config', join(stage, 'electron-builder.json')], {
    stdio: 'inherit',
    // Only the identity given: no certificate electron-builder might otherwise find in the environment.
    env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
  })
  return platform === 'darwin' ? finishMac(output, app, version, options) : linuxArtifacts(output, app, version)
}

/** The app's package.json in the package: no dependencies, its version, and what the platform's build reads from it. */
export function stagedPackageJson(platform: PackagePlatform, app: AppConfig, { version, description, appId, updateFeed }: {
  version: string; description: string; appId: string; updateFeed?: string
}): Record<string, unknown> {
  return {
    name: app.id, productName: app.name, version, description, main: 'out/main/main.js', type: 'module',
    // Electron names its windows (X11's WM_CLASS, Wayland's app id) by it: the desktop entry's name, linuxConfig's.
    ...(platform === 'linux' ? { desktopName: `${appId}.desktop` } : {}),
    // Where the updater looks (app-updates.ts).
    ...(updateFeed ? { updateFeed } : {}),
  }
}

/** electron-builder's platform and architecture: this machine's (see the top: nothing is cross-built). */
export function builderTarget(platform: PackagePlatform, arch: string = process.arch): string[] {
  if (platform === 'darwin') return ['--mac']
  if (arch !== 'x64' && arch !== 'arm64') throw new Error(`No Linux package for ${arch}: x64 or arm64`)
  return ['--linux', `--${arch}`]
}

/**
 * What a Linux package's files are called: the architecture in each, and the version in the tar.gz's
 * (`Superego-0.12.0-linux-x64.tar.gz`). Not in the AppImage's (`Superego-linux-x64.AppImage`): an update replaces it
 * under the name it has.
 */
export const linuxArtifactName = (app: AppConfig, version: string, arch: string, ext: string) =>
  ext === 'AppImage' ? `${app.name}-linux-${arch}.${ext}` : `${app.name}-${version}-linux-${arch}.${ext}`

function macConfig(root: string, stage: string, app: AppConfig, options: PackageOptions) {
  const entitlements = join(stage, 'entitlements.plist')
  writeFileSync(entitlements, ENTITLEMENTS)
  // The .icon, compiled for electron-builder to copy in, so it's inside what gets signed.
  const iconDoc = join(root, 'resources', `${app.id}.icon`)
  const icons = join(stage, 'icon')
  if (existsSync(iconDoc)) {
    mkdirSync(icons)
    compileIcon(iconDoc, icons, app.id)
  }
  return {
    target: ['dir'],
    category: 'public.app-category.developer-tools',
    ...(existsSync(join(root, 'resources/icon.icns')) ? { icon: join(root, 'resources/icon.icns') } : {}),
    extendInfo: { ...USAGE, ...(existsSync(icons) ? { CFBundleIconName: app.id } : {}) },
    ...(existsSync(icons) ? { extraResources: [{ from: icons, to: '.' }] } : {}),
    ...(options.identity
      ? { identity: builderIdentity(options.identity), hardenedRuntime: true, gatekeeperAssess: false, entitlements, entitlementsInherit: entitlements, notarize: false }
      : { identity: null }),
  }
}

function linuxConfig(root: string, stage: string, app: AppConfig, arch: string) {
  const icons = join(root, 'resources/linux-icons')
  // electron-updater's file beside the app's resources: the folder it keeps a downloaded update in, under ~/.cache.
  const updaterConfig = join(stage, 'app-update.yml')
  writeFileSync(updaterConfig, `updaterCacheDirName: ${app.id}-updater\n`)
  return {
    target: ['AppImage', 'tar.gz'],
    // The command, and the name of the icon in the theme: `superego`.
    executableName: app.id,
    category: 'Development',
    ...(existsSync(icons) ? { icon: icons } : {}),
    // The desktop entry named by the package.json's desktopName, as Electron names the windows.
    syncDesktopName: true,
    // The architecture as Node says it, for every file (electron-builder's ${arch} is x86_64 in an AppImage's name).
    artifactName: linuxArtifactName(app, '${version}', arch, '${ext}'),
    extraResources: [{ from: updaterConfig, to: 'app-update.yml' }],
  }
}

export const macArtifactName = (app: AppConfig, version: string, arch: string) => `${app.name}-${version}-mac-${arch}.zip`

/** Sign the bundle again (ad hoc) or notarize it, and zip it. */
function finishMac(output: string, app: AppConfig, version: string, options: PackageOptions): string[] {
  // electron-builder names the folder by architecture (mac-arm64, mac): find the bundle it made.
  const folder = readdirSync(output).map((name) => join(output, name)).find((path) => existsSync(join(path, `${app.name}.app`)))
  if (!folder) throw new Error(`No ${app.name}.app in ${output}`)
  const bundle = join(folder, `${app.name}.app`)

  // Unsigned, Electron's own ad hoc signature no longer matches what was changed around it: sign it again.
  if (!options.identity) execFileSync('codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'inherit' })
  execFileSync('codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'inherit' })
  if (options.notarize) notarize(bundle, options.notarize)

  const zip = join(output, macArtifactName(app, version, process.arch))
  rmSync(zip, { force: true })
  execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', bundle, zip])
  return [bundle, zip]
}

/** The AppImage and tar.gz electron-builder made, for this machine's architecture. */
function linuxArtifacts(output: string, app: AppConfig, version: string): string[] {
  const files = ['AppImage', 'tar.gz'].map((ext) => join(output, linuxArtifactName(app, version, process.arch, ext)))
  const missing = files.filter((file) => !existsSync(file))
  if (missing.length) throw new Error(`electron-builder didn't make ${missing.join(', ')}`)
  return files
}

/** The Linux feed's file for `arch`, as electron-updater looks for it in the feed's folder. */
export const linuxUpdateFeedName = (arch: string) => arch === 'x64' ? 'latest-linux.yml' : `latest-linux-${arch}.yml`

/**
 * The Linux feed for an AppImage (`linuxUpdateFeedName`), as electron-updater reads it: the newest version, and where its
 * AppImage is (`url`: absolute, or relative to the feed's folder), with its SHA-512 and size, which the download is
 * checked against, and the size of the blockmap electron-builder appended to it (its last 4 bytes say so), which the
 * download of only what changed reads.
 */
export function linuxUpdateFeed({ version, appImage, url, date = new Date() }: { version: string; appImage: string; url: string; date?: Date }): string {
  const data = readFileSync(appImage)
  const sha512 = createHash('sha512').update(data).digest('base64')
  const blockMapSize = data.readUInt32BE(data.length - 4)
  if (!blockMapSize || blockMapSize > data.length - 4) throw new Error(`${appImage} has no blockmap at its end`)
  // YAML, as JSON is: quoted, so a name or hash is never read as anything else.
  const q = JSON.stringify
  return [
    `version: ${q(version)}`,
    'files:',
    `  - url: ${q(url)}`,
    `    sha512: ${q(sha512)}`,
    `    size: ${data.length}`,
    `    blockMapSize: ${blockMapSize}`,
    `path: ${q(url)}`,
    `sha512: ${q(sha512)}`,
    `releaseDate: ${q(date.toISOString())}`,
    '',
  ].join('\n')
}

/**
 * The feed Squirrel.Mac reads (`serverType: 'json'`): the newest release, and where its zip is. The app updates when
 * `currentRelease` isn't its own version (CFBundleVersion, which is the version), and shows `name` as the version ready.
 */
export function updateFeedJson({ version, zipUrl, notes, date = new Date() }: { version: string; zipUrl: string; notes: string; date?: Date }): string {
  const updateTo = { version, pub_date: date.toISOString(), notes, name: version, url: zipUrl }
  return `${JSON.stringify({ currentRelease: version, releases: [{ version, updateTo }] }, null, 2)}\n`
}

/** electron-builder takes a Developer ID by the name after its kind ("Name (TEAM)"), and picks the kind itself. */
function builderIdentity(identity: string): string {
  return identity.replace(/^Developer ID Application:\s*/, '')
}

/** Submit a signed bundle to Apple's notary service, wait for its verdict, and staple the ticket into the bundle. */
export function notarize(bundle: string, auth: NotaryAuth) {
  const credentials = 'profile' in auth
    ? ['--keychain-profile', auth.profile]
    : ['--key', auth.key, '--key-id', auth.keyId, '--issuer', auth.issuer]
  const work = mkdtempSync(join(tmpdir(), 'superego-notary-'))
  try {
    const upload = join(work, 'upload.zip')
    execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', bundle, upload])
    console.log('Notarizing… (this usually takes a few minutes)')
    const result = JSON.parse(execFileSync('xcrun', ['notarytool', 'submit', upload, '--wait', '--output-format', 'json', ...credentials], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
    })) as { id: string; status: string }
    if (result.status !== 'Accepted') {
      const log = execFileSync('xcrun', ['notarytool', 'log', result.id, ...credentials], { encoding: 'utf8' })
      throw new Error(`Notarization ${result.status} (${result.id}):\n${log}`)
    }
    execFileSync('xcrun', ['stapler', 'staple', bundle], { stdio: 'inherit' })
    execFileSync('spctl', ['--assess', '--type', 'execute', '-vv', bundle], { stdio: 'inherit' })
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/** `<name>.icon` → Assets.car (and <name>.icns) in `into`, as Xcode would. */
export function compileIcon(iconDoc: string, into: string, name: string) {
  const partial = join(into, '.icon-partial.plist')
  execFileSync('xcrun', [
    'actool', iconDoc, '--compile', into, '--app-icon', name, '--enable-on-demand-resources', 'NO', '--development-region', 'en',
    '--target-device', 'mac', '--platform', 'macosx', '--minimum-deployment-target', '26.0', '--output-partial-info-plist', partial,
  ], { stdio: 'pipe' })
  rmSync(partial, { force: true })
}
