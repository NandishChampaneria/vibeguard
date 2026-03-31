export type AppState = 'idle' | 'building' | 'waiting' | 'complete' | 'error';
export type ToolAdapterId = 'codex' | 'cursor' | 'claude';

export interface StatePayload {
  state: AppState;
  app: string | null;
  timestamp: number;
  adapterId: ToolAdapterId | null;
  adapterLabel: string | null;
  detail: string | null;
}

export interface DetectorSnapshot {
  appName: string | null;
  isForegroundTracked: boolean;
  processName: string | null;
}

export interface AdapterObservation {
  state: AppState;
  app: string | null;
  timestamp: number;
  adapterId: ToolAdapterId;
  adapterLabel: string;
  detail: string;
  available: boolean;
}
