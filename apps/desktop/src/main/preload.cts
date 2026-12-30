const { contextBridge, ipcRenderer } = require('electron');

import type {
  OpenDesignHostBridge,
  OpenDesignHostRecentProject,
  OpenDesignHostActionResult,
  OpenDesignHostBrowserClearDataOptions,
  OpenDesignHostCaptureOptions,
  OpenDesignHostCaptureResult,
  OpenDesignHostFailure,
  OpenDesignHostProjectImportResult,
  OpenDesignHostProjectImportInit,
  OpenDesignHostProjectReplaceWorkingDirResult,
  OpenDesignHostPickWorkingDirResult,
  OpenDesignHostPickSkillSourceResult,
  OpenDesignHostPreviewNavigationFailure,
  OpenDesignHostPreviewNavigationFailureListener,
  OpenDesignHostUpdaterActionOptions,
  OpenDesignHostUpdaterMenuLabels,
  OpenDesignHostUpdaterOpenDialogListener,
  OpenDesignHostUpdaterOpenDialogRequest,
  OpenDesignHostUpdaterStatusListener,
  OpenDesignHostUpdaterStatusSnapshot,
} from '@open-design/host';

const OPEN_DESIGN_HOST_GLOBAL: typeof import('@open-design/host').OPEN_DESIGN_HOST_GLOBAL = '__od__';
const OPEN_DESIGN_HOST_VERSION: typeof import('@open-design/host').OPEN_DESIGN_HOST_VERSION = 2;
const UPDATER_STATUS_EVENT = 'od:update:status-changed';
const UPDATER_OPEN_DIALOG_EVENT = 'od:update:open-dialog';
const APP_CONFIG_CHANGED_IPC_CHANNEL = 'od:app-config-changed';
const APP_CONFIG_CHANGED_EVENT = 'open-design:app-config-changed';
const PREVIEW_NAVIGATION_FAILURE_IPC_CHANNEL = 'od:preview-navigation-failed';

// Mirror of the argv prefix used by main's `applyOsLocaleSwitch` and
// runtime's `additionalArguments`. Duplicated literal on purpose: the
// preload bundle must not pull in `@open-design/desktop/main` (it
// transitively requires non-electron node modules that the sandboxed
// preload can't load).
const OS_LOCALE_ARG_PREFIX = '--od-os-locale=';
const WINDOW_CONTROLS_ARGUMENT = '--od-window-controls=production';

