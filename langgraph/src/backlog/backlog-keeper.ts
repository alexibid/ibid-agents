import type { PassedStep, ResultKeeper } from '../agent-runs/result-keeper.js';
import { DatabaseNotInstalledError, DatabaseUnavailableError } from '../store/database-settings.js';
import type { BacklogArchive } from './backlog-archive.js';
import { NOT_TRACKING_PROGRESS, type BacklogProgress } from './backlog-progress.js';
import { draftsIn, parsedDraft, parsedLinks, type BacklogDraft } from './backlog.js';

const MONITOR_PORT = Number(process.env['IBID_MONITOR_PORT'] ?? 4710);

async function notifyMonitor(): Promise<void> {
  await fetch(`http://127.0.0.1:${MONITOR_PORT}/api/changed`, {
    method: 'POST',
    signal: AbortSignal.timeout(1000),
  }).catch(() => undefined);
}

export class BacklogKeeper implements ResultKeeper {
  constructor(
    private readonly archive: BacklogArchive,
    private readonly progress: BacklogProgress = NOT_TRACKING_PROGRESS,
    private readonly notify: () => Promise<void> = notifyMonitor,
  ) {}

  async keep({ runId, step, handedBack, earlier }: PassedStep): Promise<boolean> {
    const writes = Object.entries(step.fields).flatMap(([field, kind]) => {
      if (kind === 'backlog') {
        return [() => this.archive.keepDraft(runId, parsedDraft(handedBack[field]).value)];
      }
      if (kind === 'published-issues') {
        const draft = draftIn(earlier);
        const raw = handedBack[field];
        const links = Array.isArray(raw) && raw.length === 0 ? [] : parsedLinks(raw, draft).value;
        return [() => this.archive.recordPublished(draft.id, links)];
      }
      if (field === 'userApproved' && kind === 'yes' && handedBack[field] === true) {
        const draft = draftsIn(earlier).at(0);
        return draft === undefined ? [] : [() => this.archive.publishDraft(draft.id, epicIssueOf(draft))];
      }
      if (field === 'closedIssues' && Array.isArray(handedBack[field])) {
        const urls = handedBack[field].filter((value): value is string => typeof value === 'string' && value.trim() !== '');
        return urls.map((url) => () => this.progress.closes(url, 'implemented'));
      }
      return [];
    });
    try {
      for (const write of writes) {
        await write();
      }
      if (writes.length > 0) {
        await this.notify();
      }
      return true;
    } catch (error) {
      if (error instanceof DatabaseUnavailableError || error instanceof DatabaseNotInstalledError) {
        return false;
      }
      throw error;
    }
  }
}

function draftIn(earlier: Readonly<Record<string, unknown>>): BacklogDraft {
  const found = draftsIn(earlier).at(0);
  if (found === undefined) {
    throw new Error('No earlier step handed back a backlog to publish.');
  }
  return found;
}

function epicIssueOf(draft: BacklogDraft): string {
  return draft.items.find((item) => item.kind === 'epic')?.issue ?? '';
}
