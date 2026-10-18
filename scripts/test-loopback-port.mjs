import { randomInt } from 'node:crypto';
import { createServer } from 'node:net';

/** Probe only loopback. Windows may allocate port 0 inside its outbound range,
 * leaving a port reusable by Node but unavailable to a subsequent server.
 * An explicit random test port avoids that observed handoff on this host.
 * The eventual server still fails closed on a bind collision.
 */
export async function allocateTestLoopbackPort(platform = process.platform) {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const port = platform === 'win32' ? randomInt(20000, 48000) : 0;
    try {
      return await new Promise((resolvePort, reject) => {
        const probe = createServer();
        probe.once('error', reject);
        probe.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
          const selected = probe.address().port;
          probe.close(error => error ? reject(error) : resolvePort(selected));
        });
      });
    } catch (error) {
      if (!['EADDRINUSE', 'EACCES'].includes(error.code)) throw error;
    }
  }
  throw new Error('SAFETY_BLOCK: no available loopback test port');
}
