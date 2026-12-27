#!/usr/bin/env node
/**
 * Operator CLI for `failed` wagers. It only calls the `/ops` routes, so it is
 * authorised and audited exactly like any other operator request.
 */

export const USAGE = `Usage:
  pvp-ops list
  pvp-ops audit <wagerId> [--limit <1-100>] [--cursor <cursor>]
  pvp-ops retry <wagerId> --reason <text>
  pvp-ops refund <wagerId> --reason <text>
  pvp-ops resolve <wagerId> <txHash> --reason <text>

Environment:
  PVP_OPS_URL     base URL of the game server, e.g. https://api.example.com
  PVP_OPS_TOKEN   operator token, sent as "Authorization: Bearer <token>"`;

export interface OpsRequest {
  method: 'GET' | 'POST';
  path: string;
  body?: Record<string, string>;
}

/** The request a command line stands for; throws `Error(USAGE)` if it is incomplete. */
export function parseCommand(argv: string[]): OpsRequest {
  const args = [...argv];
  const takeFlag = (name: string): string | undefined => {
    const index = args.indexOf(name);
    if (index === -1) return undefined;
    const value = args[index + 1];
    if (value === undefined) throw new Error(USAGE);
    args.splice(index, 2);
    return value;
  };
  const reason = takeFlag('--reason');
  const cursor = takeFlag('--cursor');
  const limit = takeFlag('--limit');

  const [command, id, txHash] = args;
  const expected: Record<string, number> = { list: 1, audit: 2, retry: 2, refund: 2, resolve: 3 };
  if (args.length !== expected[command]) throw new Error(USAGE);

  if (command === 'list') return { method: 'GET', path: '/ops/wagers/failed' };
  const base = `/ops/wagers/${encodeURIComponent(id)}`;
  if (command === 'audit') {
    if (limit !== undefined && !/^([1-9][0-9]?|100)$/.test(limit)) throw new Error(USAGE);
    if (cursor !== undefined && !cursor.trim()) throw new Error(USAGE);
    const query = new URLSearchParams();
    if (limit !== undefined) query.set('limit', limit);
    if (cursor !== undefined) query.set('cursor', cursor);
    const suffix = query.toString();
    return { method: 'GET', path: `${base}/audit${suffix ? `?${suffix}` : ''}` };
  }
  if (cursor !== undefined || limit !== undefined) throw new Error(USAGE);
  if (!reason?.trim()) throw new Error(USAGE);
  if (command === 'retry') return { method: 'POST', path: `${base}/retry-settlement`, body: { reason } };
  if (command === 'refund') return { method: 'POST', path: `${base}/force-refund`, body: { reason } };
  return { method: 'POST', path: `${base}/mark-resolved`, body: { txHash, reason } };
}

async function main(): Promise<void> {
  const request = parseCommand(process.argv.slice(2));
  const url = process.env.PVP_OPS_URL;
  const token = process.env.PVP_OPS_TOKEN;
  if (!url || !token) throw new Error(USAGE);

  const response = await fetch(`${url.replace(/\/+$/, '')}${request.path}`, {
    method: request.method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(request.body ? { 'content-type': 'application/json' } : {}),
    },
    body: request.body ? JSON.stringify(request.body) : undefined,
  });
  const text = await response.text();
  let output = text;
  try {
    output = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    // Not JSON (a proxy error page, say): show it as it came.
  }
  if (!response.ok) throw new Error(`${response.status} ${response.statusText}\n${output}`);
  process.stdout.write(`${output}\n`);
}

if (require.main === module) {
  main().catch((err: Error) => {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  });
}
