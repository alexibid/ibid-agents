import { imagesRootOf } from './allow-list.js';
import type { ScriptRunner } from './script-runner.js';
import { imagesIn, runImageTool } from './tools.js';

export interface InspectedImage {
  readonly file: string;
  readonly width: number;
  readonly height: number;
  readonly format: string;
  readonly bytes: number;
}

export async function inspectImages(folder: string, run: ScriptRunner, files?: readonly string[]): Promise<readonly InspectedImage[]> {
  const root = await imagesRootOf(folder);
  const names = files ?? (await imagesIn(root));
  const inspected: InspectedImage[] = [];
  for (const file of names) {
    const { report } = await runImageTool('image_info', { file }, { root, run, pictures: run });
    inspected.push({ ...(report as Omit<InspectedImage, 'file'>), file });
  }
  return inspected;
}
