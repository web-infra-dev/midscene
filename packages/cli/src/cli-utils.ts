import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { hideBin } from 'yargs/helpers';
import yargs from 'yargs/yargs';
import { defaultConfig } from './default-config';

declare const __VERSION__: string;

export const parseProcessArgs = async (): Promise<{
  path?: string;
  files?: string[];
  options: Record<string, any>;
}> => {
  const args = yargs(hideBin(process.argv))
    .parserConfiguration({
      'dot-notation': true, // Enable dot notation to parse --web.userAgent as nested object
    })
    .usage(
      `Midscene legacy YAML runner executes tasks/flow scripts with AI.
Homepage: https://www.midscenejs.com
Github: https://github.com/web-infra-dev/midscene

Usage: 
      $0 model siwc <login|refresh> [options]
      $0 model benchmark-grounding <prepare|viewer|run|report|merge> [options]
      $0 [options] <path-to-yaml-script-file-or-directory>
      $0 [options] --files <yaml-file1> <yaml-file2 ...>
      $0 [options] --config <path-to-config-yaml-file>
      $0 model verify  Check model connectivity and Midscene compatibility`,
    )
    .options({
      files: {
        type: 'array',
        string: true,
        description: 'A list of yaml files to run, separated by space',
      },
      setup: {
        type: 'string',
        description:
          'A yaml file to run before the main files. Puppeteer Web setup requires --share-browser-context',
      },
      config: {
        type: 'string',
        description:
          'Path to a legacy YAML batch configuration file. Options in this file are used as defaults.',
      },
      summary: {
        type: 'string',
        description: 'Path for the summary output file',
      },
      concurrent: {
        type: 'number',
        description: `Number of concurrent executions, default is ${defaultConfig.concurrent}`,
      },
      'continue-on-error': {
        type: 'boolean',
        description: `Continue execution even if some tasks fail, default is ${defaultConfig.continueOnError}`,
      },
      retry: {
        type: 'number',
        description: `Number of times to retry a failed yaml file. Only the cases that failed in the previous attempt are retried, default is ${defaultConfig.retry}`,
      },
      headed: {
        type: 'boolean',
        description: `Run the browser in headed mode to see the browser UI, default is ${defaultConfig.headed}`,
      },
      'keep-window': {
        type: 'boolean',
        description: `Keep the browser window open after the script finishes. This option automatically enables --headed mode. This is useful when debugging, but will consume more resources, default is ${defaultConfig.keepWindow}`,
      },
      'share-browser-context': {
        type: 'boolean',
        description: `Share a Puppeteer Web browser context across multiple yaml files, default is ${defaultConfig.shareBrowserContext}`,
      },
      'reuse-page': {
        type: 'boolean',
        description: `Reuse one Puppeteer Web page across sequential yaml files; requires --share-browser-context and --concurrent 1, default is ${defaultConfig.reusePage}`,
      },
      'dotenv-override': {
        type: 'boolean',
        description: `Whether the variables in the .env file override the global variables, the default is ${defaultConfig.dotenvOverride}`,
      },
      'dotenv-debug': {
        type: 'boolean',
        description: `Turn on logging to help debug why certain keys or values are not being set as you expect, default is ${defaultConfig.dotenvDebug}`,
      },
      'harmony.auto-dismiss-keyboard': {
        type: 'boolean',
        description:
          'Whether to dismiss the HarmonyOS keyboard after text input',
      },
    })
    .version('version', 'Show version number', __VERSION__)
    .help()
    .epilogue(`For complete list of configuration options, please visit:
  • Web options: https://www.midscenejs.com/automate-with-scripts-in-yaml#the-web-target-part
  • Android options: https://www.midscenejs.com/automate-with-scripts-in-yaml#the-android-part
  • HarmonyOS options: https://www.midscenejs.com/automate-with-scripts-in-yaml#the-harmony-part
  • iOS options: https://www.midscenejs.com/automate-with-scripts-in-yaml#the-ios-part

Examples:
  $0 script.yaml --web.user-agent "Custom Agent" --web.viewport-width 1920
  $0 script.yaml --android.device-id emulator-5554 --android.ime-strategy yadb-for-non-ascii
  $0 script.yaml --android.device-id emulator-5554 --android.screenshot-strategy always-yadb
  $0 script.yaml --harmony.device-id 127.0.0.1:5555
  $0 script.yaml --ios.wda-port 8100 --ios.auto-dismiss-keyboard

Native cases/steps Test projects use the midscene-test command.`)
    .wrap(yargs().terminalWidth());

  const argv = await args.argv;
  // yargs exits for help/version before we need the YAML runtime.
  const { normalizeYamlTargetOptions } = await import('./config-options');
  return {
    path: argv._[0] as string | undefined,
    files: argv.files as string[] | undefined,
    options: normalizeYamlTargetOptions(argv),
  };
};

// match yml or yaml files
export async function matchYamlFiles(
  fileGlob: string,
  options?: {
    cwd?: string;
  },
) {
  if (existsSync(fileGlob) && statSync(fileGlob).isDirectory()) {
    fileGlob = join(fileGlob, '**/*.{yml,yaml}');
  }

  const { cwd } = options || {};
  const ignore = ['**/node_modules/**'];
  const { glob } = await import('glob');
  const files = await glob(fileGlob, {
    nodir: true,
    windowsPathsNoEscape: true,
    absolute: true,
    ignore,
    cwd,
  });

  return files
    .filter((file) => file.endsWith('.yml') || file.endsWith('.yaml'))
    .sort();
}
