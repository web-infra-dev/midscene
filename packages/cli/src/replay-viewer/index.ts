import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { getDebug } from '@midscene/shared/logger';
import { Command } from 'commander';
import open from 'open';
import c from 'tinyrainbow';
import { z } from 'zod';
import { createReplayViewerApp, loadReplayViewerBundle } from './server';

const warn = getDebug('replay-viewer:cli', { console: true });
const portSchema = z.coerce.number().int().min(1).max(65535);

export {
  createReplayViewerApp,
  loadReplayViewerBundle,
  renderReplayViewerHtml,
} from './server';
export type * from './types';

function createServeCommand() {
  return new Command('serve')
    .description(
      'Serve a .replay.yaml file in the interactive Roadbook viewer.',
    )
    .argument('<file>', 'Path to a .replay.yaml file.')
    .option('--host <host>', 'HTTP listening address.', '127.0.0.1')
    .option('--port <port>', 'HTTP listening port.', '4320')
    .option('--no-open', 'Do not open a browser automatically.')
    .action(
      async (
        file: string,
        options: { host: string; port: string; open: boolean },
      ) => {
        const resolvedPath = path.resolve(file);
        const port = portSchema.parse(options.port);
        const initial = await loadReplayViewerBundle(resolvedPath);

        const app = createReplayViewerApp(resolvedPath);
        const server = serve({
          fetch: app.fetch,
          hostname: options.host,
          port,
        });

        await new Promise<void>((resolve, reject) => {
          server.once('listening', resolve);
          server.once('error', reject);
        });

        const host =
          options.host === '0.0.0.0' || options.host === '::'
            ? '127.0.0.1'
            : options.host;
        const url = `http://${host.includes(':') ? `[${host}]` : host}:${port}/`;

        const network =
          options.host === '0.0.0.0' || options.host === '::'
            ? Object.values(networkInterfaces())
                .flatMap((addresses) => addresses ?? [])
                .filter(
                  (address) => address.family === 'IPv4' && !address.internal,
                )
                .map(
                  (address) => ` Network:  http://${address.address}:${port}/`,
                )
            : [];

        const lines = [
          '',
          ` ${c.bold('Midscene Replay Roadbook')}`,
          '',
          ` Local:    ${c.cyan(url)}`,
          ...network.map((line) => c.cyan(line)),
          '',
          ` File:     ${resolvedPath}`,
          ` Title:    ${initial.data.title}`,
          ` Steps:    ${initial.data.steps.length}`,
          '',
          c.dim(
            ' Press Ctrl+C to stop · Refresh the browser to reload YAML edits',
          ),
          '',
        ];
        for (const line of lines) {
          console.log(line);
        }

        if (options.open) {
          try {
            await open(url);
          } catch {
            warn(
              `Could not open the browser. Open the viewer manually: ${url}`,
            );
          }
        }
      },
    );
}

export async function runReplayCommand(
  args: string[],
): Promise<number | undefined> {
  const program = new Command('midscene replay')
    .description('Inspect and serve ReplayBook (.replay.yaml) files.')
    .exitOverride()
    .addCommand(createServeCommand(), { isDefault: true });

  try {
    await program.parseAsync(args, { from: 'user' });
    return undefined;
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === 'commander.helpDisplayed' || code === 'commander.version') {
      return 0;
    }
    if (error instanceof Error && !code?.startsWith('commander.')) {
      console.error(error.message);
    }
    return 1;
  }
}
