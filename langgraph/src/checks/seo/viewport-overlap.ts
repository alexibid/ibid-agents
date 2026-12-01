import { attributeOf, type HtmlTag } from './html-tags.js';

interface WidthRange {
  readonly min: number;
  readonly max: number;
}

const ANY_WIDTH: WidthRange = { min: 0, max: Number.POSITIVE_INFINITY };
const WIDTH_CONDITION = /\(\s*(min|max)-width\s*:\s*([\d.]+)\s*(px|em|rem)\s*\)/g;
const PIXELS_PER_EM = 16;

/** The most tags that can apply to one viewport width; a media query that cannot be read counts as every width. */
export function mostTagsOnOneViewport(tags: readonly HtmlTag[]): number {
  const ranges = tags.map(widthRangesOf);
  const probes = ranges.flat().map(({ min }) => min);
  return Math.max(0, ...probes.map((width) => ranges.filter((own) => own.some((range) => covers(range, width))).length));
}

function widthRangesOf(tag: HtmlTag): WidthRange[] {
  const media = attributeOf(tag, 'media').trim().toLowerCase();
  return media === '' || media === 'all' ? [ANY_WIDTH] : media.split(',').map(rangeOf);
}

function rangeOf(query: string): WidthRange {
  return [...query.matchAll(WIDTH_CONDITION)].reduce<WidthRange>((range, [, bound, amount, unit]) => {
    const pixels = Number(amount) * (unit === 'px' ? 1 : PIXELS_PER_EM);
    return bound === 'min' ? { ...range, min: Math.max(range.min, pixels) } : { ...range, max: Math.min(range.max, pixels) };
  }, ANY_WIDTH);
}

function covers({ min, max }: WidthRange, width: number): boolean {
  return min <= width && width <= max;
}
