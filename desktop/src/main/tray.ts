import { app, Menu, nativeImage, Tray } from 'electron'
import { readFileSync } from 'node:fs'
import icon1x from '../../resources/tray.png?asset'
import icon2x from '../../resources/tray@2x.png?asset'
import template1x from '../../resources/trayTemplate.png?asset'
import template2x from '../../resources/trayTemplate@2x.png?asset'

function trayImage() {
  const mac = process.platform === 'darwin'
  const image = nativeImage.createFromPath(mac ? template1x : icon1x)
  image.addRepresentation({ scaleFactor: 2, buffer: readFileSync(mac ? template2x : icon2x) })
  if (mac) image.setTemplateImage(true)
  return image
}

export interface TrayActions {
  open(): void
  quit(): void
}

export function createTray(actions: TrayActions): Tray {
  const tray = new Tray(trayImage())
  tray.setToolTip(app.getName())
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open', click: actions.open },
      // Opens the window; the fetch itself starts only from a click there (the student must be present, DS-08).
      { label: 'Fetch my records…', click: actions.open },
      { type: 'separator' },
      { label: 'Quit', click: actions.quit },
    ]),
  )
  // macOS opens the menu on click by itself; elsewhere a click should open the window.
  if (process.platform !== 'darwin') tray.on('click', actions.open)
  return tray
}
