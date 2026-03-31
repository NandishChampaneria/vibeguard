import type { StatePayload } from './main/types.js';

declare global {
  interface Window {
    vibeGuard: {
      onStateChange: (listener: (payload: StatePayload) => void) => () => void;
      getInitialState: () => Promise<StatePayload>;
      showContextMenu: () => Promise<void>;
      continueWelcome: () => Promise<{ success: true }>;
    };
  }
}

export {};
