/** No canvas in happy-dom: a 2D context that draws nothing, its glyphs a size. */
export function stubCanvas() {
  const metrics = { width: 8, actualBoundingBoxAscent: 10, actualBoundingBoxDescent: 3, fontBoundingBoxAscent: 10, fontBoundingBoxDescent: 3 }
  const context = new Proxy({} as Record<string | symbol, unknown>, {
    get: (set, key) => key in set ? set[key] : key === 'measureText' ? () => metrics
      : key === 'getImageData' ? () => ({ data: [0, 0, 0, 255] }) : () => undefined,
    set: (set, key, value) => { set[key] = value; return true },
  })
  HTMLCanvasElement.prototype.getContext = (() => context) as never
}
