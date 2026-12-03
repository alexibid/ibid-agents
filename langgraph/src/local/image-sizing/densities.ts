export const DENSITIES = [1, 1.75, 2, 3] as const;

export type Density = (typeof DENSITIES)[number];

export function densitySuffix(density: Density): string {
  return `${String(density).replace('.', '-')}x`;
}

export function widthAt(baseWidth: number, density: Density): number {
  return Math.round(baseWidth * density);
}
