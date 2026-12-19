/**
 * Minimal HTTPS client using Node's Happy Eyeballs (`autoSelectFamily: true`)
 * so connections succeed on both IPv4-only and IPv6-only networks without
 * hanging when one address family is unreachable.
 */

import https from 'node:https';

export interface HttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

const DEFAULT_TIMEOUT_MS = 35_000;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

export function httpsFetch(
  urlStr: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    maxBytes?: number;
    signal?: AbortSignal;
  } = {},
): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    const controller = new AbortController();

    let settled = false;
    let timedOut = false;

    const onCallerAbort = (): void => {
      controller.abort(options.signal?.reason);
    };

    const cleanup = (): void => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onCallerAbort);
    };

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const succeed = (res: HttpResponse): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(res);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error('Connection timed out'));
    }, timeoutMs);

    if (options.signal !== undefined) {
      if (options.signal.aborted) {
        const reason = options.signal.reason;
        fail(
          reason instanceof Error
            ? reason
            : new Error(typeof reason === 'string' ? reason : 'Request aborted'),
        );
        return;
      }
      options.signal.addEventListener('abort', onCallerAbort, { once: true });
    }

    const reqOptions: https.RequestOptions & {
      autoSelectFamily?: boolean;
      autoSelectFamilyAttemptTimeout?: number;
    } = {
      method: options.method ?? 'GET',
      headers: options.headers,
      signal: controller.signal,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 3000, // High enough for high-RTT mobile IPv6
      timeout: timeoutMs,
    };

    const req = https.request(url, reqOptions, (res) => {
      const chunks: Buffer[] = [];
      let totalBytes = 0;

      res.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes > maxBytes) {
          const err = new Error(`Response body exceeded maximum size of ${maxBytes} bytes`);
          res.destroy(err);
          req.destroy(err);
          fail(err);
          return;
        }
        chunks.push(chunk);
      });

      res.on('error', (err) => {
        fail(err instanceof Error ? err : new Error(String(err)));
      });

      res.on('end', () => {
        if (settled) return;
        const body = Buffer.concat(chunks).toString('utf-8');
        succeed({
          ok: (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300,
          status: res.statusCode ?? 0,
          json: async () => (body.length > 0 ? JSON.parse(body) : {}),
          text: async () => body,
        });
      });
    });

    req.on('error', (err) => {
      if (timedOut) {
        fail(new Error('Connection timed out'));
        return;
      }
      fail(err instanceof Error ? err : new Error(String(err)));
    });
    req.on('timeout', () => {
      timedOut = true;
      req.destroy(new Error('Connection timed out'));
    });

    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}
