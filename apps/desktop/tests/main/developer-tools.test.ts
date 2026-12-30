import { EventEmitter } from "node:events";
import type { BrowserWindow, Input, IpcMainInvokeEvent } from "electron";
import { describe, expect, it, vi } from "vitest";
import { installDeveloperTools } from "../../src/main/developer-tools.js";

function fixture() {
  const contents = Object.assign(new EventEmitter(), {
    closeDevTools: vi.fn(),
    devToolsWebContents: null as unknown as BrowserWindow["webContents"] | null,
    isDevToolsOpened: vi.fn(() => false),
    mainFrame: {},
    openDevTools: vi.fn(),
  });
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: vi.fn(() => false),
  });
  const handlers = new Map<string, (event: IpcMainInvokeEvent) => unknown>();
  const ipc = {
    handle: vi.fn((channel: string, listener: (event: IpcMainInvokeEvent) => unknown) => handlers.set(channel, listener)),
    removeHandler: vi.fn((channel: string) => handlers.delete(channel)),
  };
  const dispose = installDeveloperTools(window as unknown as BrowserWindow, ipc);
  const event = { sender: contents, senderFrame: contents.mainFrame } as unknown as IpcMainInvokeEvent;
  return { window, contents, handlers, ipc, dispose, event };
}

function f12() {
  return { type: "keyDown", code: "F12" } as Input;
}

describe("native developer tools", () => {
  it("registers developer tools without a development-mode or environment opt-in", () => {
    const f = fixture();
    expect(f.handlers.get("od:developer-tools:open")).toBeTypeOf("function");
    expect(f.handlers.get("od:developer-tools:toggle")).toBeTypeOf("function");
    f.dispose();
  });

  it("opens detached tools for the main frame and rejects foreign senders, subframes and destroyed windows", () => {
    const f = fixture();
    const open = f.handlers.get("od:developer-tools:open")!;
    expect(open(f.event)).toEqual({ ok: true });
    expect(f.contents.openDevTools).toHaveBeenCalledWith({ mode: "detach" });
    expect(() => open({ ...f.event, sender: {} } as IpcMainInvokeEvent)).toThrow("main HiDesign frame");
    expect(() => open({ ...f.event, senderFrame: {} } as IpcMainInvokeEvent)).toThrow("main HiDesign frame");
    f.window.isDestroyed.mockReturnValue(true);
    expect(() => open(f.event)).toThrow("main HiDesign frame");
    expect(f.contents.openDevTools).toHaveBeenCalledOnce();
    f.dispose();
  });

  it("toggles detached tools for the main frame", () => {
    const f = fixture();
    const toggle = f.handlers.get("od:developer-tools:toggle")!;
    expect(toggle(f.event)).toEqual({ ok: true });
    expect(f.contents.openDevTools).toHaveBeenCalledWith({ mode: "detach" });
    f.contents.isDevToolsOpened.mockReturnValue(true);
    expect(toggle(f.event)).toEqual({ ok: true });
    expect(f.contents.closeDevTools).toHaveBeenCalledOnce();
    expect(() => toggle({ ...f.event, sender: {} } as IpcMainInvokeEvent)).toThrow("main HiDesign frame");
    f.dispose();
  });

  it("toggles with F12 before it reaches the main page", () => {
    const f = fixture();
    const domEvent = { preventDefault: vi.fn() };
    f.contents.emit("before-input-event", domEvent, f12());
    expect(domEvent.preventDefault).toHaveBeenCalledOnce();
    expect(f.contents.openDevTools).toHaveBeenCalledWith({ mode: "detach" });
    f.contents.isDevToolsOpened.mockReturnValue(true);
    f.contents.emit("before-input-event", { preventDefault: vi.fn() }, f12());
    expect(f.contents.closeDevTools).toHaveBeenCalledOnce();
    f.dispose();
  });

  it("toggles with F12 while DevTools are focused and detaches on dispose", () => {
    const f = fixture();
    const devTools = Object.assign(new EventEmitter(), {
      isDestroyed: vi.fn(() => false),
    });
    f.contents.devToolsWebContents = devTools as unknown as BrowserWindow["webContents"];
    f.contents.emit("devtools-opened");
    f.contents.isDevToolsOpened.mockReturnValue(true);
    const domEvent = { preventDefault: vi.fn() };
    devTools.emit("before-input-event", domEvent, f12());
    expect(domEvent.preventDefault).toHaveBeenCalledOnce();
    expect(f.contents.closeDevTools).toHaveBeenCalledOnce();
    f.dispose();
    expect(f.contents.listenerCount("before-input-event")).toBe(0);
    expect(f.contents.listenerCount("devtools-opened")).toBe(0);
    expect(f.contents.listenerCount("devtools-focused")).toBe(0);
    expect(devTools.listenerCount("before-input-event")).toBe(0);
  });

  it("retains the handler when hidden to tray and removes it on shutdown", () => {
    const f = fixture();
    f.window.emit("close");
    expect(f.handlers.size).toBe(2);
    f.window.emit("closed");
    expect(f.handlers.size).toBe(0);
    expect(f.window.listenerCount("closed")).toBe(0);
    f.dispose();
  });
});
