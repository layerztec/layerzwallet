/**
 * Public-tunnel WebSocket client.
 *
 * Concerns:
 *   - Maintain a single WebSocket to the tunnel server.
 *   - Persist the assigned `sessionId` via the injected `IStorage` so the
 *     public URL stays the same across app relaunches and server restarts.
 *   - Reconnect with `?sessionId=<id>` so the server can resume the same
 *     session (queue-replay any in-flight HTTP requests).
 *   - On platform "foreground" events (mobile `AppState`, desktop `visibilitychange`,
 *     etc. — see `AppLifecycle`), reconnect immediately if the socket is not open.
 *   - Autostart on cold launch is off by default; the user opts in via play, which
 *     persists `@layerz/mcp-tunnel-autostart-on-launch`. Pause clears that flag.
 *   - Forward each tunneled `http_request` envelope to a caller-supplied
 *     handler and ship its response back.
 *
 * This module knows nothing about MCP. The handler is plain-old request/reply.
 * Platform pieces (storage, app lifecycle) come in via `StartTunnelOptions`.
 */

import type { AppLifecycle } from './mcp-deps';
import type { RequestHandler, TunnelHttpRequest, TunnelHttpResponse } from './tunnel-types';
import type { IStorage } from '../../../types/IStorage';

// Re-export for back-compat (existing callers import these from this module).
export type { RequestHandler, TunnelHttpRequest, TunnelHttpResponse } from './tunnel-types';

const STORAGE_KEY = '@layerz/mcp-tunnel-session-id';
/** When `'1'`, cold start calls `connect()` after `startTunnel`. Default / missing = do not connect until the user taps play. */
const AUTOSTART_STORAGE_KEY = '@layerz/mcp-tunnel-autostart-on-launch';
const DEFAULT_TUNNEL_URL = 'wss://layerz.me:4433/connect';
const PING_INTERVAL_MS = 30_000;
const RECONNECT_INITIAL_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
/** Longer than the server keeps a request without an answer (`REQUEST_TIMEOUT_MS`, 3 minutes) and sends it again. */
const REPLAY_WINDOW_MS = 5 * 60_000;

export type StartTunnelOptions = {
  /** Caller-supplied handler invoked for every incoming `http_request`. */
  handleRequest: RequestHandler;
  /** Persistent key/value store (mobile: AsyncStorage wrapper; ext: chrome.storage wrapper; …). */
  storage: IStorage;
  /** Optional platform-lifecycle hook for waking the tunnel when the app foregrounds. */
  appLifecycle?: AppLifecycle;
  /** Override the default tunnel URL (e.g. for tests). */
  url?: string;
  /**
   * When `false`, never auto-connect on launch even if the persisted autostart flag is `'1'`.
   * Desktop local-only mode passes `false` so a stale flag (e.g. left by a crash mid-switch)
   * can't open the public socket. Defaults to honoring the stored flag.
   */
  allowAutoConnect?: boolean;
  /**
   * Called whenever the tunnel session id changes. The first time it fires
   * delivers the initial public URL; on resume the same URL is returned so
   * external agents don't need to reconfigure.
   */
  onSessionChange?: (info: {
    sessionId: string;
    publicUrl: string;
    resumed: boolean;
    /**
     * True if the server gave us a different sessionId than we asked for —
     * means our resume failed (e.g. server wiped its DB) and any consumer
     * state keyed off the old id should be reset.
     */
    idChanged: boolean;
  }) => void;
};

export type TunnelConnectionStatus = 'connected' | 'connecting' | 'disconnected';

let started = false;
let socket: WebSocket | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectDelayMs = RECONNECT_INITIAL_MS;

let tunnelSessionId: string | null = null;
let lastTunnelPublicUrl: string | null = null;
let manualDisconnect = false;
let cachedBaseUrl: string | null = null;
let cachedOpts: StartTunnelOptions | null = null;
let cachedStorage: IStorage | null = null;
let appLifecycleUnsub: (() => void) | null = null;

/** The work of each tunnel `requestId`. The server sends a request again after a reconnect, and a transfer must not run twice. */
const workByRequestId = new Map<string, Promise<TunnelHttpResponse>>();

const statusListeners = new Set<() => void>();

/** After reconnect, `socket` is the live WebSocket; slow handlers must not reply on a stale `ws`. */
function wsForTunnelReply(fallback: WebSocket): WebSocket {
  return socket?.readyState === WebSocket.OPEN ? socket : fallback;
}