function readOsLocaleFromArgv(): string | undefined {
  for (const arg of process.argv) {
    if (typeof arg === 'string' && arg.startsWith(OS_LOCALE_ARG_PREFIX)) {
      const value = arg.slice(OS_LOCALE_ARG_PREFIX.length);
      if (value.length === 0) return undefined;
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return undefined;
}

type PrintPdfOptions = {
  deck?: boolean;
};

/** Desktop-owned caption UI, including loading/error pages before React mounts.
 * Shadow DOM keeps page button resets and modal styles from changing it. */
function installWindowsCaptionControls(): void {
  if (process.platform !== 'win32' || !process.isMainFrame
    || !process.argv.includes(WINDOW_CONTROLS_ARGUMENT)) return;
  const mount = () => {
    const host = document.createElement('div');
    host.id = 'od-window-controls';
    // Keep the native hit-test exclusion on the light-DOM host as well as
    // inside the isolated caption styles.
    host.style.setProperty('-webkit-app-region', 'no-drag');
    const shadow = host.attachShadow({ mode: 'open' });
    const zh = /^zh\b/i.test(readOsLocaleFromArgv() ?? navigator.language);
    const labels = zh
      ? { minimize: '最小化', maximize: '最大化', restore: '还原', close: '关闭' }
      : { minimize: 'Minimize', maximize: 'Maximize', restore: 'Restore', close: 'Close' };
    const icons = {
      minimize: '<path d="M4 10h12"/>',
      maximize: '<rect x="4.5" y="4.5" width="11" height="11" rx="1"/>',
      restore: '<path d="M7 7V4.5h8.5V13H13"/><rect x="4.5" y="7" width="8.5" height="8.5" rx="1"/>',
      close: '<path d="m5 5 10 10M15 5 5 15"/>',
    };
    const style = document.createElement('style');
    style.textContent = `
      :host { position:fixed; top:12px; right:10px; display:flex; gap:4px; z-index:2147483647; }
      :host([hidden]) { display:none; }
      :host, :host *, button { -webkit-app-region:no-drag; }
      button { display:flex; align-items:center; justify-content:center; flex:0 0 28px;
        width:28px; height:28px; padding:0; margin:0; border:0; border-radius:6px;
        background:transparent; color:var(--color-text-secondary,var(--text-muted,#5c5c5c));
        box-shadow:none; cursor:pointer; }
      button:hover { background:var(--color-hover,var(--bg-subtle,#ededed));
        color:var(--color-text,var(--text-strong,#202020)); }
      button:active { background:var(--bg-subtle,#ededed); }
      button:focus-visible { outline:2px solid var(--accent,#87ea5c); outline-offset:1px; }
      svg { width:16px; height:16px; pointer-events:none; }
    `;
    const fallbackDrag = document.createElement('style');
    // Only pages without a drag region need the fallback. A second region
    // can cover a page's no-drag buttons in Electron's native hit test.
    fallbackDrag.textContent = `
      html:not(:has(.workspace-tabs-chrome, [data-od-window-drag-region]))::after {
        content:""; position:fixed; top:0; left:0; right:var(--window-controls-right-inset, 102px);
        height:52px; -webkit-app-region:drag;
      }
    `;
    document.head.appendChild(fallbackDrag);
    shadow.appendChild(style);
    const svg = (icon: string) => `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">${icon}</svg>`;
    const makeButton = (action: string, label: string, icon: string) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.windowAction = action;
      button.title = label;
      button.setAttribute('aria-label', label);
      button.innerHTML = svg(icon);
      button.addEventListener('click', () => {
        void ipcRenderer.invoke('od:window:action', action).catch((error: unknown) => {
          console.error('[window-controls] action failed', error);
        });
      });
      shadow.appendChild(button);
      return button;
    };
    makeButton('minimize', labels.minimize, icons.minimize);
    const maximize = makeButton('toggle-maximize', labels.maximize, icons.maximize);
    makeButton('close', labels.close, icons.close);
    document.body.appendChild(host);
    const syncGeometry = () => {
      const inset = host.hidden ? 0 : Math.max(0, window.innerWidth - host.getBoundingClientRect().left);
      document.documentElement.style.setProperty('--window-controls-right-inset', `${inset}px`);
      window.dispatchEvent(new Event('od:window-controls-geometry-changed'));
    };
    const update = (_event: unknown, state: { maximized: boolean; fullscreen: boolean }) => {
      host.hidden = state.fullscreen;
      const label = state.maximized ? labels.restore : labels.maximize;
      maximize.title = label;
      maximize.setAttribute('aria-label', label);
      maximize.innerHTML = svg(state.maximized ? icons.restore : icons.maximize);
      syncGeometry();
    };
    ipcRenderer.on('od:window:state-changed', update);
    void ipcRenderer.invoke('od:window:state').then((state: { maximized: boolean; fullscreen: boolean }) => update(null, state)).catch((error: unknown) => {
      console.error('[window-controls] state unavailable', error);
    });
    const observer = new ResizeObserver(syncGeometry);
    observer.observe(host);
    window.addEventListener('resize', syncGeometry);
    syncGeometry();
    window.addEventListener('unload', () => {
      observer.disconnect();
      ipcRenderer.removeListener('od:window:state-changed', update);
      window.removeEventListener('resize', syncGeometry);
    }, { once: true });
  };
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', mount, { once: true });
  else mount();
}

installWindowsCaptionControls();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value != null && !Array.isArray(value);
}

function reasonFromError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failure(reason: string, details?: unknown): OpenDesignHostFailure {
  return {
    ...(details === undefined ? {} : { details }),
    ok: false,
    reason,
  };
}

function actionFailure(reason: string, details?: unknown): OpenDesignHostActionResult {
  return failure(reason, details);
}

function importFailure(reason: string): OpenDesignHostProjectImportResult {
  return failure(reason);
}

function replaceWorkingDirFailure(reason: string): OpenDesignHostProjectReplaceWorkingDirResult {
  return failure(reason);
}

