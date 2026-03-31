import * as electronMain from 'electron/main';
import Store from 'electron-store';
import type { ToolAdapterId } from './types.js';

const { BrowserWindow, ipcMain } = electronMain;

type AppStore = {
  selectedAdapter: ToolAdapterId | null;
  onboardingSeen: boolean;
};

const store = new Store<AppStore>({
  defaults: {
    selectedAdapter: null,
    onboardingSeen: false
  }
});

export function getSelectedAdapter(): ToolAdapterId | null {
  return store.get('selectedAdapter');
}

export function setSelectedAdapter(adapterId: ToolAdapterId): void {
  store.set('selectedAdapter', adapterId);
}

export function hasSeenOnboarding(): boolean {
  return store.get('onboardingSeen');
}

export function markOnboardingSeen(): void {
  store.set('onboardingSeen', true);
}

export function registerOnboardingHandlers(options: { onContinue: () => void }): void {
  ipcMain.removeHandler('welcome:continue');
  ipcMain.handle('welcome:continue', async () => {
    markOnboardingSeen();
    setTimeout(() => {
      options.onContinue();
    }, 0);
    return {
      success: true as const
    };
  });
}

export function createOnboardingWindow(preloadPath: string): electronMain.BrowserWindow {
  const window = new BrowserWindow({
    width: 420,
    height: 250,
    resizable: false,
    minimizable: false,
    maximizable: false,
    title: 'Welcome To VibeGuard',
    backgroundColor: '#171717',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  void window.loadFile('build/onboarding/index.html');
  return window;
}
