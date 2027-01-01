/**
 * WalletConnect/WebRGB wallet-side service: a singleton observable store (snapshot/subscribe,
 * useSyncExternalStore-compatible) owning the WalletKit client, the WebRGB transport adapter and the approval prompt.
 *
 * Scope: RGB mainnet, and RGB testnet while test networks are shown; read methods + receive invoices (blinded and
 * witness). A session is served by the wallet of the network its website asked for, whatever network the UI has selected.
 *
 * Mechanics ported from UTEXO's reference wallet (rgb-sdk-rn-sandbox utils/wallet/{connection,service}.ts).
 */
import { Core } from '@walletconnect/core';
import { WalletKit } from '@reown/walletkit';
import { createWalletConnectWallet, type WalletConnectWallet, type WalletConnectWalletContext, type WalletConnectBackend } from '@utexo/webrgb-walletconnect';

import { LayerzStorage } from '@/src/class/layerz-storage';
import { STORAGE_KEY_SETTINGS } from '@shared/types/IStorage';
import { isRgbSession, parseWalletConnectUri, sessionOrigin, type WcSessionLike } from './wc-protocol';
import { buildBackend, WC_NETWORKS, WC_RPC_METHODS, WC_METHODS, resolveAccount, type WcNetwork } from './wc-provider';

type WalletClient = Awaited<ReturnType<typeof WalletKit.init>>;

export type WcPrompt = {
  title: string;
  origin: string;
  details: string;
  expiresAt: number;
  /** WalletConnect Verify verdict — 'UNKNOWN' renders an explicit unverified warning. */
  verification?: 'VALID' | 'UNKNOWN';
  resolve: (approved: boolean) => void;
};

export type WcSessionInfo = { topic: string; name: string; url: string; network: WcNetwork };

export type WcState = {
  /** 'idle' until the WalletKit client exists; 'starting' while it boots. */
  status: 'idle' | 'starting' | 'ready' | 'unconfigured';
  sessions: WcSessionInfo[];
  prompt: WcPrompt | null;
  pairing: boolean;
  error: string;
  message: string;
};

const HAD_SESSIONS_KEY = '@layerz/wc-had-sessions';
const STORAGE_PREFIX = '@layerz/wc-v1'; // stable: sessions must survive restarts

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The RGB wallets that are served: mainnet, and the test one while test networks are shown. Serving a wallet opens it
 * (creates it and uploads its backup), and a user who has test networks hidden did not ask for that one. Read from
 * where the settings are kept, so every way in (the screen, a deep link, sessions of an earlier run) gets the same
 * answer; anything unreadable counts as hidden.
 */
async function shownNetworks(): Promise<WcNetwork[]> {
  let testnets = false;
  try {
    testnets = JSON.parse((await LayerzStorage.getItem(STORAGE_KEY_SETTINGS)) || '{}').showTestnets === 'ON';
  } catch {
    // hidden
  }
  return (Object.keys(WC_NETWORKS) as WcNetwork[]).filter((network) => network === 'mainnet' || testnets);
}

/**
 * The library's adapter serves one network and refuses what is addressed to another, so each served network has its
 * own adapter on a view of the client: through it an adapter hears only the proposals and requests of its network
 * (for a proposal, a network it requires before one it only offers). One that names no served network goes to the
 * first adapter, which refuses it.
 */
