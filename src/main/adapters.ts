import { EventEmitter } from 'node:events';
import { basename, join } from 'node:path';
import { homedir } from 'node:os';
import { open, readdir, stat } from 'node:fs/promises';
import type { AdapterObservation, AppState, ToolAdapterId } from './types.js';

const POLL_INTERVAL_MS = 600;
const STALE_TO_IDLE_MS = 45_000;

type JsonRecord = Record<string, unknown>;

interface ToolAdapter {
  readonly id: ToolAdapterId;
  readonly label: string;
  start: () => void;
  stop: () => void;
  on: (event: 'observation', listener: (observation: AdapterObservation) => void) => ToolAdapter;
  off: (event: 'observation', listener: (observation: AdapterObservation) => void) => ToolAdapter;
}

abstract class JsonlPollingAdapter extends EventEmitter implements ToolAdapter {
  abstract readonly id: ToolAdapterId;
  abstract readonly label: string;

  private interval: NodeJS.Timeout | null = null;
  private filePath: string | null = null;
  private offset = 0;
  private remainder = '';
  private lastObservationAt = 0;
  private lastContextLabel: string | null = null;

  start(): void {
    if (this.interval) {
      return;
    }

    void this.tick();
    this.interval = setInterval(() => {
      void this.tick();
    }, POLL_INTERVAL_MS);
  }

  stop(): void {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }

    this.filePath = null;
    this.offset = 0;
    this.remainder = '';
    this.lastObservationAt = 0;
    this.lastContextLabel = null;
    this.onStop();
  }

  protected updateContext(label: string | null): void {
    if (label) {
      this.lastContextLabel = label;
    }
  }

  protected abstract findLatestFile(): Promise<string | null>;
  protected abstract parseLine(line: string, filePath: string): AdapterObservation | null;
  protected abstract getUnavailableDetail(): string;
  protected synthesizeObservation(_filePath: string, _timestamp: number): AdapterObservation | null {
    return null;
  }
  protected onStop(): void {}
  protected getIdleDetail(): string {
    return this.lastContextLabel
      ? `Watching ${this.lastContextLabel} for the next turn`
      : `Waiting for ${this.label} activity`;
  }

  private async tick(): Promise<void> {
    const latestFile = await this.findLatestFile();
    if (!latestFile) {
      this.emitObservation({
        adapterId: this.id,
        adapterLabel: this.label,
        state: 'idle',
        detail: this.getUnavailableDetail(),
        app: this.label,
        timestamp: Date.now(),
        available: false
      });
      return;
    }

    if (latestFile !== this.filePath) {
      this.filePath = latestFile;
      this.offset = 0;
      this.remainder = '';
    }

    await this.consumeNewLines(latestFile);

    const syntheticObservation = this.synthesizeObservation(latestFile, Date.now());
    if (syntheticObservation) {
      this.lastObservationAt = Date.now();
      this.emitObservation(syntheticObservation);
    }

    if (this.lastObservationAt > 0 && Date.now() - this.lastObservationAt >= STALE_TO_IDLE_MS) {
      this.emitObservation({
        adapterId: this.id,
        adapterLabel: this.label,
        state: 'idle',
        detail: this.getIdleDetail(),
        app: this.label,
        timestamp: Date.now(),
        available: true
      });
      this.lastObservationAt = 0;
    }
  }

  private async consumeNewLines(filePath: string): Promise<void> {
    const file = await open(filePath, 'r');
    try {
      const info = await file.stat();
      if (info.size < this.offset) {
        this.offset = 0;
        this.remainder = '';
      }

      const nextBytes = info.size - this.offset;
      if (nextBytes <= 0) {
        return;
      }

      const buffer = Buffer.alloc(nextBytes);
      await file.read(buffer, 0, nextBytes, this.offset);
      this.offset = info.size;

      const chunk = this.remainder + buffer.toString('utf8');
      const lines = chunk.split(/\r?\n/);
      this.remainder = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
          continue;
        }

        const observation = this.parseLine(line, filePath);
        if (!observation) {
          continue;
        }

        this.lastObservationAt = Date.now();
        this.emitObservation(observation);
      }
    } finally {
      await file.close();
    }
  }

  private emitObservation(observation: AdapterObservation): void {
    if (!observation.detail && this.lastContextLabel) {
      observation.detail = this.lastContextLabel;
    }

    this.emit('observation', observation);
  }
}

