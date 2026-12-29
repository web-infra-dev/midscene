const { once } = require('node:events');
const { readFile } = require('node:fs/promises');
const { createServer } = require('node:http');
const { extname, join } = require('node:path');

const types = {
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.css': 'text/css',
  '.webm': 'video/webm',
};

const siteRoot = join(__dirname, 'site');

async function startSite(host = '127.0.0.1') {
  const server = createServer(async (request, response) => {
    const path = request.url?.split('?')[0] ?? '';
    response.setHeader('Cache-Control', 'no-store');
    if (path === '/cookies') {
      response.setHeader('Content-Type', 'text/plain');
      response.end(request.headers.cookie ?? 'No cookies');
      return;
    }
    if (path === '/slow') {
      const timer = setTimeout(() => response.end('Hello, world!'), 2000);
      response.on('close', () => clearTimeout(timer));
      return;
    }
    const type = types[extname(path)];
    if (!type || !/^\/(assets\/)?[\w-]+\.\w+$/.test(path)) {
      response.writeHead(404).end();
      return;
    }
    try {
      const data = await readFile(join(siteRoot, path));
      response.writeHead(200, { 'Content-Type': type }).end(data);
    } catch (error) {
      if (error.code === 'ENOENT') {
        response.writeHead(404).end(`Unknown fixture: ${path}`);
        return;
      }
      console.error('Failed to read fixture', path, error);
      response.writeHead(500).end(`Failed to read fixture: ${path}`);
    }
  });
  server.listen(0, host);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Missing fixture address');
  return {
    origin: `http://${host}:${address.port}`,
    stop: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

// Both runners own one server per suite. Resolve URLs only after setup.
function registerSite(hooks, host) {
  let site;
  hooks.beforeAll(async () => {
    site = await startSite(host);
  });
  hooks.afterAll(() => site?.stop());
  return (path) => {
    if (!site) throw new Error('Fixture URL requested before suite setup');
    const url = new URL(path, site.origin);
    if (url.origin !== site.origin)
      throw new Error(`Expected a local fixture path, got ${path}`);
    return url.href;
  };
}

module.exports = { startSite, siteRoot, registerSite };

// Standalone CLI YAML cases can share the same site as the test runners.
if (require.main === module) {
  startSite(process.env.MIDSCENE_FIXTURE_HOST).then(({ origin }) => {
    console.log(`export MIDSCENE_FIXTURE_URL=${origin}/`);
  });
}
