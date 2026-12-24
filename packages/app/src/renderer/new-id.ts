// A new id, wherever the page is served from: over plain http from another computer it's no secure context, and a browser
// gives it no `crypto.randomUUID`. Then it's made here, and given to the page for the extensions' UIs that ask for one.
function made(): `${string}-${string}-${string}-${string}-${string}` {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = bytes[6]! & 0x0f | 0x40
  bytes[8] = bytes[8]! & 0x3f | 0x80
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
if (typeof crypto.randomUUID !== 'function') crypto.randomUUID = made

export const newId = (): string => crypto.randomUUID()
