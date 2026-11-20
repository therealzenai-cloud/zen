/**
 * The product name and mark this deployment shows. One codebase ships as
 * several products: Zen (the default, so a fresh clone needs no setting), and
 * the two builds it was forked from, still selectable with GLADOS_BRAND=glados
 * or GLADOS_BRAND=founderos. next.config.mjs inlines GLADOS_BRAND at build, so
 * this reads the same on the server and in the browser.
 *
 * `client` marks a self-hosted build (Zen, FounderOS): it opens on the Legacy
 * look and schedules its own jobs. Only the private GladOS instance is not one.
 */
export type BrandId = 'zen' | 'glados' | 'founderos';
/** colorMark: the mark is a full-colour picture (the Zen mascot), so themes must not recolour it. */
export type Brand = { id: BrandId; name: string; title: string; mark: string; mascot: string; client: boolean; colorMark: boolean };

const BRANDS: Record<BrandId, Brand> = {
  zen: { id: 'zen', name: 'Zen', title: 'ZEN', mark: '/brand/zen-mark.png', mascot: '/brand/zen-mascot.png', client: true, colorMark: true },
  glados: { id: 'glados', name: 'GladOS', title: 'GLADOS', mark: '/brand/glados-mark.png', mascot: '/brand/glados-mark.png', client: false, colorMark: false },
  founderos: { id: 'founderos', name: 'FounderOS', title: 'FOUNDEROS', mark: '/brand/founderos-mark.png', mascot: '/brand/founderos-mark.png', client: true, colorMark: false },
};

export function brandFor(raw: string | undefined): Brand {
  const id = raw?.trim().toLowerCase();
  if (id === 'glados') return BRANDS.glados;
  if (id === 'founderos') return BRANDS.founderos;
  return BRANDS.zen;
}

/** True for a self-hosted build (anything but the private GladOS instance). */
export const isClientBrand = (id: BrandId | string): boolean => id !== 'glados';

export const BRAND: Brand = brandFor(process.env.GLADOS_BRAND);
