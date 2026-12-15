export function platform({ userAgent, maxTouchPoints }) {
  if (/Android|Mobile|iPhone|iPad|iPod|CrOS/i.test(userAgent)) return
  if (/Macintosh/i.test(userAgent)) return maxTouchPoints > 1 ? undefined : 'mac'
  if (/Windows NT/i.test(userAgent)) return 'windows'
  if (/Linux/i.test(userAgent)) return 'linux'
}

function published({ name, browser_download_url: url, state }) {
  const prefix = 'https://github.com/githubnext/superego/releases/download/'
  return state === 'uploaded' && url?.startsWith(prefix) && url.endsWith(`/${name}`)
}

function hasDigest(asset) {
  return /^sha256:[0-9a-f]{64}$/.test(asset.digest)
}

function macZip(assets) {
  for (const suffix of ['mac-arm64', 'arm64']) {
    const pattern = new RegExp(`^Superego-\\d+\\.\\d+\\.\\d+-${suffix}\\.zip$`)
    const asset = assets.find(({ name }) => pattern.test(name))
    if (asset) return asset
  }
}

function addCopyButton(code) {
  const document = code.ownerDocument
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

// Linux packages arrive after publication. WSL also needs the update feed, uploaded last.
export function releaseDownloads({ assets }) {
  const uploaded = assets.filter(published)
  const files = new Map(uploaded.map(a => [a.name, a]))
  const zip = macZip(uploaded)
  const terminal = zip && hasDigest(zip) ? ['Mac'] : []
  const windows = []
  const linux = []
  for (const arch of ['x64', 'arm64']) {
    const name = `Superego-linux-${arch}.AppImage`
    const image = files.get(name)
    const ready = image && files.has(`${name}.sig`)
    linux.push({ arch, url: ready && image.browser_download_url })
    if (!ready) continue
    if (hasDigest(image)) terminal.push(`Linux ${arch}`)
    const feed = arch === 'x64' ? 'latest-linux.yml' : 'latest-linux-arm64.yml'
    if (files.has('install-wsl.ps1') && files.has(feed)) windows.push(arch)
  }
  return { mac: zip?.browser_download_url, terminal, windows, linux }
}

export async function downloads(page = window) {
  const { document, navigator } = page
  const primary = document.querySelector('.links .button')
  const os = platform(navigator)
  function offer(href, text) {
    document.querySelector('#all-downloads').hidden = false
    primary.href = href
    primary.textContent = text
  }

  if (os === 'mac') {
    offer(document.querySelector('#mac-zip').href, 'Download for Mac')
    const format = document.querySelector('#mac-format')
    format.hidden = false
    primary.setAttribute('aria-describedby', format.id)
  }

  // Static HTML links to the release and instructions, never to an unconfirmed upload.
  try {
    const response = await page.fetch('https://api.github.com/repos/githubnext/superego/releases/latest', {
      signal: AbortSignal.timeout(6000),
    })
    if (!response.ok) throw new Error(`GitHub releases: ${response.status}`)
    const { mac, terminal, windows, linux } = releaseDownloads(await response.json())
    if (mac) {
      const zip = document.querySelector('#mac-zip')
      zip.href = mac
      zip.textContent = 'Download ZIP'
      if (os === 'mac') primary.href = mac
    }
    const links = document.querySelector('#linux-assets')
    for (const { arch, url } of linux) {
      if (links.childNodes.length) links.append(' · ')
      if (!url) {
        links.append(`${arch} pending`)
        continue
      }
      const link = document.createElement('a')
      link.href = url
      link.textContent = `AppImage (${arch})`
      links.append(link)
    }
    const available = linux.filter(a => a.url)
    if (os === 'linux' && available.length) {
      offer('#linux', available.length === 1 ? `Download for Linux (${available[0].arch})` : 'Download for Linux')
    }
    if (terminal.length) {
      const template = document.querySelector('#terminal')
      template.content.querySelector('p').textContent = `Terminal (${terminal.join(', ')})`
      template.replaceWith(template.content)
    }
    const status = document.querySelector('#wsl-status')
    if (windows.length) {
      status.textContent = `PowerShell (${windows.join(', ')})`
      const template = document.querySelector('#powershell')
      template.replaceWith(template.content)
      if (os === 'windows') offer('#windows', windows.length === 1 ? `Install on Windows (WSL, ${windows[0]})` : 'Install on Windows (WSL)')
    } else {
      status.textContent = 'Windows installer pending. Check back later.'
    }
  } catch (error) {
    console.error(error)
    document.querySelector('#release-error').textContent = 'Couldn’t check downloads. See the latest release on GitHub.'
  }
  document.querySelectorAll('.command code').forEach(addCopyButton)
}
