// Dev-only preload for live-stack.sh: the API listens on '::', which fails with EAFNOSUPPORT in
// containers without IPv6. When IPv6 is unavailable, listen on 0.0.0.0 instead. Never used in production.
import net from 'node:net';

const probe = net.createServer();
const ipv6 = await new Promise((resolve) => {
  probe.once('error', () => resolve(false));
  probe.listen({ host: '::1', port: 0 }, () => probe.close(() => resolve(true)));
});

if (!ipv6) {
  const listen = net.Server.prototype.listen;
  net.Server.prototype.listen = function patchedListen(...args) {
    if (args[0] && typeof args[0] === 'object' && args[0].host === '::') args[0] = { ...args[0], host: '0.0.0.0' };
    return listen.apply(this, args);
  };
}
