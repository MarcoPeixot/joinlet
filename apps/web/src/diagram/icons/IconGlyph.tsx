import { uiText } from '../../i18n';
import type { Theme } from '../../ui/theme';
import { legibleBrandColor, logoPlate } from '../palette';
import { UNKNOWN_ICON, plateEdge } from './registry';
import { useIcon } from './useIcon';

interface IconGlyphProps {
  name: string;
  size: number;
  color?: string;
  /** Paints a brand mark with `color` instead of its own when that one would vanish on this theme, or puts a plate behind it. */
  legibleOn?: Theme;
  /** The colored surface the icon sits on, if any. */
  on?: string;
}

/** Icon bodies come from bundled icon data, never from user input. */
export function IconGlyph({ name, size, color = 'currentColor', legibleOn, on }: IconGlyphProps) {
  const found = useIcon(name);
  if (found === undefined) return <span style={{ width: size, height: size, flex: 'none' }} />;
  const icon = found || UNKNOWN_ICON;
  const stroke = icon.mode === 'stroke';
  const brand = icon.color && legibleOn ? legibleBrandColor(icon.color, legibleOn) : icon.color;
  const plate = legibleOn && logoPlate(icon, legibleOn, on);
  const glyph = (
    <svg
      width={size}
      height={size}
      viewBox={icon.viewBox}
      fill={stroke ? 'none' : icon.mode === 'fill' ? (brand ?? color) : undefined}
      stroke={stroke ? color : undefined}
      strokeWidth={stroke ? 1.75 : undefined}
      strokeLinecap="round"
      strokeLinejoin="round"
      // The plate takes no space; a tile around the icon says how far it goes to cover it (`--logo-edge`).
      style={{ flex: 'none', ...(plate && { background: plate, borderRadius: 3, boxShadow: `0 0 0 var(--logo-edge, ${plateEdge(size)}px) ${plate}` }) }}
      data-logo={(!stroke && brand !== null) || undefined}
      aria-hidden
      dangerouslySetInnerHTML={{ __html: legibleOn === 'dark' && icon.darkBody ? icon.darkBody : icon.body }}
    />
  );
  return found !== null ? glyph : <span className="strukt-icon-missing" title={uiText("Ícone desconhecido: {0}", [name])}>{glyph}</span>;
}
