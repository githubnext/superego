import { useLayoutEffect, useRef, type DragEvent, type RefObject } from 'react'
import { afterTyped } from '../composer-items.ts'
import { createStore } from '../local-state.ts'
import { sayFailure } from './state.ts'
import type { At } from './model.ts'

const INTERNAL = 'application/x-superego-internal'
export const markInternal = (event: DragEvent) => event.dataTransfer.setData(INTERNAL, '1')
const image = (file: File) => file.type.startsWith('image/')
function accepts(data: DataTransfer) {
  if (data.types.includes(INTERNAL)) return false
  if (!data.types.includes('Files')) return data.types.includes('text/plain') || data.types.includes('text/uri-list')
  // Some OS drags hide their MIME types until drop.
  const files = Array.from(data.items ?? []).filter((item) => item.kind === 'file')
  return files.every((item) => !item.type || item.type.startsWith('image/'))
}

// Some browsers provide the pixels as an inline URI rather than a file. Never resolve a network URL.
function inlineImage(data: DataTransfer, text: string) {
  const uri = data.types.includes('text/uri-list') ? data.getData('text/uri-list').trim() : text
  const match = /^data:(image\/(?:png|jpeg|gif|webp|avif));base64,([a-z0-9+/=]+)$/i.exec(uri)
  if (!match) return
  const bytes = Uint8Array.from(atob(match[2]!), (c) => c.charCodeAt(0))
  return new File([bytes], `image.${match[1]!.slice(6)}`, { type: match[1]! })
}

export type Drop = { files: File[]; text: string }
const failed = (error: unknown) => sayFailure('Sidebar', 'Couldn’t add to the draft', error)
export function promptDrop(open: (drop: Drop) => void | Promise<void>) {
  return {
    onDragOver(event: DragEvent<HTMLElement>) {
      if (!accepts(event.dataTransfer)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
      event.currentTarget.dataset.promptDrop = ''
    },
    onDragLeave(event: DragEvent<HTMLElement>) {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) delete event.currentTarget.dataset.promptDrop
    },
    onDrop(event: DragEvent<HTMLElement>) {
      delete event.currentTarget.dataset.promptDrop
      const data = event.dataTransfer
      if (!accepts(data)) return
      // The drag store is protected again as soon as this handler returns. Browser images often also carry a URL.
      try {
        const files = Array.from(data.files ?? [])
        if (!files.length && data.types.includes('Files')) {
          for (const item of Array.from(data.items ?? [])) {
            const file = item.kind === 'file' && item.getAsFile()
            if (file) files.push(file)
          }
          if (!files.length) return
        }
        if (!files.every(image)) return
        const text = files.length ? '' : data.getData('text/plain')
        const inline = !files.length && inlineImage(data, text)
        if (inline) files.push(inline)
        if (!files.length && !text.trim()) return
        event.preventDefault()
        void Promise.resolve(open({ files, text: files.length ? '' : text })).catch(failed)
      } catch (error) { failed(error) }
    },
  }
}

export const threadTarget = (machine: string, thread: string) => JSON.stringify([machine, thread])
export function threadDrop(at: At, open: () => void) {
  return promptDrop((drop) => {
    stage(threadTarget(at.machine, at.thread.id), drop)
    open()
  })
}

// Only the addressed composer may take the drop, including when clicking the row would stay in place.
const waiting = createStore<{ target: string; drops: Drop[] } | null>('sidebar.drop', null)
export const awaitingDrop = (target: string) => waiting.get()?.target === target
function discardOther(target: string | undefined) {
  const pending = waiting.get()
  if (!pending || pending.target === target) return
  waiting.set(null)
  failed(new Error('The destination changed before the drop reached the prompt'))
}
export function stage(target: string, drop: Drop) {
  discardOther(target)
  waiting.set({ target, drops: [...(waiting.get()?.drops ?? []), drop] })
}
export function useDropDestination(target: string | undefined) {
  useLayoutEffect(() => discardOther(target), [target])
}

export function usePromptDrop(target: string | undefined, input: RefObject<HTMLTextAreaElement | null>, enabled: boolean,
  setText: (update: (text: string) => string) => void, attach: (files: File[]) => void) {
  const pending = waiting.use()
  const frame = useRef<number | undefined>(undefined)
  const cancelFocus = () => { if (frame.current !== undefined) cancelAnimationFrame(frame.current) }
  useLayoutEffect(() => cancelFocus, [target, enabled])
  useLayoutEffect(() => {
    if (!pending || pending.target !== target || waiting.get() !== pending) return
    waiting.set(null)
    const box = input.current
    if (!box || !enabled) return failed(new Error('The prompt is unavailable'))
    box.focus()
    const words = pending.drops.map((drop) => drop.text).filter(Boolean)
    if (words.length) setText((typed) => afterTyped(typed, words))
    for (const drop of pending.drops) if (drop.files.length) attach(drop.files)
    // After the controlled value and any pane's initial focus have landed.
    cancelFocus()
    frame.current = requestAnimationFrame(() => {
      if (input.current !== box || !box.isConnected) return
      box.focus()
      box.setSelectionRange(box.value.length, box.value.length)
    })
  }, [pending, target])
}
