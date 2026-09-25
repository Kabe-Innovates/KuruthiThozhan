/**
 * Minimal HTTPS client forcing IPv4 (family: 4) to ensure reliable connectivity
 * across Indian ISPs and network configurations where IPv6 routes to Telegram drop packets.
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
    const req = https.request(
      url,
      {
        method: options.method ?? 'GET',
        headers: options.headers,
        family: 4, // Explicitly enforce IPv4 to prevent IPv6 timeouts
        timeout: options.timeoutMs ?? 35000,
      },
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
