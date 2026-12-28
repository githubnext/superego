// The preload of the controls over a driven page (main/driving-controls.ts), whose document runs no script of its own:
// it draws them as the main process says, answers how large they are, and passes on a press.
import { ipcRenderer } from 'electron'
import { controlAt, DRIVING_CONTROLS, sizeControls, type DrivingControlsLook } from '../shared/driving-controls.ts'

ipcRenderer.on(DRIVING_CONTROLS, (_event, look: DrivingControlsLook, zoom: number) => {
  const el = document.querySelector<HTMLElement>('.driving-controls')!
  el.style.setProperty('--driving-accent', look.accent)
  el.style.setProperty('--driving-text', look.text)
  sizeControls(el, look)
  for (const button of el.querySelectorAll<HTMLElement>('[data-control]')) button.classList.toggle('is-focused', button.dataset.control === look.focus)
  // Measured as they are at 1, then drawn at the window's zoom.
  document.documentElement.style.zoom = ''
  const { width, height } = el.getBoundingClientRect()
  document.documentElement.style.zoom = String(zoom)
  ipcRenderer.send(DRIVING_CONTROLS, 'size', width, height)
})
window.addEventListener('DOMContentLoaded', () => ipcRenderer.send(DRIVING_CONTROLS, 'ready'))
window.addEventListener('click', (event) => {
  const control = event.isTrusted ? controlAt(event.target) : undefined
  if (control) ipcRenderer.send(DRIVING_CONTROLS, control)
})
