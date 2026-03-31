import * as electronMain from 'electron/main';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AdapterManager } from './adapters.js';
import { StateEngine } from './stateEngine.js';
import { createOnboardingWindow, getSelectedAdapter, hasSeenOnboarding, registerOnboardingHandlers } from './onboarding.js';
import { VibeTray } from './tray.js';
import type { StatePayload, ToolAdapterId } from './types.js';

const { app, BrowserWindow, ipcMain, Menu, Notification, screen } = electronMain;

let overlayWindow: electronMain.BrowserWindow | null = null;
let onboardingWindow: electronMain.BrowserWindow | null = null;
let tray: VibeTray | null = null;
let isQuitting = false;
let selectedAdapter: ToolAdapterId | null = getSelectedAdapter();

const mainDir = fileURLToPath(new URL('.', import.meta.url));
const preloadPath = join(mainDir, 'preload.js');
const stateEngine = new StateEngine(
  () => [overlayWindow, onboardingWindow].filter(Boolean) as electronMain.BrowserWindow[]
);
const adapterManager = new AdapterManager();

function syncOverlaySnapshot(): void {
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    return;
  }

  const snapshot = stateEngine.getSnapshot();
  overlayWindow.webContents.send('state:change', snapshot);
  if (!overlayWindow.webContents.isLoading()) {
    void overlayWindow.webContents.executeJavaScript(
      `window.__applyOverlayState?.(${JSON.stringify(snapshot)});`,
      true
    );
  }
}

function createOverlayWindow(): electronMain.BrowserWindow {
  const display = screen.getPrimaryDisplay();
  const windowWidth = 220;
  const windowHeight = 140;
  const x = Math.round(display.workArea.x + display.workArea.width - windowWidth - 4);
  const y = Math.round(display.workArea.y + display.workArea.height - windowHeight - 4);

  const window = new BrowserWindow({
    width: windowWidth,
    height: windowHeight,
    x,
    y,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    fullscreenable: false,
    movable: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  window.setAlwaysOnTop(true, 'screen-saver');
  window.webContents.on('did-finish-load', () => {
    syncOverlaySnapshot();
  });
  window.webContents.on('context-menu', () => {
    buildMenu().popup({ window });
  });
  window.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      window.hide();
    }
  });
  void window.loadFile('build/overlay/index.html');
  return window;
}

function notifyIfNeeded(payload: StatePayload): void {
  if (!payload.adapterLabel) {
    return;
  }

  if (payload.state === 'complete') {
    new Notification({
      title: `${payload.adapterLabel} is done`,
      body: payload.detail ?? 'Your latest turn finished successfully'
    }).show();
  }

  if (payload.state === 'error') {
    new Notification({
      title: `${payload.adapterLabel} hit an error`,
      body: payload.detail ?? 'Something went wrong - switch back to check'
    }).show();
  }
}

function showOverlay(): void {
  overlayWindow?.show();
  syncOverlaySnapshot();
  overlayWindow?.focus();
}

function showSetupWindow(): void {
  if (!onboardingWindow) {
    onboardingWindow = createOnboardingWindow(preloadPath);
    onboardingWindow.on('closed', () => {
      onboardingWindow = null;
    });
  }

  overlayWindow?.hide();
  onboardingWindow.show();
  onboardingWindow.focus();
}

function handleWelcomeContinue(): void {
  onboardingWindow?.close();
  onboardingWindow = null;
  showOverlay();
}

function handleAdapterSelection(adapterId: ToolAdapterId): void {
  selectedAdapter = adapterId;
  const label =
    adapterId === 'codex' ? 'Codex CLI' : adapterId === 'cursor' ? 'Cursor' : 'Claude Code';
  stateEngine.setAdapter(adapterId, label);
  tray?.setContextMenu(selectedAdapter, handleAdapterSelection, showSetupWindow);
  adapterManager.setActiveAdapter(adapterId);
  showOverlay();
}

function buildMenu(): electronMain.Menu {
  return Menu.buildFromTemplate([
    {
      label: 'Show overlay',
      click: () => showOverlay()
    },
    {
      label: 'Switch tool',
      submenu: [
        {
          label: 'Codex CLI',
          type: 'radio',
          checked: selectedAdapter === 'codex',
          click: () => handleAdapterSelection('codex')
        },
        {
          label: 'Cursor',
          type: 'radio',
          checked: selectedAdapter === 'cursor',
          click: () => handleAdapterSelection('cursor')
        },
        {
          label: 'Claude Code',
          type: 'radio',
          checked: selectedAdapter === 'claude',
          click: () => handleAdapterSelection('claude')
        }
      ]
    },
    {
      label: 'Show welcome',
      click: () => showSetupWindow()
    },
    { type: 'separator' },
    {
      label: 'Quit',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);
}

async function bootstrap(): Promise<void> {
  await app.whenReady();

  if (process.platform === 'darwin') {
    app.dock.hide();
  }

  registerOnboardingHandlers({
    onContinue: handleWelcomeContinue
  });

  stateEngine.bind(adapterManager);
  stateEngine.on('state:change', (payload: StatePayload) => {
    tray?.update(payload.state, payload.app);
    notifyIfNeeded(payload);
    syncOverlaySnapshot();
  });

  overlayWindow = createOverlayWindow();
  tray = new VibeTray(showOverlay, () => {
    isQuitting = true;
    app.quit();
  });
  tray.setContextMenu(selectedAdapter, handleAdapterSelection, showSetupWindow);
  tray.update('idle', null);

  ipcMain.removeHandler('state:get-initial');
  ipcMain.handle('state:get-initial', () => stateEngine.getSnapshot());

  ipcMain.removeHandler('overlay:show-context-menu');
  ipcMain.handle('overlay:show-context-menu', () => undefined);

  if (!hasSeenOnboarding()) {
    showSetupWindow();
    return;
  }

  if (selectedAdapter) {
    handleAdapterSelection(selectedAdapter);
    showOverlay();
    return;
  }

  showOverlay();
}

app.on('activate', () => {
  showOverlay();
});

app.on('window-all-closed', (event: electronMain.Event) => {
  event.preventDefault();
});

app.on('before-quit', () => {
  isQuitting = true;
  adapterManager.stop();
  tray?.destroy();
  stateEngine.dispose();
});

bootstrap().catch((error) => {
  console.error('Failed to start VibeGuard', error);
  app.exit(1);
});
