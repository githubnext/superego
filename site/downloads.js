export function platform({ userAgent, maxTouchPoints }) {
  if (/Android|Mobile|iPhone|iPad|iPod|CrOS/i.test(userAgent)) return
  if (/Macintosh/i.test(userAgent)) return maxTouchPoints > 1 ? undefined : 'mac'
  if (/Windows NT/i.test(userAgent)) return 'windows'
  if (/Linux/i.test(userAgent)) return 'linux'
}

export function macZip({ assets }) {
  const prefix = 'https://github.com/githubnext/superego/releases/download/'
  for (const suffix of ['mac-arm64', 'arm64']) {
    const pattern = new RegExp(`^Superego-\\d+\\.\\d+\\.\\d+-${suffix}\\.zip$`)
    const asset = assets.find(({ name, browser_download_url: url }) =>
      pattern.test(name) && url?.startsWith(prefix) && url.endsWith(`/${name}`))
    if (asset) return asset.browser_download_url
  }
}

function addCopyButton(code) {
  const button = document.createElement('button')
  button.textContent = 'Copy'
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(code.textContent)
      button.textContent = 'Copied'
    } catch (error) {
      console.error(error)
      window.getSelection().selectAllChildren(code)
      button.textContent = 'Copy manually'
    }
    setTimeout(() => { button.textContent = 'Copy' }, 2000)
  }
  code.after(button)
}

export async function downloads() {
  const primary = document.querySelector('.links .button')
  const mac = document.querySelector('#mac-zip')
  const os = platform(navigator)
  if (os) {
    primary.nextElementSibling.hidden = false
    primary.href = os === 'mac' ? mac.href : `#${os}`
    primary.textContent = {
      mac: 'Mac ZIP on GitHub (Apple Silicon)',
      linux: 'Download for Linux',
      windows: 'Install on Windows (WSL)',
    }[os]
  }
  document.querySelectorAll('.command code').forEach(addCopyButton)

  // Pages and app releases ship independently. Keep the release page usable throughout the lookup.
  try {
    const response = await fetch('https://api.github.com/repos/githubnext/superego/releases/latest', {
      signal: AbortSignal.timeout(6000),
    })
    if (!response.ok) throw new Error(`GitHub releases: ${response.status}`)
    const url = macZip(await response.json())
    if (!url) throw new Error('No Apple Silicon ZIP in the latest release')
    mac.href = url
    mac.textContent = 'Download ZIP'
    if (os === 'mac') {
      primary.href = url
      primary.textContent = 'Download for Mac (Apple Silicon ZIP)'
    }
  } catch (error) {
    console.error(error)
  }
}
