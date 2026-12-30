import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Runs in the test worker, so listing suites needs neither a model nor credentials.
const envFile = resolve(process.cwd(), '../../.env');
if (!process.env.MIDSCENE_MODEL_NAME && existsSync(envFile))
  process.loadEnvFile(envFile);
if (!process.env.MIDSCENE_MODEL_NAME?.trim()) {
  throw new Error(
    'Live AI tests require MIDSCENE_MODEL_NAME. Configure the model in the workspace .env or the job environment.',
  );
}
