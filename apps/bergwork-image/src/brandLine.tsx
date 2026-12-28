/**
 * Mark, "berg:work" and "Image" as in the web window's title bar, for the desktop app, which has the system's own bar:
 * above the New Canvas card and as the heading of the About window (mount option `brand`).
 */
import { Brand } from '@bergwork/ui/schliff/brand/Brand';

export function BrandLine() {
  return <span className="bw-brand-line" role="img" aria-label="berg:work Image" data-testid="brand-line"><Brand product="Image" /></span>;
}
