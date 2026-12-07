// What a client process needs to reach a daemon, without loading the daemon itself.
export { connectSocket, isListening } from './server.ts'
export { appEnv, appSocketPath, daemonStarting, defaultDataDir, isPipe, pidPath, socketPath, spawnDaemon, STARTING } from './paths.ts'
export { readBuild, readBundledBuild, readCommit, writeBuild, writeCommit } from './build.ts'
export { watchFiles } from './watch-files.ts'
export { appImageCommand, leaveAppImage } from './appimage.ts'
export { installService, keepsRunning, startService, uninstallService } from './service.ts'
