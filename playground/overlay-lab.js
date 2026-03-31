const liveOverlayStyles = document.getElementById('liveOverlayStyles');
const cssEditor = document.getElementById('cssEditor');
const resetCssButton = document.getElementById('resetCss');
const adapterLabelInput = document.getElementById('adapterLabel');
const detailInput = document.getElementById('detailText');
const appIcon = document.getElementById('appIcon');
const appIconImage = document.getElementById('appIconImage');
const appIconGlyph = document.getElementById('appIconGlyph');
const appLabel = document.getElementById('app');
const modeDot = document.getElementById('modeDot');
const detail = document.getElementById('detail');
const pill = document.getElementById('pill');
const dot = document.getElementById('dot');
const status = document.getElementById('status');
const progressTrack = document.getElementById('progressTrack');
const progressFill = document.getElementById('progressFill');

const colorInputs = {
  idle: document.getElementById('colorIdle'),
  building: document.getElementById('colorBuilding'),
  waiting: document.getElementById('colorWaiting'),
  complete: document.getElementById('colorComplete'),
  error: document.getElementById('colorError')
};

const stateButtons = Array.from(document.querySelectorAll('[data-state]'));

const stateMap = {
  idle: { label: 'Idle', color: 'var(--idle)', pulse: false },
  building: { label: 'Building...', color: 'var(--building)', pulse: true },
  waiting: { label: 'Waiting for action', color: 'var(--waiting)', pulse: false },
  complete: { label: 'Complete', color: 'var(--complete)', pulse: false },
  error: { label: 'Error', color: 'var(--error)', pulse: false }
};

const progressMap = {
  idle: { width: '0%', color: 'var(--idle)' },
  building: { width: '46%', color: 'var(--building)' },
  waiting: { width: '100%', color: 'var(--waiting)' },
  complete: { width: '100%', color: 'var(--complete)' },
  error: { width: '50%', color: 'var(--error)' }
};

const detailMap = {
  idle: 'No active task',
  building: 'Generating files...',
  waiting: 'Action required',
  complete: 'All tasks done',
  error: 'Build failed'
};

const defaultOverlayCss = String.raw`:root {
  --bg: rgba(20, 20, 21, 0.97);
  --panel: rgba(18, 18, 19, 0.98);
  --border: #2e2e2e;
  --text: #f7f7f8;
  --muted: rgba(247, 247, 248, 0.46);
  --idle: #73808f;
  --building: #21ba86;
  --waiting: #f3b54a;
  --complete: #57a7ff;
  --error: #ff6b6b;
}

* {
  box-sizing: border-box;
}

.pill {
  position: relative;
  width: 200px;
  min-height: 120px;
  border-radius: 12px;
  background: #171717;
  border: 1px solid var(--border);
  backdrop-filter: blur(22px);
  display: grid;
  gap: 9px;
  padding: 12px 12px 10px;
  color: var(--text);
  transition: opacity 180ms ease, transform 180ms ease;
}

.pill.dimmed {
  opacity: 0.72;
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.app-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.app-icon {
  width: 18px;
  height: 18px;
  border-radius: 6px;
  display: grid;
  place-items: center;
  background: linear-gradient(180deg, #18d0d9, #1aa7c0);
  color: white;
  font-weight: 700;
  font-size: 14px;
  line-height: 1;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.18);
  overflow: hidden;
}

.app-icon span {
  transform: translateY(-1px);
}

.app-icon-image {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: none;
}

.mode-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.34);
  flex: 0 0 auto;
}

.divider {
  height: 1px;
  background: rgba(255, 255, 255, 0.08);
}

.body {
  display: flex;
  align-items: center;
  gap: 8px;
}

.dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--idle);
  box-shadow: 0 0 0 0 rgba(115, 128, 143, 0.22);
  flex: 0 0 auto;
  user-select: none;
}

.dot.pulsing {
  animation: pulse 1.35s infinite;
}

.copy {
  min-width: 0;
  user-select: none;
}

.status,
.app,
.detail {
  margin: 0;
  line-height: 1.2;
}

.status {
  font-size: 15px;
  font-weight: 500;
  letter-spacing: -0.03em;
}

.app {
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.detail {
  font-size: 10px;
  font-weight: 400;
  color: var(--muted);
  margin-top: 1px;
}

.progress-track {
  width: 100%;
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.12);
  overflow: hidden;
}

.progress-fill {
  width: 0%;
  height: 100%;
  border-radius: inherit;
  background: var(--idle);
  transition: width 180ms ease, background 180ms ease;
}

@keyframes pulse {
  0% {
    transform: scale(1);
    box-shadow: 0 0 0 0 rgba(33, 186, 134, 0.34);
  }

  70% {
    transform: scale(1.08);
    box-shadow: 0 0 0 12px rgba(33, 186, 134, 0);
  }

  100% {
    transform: scale(1);
    box-shadow: 0 0 0 0 rgba(33, 186, 134, 0);
  }
}`;

