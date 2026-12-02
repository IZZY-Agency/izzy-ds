// A local npm registry for the cut A acceptance test (test/lifecycle/init-web.e2e.slow.test.ts). izzy-ds isn't on the
// npm registry yet, so the wire's `npm install` of izzy-ds@<kit version> can't run against it. This registry serves the
// real izzy-ds package (an `npm pack` of this worktree's build) under its own name and version, and forwards every
// other request to registry.npmjs.org unchanged, so every other package is the real one. npm reaches it through
// npm_config_registry; npm's default replace-registry-host ("npmjs") sends the tarball requests of forwarded packuments
// here too, so they are forwarded as well.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const UPSTREAM = 'https://registry.npmjs.org';

export interface LocalRegistry {
  url: string;
  close(): Promise<void>;
  /** The request paths it answered from the packed tarball (the rest were forwarded). */
  served: string[];
}

/** Serves `tarball` (an `npm pack` output) as `manifest.name@manifest.version`; forwards everything else upstream. */
export async function startLocalRegistry(tarball: string, manifest: Record<string, unknown> & { name: string; version: string }): Promise<LocalRegistry> {
  const bytes = readFileSync(tarball);
  const file = `${manifest.name}-${manifest.version}.tgz`;
  const served: string[] = [];
  let url = '';
  const server: Server = createServer((req, res) => {
    const reqPath = (req.url ?? '/').split('?')[0]!;
    void (async () => {
      try {
        if (reqPath === `/${manifest.name}`) {
          served.push(reqPath);
          const version = {
            ...manifest,
            _id: `${manifest.name}@${manifest.version}`,
            dist: {
              tarball: `${url}/${manifest.name}/-/${file}`,
              integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
              shasum: createHash('sha1').update(bytes).digest('hex'),
            },
          };
          const body = JSON.stringify({ name: manifest.name, 'dist-tags': { latest: manifest.version }, versions: { [manifest.version]: version } });
          res.writeHead(200, { 'content-type': 'application/json' }).end(body);
          return;
        }
        if (reqPath === `/${manifest.name}/-/${file}`) {
          served.push(reqPath);
          res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length }).end(bytes);
          return;
        }
        const headers: Record<string, string> = {};
        if (typeof req.headers.accept === 'string') headers.accept = req.headers.accept;
        const upstream = await fetch(`${UPSTREAM}${req.url ?? '/'}`, { method: req.method === 'HEAD' ? 'HEAD' : 'GET', headers });
        const body = Buffer.from(await upstream.arrayBuffer()); // fetch decodes any content-encoding
        const type = upstream.headers.get('content-type');
        res.writeHead(upstream.status, { ...(type === null ? {} : { 'content-type': type }), 'content-length': body.length }).end(body);
      } catch (e) {
        res.writeHead(502, { 'content-type': 'text/plain' }).end(String(e));
      }
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    served,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