function notifyStatus(): void {
  statusListeners.forEach((fn) => fn());
}

export function getTunnelPublicUrl(): string | null {
  return lastTunnelPublicUrl;
}

export function subscribeTunnelConnection(onStoreChange: () => void): () => void {
  statusListeners.add(onStoreChange);
  return () => {
    statusListeners.delete(onStoreChange);
  };
}

export function getTunnelConnectionStatus(): TunnelConnectionStatus {
  if (!started || manualDisconnect) return 'disconnected';
  if (socket?.readyState === WebSocket.OPEN) return 'connected';
  return 'connecting';
}

/**
 * Read the persisted "user wants tunnel on" flag — written by
 * `connectTunnel` / `disconnectTunnel`.
 *
 * Returns `false` when the key has never been written (never started yet) or
 * when storage hasn't been wired yet (pre-`startTunnel`).
 */
export async function getTunnelAutostartOnLaunch(): Promise<boolean> {
  if (!cachedStorage) return false;
  try {
    return (await cachedStorage.getItem(AUTOSTART_STORAGE_KEY)) === '1';
  } catch (err) {
    console.warn('[tunnel] failed to read autostart preference:', err);
    return false;
  }
}

async function persistAutostartOnLaunch(enabled: boolean): Promise<void> {
  if (!cachedStorage) return;
  try {
    await cachedStorage.setItem(AUTOSTART_STORAGE_KEY, enabled ? '1' : '0');
  } catch (err) {
    console.warn('[tunnel] failed to persist autostart preference:', err);
  }
}

/** User pause: close socket, no auto-reconnect until `connectTunnel()`. Clears autostart-on-launch. */
export async function disconnectTunnel(): Promise<void> {
  console.log('[tunnel] user pause (disconnectTunnel)');
  manualDisconnect = true;
  await persistAutostartOnLaunch(false);
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  if (socket) {
    try {
      socket.close();
    } catch {}
    socket = null;
  }
  notifyStatus();
}

/** User resume: opt in to starting the tunnel on future app launches, then connect. */
export async function connectTunnel(): Promise<void> {
  if (!cachedBaseUrl || !cachedOpts) {
    console.warn('[tunnel] connectTunnel: startTunnel has not run yet');
    return;
  }
  await persistAutostartOnLaunch(true);
  manualDisconnect = false;
  started = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  const w = socket;
  if (w && (w.readyState === WebSocket.OPEN || w.readyState === WebSocket.CONNECTING)) {
    notifyStatus();
    return;
  }
  console.log('[tunnel] user resume → connect()');
  connect(cachedBaseUrl, cachedOpts);
}

export async function startTunnel(opts: StartTunnelOptions): Promise<void> {
  cachedOpts = opts;
  cachedStorage = opts.storage;
  cachedBaseUrl = opts.url ?? DEFAULT_TUNNEL_URL;
  if (started) {
    notifyStatus();
    return;
  }
  console.log('[tunnel] startTunnel');

  if (!appLifecycleUnsub && opts.appLifecycle) {
    appLifecycleUnsub = opts.appLifecycle.onForeground(() => {
      if (!started || manualDisconnect) return;
      const w = socket;
      if (w && (w.readyState === WebSocket.OPEN || w.readyState === WebSocket.CONNECTING)) return;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      reconnectDelayMs = RECONNECT_INITIAL_MS;
      console.log('[tunnel] app foreground — reconnecting immediately');
      connect(cachedBaseUrl!, cachedOpts!);
    });
  }

  const autostart = opts.allowAutoConnect === false ? false : await getTunnelAutostartOnLaunch();

  try {
    // IStorage returns '' on miss (no `null`); coerce to null so we don't pass `?sessionId=`.
    tunnelSessionId = (await opts.storage.getItem(STORAGE_KEY)) || null;
  } catch (err) {
    console.warn('[tunnel] failed to read stored sessionId:', err);
  }

  if (started) {
    notifyStatus();
    return;
  }

  started = true;
  manualDisconnect = !autostart;

  if (autostart) {
    connect(cachedBaseUrl, opts);
  } else {
    notifyStatus();
  }
}

