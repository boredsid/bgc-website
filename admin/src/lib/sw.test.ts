import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

interface FakeResponse {
  ok: boolean;
  status: number;
  statusText: string;
  type: string;
  headers: Headers;
  body: string;
  clone(): FakeResponse;
  text(): Promise<string>;
}

function makeRes(body: string, contentType: string, opts: { ok?: boolean; status?: number; type?: string } = {}): FakeResponse {
  const ok = opts.ok ?? true;
  const status = opts.status ?? (ok ? 200 : 404);
  const type = opts.type ?? 'basic';
  const headers = new Headers({ 'content-type': contentType });
  return {
    ok,
    status,
    statusText: ok ? 'OK' : 'Error',
    type,
    headers,
    body,
    clone() {
      return makeRes(body, contentType, { ok, status, type });
    },
    async text() {
      return body;
    },
  };
}

function loadSw() {
  const swPath = path.resolve(__dirname, '../../public/sw.js');
  const code = fs.readFileSync(swPath, 'utf8');

  const listeners: Record<string, Array<(e: unknown) => void>> = {};
  const stores = new Map<string, Map<string, FakeResponse>>();

  const getStore = (name: string) => {
    let m = stores.get(name);
    if (!m) {
      m = new Map();
      stores.set(name, m);
    }
    return m;
  };

  const cachesApi = {
    async open(name: string) {
      const store = getStore(name);
      return {
        async addAll(urls: string[]) {
          for (const u of urls) store.set(u, makeRes('<html></html>', 'text/html; charset=utf-8'));
        },
        async put(req: string | { url: string }, res: FakeResponse) {
          const key = typeof req === 'string' ? req : req.url;
          store.set(key, res);
        },
        async match(req: string | { url: string }) {
          const key = typeof req === 'string' ? req : req.url;
          return store.get(key);
        },
      };
    },
    async match(req: string | { url: string }) {
      const key = typeof req === 'string' ? req : req.url;
      for (const store of stores.values()) {
        const hit = store.get(key);
        if (hit) return hit;
      }
      return undefined;
    },
    async keys() {
      return [...stores.keys()];
    },
    async delete(name: string) {
      return stores.delete(name);
    },
  };

  const fetchMock = vi.fn();
  const selfObj = {
    addEventListener(type: string, fn: (e: unknown) => void) {
      listeners[type] = listeners[type] || [];
      listeners[type].push(fn);
    },
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn() },
  };

  const fn = new Function('self', 'caches', 'fetch', 'location', 'URL', 'Headers', 'Response', code);
  fn(
    selfObj,
    cachesApi,
    fetchMock,
    { origin: 'https://admin.boardgamecompany.in' },
    URL,
    Headers,
    Response,
  );

  async function dispatchFetch(req: { url: string; method?: string; mode?: string; destination?: string }): Promise<FakeResponse | null> {
    let responded: Promise<FakeResponse> | null = null;
    const event = {
      request: {
        method: req.method ?? 'GET',
        mode: req.mode ?? 'cors',
        destination: req.destination ?? '',
        url: req.url,
      },
      respondWith(p: Promise<FakeResponse>) {
        responded = p;
      },
    };
    for (const h of listeners.fetch || []) h(event);
    const out = responded as Promise<FakeResponse> | null;
    return out ? await out : null;
  }

  async function dispatchActivate() {
    const waits: Promise<unknown>[] = [];
    for (const h of listeners.activate || []) {
      h({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
    }
    await Promise.all(waits);
  }

  return { stores, fetchMock, dispatchFetch, dispatchActivate };
}

describe('admin service worker (public/sw.js)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('never caches a 200 text/html SPA fallback under a CSS or JS asset key', async () => {
    const { stores, fetchMock, dispatchFetch } = loadSw();
    const cssUrl = 'https://admin.boardgamecompany.in/assets/index-DPLpikTm.css';
    const jsUrl = 'https://admin.boardgamecompany.in/assets/index-f73xr9Wn.js';

    fetchMock
      .mockResolvedValueOnce(makeRes('<!doctype html><html></html>', 'text/html; charset=utf-8'))
      .mockResolvedValueOnce(makeRes('<!doctype html><html></html>', 'text/html; charset=utf-8'));

    await dispatchFetch({ url: cssUrl, destination: 'style' });
    await dispatchFetch({ url: jsUrl, destination: 'script' });

    const assetCache = stores.get('bgc-admin-v3');
    expect(assetCache?.get(cssUrl)).toBeUndefined();
    expect(assetCache?.get(jsUrl)).toBeUndefined();
  });

  it('caches valid text/css and serves it cache-first, while bypassing any poisoned HTML cache entry', async () => {
    const { stores, fetchMock, dispatchFetch } = loadSw();
    const cssUrl = 'https://admin.boardgamecompany.in/assets/index-DPLpikTm.css';

    // Simulate a poisoned cache entry (e.g. HTML cached under the CSS URL)
    const v3 = new Map<string, FakeResponse>();
    v3.set(cssUrl, makeRes('<!doctype html>', 'text/html; charset=utf-8'));
    stores.set('bgc-admin-v3', v3);

    fetchMock.mockResolvedValueOnce(makeRes('body{background:#FFF8F0}', 'text/css; charset=utf-8'));

    const res1 = await dispatchFetch({ url: cssUrl, destination: 'style' });
    expect(res1?.headers.get('content-type')).toContain('text/css');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Next request should hit the now-valid cache without calling fetch again
    const res2 = await dispatchFetch({ url: cssUrl, destination: 'style' });
    expect(res2?.body).toBe('body{background:#FFF8F0}');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('deletes the old bgc-admin-v2 cache on activate so stale/poisoned assets are purged', async () => {
    const { stores, dispatchActivate } = loadSw();
    stores.set('bgc-admin-v2', new Map([['https://admin.boardgamecompany.in/assets/index-DPLpikTm.css', makeRes('<html>', 'text/html')]]));
    stores.set('bgc-admin-v3', new Map());
    stores.set('bgc-admin-api-v2', new Map());

    await dispatchActivate();

    expect(stores.has('bgc-admin-v2')).toBe(false);
    expect(stores.has('bgc-admin-v3')).toBe(true);
    expect(stores.has('bgc-admin-api-v2')).toBe(true);
  });
});
