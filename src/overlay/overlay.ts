import type { StatePayload } from '../main/types.js';

const pill = document.getElementById('pill') as HTMLDivElement;
const appIcon = document.getElementById('appIcon') as HTMLDivElement;
const appIconImage = document.getElementById('appIconImage') as HTMLImageElement;
const appIconGlyph = document.getElementById('appIconGlyph') as HTMLSpanElement;
const dot = document.getElementById('dot') as HTMLDivElement;
const modeDot = document.getElementById('modeDot') as HTMLSpanElement;
const status = document.getElementById('status') as HTMLParagraphElement;
const appLabel = document.getElementById('app') as HTMLParagraphElement;
const detail = document.getElementById('detail') as HTMLParagraphElement;
const progressFill = document.getElementById('progressFill') as HTMLDivElement;

const stateMap: Record<StatePayload['state'], { label: string; color: string; pulse?: boolean }> = {
  idle: { label: 'Idle', color: 'var(--idle)' },
  building: { label: 'Building...', color: 'var(--building)', pulse: true },
  waiting: { label: 'Waiting for action', color: 'var(--waiting)' },
  complete: { label: 'Complete', color: 'var(--complete)' },
  error: { label: 'Error', color: 'var(--error)' }
};
const progressMap: Record<StatePayload['state'], { width: string; color: string }> = {
  idle: { width: '0%', color: 'var(--idle)' },
  building: { width: '46%', color: 'var(--building)' },
  waiting: { width: '100%', color: 'var(--waiting)' },
  complete: { width: '100%', color: 'var(--complete)' },
  error: { width: '50%', color: 'var(--error)' }
};
const detailMap: Record<StatePayload['state'], string> = {
  idle: 'No active task',
  building: 'Generating files...',
  waiting: 'Action required',
  complete: 'All tasks done',
  error: 'Build failed'
};
let lastRenderedSignature = '';
let buildingProgress = 18;
let buildingTimer: number | null = null;

function render(payload: StatePayload): void {
  const signature = JSON.stringify([
    payload.state,
    payload.adapterId,
    payload.adapterLabel,
    payload.app,
    payload.detail
  ]);

  if (signature === lastRenderedSignature) {
    return;
  }

  lastRenderedSignature = signature;
  const config = stateMap[payload.state];
  const progress = progressMap[payload.state];
  const appName = payload.adapterLabel;

  status.textContent = config.label;
  dot.style.background = config.color;
  dot.classList.toggle('pulsing', Boolean(config.pulse));
  modeDot.style.background = config.color;
  progressFill.style.background = progress.color;
  applyAdapterIcon(payload.adapterId);

  if (payload.state === 'building') {
    startBuildingProgress();
  } else {
    stopBuildingProgress();
    progressFill.style.width = progress.width;
  }

  if (!appName && payload.state === 'idle') {
    pill.classList.add('dimmed');
    appLabel.textContent = 'Choose a tool';
    detail.textContent = detailMap.idle;
    return;
  }

  pill.classList.toggle('dimmed', payload.state === 'idle');
  appLabel.textContent = appName ?? 'Watching local activity';
  detail.textContent = detailMap[payload.state];
}

function startBuildingProgress(): void {
  if (buildingTimer !== null) {
    return;
  }

  progressFill.style.width = `${buildingProgress}%`;
  buildingTimer = window.setInterval(() => {
    buildingProgress += 1.6;
    if (buildingProgress >= 84) {
      buildingProgress = 26;
    }
    progressFill.style.width = `${buildingProgress}%`;
  }, 220);
}

function stopBuildingProgress(): void {
  if (buildingTimer !== null) {
    window.clearInterval(buildingTimer);
    buildingTimer = null;
  }
}

function applyAdapterIcon(adapterId: StatePayload['adapterId']): void {
  const src =
    adapterId === 'codex'
      ? '../../assets/logos/codex.png'
      : adapterId === 'cursor'
        ? '../../assets/logos/cursor.webp'
        : adapterId === 'claude'
          ? '../../assets/logos/claude.webp'
          : null;

  if (!src) {
    appIconImage.style.display = 'none';
    appIconImage.removeAttribute('src');
    appIconGlyph.style.display = 'block';
    appIconGlyph.textContent = '+';
    appIcon.style.background = 'linear-gradient(180deg, #18d0d9, #1aa7c0)';
    return;
  }

  appIconImage.src = src;
  appIconImage.style.display = 'block';
  appIconGlyph.style.display = 'none';
  appIcon.style.background = 'transparent';
}

declare global {
  interface Window {
    __applyOverlayState?: (payload: StatePayload) => void;
  }
}

window.__applyOverlayState = render;
window.vibeGuard.onStateChange(render);
window.vibeGuard.getInitialState().then(render);
window.setInterval(async () => {
  const snapshot = await window.vibeGuard.getInitialState();
  render(snapshot);
}, 500);
window.addEventListener('beforeunload', () => {
  stopBuildingProgress();
});