let currentState = 'building';
let buildingProgress = 18;
let buildingTimer = null;

function applyCss(cssText) {
  liveOverlayStyles.textContent = cssText;
}

function syncCssVariables() {
  document.documentElement.style.setProperty('--idle', colorInputs.idle.value);
  document.documentElement.style.setProperty('--building', colorInputs.building.value);
  document.documentElement.style.setProperty('--waiting', colorInputs.waiting.value);
  document.documentElement.style.setProperty('--complete', colorInputs.complete.value);
  document.documentElement.style.setProperty('--error', colorInputs.error.value);
}

function applyAdapterIcon(adapterLabel) {
  const normalized = (adapterLabel || '').toLowerCase();
  const src = normalized.includes('codex')
    ? '../assets/logos/codex.png'
    : normalized.includes('cursor')
      ? '../assets/logos/cursor.webp'
      : normalized.includes('claude')
        ? '../assets/logos/claude.webp'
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

function startBuildingProgress() {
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

function stopBuildingProgress() {
  if (buildingTimer !== null) {
    window.clearInterval(buildingTimer);
    buildingTimer = null;
  }
}

function renderState() {
  const config = stateMap[currentState];
  const progress = progressMap[currentState];

  status.textContent = config.label;
  appLabel.textContent = adapterLabelInput.value || 'Choose a tool';
  detail.textContent = detailMap[currentState];
  dot.style.background = getComputedStyle(document.documentElement).getPropertyValue(`--${currentState}`).trim();
  dot.classList.toggle('pulsing', Boolean(config.pulse));
  modeDot.style.background = getComputedStyle(document.documentElement).getPropertyValue(`--${currentState}`).trim();
  progressFill.style.background = progress.color;
  applyAdapterIcon(adapterLabelInput.value);

  if (currentState === 'building') {
    startBuildingProgress();
  } else {
    stopBuildingProgress();
    progressFill.style.width = progress.width;
  }

  pill.classList.toggle('dimmed', currentState === 'idle');

  stateButtons.forEach((button) => {
    button.classList.toggle('active', button.dataset.state === currentState);
  });
}

cssEditor.value = defaultOverlayCss;
applyCss(defaultOverlayCss);
syncCssVariables();
renderState();

cssEditor.addEventListener('input', () => {
  applyCss(cssEditor.value);
  renderState();
});

resetCssButton.addEventListener('click', () => {
  cssEditor.value = defaultOverlayCss;
  applyCss(defaultOverlayCss);
  renderState();
});

adapterLabelInput.addEventListener('input', renderState);
detailInput.addEventListener('input', renderState);

Object.values(colorInputs).forEach((input) => {
  input.addEventListener('input', () => {
    syncCssVariables();
    renderState();
  });
});

stateButtons.forEach((button) => {
  button.addEventListener('click', () => {
    currentState = button.dataset.state;
    renderState();
  });
});
