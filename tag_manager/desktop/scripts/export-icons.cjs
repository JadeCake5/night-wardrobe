const { app, BrowserWindow } = require("electron");
const { readFileSync, writeFileSync, mkdtempSync, rmSync } = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");

app.whenReady().then(async () => {
  const temp = mkdtempSync(path.join(os.tmpdir(), "wardrobe-icons-"));
  const root = path.resolve(__dirname, "../resources/icons");
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  try {
    await win.loadURL("data:text/html,<html></html>");
    for (const name of ["icon-a", "icon-a-billing", "icon-a-tray-16", "icon-a-tray-16-billing"]) {
      const svg = readFileSync(path.join(root, `${name}.svg`), "utf8");
      const size = name.includes("tray") ? 256 : 1024;
      const url = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
      const png = await win.webContents.executeJavaScript(`(async () => {
        const image = new Image();
        image.src = ${JSON.stringify(url)};
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = ${size};
        canvas.getContext("2d").drawImage(image, 0, 0, ${size}, ${size});
        return canvas.toDataURL("image/png").split(",")[1];
      })()`);
      writeFileSync(path.join(temp, `${name}.png`), Buffer.from(png, "base64"));
    }
    execFileSync(process.env.PYTHON || "python", [path.join(__dirname, "export-icons.py"), temp, root], { stdio: "inherit" });
  } finally {
    win.destroy();
    rmSync(temp, { recursive: true, force: true });
  }
}).then(() => app.quit()).catch(error => {
  console.error(error);
  app.exit(1);
});
