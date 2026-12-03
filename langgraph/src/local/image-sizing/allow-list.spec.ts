import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existingFileInside, imagesRootOf, newWebpInside, pathInside } from './allow-list.js';

describe('image tool allow-list', () => {
  let base = '';
  let root = '';

  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), 'image-allow-'));
    mkdirSync(join(base, 'images'));
    mkdirSync(join(base, 'secret'));
    writeFileSync(join(base, 'images', 'hero.png'), 'x');
    writeFileSync(join(base, 'images', 'taken.webp'), 'x');
    writeFileSync(join(base, 'secret', 'private.png'), 'x');
    symlinkSync(join(base, 'secret'), join(base, 'images', 'link'));
    root = await imagesRootOf(join(base, 'images'));
  });

  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it('should refuse a relative images folder', async () => {
    await expect(imagesRootOf('images')).rejects.toThrow('absolute');
  });

  it('should refuse a missing images folder', async () => {
    await expect(imagesRootOf(join(base, 'nothing'))).rejects.toThrow('does not exist');
  });

  it('should refuse parent segments', async () => {
    await expect(pathInside(root, '../secret/private.png')).rejects.toThrow('inside the images folder');
  });

  it('should refuse an absolute path', async () => {
    await expect(pathInside(root, join(base, 'secret', 'private.png'))).rejects.toThrow('inside the images folder');
  });

  it('should refuse a symbolic link that leaves the folder', async () => {
    await expect(existingFileInside(root, 'link/private.png')).rejects.toThrow('leaves the images folder');
  });

  it('should accept a file inside the folder', async () => {
    expect(await existingFileInside(root, 'hero.png')).toBe(join(root, 'hero.png'));
  });

  it('should refuse an output that is not a webp name', async () => {
    await expect(newWebpInside(root, 'hero.png')).rejects.toThrow('.webp');
    await expect(newWebpInside(root, '-rf.webp')).rejects.toThrow('.webp');
  });

  it('should refuse to overwrite an existing file', async () => {
    await expect(newWebpInside(root, 'taken.webp')).rejects.toThrow('already exists');
  });

  it('should accept a new webp inside the folder', async () => {
    expect(await newWebpInside(root, 'hero-720w.webp')).toBe(join(root, 'hero-720w.webp'));
  });
});
