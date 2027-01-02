import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { connectTunnel, disconnectTunnel, startTunnel, stopTunnel } from '../../features/mcp/modules/tunnel';
import type { TunnelHttpRequest, TunnelHttpResponse } from '../../features/mcp/modules/tunnel-types';
import type { IStorage } from '../../types/IStorage';

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static opened: FakeSocket[] = [];
  readyState = FakeSocket.OPEN;
  sent: any[] = [];
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number }) => void;
  constructor() {
    FakeSocket.opened.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
  }
}

const REQUEST: TunnelHttpRequest = { type: 'http_request', requestId: 'transfer-1', method: 'POST', path: '/', headers: {}, bodyBase64: '' };
const last = () => FakeSocket.opened[FakeSocket.opened.length - 1];
const receive = async (request: TunnelHttpRequest) => {
  last().onmessage?.({ data: JSON.stringify(request) });
  await vi.advanceTimersByTimeAsync(0);
};

const handleRequest = vi.fn(async ({ requestId }: TunnelHttpRequest): Promise<TunnelHttpResponse> => ({
  type: 'http_response',
  requestId,
  status: 200,
  headers: {},
  bodyBase64: String(handleRequest.mock.calls.length),
}));

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  FakeSocket.opened = [];
  handleRequest.mockClear();
  const data: Record<string, string> = {};
  const storage = { getItem: async (key: string) => data[key] ?? '', setItem: async (key: string, value: string) => void (data[key] = value) } as IStorage;
  await startTunnel({ storage, handleRequest, url: 'wss://tunnel.example/connect' });
  await connectTunnel();
});

afterEach(() => {
  stopTunnel();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('a request that the server sends again after a lost connection is answered, not run again', async () => {
  await receive(REQUEST);
  last().onclose?.({ code: 1006 }); // the server has not got the answer
  await vi.advanceTimersByTimeAsync(60_000);
  expect(FakeSocket.opened).toHaveLength(2);

  await receive(REQUEST);
  expect(handleRequest).toHaveBeenCalledTimes(1);
  expect(last().sent).toContainEqual(expect.objectContaining({ requestId: 'transfer-1', bodyBase64: '1' }));
});

it('the same after the user disconnects and connects', async () => {
  await receive(REQUEST);
  await disconnectTunnel();
  await connectTunnel();
  await receive(REQUEST);
  expect(handleRequest).toHaveBeenCalledTimes(1);
});
