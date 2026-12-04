import { THEME_METRICS } from './theme';

const BORDER_PX = 1;

export interface TextButtonBox {
  width: number;
  height: number;
  /** Label offset from the outer left edge (border + padding). */
  labelLeft: number;
  /** Label offset from the outer top edge (border + padding). */
  labelTop: number;
}

/** Outer box of a Text_Button for a label of the given width; mirrors the shared `.rvr-button` rule. */
export function textButtonBox(labelWidth: number, minWidth: number): TextButtonBox {
  const m = THEME_METRICS;
  const chrome = 2 * BORDER_PX;
  return {
    width: Math.max(minWidth, labelWidth + 2 * m.buttonPadX + chrome),
    height: Math.max(m.buttonMinHeight, m.buttonLineHeight + 2 * m.buttonPadY + chrome),
    labelLeft: BORDER_PX + m.buttonPadX,
    labelTop: BORDER_PX + m.buttonPadY,
  };
}
