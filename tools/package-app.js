// Packs the Electron app into <out>/Handshake-win32-x64 (Handshake.exe + resources/app), called by
// tools/release.ps1 before the native parts are published next to it and vpk turns it into an installer.
// Usage: node tools/package-app.js <version> <out dir>

const fs = require("node:fs");
const path = require("node:path");
const { packager } = require("@electron/packager");

const ROOT = path.join(__dirname, "..");
// Only these go into resources/app. hs-engine, hs-taskbar, the Android APK and adb are added by
// release.ps1 at the paths src/main/*.js look for in a published build (engine/bin, taskbar/bin...).
const KEEP = ["/package.json", "/src", "/assets", "/node_modules"];
// Dev-only pages left out of the official build (the PC app hides their buttons when packaged)
const DROP = ["/src/ios/mockup.html"];

async function main() {
  const [version, out] = process.argv.slice(2);
  if (!version || !out) throw new Error("Usage: node tools/package-app.js <version> <out dir>");

  const [dir] = await packager({
    dir: ROOT,
    out: path.resolve(out),
    name: "Handshake",
    executableName: "Handshake",
    platform: "win32",
    arch: "x64",
    icon: path.join(ROOT, "assets", "icon.ico"),
    appVersion: version,
    buildVersion: version,
    appCopyright: "Handshake",
    win32metadata: { CompanyName: "Handshake", ProductName: "Handshake", FileDescription: "Handshake" },
    // No asar: hs-engine.exe, system.ps1 and velopack's native module must be real files on disk.
    asar: false,
    prune: true, // dependencies only, no electron / packager
    overwrite: true,
    ignore: (file) => file !== "" && (DROP.includes(file) || !KEEP.some((keep) => file === keep || file.startsWith(keep + "/"))),
  });

  // velopack ships its native module for every OS (~20 MB); this build only needs Windows x64.
  const native = path.join(dir, "resources", "app", "node_modules", "velopack", "lib", "native");
  for (const name of fs.readdirSync(native)) {
    if (name.endsWith(".node") && name !== "velopack_nodeffi_win_x64_msvc.node") fs.rmSync(path.join(native, name));
  }
  console.log(dir);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
