import { EventEmitter } from 'node:events';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Proxy, type IContext } from 'http-mitm-proxy';

const PROXY_PORT = 8877;
const TARGET_HOSTS = new Set(['api.anthropic.com', 'api.openai.com']);
const TARGET_PATH_PREFIXES = ['/v1/messages', '/v1/chat/completions'];
const CURSOR_HOST_SUFFIX = '.cursor.sh';

function withProxyTags(ctx: IContext, extra: Record<string, unknown> = {}) {
  const priorTags = ctx.tags;
  return {
    id: priorTags?.id ?? 0,
    uri: priorTags?.uri ?? '',
    failedUpstreamCalls: priorTags?.failedUpstreamCalls ?? 0,
    retryProxyRequest: priorTags?.retryProxyRequest ?? false,
    ...priorTags,
    ...extra
  };
}

function isTrackedRequest(ctx: IContext): boolean {
  const hostHeader = ctx.clientToProxyRequest.headers.host ?? '';
  const host = hostHeader.split(':')[0].toLowerCase();
  const path = ctx.clientToProxyRequest.url ?? '';
  const method = (ctx.clientToProxyRequest.method ?? 'GET').toUpperCase();

  if (TARGET_HOSTS.has(host) && TARGET_PATH_PREFIXES.some((prefix) => path.startsWith(prefix))) {
    return true;
  }

  return (host === 'api2.cursor.sh' || host === 'api3.cursor.sh' || host.endsWith(CURSOR_HOST_SUFFIX)) && method === 'POST';
}

function isCursorHost(ctx: IContext): boolean {
  const hostHeader = ctx.clientToProxyRequest.headers.host ?? '';
  const host = hostHeader.split(':')[0].toLowerCase();
  return host === 'api2.cursor.sh' || host === 'api3.cursor.sh' || host.endsWith(CURSOR_HOST_SUFFIX);
}

function emitStreamEvents(events: EventEmitter, payloadLine: string, ctx?: IContext): void {
  const trimmed = payloadLine.trim();
  if (!trimmed || trimmed === '[DONE]') {
    return;
  }

  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    events.emit('proxy:token');
    return;
  }

  const stopReason =
    typeof parsed.stop_reason === 'string'
      ? parsed.stop_reason
      : typeof (parsed.delta as { stop_reason?: unknown } | undefined)?.stop_reason === 'string'
        ? ((parsed.delta as { stop_reason: string }).stop_reason)
        : typeof (parsed.message as { stop_reason?: unknown } | undefined)?.stop_reason === 'string'
          ? ((parsed.message as { stop_reason: string }).stop_reason)
          : null;
  const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
  const finishReason =
    typeof parsed.finish_reason === 'string'
      ? parsed.finish_reason
      : typeof (choices[0] as { finish_reason?: unknown } | undefined)?.finish_reason === 'string'
        ? ((choices[0] as { finish_reason: string }).finish_reason)
        : null;

  if (stopReason === 'tool_use') {
    if (ctx) {
      ctx.tags = withProxyTags(ctx, { emittedTerminalState: true });
    }
    events.emit('proxy:tool-use');
    return;
  }

  if (stopReason === 'end_turn' || finishReason === 'stop') {
    if (ctx) {
      ctx.tags = withProxyTags(ctx, { emittedTerminalState: true });
    }
    events.emit('proxy:complete');
    return;
  }

  events.emit('proxy:token');
}

function parseSseBuffer(events: EventEmitter, rawChunk: string, ctx: IContext): void {
  const priorBuffer = typeof ctx.tags?.sseBuffer === 'string' ? ctx.tags.sseBuffer : '';
  const combined = priorBuffer + rawChunk;
  const lines = combined.split(/\r?\n/);
  const tail = lines.pop() ?? '';

  for (const line of lines) {
    if (line.startsWith('data:')) {
      emitStreamEvents(events, line.slice(5), ctx);
    }
  }

  ctx.tags = withProxyTags(ctx, { sseBuffer: tail });
}

export interface ProxyController {
  events: EventEmitter;
  close: () => Promise<void>;
  caPath: string;
  port: number;
}

