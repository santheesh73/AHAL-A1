// Who may read /metrics (API S04 and the worker's ops port): a private-network caller, or the METRICS_TOKEN bearer.
import { timingSafeEqual } from 'node:crypto';
import { BlockList, isIP } from 'node:net';

const privateNetworks = new BlockList();
for (const [net, prefix] of [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['100.64.0.0', 10],
] as const)
  privateNetworks.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
] as const)
  privateNetworks.addSubnet(net, prefix, 'ipv6');

/** True for loopback, RFC 1918, CGNAT, link-local and IPv6 ULA addresses (incl. IPv4-mapped IPv6). */
export function isPrivateAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  const addr = mapped ?? ip;
  const family = isIP(addr);
  if (family === 0) return false;
  return privateNetworks.check(addr, family === 4 ? 'ipv4' : 'ipv6');
}

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** The /metrics rule: a private-network peer, or `Authorization: Bearer <METRICS_TOKEN>` when a token is set. */
export function metricsAccessAllowed(
  ip: string | undefined,
  authorization: string | undefined,
  token: string | undefined,
): boolean {
  if (ip !== undefined && isPrivateAddress(ip)) return true;
  return (
    token !== undefined &&
    authorization !== undefined &&
    safeEqual(authorization, `Bearer ${token}`)
  );
}
