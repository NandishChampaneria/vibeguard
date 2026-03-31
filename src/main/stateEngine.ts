import * as electronMain from 'electron/main';
import { EventEmitter } from 'node:events';
import type { AdapterObservation, AppState, StatePayload, ToolAdapterId } from './types.js';

const IDLE_TIMEOUT_MS = 45_000;

export class StateEngine extends EventEmitter {
  private currentState: AppState = 'idle';
  private currentApp: string | null = null;
  private currentAdapterId: ToolAdapterId | null = null;
  private currentAdapterLabel: string | null = null;
  private currentDetail: string | null = null;
  private idleTimer: NodeJS.Timeout | null = null;

  constructor(private readonly getWindows: () => electronMain.BrowserWindow[]) {
    super();
  }

  setAdapter(adapterId: ToolAdapterId | null, adapterLabel: string | null): void {
    this.currentAdapterId = adapterId;
    this.currentAdapterLabel = adapterLabel;
    if (adapterLabel) {
      this.currentApp = adapterLabel;
    }
    this.broadcast();
  }

  getSnapshot(): StatePayload {
    return {
      state: this.currentState,
      app: this.currentApp,
      timestamp: Date.now(),
      adapterId: this.currentAdapterId,
      adapterLabel: this.currentAdapterLabel,
      detail: this.currentDetail
    };
  }

  bind(observationEvents: EventEmitter): void {
    observationEvents.on('observation', (observation: AdapterObservation) => {
      this.applyObservation(observation);
    });
  }

  applyObservation(observation: AdapterObservation): void {
    this.currentAdapterId = observation.adapterId;
    this.currentAdapterLabel = observation.adapterLabel;
    this.currentApp = observation.app;
    this.currentDetail = observation.detail;

    if (observation.state !== 'idle') {
      this.resetIdleTimer();
    } else if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }

    this.transitionTo(observation.state);
  }

  dispose(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.removeAllListeners();
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
    }

    this.idleTimer = setTimeout(() => {
      this.currentDetail =
        this.currentAdapterLabel ? `Waiting for ${this.currentAdapterLabel} activity` : 'Waiting for activity';
      this.transitionTo('idle');
    }, IDLE_TIMEOUT_MS);
  }

  private transitionTo(nextState: AppState): void {
    if (this.currentState === nextState) {
      this.broadcast();
      return;
    }

    this.currentState = nextState;
    const payload = this.getSnapshot();
    this.emit('state:change', payload);
    this.broadcast(payload);
  }

  private broadcast(payload: StatePayload = this.getSnapshot()): void {
    for (const window of this.getWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send('state:change', payload);
      }
    }
  }
}
