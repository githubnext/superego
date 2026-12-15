<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/header-dark.webp"><img src="docs/header.webp" alt="The Superego window: threads in the sidebar, one building a web page, and the page beside it" width="800"></picture></p>

# Superego

A desktop app for running coding agents, with a daemon on each machine that keeps them running when the app is closed.
The same window works in a browser and on a phone.

[All downloads](https://githubnext.github.io/superego/#install) · [Docs](https://githubnext.github.io/superego/docs/)

## Quick install

**Mac (Apple Silicon)** — Homebrew:

```sh
brew install --cask mikker/tap/superego
```

**Mac (Apple Silicon) or Linux (x64 or arm64)** — Terminal:

```sh
curl -fsSL https://githubnext.github.io/superego/install.sh | bash
```

**[Windows (WSL)](https://githubnext.github.io/superego/docs/#superego-on-windows-wsl)** — PowerShell:

```powershell
irm https://github.com/githubnext/superego/releases/latest/download/install-wsl.ps1 | iex
```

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