function normalizeProjectReplaceWorkingDirResult(input: unknown): OpenDesignHostProjectReplaceWorkingDirResult {
  if (!isRecord(input)) return failure('desktop working-dir replace returned an invalid response', input);
  if (input.ok !== true) {
    if (input.canceled === true) return { canceled: true, ok: false };
    return failure(
      typeof input.reason === 'string' && input.reason.length > 0 ? input.reason : 'unknown failure',
      input.details,
    );
  }

  const response = input.response;
  if (!isRecord(response)) return failure('daemon working-dir response was not an object', response);
  const baseDir = typeof response.baseDir === 'string' ? response.baseDir : null;
  const entryFile =
    typeof response.entryFile === 'string' ? response.entryFile : null;
  if (baseDir == null) {
    return failure('daemon working-dir response did not include baseDir', response);
  }

  return { baseDir, entryFile, ok: true };
}

function pickWorkingDirFailure(reason: string): OpenDesignHostPickWorkingDirResult {
  return failure(reason);
}

function normalizePickWorkingDirResult(input: unknown): OpenDesignHostPickWorkingDirResult {
  if (!isRecord(input)) return failure('desktop working-dir pick returned an invalid response', input);
  if (input.ok !== true) {
    if (input.canceled === true) return { canceled: true, ok: false };
    return failure(
      typeof input.reason === 'string' && input.reason.length > 0 ? input.reason : 'unknown failure',
      input.details,
    );
  }
  const baseDir = typeof input.baseDir === 'string' ? input.baseDir : null;
  const token = typeof input.token === 'string' ? input.token : null;
  if (baseDir == null || token == null) {
    return failure('desktop working-dir pick did not include baseDir and token', input);
  }
  return { baseDir, ok: true, token };
}

function pickSkillSourceFailure(reason: string): OpenDesignHostPickSkillSourceResult {
  return { ok: false, canceled: false, reason };
}

function normalizePickSkillSourceResult(input: unknown): OpenDesignHostPickSkillSourceResult {
  if (!isRecord(input)) return pickSkillSourceFailure('desktop skill-source pick returned an invalid response');
  if (input.ok !== true) {
    if (input.canceled === true) return { ok: false, canceled: true };
    const reason = typeof input.reason === 'string' && input.reason.length > 0 ? input.reason : 'unknown failure';
    return { ok: false, canceled: false, reason };
  }
  const kind = input.kind;
  if (kind === 'folder') {
    const folderName = typeof input.folderName === 'string' ? input.folderName : '';
    const rawFiles = Array.isArray(input.files) ? input.files : [];
    const files = rawFiles
      .filter((f: unknown): f is Record<string, unknown> => isRecord(f))
      .map((f) => ({
        path: typeof f.path === 'string' ? f.path : '',
        data: f.data instanceof ArrayBuffer ? f.data : new ArrayBuffer(0),
      }));
    return { ok: true, kind: 'folder', folderName, files };
  }
  if (kind === 'files') {
    const selectionName = typeof input.selectionName === 'string' ? input.selectionName : '';
    const rawFiles = Array.isArray(input.files) ? input.files : [];
    const files = rawFiles
      .filter((f: unknown): f is Record<string, unknown> => isRecord(f))
      .map((f) => ({
        path: typeof f.path === 'string' ? f.path : '',
        data: f.data instanceof ArrayBuffer ? f.data : new ArrayBuffer(0),
      }));
    return { ok: true, kind: 'files', selectionName, files };
  }
  if (kind === 'zip') {
    const fileName = typeof input.fileName === 'string' ? input.fileName : '';
    const data = input.data instanceof ArrayBuffer ? input.data : new ArrayBuffer(0);
    return { ok: true, kind: 'zip', fileName, data };
  }
  return pickSkillSourceFailure('desktop skill-source pick returned an unknown kind');
}

