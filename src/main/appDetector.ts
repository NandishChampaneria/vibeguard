import type { DetectorSnapshot } from './types.js';

const APP_MAP: Record<string, string> = {
  Cursor: 'Cursor',
  Windsurf: 'Windsurf',
  claude: 'Claude Code',
  node: 'Codex CLI',
  Code: 'VS Code'
};

const DETECTOR_OPTIONS = {
  accessibilityPermission: false,
  screenRecordingPermission: false
};

function mapAppName(processName: string | undefined): string | null {
  if (!processName) {
    return null;
  }

  const directMatch = APP_MAP[processName];
  if (directMatch) {
    return directMatch;
  }

  const lowered = processName.toLowerCase();
  const loweredEntry = Object.entries(APP_MAP).find(([key]) => key.toLowerCase() === lowered);
  return loweredEntry?.[1] ?? null;
}

export function startDetector(callback: (appName: string | null, snapshot: DetectorSnapshot) => void): () => void {
  let disposed = false;
  let blockedByPermissions = false;
  let interval: NodeJS.Timeout | null = null;

  const stopPolling = () => {
    if (interval) {
      clearInterval(interval);
      interval = null;
    }
  };

  const tick = async () => {
    if (blockedByPermissions) {
      return;
    }

    try {
      const activeWinModule = (await new Function('specifier', 'return import(specifier);')(
        'active-win'
      )) as { default: (options: typeof DETECTOR_OPTIONS) => Promise<{ owner?: { name?: string } } | undefined> };
      const activeWin = activeWinModule.default;
      const result = await activeWin(DETECTOR_OPTIONS);
      const processName = result?.owner?.name ?? null;
      const appName = mapAppName(processName ?? undefined);
      callback(appName, {
        appName,
        isForegroundTracked: Boolean(appName),
        processName
      });
    } catch (error) {
      const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
      if (message.includes('accessibility permission') || message.includes('screen recording')) {
        blockedByPermissions = true;
        stopPolling();
        callback(null, {
          appName: null,
          isForegroundTracked: false,
          processName: null
        });
        return;
      }

      callback(null, {
        appName: null,
        isForegroundTracked: false,
        processName: null
      });
    }
  };

  void tick();
  interval = setInterval(() => {
    if (!disposed) {
      void tick();
    }
  }, 1000);

  return () => {
    disposed = true;
    stopPolling();
  };
}
