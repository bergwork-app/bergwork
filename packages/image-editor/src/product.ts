/**
 * The product the editor runs in: berg:work Image (bergwork.app and the desktop app) or Fernwork's Image Pro
 * (fernwork.net). The host names it at mount (`product`, MountEditorOptionsV2); without one the editor is berg:work
 * Image. Only the names people read change; file formats, extensions and stored keys stay the same in both.
 */
export type ImageEditorProductId = 'bergwork' | 'fernwork';

interface ProductNames {
  /** "About berg:work Image", the title of the About dialog, exported files' software field. */
  readonly app: string;
  /** "berg:work recipe", "berg:work-Rezept". */
  readonly brand: string;
  /** Where the 300-megapixel profile lives ("berg:work Image Pro supports up to 300 megapixels"). */
  readonly pro: string;
}

const PRODUCTS: Record<ImageEditorProductId, ProductNames> = {
  bergwork: { app: 'berg:work Image', brand: 'berg:work', pro: 'berg:work Image Pro' },
  fernwork: { app: 'Fernwork Image Pro', brand: 'Fernwork', pro: 'The berg:work desktop app' },
};

let current: ImageEditorProductId = 'bergwork';

export function setProduct(id: ImageEditorProductId | undefined): void {
  current = id && id in PRODUCTS ? id : 'bergwork';
}

export function productId(): ImageEditorProductId {
  return current;
}

export function productNames(): ProductNames {
  return PRODUCTS[current];
}

/** A text written for berg:work Image, with this product's names. */
export function productText(text: string): string {
  if (current === 'bergwork' || !text.includes('berg:work')) return text;
  const names = PRODUCTS[current];
  return text.replaceAll('berg:work Image Pro', names.pro).replaceAll('berg:work Image', names.app).replaceAll('berg:work', names.brand);
}