function normalizeProjectImportResult(input: unknown): OpenDesignHostProjectImportResult {
  if (!isRecord(input)) return failure('desktop import returned an invalid response', input);
  if (input.ok !== true) {
    if (input.canceled === true) return { canceled: true, ok: false };
    return failure(
      typeof input.reason === 'string' && input.reason.length > 0 ? input.reason : 'unknown failure',
      input.details,
    );
  }

  const response = input.response;
  if (!isRecord(response)) return failure('daemon import response was not an object', response);
  const project = response.project;
  const rawProjectId = isRecord(project) ? project.id : null;
  const projectId = typeof rawProjectId === 'string' ? rawProjectId : null;
  const conversationId = typeof response.conversationId === 'string' ? response.conversationId : null;
  const entryFile =
    typeof response.entryFile === 'string' || response.entryFile === null
      ? response.entryFile
      : undefined;
  if (projectId == null || conversationId == null || entryFile === undefined) {
    return failure('daemon import response did not include host project identifiers', response);
  }

  return {
    conversationId,
    entryFile,
    ok: true,
    projectId,
  };
}

// PR #974 trust boundary. The renderer no longer receives a raw
// filesystem path from the main process: `pickFolder` was deleted from
// this bridge and replaced with `pickAndImport`, which shows the
// folder picker, mints an HMAC token bound to the chosen path, and
// POSTs `/api/import/folder` from the main process — all atomically.
// The renderer only ever sees the host-owned project identifiers or a
// structured error envelope. A compromised renderer cannot name an
// arbitrary baseDir even indirectly because the picker dialog is the
// single source of paths crossing into the daemon, and it lives in the
// main process.

// Keep this file dependency-free at runtime: in sandbox: true preloads only
// the `electron` module is safe to require. The diagnostics channel name is
// duplicated from main/diagnostics.ts on purpose so the preload bundle does
// not pull in node-only modules transitively.
const DESKTOP_DIAGNOSTICS_IPC_CHANNEL = 'diagnostics:export-to-file';

type DesktopDiagnosticsExportResult =
  | { ok: true; path: string }
  | { ok: false; cancelled: true }
  | { ok: false; cancelled: false; message: string };

const project = {
  pickAndImport: (
    init?: OpenDesignHostProjectImportInit,
  ): Promise<OpenDesignHostProjectImportResult> =>
    ipcRenderer.invoke('dialog:pick-and-import', init ?? null)
      .then(normalizeProjectImportResult)
      .catch((error: unknown) => importFailure(reasonFromError(error))),
  pickAndReplaceWorkingDir: (projectId: string): Promise<OpenDesignHostProjectReplaceWorkingDirResult> =>
    ipcRenderer.invoke('dialog:pick-and-replace-working-dir', { projectId })
      .then(normalizeProjectReplaceWorkingDirResult)
      .catch((error: unknown) => replaceWorkingDirFailure(reasonFromError(error))),
  pickWorkingDir: (): Promise<OpenDesignHostPickWorkingDirResult> =>
    ipcRenderer.invoke('dialog:pick-working-dir')
      .then(normalizePickWorkingDirResult)
      .catch((error: unknown) => pickWorkingDirFailure(reasonFromError(error))),
  pickSkillSource: (): Promise<OpenDesignHostPickSkillSourceResult> =>
    ipcRenderer.invoke('dialog:pick-skill-source')
      .then(normalizePickSkillSourceResult)
      .catch((error: unknown) => pickSkillSourceFailure(reasonFromError(error))),
};

const shell = {
  openExternal: async (url: string): Promise<OpenDesignHostActionResult> => {
    try {
      const opened = await ipcRenderer.invoke('shell:open-external', url);
      return opened === true
        ? { ok: true }
        : actionFailure('external URL was not opened');
    } catch (error) {
      return actionFailure(reasonFromError(error));
    }
  },
  // Reveals the named project's working directory in the OS file
  // manager. The renderer passes a project ID; the main process asks
  // the daemon for the canonical resolvedDir and forwards that path
  // (validated) to shell.openPath. For folder-imported projects, the
  // main process additionally requires `metadata.fromTrustedPicker`
  // to be true (set by the HMAC-gated import flow), so renderer code
  // cannot ask the bridge to open arbitrary local paths even
  // indirectly through legacy or future project-creation routes.
  openPath: async (projectId: string): Promise<OpenDesignHostActionResult> => {
    try {
      const result = await ipcRenderer.invoke('shell:open-path', projectId);
      if (typeof result === 'string' && result.length > 0) return actionFailure(result);
      return { ok: true };
    } catch (error) {
      return actionFailure(reasonFromError(error));
    }
  },
};