class CodexAdapter extends JsonlPollingAdapter {
  readonly id = 'codex' as const;
  readonly label = 'Codex CLI';
  private readonly root = join(homedir(), '.codex', 'sessions');
  private turnActive = false;
  private lastToolActivityAt = 0;
  private lastAssistantCueAt = 0;
  private lastPendingWaitSignature: string | null = null;
  private readonly pendingCalls = new Map<
    string,
    {
      name: string | null;
      command: string | null;
      requiresApproval: boolean;
      createdAt: number;
    }
  >();

  protected async findLatestFile(): Promise<string | null> {
    return findLatestJsonl(this.root);
  }

  protected parseLine(line: string, filePath: string): AdapterObservation | null {
    const record = safeJsonParse(line);
    if (!record) {
      return null;
    }

    const timestamp = parseTimestamp(record.timestamp);
    const type = asString(record.type);

    if (type === 'session_meta') {
      const payload = asRecord(record.payload);
      const cwd = asString(payload?.cwd);
      const threadName = asString(payload?.thread_name);
      this.updateContext(threadName ?? cwd ? basename(cwd ?? threadName ?? filePath) : null);
      return null;
    }

    if (type === 'event_msg') {
      const payload = asRecord(record.payload);
      const eventType = asString(payload?.type);
      if (eventType === 'task_started') {
        this.turnActive = true;
        this.lastAssistantCueAt = 0;
        this.lastPendingWaitSignature = null;
        this.pendingCalls.clear();
        return this.makeObservation('building', filePath, timestamp, 'Working through the current Codex turn');
      }

      if (eventType === 'task_complete') {
        this.turnActive = false;
        this.pendingCalls.clear();
        this.lastPendingWaitSignature = null;
        return this.makeObservation('complete', filePath, timestamp, 'Turn finished cleanly');
      }

      if (eventType === 'task_failed') {
        this.turnActive = false;
        this.pendingCalls.clear();
        this.lastPendingWaitSignature = null;
        return this.makeObservation('error', filePath, timestamp, 'Codex reported a failed turn');
      }

      if (eventType === 'agent_message') {
        const message = asString(payload?.message);
        this.lastAssistantCueAt = timestamp;
        if (this.turnActive && isStrongWaitingSignal(message) && timestamp - this.lastToolActivityAt > 2_500) {
          return this.makeObservation('waiting', filePath, timestamp, 'Waiting for your input');
        }
        return null;
      }

      return null;
    }

    if (type === 'response_item') {
      const payload = asRecord(record.payload);
      const payloadType = asString(payload?.type);
      if (payloadType === 'function_call') {
        const callId = asString(payload?.call_id);
        const callArgs = safeJsonParse(asString(payload?.arguments) ?? '');
        const command = extractCommand(callArgs);
        const requiresApproval = looksLikeApprovalBoundCall(payload, callArgs);

        if (callId) {
          this.pendingCalls.set(callId, {
            name: asString(payload?.name),
            command,
            requiresApproval,
            createdAt: timestamp
          });
        }

        this.turnActive = true;
        this.lastToolActivityAt = timestamp;
        this.lastPendingWaitSignature = null;

        if (requiresApproval) {
          return this.makeObservation(
            'waiting',
            filePath,
            timestamp,
            describePendingApproval(command, 'Awaiting your approval')
          );
        }

        return this.makeObservation('building', filePath, timestamp, describeToolCall(command));
      }

      if (payloadType === 'function_call_output') {
        const output = asString(payload?.output);
        const callId = asString(payload?.call_id);
        if (callId) {
          this.pendingCalls.delete(callId);
        }
        this.lastToolActivityAt = timestamp;
        this.lastPendingWaitSignature = null;
        if (!this.turnActive) {
          return null;
        }

        const exitCode = extractProcessExitCode(output);
        if (exitCode !== null && exitCode !== 0) {
          return this.makeObservation('building', filePath, timestamp, `Tool exited ${exitCode}, Codex is retrying`);
        }

        return this.makeObservation('building', filePath, timestamp, 'Tool output received');
      }

      if (payloadType === 'message') {
        const role = asString(payload?.role);
        if (role === 'assistant' && this.turnActive) {
          const content = flattenContent(asArray(payload?.content));
          this.lastAssistantCueAt = timestamp;
          if (isStrongWaitingSignal(content) && timestamp - this.lastToolActivityAt > 2_500) {
            return this.makeObservation('waiting', filePath, timestamp, 'Waiting for your input');
          }
        }

        return null;
      }
    }

    return null;
  }

