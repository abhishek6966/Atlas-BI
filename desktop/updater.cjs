// Automatic updates for the installed (NSIS) Windows app, from GitHub Releases.
//
// electron-builder writes latest.yml and a .blockmap next to the installer and
// bakes the release location into resources/app-update.yml. electron-updater reads
// that, downloads only the changed blocks in the background and installs on quit.
// The app is not code-signed, so the update is not signature-checked: electron-updater
// only checks the publisher when `win.publisherName` is set, and it is not.
//
// Off for the portable exe (PORTABLE_EXECUTABLE_DIR), for development runs
// (app.isPackaged is false) and anywhere but Windows. Failures (offline, rate
// limit, no release yet) are logged quietly and never reach the user.
const { app, dialog, Menu, MenuItem } = require("electron");

const FIRST_CHECK_MS = 8000;
const EVERY_MS = 6 * 60 * 60 * 1000;

function updatesEnabled() {
  return (
    app.isPackaged &&
    process.platform === "win32" &&
    !process.env.PORTABLE_EXECUTABLE_DIR &&
    !process.env.ATLAS_NO_UPDATE &&
    !process.env.ATLAS_ELECTRON_PDF &&
    !process.env.ATLAS_ELECTRON_SHOT
  );
}

const log = (...a) => console.warn("[updater]", ...a);

/** Start checking for updates. Returns { check } or null when updates are off. */
function setupAutoUpdate(getWindow) {
  if (!updatesEnabled()) return null;
  let autoUpdater;
  try {
    ({ autoUpdater } = require("electron-updater"));
  } catch (err) {
    log("electron-updater is not available:", err && err.message);
    return null;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.logger = { info() {}, warn: log, error: log, debug() {} };

  let manual = false;
  let busy = false;
  let ready = null; // version downloaded and waiting for a restart
  const parent = () => {
    const w = getWindow && getWindow();
    return w && !w.isDestroyed() ? w : undefined;
  };
  const say = (opts) => {
    const w = parent();
    return (
      w ? dialog.showMessageBox(w, opts) : dialog.showMessageBox(opts)
    ).catch(() => ({ response: 1 }));
  };

  autoUpdater.on("update-downloaded", async (info) => {
    ready = info && info.version;
    busy = false;
    const { response } = await say({
      type: "info",
      title: "Atlas BI update",
      message: `Atlas BI ${ready} is ready, restart to update`,
      detail:
        "Your projects and files are kept. Choose Later to update the next time you close Atlas BI.",
      buttons: ["Restart now", "Later"],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (response === 0) autoUpdater.quitAndInstall();
  });
  autoUpdater.on("update-not-available", async () => {
    busy = false;
    if (manual)
      await say({
        type: "info",
        title: "Atlas BI",
        message: `Atlas BI ${app.getVersion()} is up to date.`,
        buttons: ["OK"],
      });
    manual = false;
  });
  autoUpdater.on("error", async (err) => {
    busy = false;
    log("check failed:", err && err.message);
    if (manual)
      await say({
        type: "info",
        title: "Atlas BI",
        message: "Could not check for updates.",
        detail: "Check your internet connection and try again later.",
        buttons: ["OK"],
      });
    manual = false;
  });

  const check = (byUser) => {
    if (busy) return;
    if (ready) {
      if (byUser) autoUpdater.emit("update-downloaded", { version: ready });
      return;
    }
    busy = true;
    manual = !!byUser;
    try {
      Promise.resolve(autoUpdater.checkForUpdates()).catch((err) => {
        busy = false;
        log("check failed:", err && err.message);
      });
    } catch (err) {
      busy = false;
      log("check failed:", err && err.message);
    }
  };

  setTimeout(() => check(false), FIRST_CHECK_MS);
  setInterval(() => check(false), EVERY_MS);

  // "Check for updates…" at the end of the standard Help menu; no other UI changes.
  try {
    const menu = Menu.getApplicationMenu();
    const help =
      menu &&
      menu.items.find(
        (i) => i.role === "help" || /^help$/i.test(String(i.label)),
      );
    const own =
      help &&
      help.submenu &&
      Array.isArray(help.submenu.items) &&
      help.submenu.items.find((i) => i.id === "atlas-check-updates");
    if (own) {
      // The Atlas menu already has the item: point it at the updater.
      own.click = () => check(true);
    } else if (help && help.submenu) {
      help.submenu.append(new MenuItem({ type: "separator" }));
      help.submenu.append(
        new MenuItem({ label: "Check for updates…", click: () => check(true) }),
      );
      Menu.setApplicationMenu(menu);
    }
  } catch (err) {
    log("menu item not added:", err && err.message);
  }
  return { check };
}

module.exports = { setupAutoUpdate, updatesEnabled };
