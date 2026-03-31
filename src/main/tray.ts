import * as electronMain from 'electron/main';
import * as electronCommon from 'electron/common';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppState, ToolAdapterId } from './types.js';

const { Menu, Tray } = electronMain;
const { nativeImage } = electronCommon;

const ICONS: Record<AppState, string> = {
  idle: 'idle.png',
  building: 'building.png',
  waiting: 'building.png',
  complete: 'complete.png',
  error: 'error.png'
};

export class VibeTray {
  private readonly tray: electronMain.Tray;
  private readonly baseDir = fileURLToPath(new URL('..', import.meta.url));

  constructor(private readonly onShowOverlay: () => void, private readonly onQuit: () => void) {
    this.tray = new Tray(this.getIcon('idle'));
  }

  update(state: AppState, appName: string | null): void {
    this.tray.setImage(this.getIcon(state));
    const suffix = appName ? ` • ${appName}` : '';
    this.tray.setToolTip(`VibeGuard: ${state}${suffix}`);
  }

  destroy(): void {
    this.tray.destroy();
  }

  setContextMenu(
    selectedAdapter: ToolAdapterId | null,
    onSelectAdapter: (adapterId: ToolAdapterId) => void,
    onShowWelcome: () => void
  ): void {
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: 'Show overlay',
          click: () => this.onShowOverlay()
        },
        {
          label: 'Switch tool',
          submenu: [
            {
              label: 'Codex CLI',
              type: 'radio',
              checked: selectedAdapter === 'codex',
              click: () => onSelectAdapter('codex')
            },
            {
              label: 'Cursor',
              type: 'radio',
              checked: selectedAdapter === 'cursor',
              click: () => onSelectAdapter('cursor')
            },
            {
              label: 'Claude Code',
              type: 'radio',
              checked: selectedAdapter === 'claude',
              click: () => onSelectAdapter('claude')
            }
          ]
        },
        {
          label: 'Show welcome',
          click: () => onShowWelcome()
        },
        { type: 'separator' },
        {
          label: 'Quit VibeGuard',
          click: () => this.onQuit()
        }
      ])
    );
  }

  private getIcon(state: AppState) {
    return nativeImage.createFromPath(join(this.baseDir, 'assets', 'tray', ICONS[state]));
  }
}