  protected getUnavailableDetail(): string {
    return 'No Codex sessions found yet. Start a Codex turn and VibeGuard will latch onto it.';
  }

  protected synthesizeObservation(filePath: string, timestamp: number): AdapterObservation | null {
    if (!this.turnActive || this.pendingCalls.size === 0) {
      return null;
    }

    const latestPendingCall = Array.from(this.pendingCalls.values()).sort((left, right) => right.createdAt - left.createdAt)[0];
    if (!latestPendingCall) {
      return null;
    }

    const quietSince = Math.max(this.lastToolActivityAt, this.lastAssistantCueAt);
    const quietForMs = quietSince > 0 ? timestamp - quietSince : 0;
    const thresholdMs = latestPendingCall.requiresApproval ? 1_000 : 4_500;
    if (quietForMs < thresholdMs) {
      return null;
    }

    const signature = `${latestPendingCall.command ?? latestPendingCall.name ?? 'pending'}:${latestPendingCall.requiresApproval}`;
    if (signature === this.lastPendingWaitSignature) {
      return null;
    }

    this.lastPendingWaitSignature = signature;
    return this.makeObservation(
      'waiting',
      filePath,
      timestamp,
      describePendingApproval(
        latestPendingCall.command,
        latestPendingCall.requiresApproval ? 'Awaiting your approval' : 'Waiting on the current tool action'
      )
    );
  }

  protected onStop(): void {
    this.turnActive = false;
    this.lastToolActivityAt = 0;
    this.lastAssistantCueAt = 0;
    this.lastPendingWaitSignature = null;
    this.pendingCalls.clear();
  }

  private makeObservation(state: AppState, filePath: string, timestamp: number, detail: string): AdapterObservation {
    const context = extractCodexContext(filePath);
    this.updateContext(context);
    return {
      adapterId: this.id,
      adapterLabel: this.label,
      state,
      app: this.label,
      detail: context ? `${context} • ${detail}` : detail,
      timestamp,
      available: true
    };
  }
}

class CursorAdapter extends JsonlPollingAdapter {
  readonly id = 'cursor' as const;
  readonly label = 'Cursor';
  private readonly root = join(homedir(), '.cursor', 'projects');
  private awaitingResult = false;
  private lastProgressAt = 0;
  private lastResolvedProgressSignature: string | null = null;
  private lastCursorState: AppState = 'idle';
  private lastCursorEventAt = 0;
  private lastCursorIdleSignature: string | null = null;

  protected async findLatestFile(): Promise<string | null> {
    return findLatestJsonl(this.root, (path) => path.includes('/agent-transcripts/'));
  }

