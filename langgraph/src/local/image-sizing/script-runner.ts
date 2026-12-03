import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export type ScriptRunner = (args: readonly string[]) => Promise<string>;

const run = promisify(execFile);
const SCRIPT_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 1_000_000;

export function pythonScriptRunner(scriptPath: string, timeoutMs: number = SCRIPT_TIMEOUT_MS): ScriptRunner {
  return async (args) => {
    const { stdout } = await run('python3', [scriptPath, ...args], { timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES });
    return stdout;
  };
}

export const UPSCALE_TIMEOUT_MS = 900_000;
