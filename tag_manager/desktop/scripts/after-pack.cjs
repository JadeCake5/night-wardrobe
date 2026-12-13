const path = require("node:path");
const os = require("node:os");
const { cpSync, mkdtempSync, rmSync } = require("node:fs");
const { execFileSync } = require("node:child_process");

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== "win32") return;
  const root = context.packager.projectDir;
  const executable = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  const temp = mkdtempSync(path.join(os.tmpdir(), "wardrobe-rcedit-"));
  try {
    cpSync(executable, path.join(temp, "app.exe"));
    cpSync(path.join(root, "resources/icons/icon.ico"), path.join(temp, "icon.ico"));
    execFileSync(path.join(root, "node_modules/electron-winstaller/vendor/rcedit.exe"), [
      "app.exe", "--set-icon", "icon.ico",
    ], { cwd: temp });
    cpSync(path.join(temp, "app.exe"), executable);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
};
