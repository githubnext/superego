<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/header-dark.webp"><img src="docs/header.webp" alt="The Superego window: threads in the sidebar, one building a web page, and the page beside it" width="800"></picture></p>

# Superego

A desktop app for running coding agents, with a daemon on each machine that keeps them running when the app is closed.
The same window works in a browser and on a phone.

- **Download:** [the latest release](https://github.com/githubnext/superego/releases/latest) (macOS Apple Silicon, Linux AppImage / tar.gz for x64 and arm64) or [install on Windows (WSL)](https://githubnext.github.io/superego/docs/#superego-on-windows-wsl)
- **Docs:** [githubnext.github.io/superego](https://githubnext.github.io/superego/docs/)

## Develop

```sh
pnpm install
pnpm dev          # the app from source; its daemon lives in ~/.superego
pnpm typecheck
pnpm test
pnpm check:diff   # what your branch's diff needs: typecheck, its tests, its smoke areas
pnpm smoke        # the app end to end, headless (pnpm smoke:remote: on workbox)
```

[AGENTS.md](AGENTS.md) has the house rules and which checks to run when. [docs/development.md](docs/development.md)
covers the repository's layout and the rest of the commands; [docs/design.md](docs/design.md) the architecture;
[docs/releasing.md](docs/releasing.md) releases.

## Licence

[MIT](LICENSE)