  protected parseLine(line: string, filePath: string): AdapterObservation | null {
    const record = safeJsonParse(line);
    if (!record) {
      return null;
    }

    const timestamp = parseTimestamp(record.timestamp);
    const role = asString(record.role);
    const content = flattenContentFromMessage(asRecord(record.message));
    const context = extractCursorContext(filePath);
    this.updateContext(context);

    if (role === 'user') {
      this.awaitingResult = true;
      this.lastProgressAt = timestamp;
      this.lastResolvedProgressSignature = null;
      this.lastCursorState = 'building';
      this.lastCursorEventAt = timestamp;
      this.lastCursorIdleSignature = null;
      return {
        adapterId: this.id,
        adapterLabel: this.label,
        state: 'building',
        app: this.label,
        detail: context ? `${context} • Prompt submitted` : 'Prompt submitted',
        timestamp,
        available: true
      };
    }

    if (role === 'assistant') {
      const waiting = isStrongWaitingSignal(content) || looksLikeChoicePrompt(content);
      const building = this.awaitingResult && looksLikeCursorProgress(content);
      const complete = this.awaitingResult && !waiting && !building;
      if (building) {
        this.lastProgressAt = timestamp;
        this.lastResolvedProgressSignature = null;
      }
      if (complete) {
        this.awaitingResult = false;
        this.lastProgressAt = 0;
        this.lastResolvedProgressSignature = null;
      }
      this.lastCursorState = waiting ? 'waiting' : building ? 'building' : 'complete';
      this.lastCursorEventAt = timestamp;
      this.lastCursorIdleSignature = null;
      return {
        adapterId: this.id,
        adapterLabel: this.label,
        state: waiting ? 'waiting' : building ? 'building' : 'complete',
        app: this.label,
        detail: context
          ? `${context} • ${waiting ? 'Waiting for your next move' : building ? 'Cursor is still working' : 'Latest response finished'}`
          : waiting
            ? 'Waiting for your next move'
            : building
              ? 'Cursor is still working'
              : 'Latest response finished',
        timestamp,
        available: true
      };
    }

    return null;
  }

  protected synthesizeObservation(filePath: string, timestamp: number): AdapterObservation | null {
    if (this.awaitingResult && this.lastProgressAt > 0) {
      if (timestamp - this.lastProgressAt < 2_500) {
        return null;
      }

      const signature = `${filePath}:${this.lastProgressAt}`;
      if (signature === this.lastResolvedProgressSignature) {
        return null;
      }

      this.awaitingResult = false;
      this.lastResolvedProgressSignature = signature;
      this.lastProgressAt = 0;
      this.lastCursorState = 'complete';
      this.lastCursorEventAt = timestamp;
      this.lastCursorIdleSignature = null;
      const context = extractCursorContext(filePath);
      this.updateContext(context);

      return {
        adapterId: this.id,
        adapterLabel: this.label,
        state: 'complete',
        app: this.label,
        detail: context ? `${context} • Latest response finished` : 'Latest response finished',
        timestamp,
        available: true
      };
    }

    if (this.lastCursorState !== 'complete' && this.lastCursorState !== 'waiting') {
      return null;
    }

    if (this.lastCursorEventAt === 0 || timestamp - this.lastCursorEventAt < 6_000) {
      return null;
    }

    const signature = `${filePath}:${this.lastCursorState}:${this.lastCursorEventAt}`;
    if (signature === this.lastCursorIdleSignature) {
      return null;
    }

    this.lastCursorIdleSignature = signature;
    this.lastCursorState = 'idle';
    const context = extractCursorContext(filePath);
    this.updateContext(context);

    return {
      adapterId: this.id,
      adapterLabel: this.label,
      state: 'idle',
      app: this.label,
      detail: context ? `${context} • Waiting for the next Cursor turn` : 'Waiting for the next Cursor turn',
      timestamp,
      available: true
    };
  }

  protected onStop(): void {
    this.awaitingResult = false;
    this.lastProgressAt = 0;
    this.lastResolvedProgressSignature = null;
    this.lastCursorState = 'idle';
    this.lastCursorEventAt = 0;
    this.lastCursorIdleSignature = null;
  }

  protected getUnavailableDetail(): string {
    return 'No Cursor agent transcripts found yet. Open Cursor agent mode once and VibeGuard will start tracking it.';
  }
}

class ClaudeCodeAdapter extends JsonlPollingAdapter {
  readonly id = 'claude' as const;
  readonly label = 'Claude Code';
  private readonly root = join(homedir(), '.claude', 'projects');
  private awaitingResult = false;
  private lastProgressAt = 0;
  private lastResolvedProgressSignature: string | null = null;
  private lastClaudeState: AppState = 'idle';
  private lastClaudeEventAt = 0;
  private lastClaudeIdleSignature: string | null = null;

  protected async findLatestFile(): Promise<string | null> {
    return findLatestJsonl(this.root);
  }

