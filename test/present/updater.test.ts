import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import Module from "node:module";

// Run desktop/updater.cjs against stand-ins for electron and electron-updater.
const require_ = createRequire(import.meta.url);

function load(opts: {
  packaged?: boolean;
  platform?: string;
  portable?: boolean;
}) {
  const handlers: Record<string, (...a: any[]) => any> = {};
  const calls = {
    check: 0,
    quit: 0,
    dialogs: [] as any[],
    menu: [] as any[],
    timers: [] as number[],
  };
  let nextButton = 0;
  const helpMenu: any = {
    role: "help",
    submenu: { append: (i: any) => calls.menu.push(i) },
  };
  const electron = {
    app: { isPackaged: opts.packaged ?? true, getVersion: () => "3.2.1" },
    dialog: {
      showMessageBox: async (...a: any[]) => {
        calls.dialogs.push(a[a.length - 1]);
        return { response: nextButton };
      },
    },
    Menu: {
      getApplicationMenu: () => ({ items: [helpMenu] }),
      setApplicationMenu: () => {},
    },
    MenuItem: class {
      constructor(public o: any) {
        Object.assign(this, o);
      }
    },
  };
  const autoUpdater: any = {
    on: (e: string, f: any) => {
      handlers[e] = f;
    },
    emit: (e: string, ...a: any[]) => handlers[e]?.(...a),
    checkForUpdates: async () => {
      calls.check++;
    },
    quitAndInstall: () => {
      calls.quit++;
    },
  };
  const origLoad = (Module as any)._load;
  (Module as any)._load = function (req: string, ...rest: any[]) {
    if (req === "electron") return electron;
    if (req === "electron-updater") return { autoUpdater };
    return origLoad.call(this, req, ...rest);
  };
  const saveP = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", {
    value: opts.platform ?? "win32",
  });
  if (opts.portable) process.env.PORTABLE_EXECUTABLE_DIR = "C:\\tmp";
  else delete process.env.PORTABLE_EXECUTABLE_DIR;
  const realSet = global.setTimeout,
    realInt = global.setInterval;
  const queued: (() => void)[] = [];
  (global as any).setTimeout = (f: any, ms: number) => {
    calls.timers.push(ms);
    queued.push(f);
    return 0;
  };
  (global as any).setInterval = (f: any, ms: number) => {
    calls.timers.push(ms);
    queued.push(f);
    return 0;
  };
  const path = require_.resolve("../../desktop/updater.cjs");
  delete require_.cache[path];
  const mod = require_(path);
  const restore = () => {
    (Module as any)._load = origLoad;
    Object.defineProperty(process, "platform", saveP);
    global.setTimeout = realSet;
    global.setInterval = realInt;
    delete process.env.PORTABLE_EXECUTABLE_DIR;
  };
  return {
    mod,
    handlers,
    autoUpdater,
    calls,
    queued,
    restore,
    pick: (n: number) => {
      nextButton = n;
    },
  };
}

test("updates are off for the portable build, development runs and other systems", () => {
  for (const o of [
    { portable: true },
    { packaged: false },
    { platform: "linux" },
  ]) {
    const t = load(o);
    try {
      assert.equal(t.mod.updatesEnabled(), false);
      assert.equal(
        t.mod.setupAutoUpdate(() => undefined),
        null,
      );
      assert.equal(t.calls.timers.length, 0);
    } finally {
      t.restore();
    }
  }
});

test("the installed app checks a few seconds after start, then every 6 hours", async () => {
  const t = load({});
  try {
    assert.ok(t.mod.setupAutoUpdate(() => undefined));
    assert.deepEqual(t.calls.timers, [8000, 6 * 3600 * 1000]);
    t.queued[0]();
    assert.equal(t.calls.check, 1);
    // A check that is still running is not started twice.
    t.queued[1]();
    assert.equal(t.calls.check, 1);
    assert.equal(t.autoUpdater.autoDownload, true);
    assert.equal(t.autoUpdater.autoInstallOnAppQuit, true);
    assert.equal(t.calls.menu.at(-1).label, "Check for updates…");
  } finally {
    t.restore();
  }
});

test("a downloaded update asks to restart and installs only when the user agrees", async () => {
  for (const [button, quits] of [
    [0, 1],
    [1, 0],
  ] as const) {
    const t = load({});
    try {
      t.mod.setupAutoUpdate(() => undefined);
      t.pick(button);
      await t.handlers["update-downloaded"]({ version: "3.2.1" });
      assert.equal(
        t.calls.dialogs[0].message,
        "Atlas BI 3.2.1 is ready, restart to update",
      );
      assert.deepEqual(t.calls.dialogs[0].buttons, ["Restart now", "Later"]);
      assert.equal(t.calls.quit, quits);
    } finally {
      t.restore();
    }
  }
});

test("offline or failing checks are logged quietly and never throw or show a dialog", async () => {
  const t = load({});
  const warn = console.warn;
  console.warn = () => {};
  try {
    t.mod.setupAutoUpdate(() => undefined);
    t.autoUpdater.checkForUpdates = async () => {
      throw new Error("net::ERR_INTERNET_DISCONNECTED");
    };
    t.queued[0]();
    await new Promise((r) => setImmediate(r));
    await t.handlers["error"](new Error("offline"));
    assert.equal(t.calls.dialogs.length, 0);
    // The menu item does tell the user.
    t.calls.menu.at(-1).click();
    await t.handlers["error"](new Error("offline"));
    assert.equal(t.calls.dialogs.length, 1);
  } finally {
    console.warn = warn;
    t.restore();
  }
});

test("the build config publishes to GitHub and the release uploads latest.yml and the blockmap", async () => {
  const { default: fs } = await import("node:fs");
  const yml = fs.readFileSync("desktop/electron-builder.yml", "utf8");
  assert.match(
    yml,
    /provider: github\n\s+owner: abhishek6966\n\s+repo: Atlas-BI/,
  );
  assert.match(yml, /desktop\/updater\.cjs/);
  const wf = fs.readFileSync(".github/workflows/release.yml", "utf8");
  assert.match(wf, /desktop\/dist\/latest\.yml/);
  assert.match(wf, /desktop\/dist\/\*\.blockmap/);
  assert.match(wf, /--publish never/);
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  assert.ok(
    pkg.dependencies["electron-updater"],
    "electron-updater is a runtime dependency",
  );
});