const browser = {
  ...(process.isMainFrame ? {
    forceReload: async (): Promise<OpenDesignHostActionResult> => {
      try {
        return await ipcRenderer.invoke('od:browser:force-reload');
      } catch (error) {
        return actionFailure(reasonFromError(error));
      }
    },
  } : {}),
  clearData: async (options?: OpenDesignHostBrowserClearDataOptions): Promise<OpenDesignHostActionResult> => {
    try {
      return await ipcRenderer.invoke('browser:clear-data', options ?? null);
    } catch (error) {
      return actionFailure(reasonFromError(error));
    }
  },
};

const capture = {
  page: async (options?: OpenDesignHostCaptureOptions): Promise<OpenDesignHostCaptureResult> => {
    try {
      return await ipcRenderer.invoke('od:capture-page', options ?? null);
    } catch (error) {
      return failure(reasonFromError(error));
    }
  },
};

let trayForceReload: (() => void) | undefined;
if (process.platform === 'win32' && process.isMainFrame) {
  ipcRenderer.on('od:tray:force-reload', () => {
    // Startup and login have no workbench or pending edits.
    if (trayForceReload) trayForceReload();
    else void browser.forceReload?.();
  });
}

let latestPreviewNavigationFailure: OpenDesignHostPreviewNavigationFailure | null = null;
const previewNavigationFailureListeners = new Set<OpenDesignHostPreviewNavigationFailureListener>();

ipcRenderer.on(PREVIEW_NAVIGATION_FAILURE_IPC_CHANNEL, (
  _event: unknown,
  failure: OpenDesignHostPreviewNavigationFailure,
): void => {
  if (
    failure == null
    || typeof failure !== 'object'
    || !Number.isSafeInteger(failure.eventId)
    || typeof failure.errorCode !== 'number'
    || !Number.isFinite(failure.occurredAtMs)
    || typeof failure.validatedUrl !== 'string'
    || (failure.frameName !== undefined && typeof failure.frameName !== 'string')
  ) return;
  latestPreviewNavigationFailure = failure;
  for (const listener of previewNavigationFailureListeners) {
    try {
      listener(failure);
    } catch {
      // A renderer listener must not prevent other active viewers from
      // receiving the same host-owned failure signal.
    }
  }
});

const preview = {
  getLatestNavigationFailure: (): OpenDesignHostPreviewNavigationFailure | null =>
    latestPreviewNavigationFailure,
  subscribeNavigationFailure: (
    listener: OpenDesignHostPreviewNavigationFailureListener,
  ): (() => void) => {
    previewNavigationFailureListeners.add(listener);
    return () => {
      previewNavigationFailureListeners.delete(listener);
    };
  },
};

function invokeUpdater(
  action: 'check' | 'clear-cache' | 'download' | 'install' | 'status',
  options?: OpenDesignHostUpdaterActionOptions,
): Promise<OpenDesignHostUpdaterStatusSnapshot> {
  return ipcRenderer.invoke(`od:update:${action}`, options ?? null);
}

const updater = {
  check: (options?: OpenDesignHostUpdaterActionOptions): Promise<OpenDesignHostUpdaterStatusSnapshot> =>
    invokeUpdater('check', options),
  'clear-cache': (options?: OpenDesignHostUpdaterActionOptions): Promise<OpenDesignHostUpdaterStatusSnapshot> =>
    invokeUpdater('clear-cache', options),
  download: (options?: OpenDesignHostUpdaterActionOptions): Promise<OpenDesignHostUpdaterStatusSnapshot> =>
    invokeUpdater('download', options),
  install: (options?: OpenDesignHostUpdaterActionOptions): Promise<OpenDesignHostUpdaterStatusSnapshot> =>
    invokeUpdater('install', options),
  quit: async (options?: OpenDesignHostUpdaterActionOptions): Promise<OpenDesignHostActionResult> => {
    try {
      return await ipcRenderer.invoke('od:update:quit', options ?? null);
    } catch (error) {
      return actionFailure(reasonFromError(error));
    }
  },
  setMenuLabels: async (labels: OpenDesignHostUpdaterMenuLabels): Promise<OpenDesignHostActionResult> => {
    try {
      return await ipcRenderer.invoke('od:update:set-menu-labels', labels);
    } catch (error) {
      return actionFailure(reasonFromError(error));
    }
  },
  status: (options?: OpenDesignHostUpdaterActionOptions): Promise<OpenDesignHostUpdaterStatusSnapshot> =>
    invokeUpdater('status', options),
  subscribe: (listener: OpenDesignHostUpdaterStatusListener): (() => void) => {
    const handler = (_event: unknown, status: OpenDesignHostUpdaterStatusSnapshot): void => {
      listener(status);
    };
    ipcRenderer.on(UPDATER_STATUS_EVENT, handler);
    return () => {
      ipcRenderer.removeListener(UPDATER_STATUS_EVENT, handler);
    };
  },
  subscribeOpenDialog: (listener: OpenDesignHostUpdaterOpenDialogListener): (() => void) => {
    const handler = (_event: unknown, request: OpenDesignHostUpdaterOpenDialogRequest): void => {
      if (request == null || typeof request !== 'object' || typeof request.source !== 'string') return;
      listener({ source: request.source });
    };
    ipcRenderer.on(UPDATER_OPEN_DIALOG_EVENT, handler);
    return () => {
      ipcRenderer.removeListener(UPDATER_OPEN_DIALOG_EVENT, handler);
    };
  },
};

