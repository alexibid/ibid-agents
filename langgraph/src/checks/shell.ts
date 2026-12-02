import { spawn } from 'node:child_process';

export interface CommandOutcome {
  readonly succeeded: boolean;
  readonly outputTail: string;
}

const TAIL_LINES = 40;
const TEN_MINUTES = 600_000;
const FORCE_KILL_DELAY_MS = 2_000;

function terminateProcessGroup(pid: number | undefined): void {
  if (pid === undefined) {
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    return;
  }
  const timer = setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      return;
    }
  }, FORCE_KILL_DELAY_MS);
  timer.unref();
}

export function runCommand(
  command: string,
  workingDirectory: string,
  input = '',
  signal?: AbortSignal,
): Promise<CommandOutcome> {
  if (signal?.aborted) {
    return Promise.resolve({ succeeded: false, outputTail: 'Aborted' });
  }
  return new Promise((resolve) => {
    const child = spawn(command, { cwd: workingDirectory, shell: true, detached: true });
    const chunks: string[] = [];
    let settled = false;

    const finish = (outcome: CommandOutcome) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
      resolve(outcome);
    };

    const onAbort = () => {
      terminateProcessGroup(child.pid);
      finish({ succeeded: false, outputTail: 'Aborted' });
    };

    const timeout = setTimeout(() => {
      terminateProcessGroup(child.pid);
      finish({ succeeded: false, outputTail: tailOf(chunks.join('')) || 'Timed out' });
    }, TEN_MINUTES);
    timeout.unref();

    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk.toString()));
    child.on('error', (error) => finish({ succeeded: false, outputTail: error.message }));
    child.on('close', (exitCode) => finish({ succeeded: exitCode === 0, outputTail: tailOf(chunks.join('')) }));
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}

export async function readCommand(command: string, workingDirectory: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, { cwd: workingDirectory, shell: true });
    const chunks: string[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk.toString()));
    child.on('error', reject);
    child.on('close', (exitCode) =>
      exitCode === 0 ? resolve(chunks.join('')) : reject(new Error(`"${command}" exited with ${exitCode}`)),
    );
  });
}

function tailOf(output: string): string {
  return output.trimEnd().split('\n').slice(-TAIL_LINES).join('\n');
}