function clientFor(client: WalletClient, network: WcNetwork, served: () => WcNetwork[]): WalletClient {
  const heard = new Map<unknown, (data: any) => void>();
  const mine = (event: string, data: any) => {
    if (event !== 'session_proposal' && event !== 'session_request') return true;
    const chains = (all: unknown) => Object.entries(all ?? {}).flatMap(([key, ns]: [string, any]) => [key, ...(ns?.chains ?? [])]);
    const named = event === 'session_request' ? [[data?.params?.chainId]] : [chains(data?.params?.requiredNamespaces), chains(data?.params?.optionalNamespaces)];
    return network === (named.flatMap((list) => served().filter((n) => list.includes(`rgb:${n}`)))[0] ?? served()[0]);
  };
  return new Proxy(client, {
    get(target, prop) {
      if (prop === 'on') {
        return (event: string, listener: (data: any) => void) => {
          heard.set(listener, (data) => mine(event, data) && listener(data));
          return (target.on as any)(event, heard.get(listener));
        };
      }
      if (prop === 'off') return (event: string, listener: unknown) => (target.off as any)(event, heard.get(listener) ?? listener);
      const value = Reflect.get(target, prop);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

class WcService {
  private state: WcState = { status: 'idle', sessions: [], prompt: null, pairing: false, error: '', message: '' };
  private listeners = new Set<() => void>();
  private client?: WalletClient;
  private clientPromise?: Promise<WalletClient>;
  private core?: InstanceType<typeof Core>;
  /** One adapter per served network, with the account (`rgb:<network>:<id>`) its sessions are bound to. */
  private transports = new Map<WcNetwork, { transport: WalletConnectWallet; account: string }>();
  /** How many times it was reset: a start from before a reset sets nothing up. */
  private resets = 0;
  /** One serial queue for everything that may touch the native node. */
  private queue: Promise<unknown> = Promise.resolve();
  /** Set by the UI layer so the service can surface the approval screen. */
  onPromptChange?: (prompt: WcPrompt | null) => void;

  // ── store plumbing ───────────────────────────────────────────────────────
  snapshot = (): WcState => this.state;
  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  };
  private set(patch: Partial<WcState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((cb) => cb());
    if ('prompt' in patch) this.onPromptChange?.(this.state.prompt);
  }

  hasProjectId(): boolean {
    const id = process.env.EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim();
    return !!id && /^[a-fA-F0-9]{32}$/.test(id);
  }

  // ── lifecycle ────────────────────────────────────────────────────────────
  /** Boot WalletKit on app start only when a previous run had sessions. */
  async bootstrapIfHadSessions(): Promise<void> {
    if ((await LayerzStorage.getItem(HAD_SESSIONS_KEY).catch(() => '')) === 'true') await this.ensureStarted();
  }

  private async getClient(): Promise<WalletClient> {
    if (this.clientPromise) return this.clientPromise;
    const projectId = process.env.EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim();
    if (!projectId || !/^[a-fA-F0-9]{32}$/.test(projectId)) {
      this.set({ status: 'unconfigured' });
      throw new Error('WalletConnect is not configured (EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID).');
    }
    const { resets } = this;
    const assertNotReset = () => {
      if (resets !== this.resets) throw new Error('WalletConnect was reset while it was starting.');
    };
    this.clientPromise = (async () => {
      try {
        // Test networks can be turned on after the start: the test wallet gets its adapter then.
        const missing = (await shownNetworks()).filter((network) => !this.transports.has(network));
        assertNotReset();
        if (this.client && !missing.length) return this.client;
        if (!this.client) this.set({ status: 'starting', error: '' });
        this.core ??= new Core({ projectId, customStoragePrefix: STORAGE_PREFIX });
        // An adapter needs the public id of its wallet before it can match sessions. The two wallets have servers of
        // their own: one that does not open is left for the next start and keeps nothing from the other.
        const accounts = new Map<WcNetwork, string>();
        let failed: unknown;
        for (const network of missing) {
          try {
            accounts.set(network, await resolveAccount(network));
          } catch (e) {
            // Shown beside a pairing that went well with the other wallet: say whose failure it is.
            failed = new Error(`${network}: ${messageOf(e)}`);
          }
          assertNotReset();
        }
        if (!accounts.size && !this.transports.size) throw failed;
        const started = this.client;
        const client =
          started ??
          (await WalletKit.init({
            core: this.core!,
            metadata: {
              name: 'Layerz Wallet',
              description: 'Bitcoin & Layer 2 wallet with RGB assets',
              url: 'https://layerzwallet.com',
              icons: [],
              redirect: { native: 'layerzwallet://WalletConnectSessions' },
            },
          }));
        assertNotReset();
        this.client = client;
        for (const [network, account] of accounts) this.attach(client, network, account);
        if (!started) {
          client.on('session_delete', () => this.refreshSessions());
          client.core.expirer.on('expirer_expired', () => this.refreshSessions());
        }
        this.set({ status: 'ready', ...(failed ? { error: messageOf(failed) } : {}) });
        this.refreshSessions();
        return client;
      } catch (e) {
        if (resets !== this.resets) throw e;
        this.set({ status: this.client ? 'ready' : this.hasProjectId() ? 'idle' : 'unconfigured', error: messageOf(e) });
        throw e;
      } finally {
        if (resets === this.resets) this.clientPromise = undefined;
      }
    })();
    return this.clientPromise;
  }

  private attach(client: WalletClient, network: WcNetwork, account: string) {
    const shown = async () => (await shownNetworks()).includes(network);
    const transport = createWalletConnectWallet({
      client: clientFor(client, network, () => [...this.transports.keys()]),
      network,
      account: account.slice(account.lastIndexOf(':') + 1),
      methods: [...WC_METHODS],
      approveSession: (proposal) =>
        this.enqueue(async () => {
          // Hidden since this started: nothing new is connected.
          if (!(await shown())) return false;
          return this.confirm(
            'Connect to website?',
            proposal.origin,
            // The name is the website's own words: kept to one short line, so it cannot pass for the lines below it.
            `${proposal.name.replace(/\s+/g, ' ').slice(0, 80)}\nNetwork: ${proposal.network}\nPermissions: ${proposal.methods.join(', ')}\nCreating receive invoices will ask for confirmation.`,
            Date.now() + 240_000,
            proposal.signal,
            proposal.verification
          );
        }),
      getProvider: (context: WalletConnectWalletContext): Promise<WalletConnectBackend> =>
        buildBackend(context, {
          enqueue: (a) => this.enqueue(a),
          rgbShown: shown,
          confirm: (title, origin, details, expiresAt, signal) => this.confirm(title, origin, details, expiresAt, signal),
        }),
      onSessionConnected: (session) => {
        this.refreshSessions();
        void LayerzStorage.setItem(HAD_SESSIONS_KEY, 'true');
        try {
          this.set({ message: `Connected to ${sessionOrigin(session.peer.metadata.url)}` });
        } catch {
          this.set({ message: 'Connected' });
        }
      },
      onError: (error) => this.set({ error: messageOf(error) }),
    });
    this.transports.set(network, { transport, account });
  }

  // ── public API ───────────────────────────────────────────────────────────
  async pair(input: string): Promise<void> {
    const uri = parseWalletConnectUri(input);
    this.set({ pairing: true, error: '', message: 'Waiting for the website connection request…' });
    try {
      await this.getClient();
      await [...this.transports.values()][0].transport.pair(uri);
      this.set({ message: '' });
    } catch (e) {
      this.set({ error: messageOf(e), message: '' });
      throw e;
    } finally {
      this.set({ pairing: false });
    }
  }

  async disconnect(topic: string): Promise<void> {
    try {
      await this.transports.get(this.state.sessions.find((s) => s.topic === topic)?.network as WcNetwork)?.transport.disconnect(topic);
    } catch (e) {
      this.set({ error: messageOf(e) });
    } finally {
      this.refreshSessions();
    }
  }

  refreshSessions(): void {
    if (!this.client) return;
    const all = Object.values(this.client.getActiveSessions() ?? {}) as unknown as WcSessionLike[];
    const webrgb = all.filter((s) => s.sessionProperties?.webrgb === 'webrgb:1');
    const networkOf = (s: WcSessionLike) => [...this.transports].find(([, { account }]) => isRgbSession(s, account, WC_RPC_METHODS))?.[0];
    const sessions: WcSessionInfo[] = webrgb.flatMap((s) => {
      const network = networkOf(s);
      return network ? [{ topic: s.topic, name: s.peer.metadata.name, url: s.peer.metadata.url, network }] : [];
    });
    // WebRGB sessions that no longer match (seed changed, older app with a wider surface) are invisible here but
    // alive for the dApp: disconnect them instead of silently hiding them.
    // Each through every adapter: the one of another network, or of another wallet, refuses and changes nothing.
    for (const z of webrgb.filter((s) => !networkOf(s))) {
      for (const { transport } of this.transports.values()) void transport.disconnect(z.topic).catch(() => {});
    }
    this.set({ sessions });
    // Also for the sessions of a wallet that is not served now (hidden, or it did not open): the next launch starts for them.
    void LayerzStorage.setItem(HAD_SESSIONS_KEY, webrgb.length ? 'true' : 'false');
  }

  /**
   * Tear down everything bound to the current wallet identity. MUST be called before clearing or replacing the seed:
   * a surviving session would let a dApp approved under wallet A read wallet B after an in-process re-import.
   */
  async reset(): Promise<void> {
    this.resets += 1;
    try {
      for (const s of this.state.sessions)
        await this.transports
          .get(s.network)
          ?.transport.disconnect(s.topic)
          .catch(() => {});
      for (const { transport } of this.transports.values()) transport.dispose();
    } catch (e) {
      this.set({ error: messageOf(e) });
    }
    this.transports.clear();
    this.client = undefined;
    this.clientPromise = undefined;
    this.core = undefined;
    this.state.prompt?.resolve(false);
    this.set({ status: 'idle', sessions: [], prompt: null, pairing: false, error: '', message: '' });
    await LayerzStorage.setItem(HAD_SESSIONS_KEY, 'false');
  }

  /** Called by the pairing screen so "open screen" boots the client lazily. */
  async ensureStarted(): Promise<void> {
    if (!this.hasProjectId()) {
      this.set({ status: 'unconfigured' });
      return;
    }
    await this.getClient().catch(() => {});
  }

  // ── primitives ───────────────────────────────────────────────────────────
  private enqueue<T>(action: () => Promise<T>): Promise<T> {
    const next = this.queue.then(action, action);
    this.queue = next.catch(() => {});
    return next;
  }

  /**
   * One approval prompt at a time; auto-rejects on expiry or an aborted request. The resolution re-checks expiry:
   * a stale Approve tap after the dApp gave up must not grant anything.
   */
  confirm(title: string, origin: string, details: string, expiresAt: number, signal?: AbortSignal, verification?: 'VALID' | 'UNKNOWN'): Promise<boolean> {
    // An already-dead request must not park a ghost prompt in front of the serial queue (abort listeners added to an aborted signal never fire).
    if (signal?.aborted || expiresAt <= Date.now()) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (approved: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.set({ prompt: null });
        resolve(approved && Date.now() < expiresAt);
      };
      const onAbort = () => finish(false);
      const timer = setTimeout(() => finish(false), Math.max(0, expiresAt - Date.now()));
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) {
        finish(false);
        return;
      }
      this.set({ prompt: { title, origin, details, expiresAt, verification, resolve: finish } });
    });
  }
}

export const wcService = new WcService();
