// The application menu (File, Edit, View, Window, Help). Atlas-specific items send a
// "atlas:menu" IPC message ({ action }) to the page, which navigates or acts; the
// standard items use Electron roles. Shortcuts are shown next to each item.
const { app, dialog, shell, Menu } = require("electron");
const path = require("path");

function buildMenu(getWindow, opts = {}) {
  const win = () => {
    const w = getWindow && getWindow();
    return w && !w.isDestroyed() ? w : null;
  };
  const send = (action) => () => {
    const w = win();
    if (w) w.webContents.send("atlas:menu", { action });
  };
  const dataDir = opts.dataDir || path.join(app.getPath("userData"), "atlas-data");
  const openDataFolder = () => shell.openPath(dataDir).catch(() => {});
  const about = () => {
    const w = win();
    const o = {
      type: "info",
      title: "About Atlas BI",
      message: `Atlas BI ${app.getVersion()}`,
      detail: `Turn business documents and spreadsheets into evidence-backed dashboards.\n\nYour data stays on this computer:\n${dataDir}\n\nElectron ${process.versions.electron} · Node ${process.versions.node}\nhttps://github.com/abhishek6966/Atlas-BI`,
      buttons: ["OK"],
    };
    (w ? dialog.showMessageBox(w, o) : dialog.showMessageBox(o)).catch(() => {});
  };
  const checkUpdates = () => {
    if (opts.checkUpdates && opts.checkUpdates()) return;
    const w = win();
    const o = {
      type: "info",
      title: "Atlas BI",
      message: `Atlas BI ${app.getVersion()}`,
      detail: "Automatic updates work in the installed app (AtlasBI-Setup). The portable version does not update itself: download new versions from github.com/abhishek6966/Atlas-BI/releases.",
      buttons: ["OK"],
    };
    (w ? dialog.showMessageBox(w, o) : dialog.showMessageBox(o)).catch(() => {});
  };
  const template = [
    {
      label: "&File",
      submenu: [
        { label: "New Project", accelerator: "CmdOrCtrl+N", click: send("new-project") },
        { label: "New Analysis / Upload Data…", accelerator: "CmdOrCtrl+O", click: send("new-analysis") },
        { label: "All Projects", accelerator: "CmdOrCtrl+Shift+H", click: send("home") },
        { type: "separator" },
        { label: "Export Current View as PDF…", accelerator: "CmdOrCtrl+P", click: send("export-pdf") },
        { label: "Export Current View as HTML…", accelerator: "CmdOrCtrl+Shift+E", click: send("export-html") },
        { type: "separator" },
        { label: "Open Project Folder", click: send("project-folder") },
        { label: "Settings", accelerator: "CmdOrCtrl+,", click: send("settings") },
        { type: "separator" },
        { role: "quit", label: "Exit" },
      ],
    },
    {
      label: "&Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "delete" },
        { role: "selectAll" },
        { type: "separator" },
        { label: "Ask a Question", accelerator: "CmdOrCtrl+K", click: send("ask") },
      ],
    },
    {
      label: "&View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { type: "separator" },
        { label: "Toggle Sidebar", accelerator: "CmdOrCtrl+B", click: send("toggle-sidebar") },
        { label: "Back", accelerator: "Alt+Left", click: send("back") },
        { label: "Forward", accelerator: "Alt+Right", click: send("forward") },
        { type: "separator" },
        { role: "resetZoom", label: "Actual Size" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
        { role: "toggleDevTools" },
      ],
    },
    {
      label: "&Window",
      submenu: [
        { role: "minimize" },
        {
          label: "Maximize / Restore",
          click: () => {
            const w = win();
            if (w) (w.isMaximized() ? w.unmaximize() : w.maximize());
          },
        },
        { role: "close" },
      ],
    },
    {
      label: "&Help",
      role: "help",
      submenu: [
        { id: "atlas-check-updates", label: "Check for Updates…", click: checkUpdates },
        { type: "separator" },
        { label: "AI Models && API Key", click: send("ai-key") },
        { label: "Open Data Folder", click: openDataFolder },
        { type: "separator" },
        { label: "About Atlas BI", click: about },
      ],
    },
  ];
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
  return menu;
}

module.exports = { buildMenu };
