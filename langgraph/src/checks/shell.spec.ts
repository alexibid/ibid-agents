import { describe, expect, it } from 'vitest';
import { runCommand } from './shell.js';

describe('runCommand', () => {
  it('terminates the spawned process group immediately when aborted', async () => {
    const controller = new AbortController();
    const pending = runCommand('sleep 30', process.cwd(), '', controller.signal);
    controller.abort();
    const outcome = await pending;
    expect(outcome.succeeded).toBe(false);
    expect(outcome.outputTail).toBe('Aborted');
  });

  it('returns aborted immediately when signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const outcome = await runCommand('echo hello', process.cwd(), '', controller.signal);
    expect(outcome.succeeded).toBe(false);
    expect(outcome.outputTail).toBe('Aborted');
  });
});