export async function startProxy(): Promise<ProxyController> {
  const events = new EventEmitter();
  const proxy = new Proxy();
  const sslCaDir = join(homedir(), '.http-mitm-proxy');
  proxy.use(Proxy.wildcard);
  proxy.onConnect((req, socket, head, callback) => {
    const host = (req?.url ?? '').split(':')[0].toLowerCase();
    if (host === 'api2.cursor.sh' || host === 'api3.cursor.sh' || host.endsWith(CURSOR_HOST_SUFFIX)) {
      events.emit('proxy:request-start', {
        host,
        path: 'CONNECT',
        timestamp: Date.now()
      });
    }
    callback();
  });

  proxy.onError((ctx, err) => {
    if ((err as NodeJS.ErrnoException)?.code === 'ECONNRESET') {
      const host = ctx?.clientToProxyRequest?.headers?.host ?? ctx?.proxyToServerRequestOptions?.host ?? '';
      const normalizedHost = String(host).split(':')[0].toLowerCase();
      if (normalizedHost === 'api2.cursor.sh' || normalizedHost === 'api3.cursor.sh' || normalizedHost.endsWith(CURSOR_HOST_SUFFIX)) {
        events.emit('proxy:error', err);
      }
      return;
    }
    if (ctx && isTrackedRequest(ctx)) {
      events.emit('proxy:error', err);
    }
  });

  proxy.onRequest((ctx, callback) => {
    if (!isTrackedRequest(ctx)) {
      callback();
      return;
    }

    ctx.tags = withProxyTags(ctx, {
      tracked: true,
      sseBuffer: '',
      isCursorHost: isCursorHost(ctx),
      sawResponseChunk: false,
      emittedTerminalState: false
    });

    ctx.use(Proxy.gunzip);

    events.emit('proxy:request-start', {
      host: (ctx.clientToProxyRequest.headers.host ?? '').split(':')[0],
      path: ctx.clientToProxyRequest.url ?? '',
      timestamp: Date.now()
    });

    ctx.onResponse((responseCtx, responseCallback) => {
      const statusCode = responseCtx.serverToProxyResponse?.statusCode ?? 0;
      if (statusCode >= 400) {
        responseCtx.tags = withProxyTags(responseCtx, { emittedTerminalState: true });
        events.emit('proxy:error', {
          statusCode,
          host: responseCtx.clientToProxyRequest.headers.host,
          path: responseCtx.clientToProxyRequest.url
        });
      }
      responseCallback();
    });

    ctx.onResponseData((responseCtx, chunk, responseCallback) => {
      try {
        responseCtx.tags = withProxyTags(responseCtx, { sawResponseChunk: true });
        parseSseBuffer(events, chunk.toString('utf8'), responseCtx);
        if (responseCtx.tags.isCursorHost) {
          events.emit('proxy:token');
        }
      } catch (error) {
        responseCtx.tags = withProxyTags(responseCtx, { emittedTerminalState: true });
        events.emit('proxy:error', error);
      }
      responseCallback(null, chunk);
    });

    ctx.onResponseEnd((responseCtx, responseCallback) => {
      const remainder = typeof responseCtx.tags?.sseBuffer === 'string' ? responseCtx.tags.sseBuffer : '';
      if (remainder.startsWith('data:')) {
        emitStreamEvents(events, remainder.slice(5), responseCtx);
      }
      if (!responseCtx.tags?.emittedTerminalState && responseCtx.tags?.sawResponseChunk) {
        responseCtx.tags = withProxyTags(responseCtx, { emittedTerminalState: true });
        events.emit('proxy:complete');
      }
      responseCallback();
    });

    callback();
  });

  await new Promise<void>((resolve, reject) => {
    proxy.listen(
      {
        host: '127.0.0.1',
        port: PROXY_PORT,
        sslCaDir,
        forceSNI: true
      },
      (error?: Error | null) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      }
    );
  });

  return {
    events,
    port: PROXY_PORT,
    caPath: join(sslCaDir, 'certs', 'ca.pem'),
    close: async () => {
      proxy.close();
    }
  };
}