  protected parseLine(line: string, filePath: string): AdapterObservation | null {
    const record = safeJsonParse(line);
    if (!record) {
      return null;
    }

    const context = extractClaudeContext(filePath);
    this.updateContext(context);

    const timestamp = parseTimestamp(record.timestamp);
    const type = asString(record.type);
    const role = asString(record.role);
    const messageRecord = asRecord(record.message);
    const message = flattenContent(asArray(messageRecord?.content)) ?? flattenContent(asArray(record.content));
    const speaker = type ?? role;

    if (speaker === 'user' || speaker === 'human') {
      this.awaitingResult = true;
      this.lastProgressAt = timestamp;
      this.lastResolvedProgressSignature = null;
      this.lastClaudeState = 'building';
      this.lastClaudeEventAt = timestamp;
      this.lastClaudeIdleSignature = null;
      return {
        adapterId: this.id,
        adapterLabel: this.label,
        state: 'building',
        app: this.label,
        detail: context ? `${context} • Prompt submitted` : 'Prompt submitted',
        timestamp,
        available: true
      };
    }

    if (speaker === 'assistant') {
      const waiting = isStrongWaitingSignal(message) || looksLikeChoicePrompt(message);
      const building = this.awaitingResult && looksLikeClaudeProgress(message);
      const complete = this.awaitingResult && !waiting && !building;

      if (building) {
        this.lastProgressAt = timestamp;
        this.lastResolvedProgressSignature = null;
      }

      if (complete) {
        this.awaitingResult = false;
        this.lastProgressAt = 0;
        this.lastResolvedProgressSignature = null;
      }

      this.lastClaudeState = waiting ? 'waiting' : building ? 'building' : 'complete';
      this.lastClaudeEventAt = timestamp;
      this.lastClaudeIdleSignature = null;
      return {
        adapterId: this.id,
        adapterLabel: this.label,
        state: waiting ? 'waiting' : building ? 'building' : 'complete',
        app: this.label,
        detail: context
          ? `${context} • ${waiting ? 'Needs your input' : building ? 'Claude is still working' : 'Latest response finished'}`
          : waiting
            ? 'Needs your input'
            : building
              ? 'Claude is still working'
              : 'Latest response finished',
        timestamp,
        available: true
      };
    }

    if (speaker === 'tool_use' || speaker === 'tool_result') {
      this.awaitingResult = true;
      this.lastProgressAt = timestamp;
      this.lastResolvedProgressSignature = null;
      this.lastClaudeState = 'building';
      this.lastClaudeEventAt = timestamp;
      this.lastClaudeIdleSignature = null;
      return {
        adapterId: this.id,
        adapterLabel: this.label,
        state: 'building',
        app: this.label,
        detail: context ? `${context} • Claude is using tools` : 'Claude is using tools',
        timestamp,
        available: true
      };
    }

    return null;
  }

  protected synthesizeObservation(filePath: string, timestamp: number): AdapterObservation | null {
    if (this.awaitingResult && this.lastProgressAt > 0) {
      if (timestamp - this.lastProgressAt < 2_500) {
        return null;
      }

      const signature = `${filePath}:${this.lastProgressAt}`;
      if (signature === this.lastResolvedProgressSignature) {
        return null;
      }

      this.awaitingResult = false;
      this.lastResolvedProgressSignature = signature;
      this.lastProgressAt = 0;
      this.lastClaudeState = 'complete';
      this.lastClaudeEventAt = timestamp;
      this.lastClaudeIdleSignature = null;
      const context = extractClaudeContext(filePath);
      this.updateContext(context);

      return {
        adapterId: this.id,
        adapterLabel: this.label,
        state: 'complete',
        app: this.label,
        detail: context ? `${context} • Latest response finished` : 'Latest response finished',
        timestamp,
        available: true
      };
    }

    if (this.lastClaudeState !== 'complete' && this.lastClaudeState !== 'waiting') {
      return null;
    }

    if (this.lastClaudeEventAt === 0 || timestamp - this.lastClaudeEventAt < 6_000) {
      return null;
    }

    const signature = `${filePath}:${this.lastClaudeState}:${this.lastClaudeEventAt}`;
    if (signature === this.lastClaudeIdleSignature) {
      return null;
    }

    this.lastClaudeIdleSignature = signature;
    this.lastClaudeState = 'idle';
    const context = extractClaudeContext(filePath);
    this.updateContext(context);

    return {
      adapterId: this.id,
      adapterLabel: this.label,
      state: 'idle',
      app: this.label,
      detail: context ? `${context} • Waiting for the next Claude turn` : 'Waiting for the next Claude turn',
      timestamp,
      available: true
    };
  }

