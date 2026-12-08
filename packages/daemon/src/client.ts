// What a client process needs to reach a daemon, without loading the daemon itself.
export { connectSocket, isListening } from './server.ts'
export { appEnv, appSocketPath, daemonStarting, defaultDataDir, isPipe, pidPath, socketPath, spawnDaemon, STARTING } from './paths.ts'
export { readBuild, readBundledBuild, readCommit, writeBuild, writeCommit } from './build.ts'
export { askLoginShell, type LoginShellAnswer } from './login-shell.ts'
export { watchFiles } from './watch-files.ts'
export { appImageCommand, appImageExtracted, CLOSE_INHERITED, fuseMissing, leaveAppImage, withoutInherited } from './appimage.ts'
export { isOwnVariable, OWN_VARIABLES, withoutOwnVariables } from './own-env.ts'
export { installService, keepsRunning, startService, uninstallService } from './service.ts'
