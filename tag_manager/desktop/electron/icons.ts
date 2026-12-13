import path from "node:path";
import { readFileSync } from "node:fs";
import { app, nativeImage, type NativeImage } from "electron";

export function resolveIconPath(name: string): string {
  const root = app.isPackaged ? app.getAppPath() : path.resolve(__dirname, "..");
  return path.join(root, "resources", "icons", name);
}

export function createTrayIcon(hasActiveBilling: boolean): NativeImage {
  const name = hasActiveBilling ? "tray-billing" : "tray-idle";
  const image = nativeImage.createFromBuffer(readFileSync(resolveIconPath(`${name}.png`)));
  image.addRepresentation({
    scaleFactor: 2,
    buffer: readFileSync(resolveIconPath(`${name}@2x.png`)),
  });
  return image;
}