  protected onStop(): void {
    this.awaitingResult = false;
    this.lastProgressAt = 0;
    this.lastResolvedProgressSignature = null;
    this.lastClaudeState = 'idle';
    this.lastClaudeEventAt = 0;
    this.lastClaudeIdleSignature = null;
  }

  protected getUnavailableDetail(): string {
    return 'No Claude Code project transcripts found yet. Start one local Claude session to connect it.';
  }
}

export class AdapterManager extends EventEmitter {
  private readonly adapters: Record<ToolAdapterId, ToolAdapter>;
  private activeAdapter: ToolAdapter | null = null;
  private activeListener: ((observation: AdapterObservation) => void) | null = null;

  constructor() {
    super();
    this.adapters = {
      codex: new CodexAdapter(),
      cursor: new CursorAdapter(),
      claude: new ClaudeCodeAdapter()
    };
  }

  setActiveAdapter(adapterId: ToolAdapterId): void {
    const nextAdapter = this.adapters[adapterId];
    if (!nextAdapter) {
      return;
    }

    if (this.activeAdapter && this.activeListener) {
      this.activeAdapter.off('observation', this.activeListener);
      this.activeAdapter.stop();
    }

    this.activeAdapter = nextAdapter;
    this.activeListener = (observation: AdapterObservation) => {
      this.emit('observation', observation);
    };
    nextAdapter.on('observation', this.activeListener);
    nextAdapter.start();
  }

  stop(): void {
    if (this.activeAdapter && this.activeListener) {
      this.activeAdapter.off('observation', this.activeListener);
      this.activeAdapter.stop();
    }
    this.activeAdapter = null;
    this.activeListener = null;
  }
}

async function findLatestJsonl(root: string, includePath?: (path: string) => boolean): Promise<string | null> {
  try {
    const result = await walkForLatestJsonl(root, includePath);
    return result?.path ?? null;
  } catch {
    return null;
  }
}

async function walkForLatestJsonl(
  root: string,
  includePath?: (path: string) => boolean
): Promise<{ path: string; mtimeMs: number } | null> {
  const entries = await readdir(root, { withFileTypes: true });
  let best: { path: string; mtimeMs: number } | null = null;

  for (const entry of entries) {
    const fullPath = join(root, entry.name);
    if (entry.isDirectory()) {
      const nested = await walkForLatestJsonl(fullPath, includePath);
      if (nested && (!best || nested.mtimeMs > best.mtimeMs)) {
        best = nested;
      }
      continue;
    }

    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) {
      continue;
    }

    if (includePath && !includePath(fullPath)) {
      continue;
    }

    const info = await stat(fullPath);
    if (!best || info.mtimeMs > best.mtimeMs) {
      best = {
        path: fullPath,
        mtimeMs: info.mtimeMs
      };
    }
  }

  return best;
}

function safeJsonParse(line: string): JsonRecord | null {
  try {
    return JSON.parse(line) as JsonRecord;
  } catch {
    return null;
  }
}

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function parseTimestamp(value: unknown): number {
  if (typeof value !== 'string') {
    return Date.now();
  }

  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? Date.now() : parsed;
}

function flattenContent(content: unknown[]): string | null {
  const parts = content
    .map((item) => {
      const record = asRecord(item);
      return asString(record?.text) ?? asString(record?.content);
    })
    .filter((value): value is string => Boolean(value))
    .map((value) => value.trim())
    .filter(Boolean);

  return parts[0] ?? null;
}

function extractCommand(callArgs: JsonRecord | null): string | null {
  return asString(callArgs?.cmd) ?? null;
}

function flattenContentFromMessage(message: JsonRecord | null): string | null {
  return flattenContent(asArray(message?.content));
}