const osLocale = readOsLocaleFromArgv();

ipcRenderer.on(APP_CONFIG_CHANGED_IPC_CHANNEL, () => {
  window.dispatchEvent(new CustomEvent(APP_CONFIG_CHANGED_EVENT));
});

const hostBridge = {
  ...(process.isMainFrame ? {
    developerTools: {
      open: async (): Promise<OpenDesignHostActionResult> => {
        try {
          return await ipcRenderer.invoke('od:developer-tools:open');
        } catch (error) {
          return actionFailure(reasonFromError(error));
        }
      },
      toggle: async (): Promise<OpenDesignHostActionResult> => {
        try {
          return await ipcRenderer.invoke('od:developer-tools:toggle');
        } catch (error) {
          return actionFailure(reasonFromError(error));
        }
      },
    },
  } : {}),
  ...(process.platform === 'win32' ? {
    tray: {
      subscribeForceReload: (listener: () => void): (() => void) => {
        trayForceReload = listener;
        return () => {
          if (trayForceReload === listener) trayForceReload = undefined;
        };
      },
      setRecentProjects: (projects: OpenDesignHostRecentProject[]): void =>
        ipcRenderer.send('od:tray:recent-projects', projects),
      subscribeOpenProject: (listener: (projectId: string) => void): (() => void) => {
        const handler = (_event: unknown, projectId: unknown): void => {
          if (typeof projectId === 'string') listener(projectId);
        };
        ipcRenderer.on('od:tray:open-project', handler);
        return () => ipcRenderer.removeListener('od:tray:open-project', handler);
      },
    },
  } : {}),
  version: OPEN_DESIGN_HOST_VERSION,
  client: {
    type: 'desktop',
    platform: process.platform,
    ...(osLocale !== undefined ? { osLocale } : {}),
  },
  appearance: {
    // Pin the native window appearance (macOS vibrancy glass material) to the
    // app theme. Fire-and-forget: the main process validates the value.
    setTheme: (theme: 'light' | 'dark' | 'system'): void =>
      ipcRenderer.send('od:appearance:set-theme', theme),
  },
  shell,
  browser,
  capture,
  preview,
  project,
  pdf: {
    print: async (html: string, nonce?: string, options?: PrintPdfOptions): Promise<OpenDesignHostActionResult> => {
      try {
        await ipcRenderer.invoke('od:print-pdf', html, nonce, options ?? null);
        return { ok: true };
      } catch (error) {
        return actionFailure(reasonFromError(error));
      }
    },
  },
  pet: {
    // Retained for older renderers; the companion window is retired.
    setVisible: (_visible: boolean): void => {},
  },
  updater,
} satisfies OpenDesignHostBridge;

contextBridge.exposeInMainWorld(OPEN_DESIGN_HOST_GLOBAL, hostBridge);

contextBridge.exposeInMainWorld('openDesignDesktop', {
  exportDiagnostics: (): Promise<DesktopDiagnosticsExportResult> =>
    ipcRenderer.invoke(DESKTOP_DIAGNOSTICS_IPC_CHANNEL) as Promise<DesktopDiagnosticsExportResult>,
});
