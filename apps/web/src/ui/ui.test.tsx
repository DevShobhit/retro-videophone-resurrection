import { THEMES } from '@rvr/core/theme';
import { cleanup, fireEvent, render } from '@testing-library/react';
import fc from 'fast-check';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DefaultButtonRing } from './DefaultButtonRing';
import { MacScrollbar } from './MacScrollbar';
import { PixelSprite } from './PixelSprite';
import { ARROW_SPRITES, GROW_BOX_SPRITE, RING_CORNERS, spriteRects, tokenVar } from './sprites';

afterEach(cleanup);
const css = (f: string) => readFileSync(resolve(process.cwd(), 'src/styles', f), 'utf8');
const block = (text: string, sel: string) => {
  const m = new RegExp(`${sel.replace(/[.[\]'()*:-]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(text);
  return m ? m[1]! : '';
};
const pixels = (rows: readonly string[], ch: string) =>
  rows.flatMap((r, y) => [...r].flatMap((c, x) => (c === ch ? [[x, y]] : [])));

describe('title bar rows (measured from the umich chat window)', () => {
  const chrome = css('mac-chrome.css');
  it('paints top edge, bottom edge and 1 px stripes from theme tokens', () => {
    const bar = block(chrome, '.rvr-titlebar');
    expect(bar).toMatch(/linear-gradient\(var\(--rvr-selection\) 1px, transparent 1px\)/);
    expect(bar).toMatch(/linear-gradient\(transparent 16px, var\(--rvr-selection-shade\) 16px\)/);
    expect(bar).toMatch(/background-color:\s*var\(--rvr-title-active\)/);
    expect(bar).toMatch(/border-bottom:\s*1px solid var\(--rvr-outline\)/);
    const stripes = block(chrome, '.rvr-title-stripes');
    expect(stripes).toMatch(/margin-top:\s*3px/);
    expect(stripes).toMatch(/height:\s*11px/);
    expect(stripes).toMatch(/background-size:\s*100% 2px/);
    expect(stripes).toMatch(/var\(--rvr-title-stripe\) 1px/);
  });
  it('uses the measured classic colours and a flat inactive bar', () => {
    const c = THEMES.classic;
    expect([c.selection, c.titleActive, c.titleStripe, c.selectionShade]).toEqual([
      '#ccccff', '#eeeeee', '#777777', '#a3a3d7',
    ]);
    expect([c.titleInactive, c.titleInactiveText]).toEqual(['#eeeeee', '#555555']);
    const inactive = block(chrome, ".rvr-titlebar[data-active='false']");
    expect(inactive).toMatch(/background-image:\s*none/);
    expect(block(chrome, ".rvr-titlebar[data-active='false'] .rvr-title-stripes")).toMatch(/none/);
  });
});

describe('PixelSprite', () => {
  it('renders crisp rects filled with token variables', () => {
    const { container } = render(<PixelSprite sprite={GROW_BOX_SPRITE} />);
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('shape-rendering')).toBe('crispEdges');
    expect(svg.getAttribute('width')).toBe('15');
    expect(svg.getAttribute('height')).toBe('15');
    const rects = [...svg.querySelectorAll('rect')];
    expect(rects.length).toBeGreaterThan(0);
    for (const r of rects) expect(r.getAttribute('fill')).toMatch(/^var\(--rvr-[a-z-]+\)$/);
    expect(tokenVar('bevelLight')).toBe('var(--rvr-bevel-light)');
  });
  it('run-length rects cover exactly the opaque pixels', () => {
    fc.assert(
      fc.property(fc.array(fc.stringMatching(/^[.k]{6}$/), { minLength: 1, maxLength: 6 }), (rows) => {
        const rects = spriteRects({ width: 6, height: rows.length, rows, palette: { k: 'outline' } });
        const area = rects.reduce((n, r) => n + r.width * r.height, 0);
        expect(area).toBe(pixels(rows, 'k').length);
      }),
      { numRuns: 100 },
    );
  });
  it('draws the grow box as nested squares in a 15x15 cell', () => {
    expect(GROW_BOX_SPRITE.rows).toHaveLength(15);
    for (const r of GROW_BOX_SPRITE.rows) expect(r).toHaveLength(15);
    const rows = GROW_BOX_SPRITE.rows;
    expect(rows[0]).toBe('k'.repeat(15));
    expect(rows[6]!.slice(6, 14)).toBe('k'.repeat(8));
    expect(rows[3]!.slice(3, 9)).toBe('kkkkkk');
    expect(rows[8]![7]).toBe('w');
  });
  it('draws four distinct 15x15 arrows with 4 glyph rows widening to the base', () => {
    for (const dir of ['up', 'down', 'left', 'right'] as const) {
      const s = ARROW_SPRITES[dir].normal;
      expect(s.rows).toHaveLength(15);
      expect(s.rows.every((r) => r.length === 15)).toBe(true);
    }
    const up = ARROW_SPRITES.up.normal.rows;
    const inkRow = (r: string) => [...r.slice(2, 13)].filter((c) => c === 'k').length;
    expect(up.slice(5, 9).map(inkRow)).toEqual([1, 3, 5, 7]);
    const down = ARROW_SPRITES.down.normal.rows;
    expect(down.slice(5, 9).map(inkRow)).toEqual([7, 5, 3, 1]);
    const left = ARROW_SPRITES.left.normal.rows;
    expect(left.slice(2, 13).map(inkRow).filter((n) => n > 0)).toEqual([1, 2, 3, 4, 3, 2, 1].map((n) => n));
    expect(new Set(['up', 'down', 'left', 'right'].map((d) => ARROW_SPRITES[d as 'up'].normal.rows.join()))).toHaveProperty('size', 4);
  });
});

describe('MacScrollbar', () => {
  const props = { orientation: 'vertical' as const, trackLength: 60, thumbLength: 20, thumbOffset: 10, label: 'Transcript' };
  it('has two 15x15 sprite arrows, a dotted track and a bordered thumb when active', () => {
    const { container } = render(<MacScrollbar {...props} active />);
    const arrows = container.querySelectorAll('.rvr-scroll-arrow');
    expect(arrows).toHaveLength(2);
    for (const a of arrows) expect(a.querySelector('svg')!.getAttribute('width')).toBe('15');
    expect(container.querySelector('pattern')!.getAttribute('width')).toBe('4');
    expect(container.querySelector('pattern rect')!.getAttribute('fill')).toBe('var(--rvr-bevel-dark)');
    const thumb = container.querySelector<HTMLElement>('.rvr-scroll-thumb')!;
    expect(thumb.style.top).toBe('10px');
    expect(thumb.style.height).toBe('20px');
  });
  it('shows an empty track when inactive', () => {
    const { container } = render(<MacScrollbar {...props} active={false} />);
    expect(container.querySelector('.rvr-scroll-track')).not.toBeNull();
    for (const sel of ['.rvr-scroll-arrow', '.rvr-scroll-thumb', 'pattern']) {
      expect(container.querySelector(sel)).toBeNull();
    }
  });
  it('steps by arrow button and keyboard', () => {
    const onStep = vi.fn();
    const { container, getByRole } = render(<MacScrollbar {...props} active onStep={onStep} />);
    fireEvent.click(container.querySelector('[data-dir="down"]')!);
    fireEvent.keyDown(getByRole('scrollbar'), { key: 'ArrowUp' });
    expect(onStep.mock.calls).toEqual([[1], [-1]]);
  });
  it('keeps the thumb inside the track', () => {
    fc.assert(
      fc.property(fc.integer({ min: 20, max: 300 }), fc.integer({ min: 0, max: 400 }), fc.integer({ min: -50, max: 500 }), (len, th, off) => {
        const { container, unmount } = render(<MacScrollbar {...props} active trackLength={len} thumbLength={th} thumbOffset={off} />);
        const t = container.querySelector<HTMLElement>('.rvr-scroll-thumb')!;
        const top = parseInt(t.style.top, 10);
        const h = parseInt(t.style.height, 10);
        unmount();
        return h >= Math.min(15, len) && top >= 0 && top + h <= len;
      }),
      { numRuns: 100 },
    );
  });
  it('is 15 px wide in CSS with 1 px black borders and a white thumb', () => {
    const controls = css('mac-controls.css');
    expect(block(controls, ".rvr-scrollbar[data-orientation='vertical']")).toMatch(/width:\s*15px/);
    expect(block(controls, ".rvr-scrollbar[data-orientation='horizontal']")).toMatch(/height:\s*15px/);
    expect(block(controls, '.rvr-scroll-arrow')).toMatch(/width:\s*15px/);
    expect(block(controls, '.rvr-scroll-arrow')).toMatch(/height:\s*15px/);
    expect(block(controls, '.rvr-scroll-track')).toMatch(/background:\s*var\(--rvr-light-bevel\)/);
    expect(block(controls, '.rvr-scroll-thumb')).toMatch(/border:\s*1px solid var\(--rvr-outline\)/);
    expect(block(controls, '.rvr-scroll-thumb')).toMatch(/background:\s*var\(--rvr-bevel-light\)/);
  });
});

describe('buttons', () => {
  const controls = css('mac-controls.css');
  it('has a 13 px minimum height and fits its label', () => {
    expect(block(controls, '.rvr-button,\n.rvr-tab')).toMatch(/min-height:\s*var\(--rvr-button-min-height\)/);
  });
  it('inverts the bevel and shifts the label 1 px down and right when pressed', () => {
    const pressed = block(controls, ".rvr-button:active:not(:disabled),\n.rvr-button[aria-pressed='true']");
    expect(pressed).toMatch(/inset 1px 1px 0 0 var\(--rvr-bevel-dark\)/);
    expect(pressed).toMatch(/inset -1px -1px 0 0 var\(--rvr-bevel-light\)/);
    expect(controls).toMatch(/\.rvr-button-label\s*\{\s*transform:\s*translate\(1px, 1px\)/);
  });
});

describe('DefaultButtonRing', () => {
  it('draws the ring from edges and 3x3 pixel-step corners, not border-radius', () => {
    const { container, getByRole } = render(
      <DefaultButtonRing>
        <button type="button" className="rvr-button" data-default="true">OK</button>
      </DefaultButtonRing>,
    );
    expect(container.querySelectorAll('.rvr-ring-edge')).toHaveLength(4);
    const corners = container.querySelectorAll('svg.rvr-ring-corner');
    expect(corners).toHaveLength(4);
    for (const s of Object.values(RING_CORNERS)) {
      expect(s.width).toBe(3);
      expect(pixels(s.rows, 'k')).toHaveLength(3);
    }
    expect(pixels(RING_CORNERS.topLeft.rows, 'k')).toEqual([[2, 0], [1, 1], [0, 2]]);
    expect(getByRole('button', { name: 'OK' })).toBeTruthy();
    const controls = css('mac-controls.css');
    expect(controls).not.toMatch(/border-radius:\s*[1-9]/);
    expect(block(controls, '.rvr-default-ring')).toMatch(/padding:\s*3px/);
  });
});