function looksLikeWaiting(message: string | null): boolean {
  if (!message) {
    return false;
  }

  return /\b(waiting|need(s)? your input|approval|permission|how would you like|choose|confirm)\b/i.test(message);
}

function looksLikeChoicePrompt(message: string | null): boolean {
  if (!message) {
    return false;
  }

  const normalized = message.replace(/\s+/g, ' ').trim();
  return /\b(skip|submit|select an option|pick an option|which option)\b/i.test(normalized) || /\b1\.\s+\S+.*\b2\.\s+\S+/i.test(normalized);
}

function looksLikeCursorProgress(message: string | null): boolean {
  if (!message) {
    return false;
  }

  const normalized = message.replace(/\s+/g, ' ').trim();
  return /^(i['’]?ll|i will|i['’]?m |i am |let me |first,? i['’]?ll|i found\b|i’ve\b.*\b(now|next|currently|still)\b)/i.test(
    normalized
  );
}

function looksLikeClaudeProgress(message: string | null): boolean {
  if (!message) {
    return false;
  }

  const normalized = message.replace(/\s+/g, ' ').trim();
  return /^(i['’]?ll|i will|i['’]?m |i am |let me |first,? i['’]?ll|i’m going to|i am going to|working on|checking|investigating|looking at|using|running)\b/i.test(
    normalized
  );
}

function isStrongWaitingSignal(message: string | null): boolean {
  if (!message) {
    return false;
  }

  return /\b(need your (input|approval|confirmation)|waiting for your (input|approval|confirmation|response)|please confirm|please choose|how would you like to proceed|which option should|which option would you like)\b/i.test(
    message
  );
}

function looksLikeApprovalBoundCall(payload: JsonRecord | null, callArgs: JsonRecord | null): boolean {
  const justification = asString(callArgs?.justification);
  const sandboxPermissions = asString(callArgs?.sandbox_permissions);
  const command = extractCommand(callArgs);
  const name = asString(payload?.name);

  if (sandboxPermissions === 'require_escalated' || Boolean(justification?.trim())) {
    return true;
  }

  if (name === 'request_user_input') {
    return true;
  }

  return looksLikeApprovalCommand(command);
}

function looksLikeApprovalCommand(command: string | null): boolean {
  if (!command) {
    return false;
  }

  const normalized = command.trim().toLowerCase();
  return /(^|[;&(]\s*)(open|xdg-open|start)\b/.test(normalized) || normalized.includes('open -a finder');
}

function extractProcessExitCode(output: string | null): number | null {
  if (!output) {
    return null;
  }

  const match = output.match(/Process exited with code (\d+)/i);
  return match ? Number(match[1]) : null;
}

function describeToolCall(command: string | null): string {
  if (!command) {
    return 'Running a tool';
  }

  return `Running ${summarizeCommand(command)}`;
}

function describePendingApproval(command: string | null, prefix: string): string {
  if (!command) {
    return prefix;
  }

  return `${prefix} for ${summarizeCommand(command)}`;
}

function summarizeCommand(command: string): string {
  const compact = command.replace(/\s+/g, ' ').trim();
  return compact.length > 42 ? `${compact.slice(0, 39)}...` : compact;
}

function extractCodexContext(filePath: string): string | null {
  const parts = filePath.split('/');
  const rolloutName = parts.at(-1);
  if (!rolloutName) {
    return null;
  }

  return rolloutName.replace(/^rollout-\d{4}-\d{2}-\d{2}T/, '').replace(/-\d{3,}.jsonl$/, '').replace(/\.jsonl$/, '');
}

function extractCursorContext(filePath: string): string | null {
  const parts = filePath.split('/');
  const projectsIndex = parts.indexOf('projects');
  if (projectsIndex === -1 || !parts[projectsIndex + 1]) {
    return null;
  }

  return parts[projectsIndex + 1].replace(/^Users-/, '').replace(/-/g, '/');
}

function extractClaudeContext(filePath: string): string | null {
  const parts = filePath.split('/');
  const projectsIndex = parts.indexOf('projects');
  if (projectsIndex === -1 || !parts[projectsIndex + 1]) {
    return null;
  }

  return parts[projectsIndex + 1].replace(/-/g, '/');
}