/** Test teardown: clears session, listeners, socket. */
export function stopTunnel(): void {
  console.log('[tunnel] stopTunnel');
  started = false;
  manualDisconnect = false;
  cachedBaseUrl = null;
  cachedOpts = null;
  cachedStorage = null;
  lastTunnelPublicUrl = null;
  if (appLifecycleUnsub) {
    appLifecycleUnsub();
    appLifecycleUnsub = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  if (socket) {
    try {
      socket.close();
    } catch {}
    socket = null;
  }
  workByRequestId.clear();
  notifyStatus();
}

function connect(baseUrl: string, opts: StartTunnelOptions) {
  const url = tunnelSessionId ? `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}sessionId=${encodeURIComponent(tunnelSessionId)}` : baseUrl;

  console.log(`[tunnel] connecting...`);
  const ws = new WebSocket(url);
  socket = ws;
  notifyStatus();

  ws.onopen = () => {
    reconnectDelayMs = RECONNECT_INITIAL_MS;

    if (pingTimer) clearInterval(pingTimer);
    pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        sendJson(ws, { type: 'ping', ts: Date.now() });
      }
    }, PING_INTERVAL_MS);
    notifyStatus();
  };

  ws.onmessage = async (ev: MessageEvent) => {
    let msg: any;
    try {
      msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
    } catch {
      return;
    }

    if (msg.type === 'session_created' || msg.type === 'session_resumed') {
      const resumed = msg.type === 'session_resumed';
      const idChanged = msg.sessionId !== tunnelSessionId;
      if (idChanged) {
        tunnelSessionId = msg.sessionId;
        try {
          await opts.storage.setItem(STORAGE_KEY, msg.sessionId);
        } catch (err) {
          console.warn('[tunnel] failed to persist sessionId:', err);
        }
      }
      // Log only the truncated id; the full URL is a bearer credential and is
      // delivered to the caller via `onSessionChange` instead of stdout.
      console.log(`[tunnel] ${resumed ? 'resumed' : 'opened'} session ${msg.sessionId.slice(0, 8)} (pendingReplayed=${msg.pendingCount ?? 0}, idChanged=${idChanged})`);
      if (typeof msg.publicUrl === 'string') {
        lastTunnelPublicUrl = msg.publicUrl;
        notifyStatus();
      }
      opts.onSessionChange?.({ sessionId: msg.sessionId, publicUrl: msg.publicUrl, resumed, idChanged });
      return;
    }

    if (msg.type === 'pong') return;

    if (msg.type === 'http_request') {
      const hr = msg as TunnelHttpRequest;
      let work = workByRequestId.get(hr.requestId);
      if (!work) {
        work = (async (): Promise<TunnelHttpResponse> => {
          try {
            return await opts.handleRequest(hr);
          } catch (err: any) {
            console.warn('[tunnel] handler error:', err?.message ?? err);
            const body = `tunnel handler error: ${err?.message ?? err}`;
            return {
              type: 'http_response',
              requestId: hr.requestId,
              status: 500,
              headers: { 'content-type': 'text/plain' },
              bodyBase64: Buffer.from(body, 'utf8').toString('base64'),
            };
          }
        })();
        workByRequestId.set(hr.requestId, work);
        void work.finally(() => setTimeout(() => workByRequestId.delete(hr.requestId), REPLAY_WINDOW_MS));
      }
      const resp = await work;
      console.log(`[tunnel] HTTP ${hr.method} → ${resp.status} (id=${hr.requestId})`);
      sendJson(wsForTunnelReply(ws), resp);
    }
  };

  ws.onerror = (err: any) => {
    console.warn('[tunnel] ws error:', err?.message ?? err);
  };

  ws.onclose = (ev: CloseEvent) => {
    // Ignore close from a socket we already replaced (race: old ws closes after new ws opened).
    if (socket !== ws) return;
    console.log(`[tunnel] ws closed code=${ev?.code ?? '?'}`);
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    socket = null;
    notifyStatus();
    if (!started || manualDisconnect) return;
    scheduleReconnect(baseUrl, opts);
  };
}

function scheduleReconnect(baseUrl: string, opts: StartTunnelOptions) {
  if (reconnectTimer) return;
  const delay = reconnectDelayMs;
  reconnectDelayMs = Math.min(RECONNECT_MAX_MS, reconnectDelayMs * 2);
  console.log(`[tunnel] reconnecting in ${delay}ms`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect(baseUrl, opts);
  }, delay);
}

function sendJson(ws: WebSocket, payload: unknown) {
  try {
    ws.send(JSON.stringify(payload));
  } catch (err) {
    console.warn('[tunnel] ws.send failed:', err);
  }
}
