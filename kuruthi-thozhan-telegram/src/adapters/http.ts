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

export function httpsFetch(
  urlStr: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  } = {},
): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const reqOptions: https.RequestOptions & {
      autoSelectFamily?: boolean;
      autoSelectFamilyAttemptTimeout?: number;
    } = {
      method: options.method ?? 'GET',
      headers: options.headers,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 3000, // High enough for high-RTT mobile IPv6
      timeout: options.timeoutMs ?? 35000,
    };
    const req = https.request(
      url,
      reqOptions,
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf-8');
          resolve({
            ok: (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300,
            status: res.statusCode ?? 0,
            json: async () => (body.length > 0 ? JSON.parse(body) : {}),
            text: async () => body,
          });
        });
      },
    );

    req.on('error', (err) => reject(err));
    req.on('timeout', () => {
      req.destroy(new Error('Connection timed out'));
    });

    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}
