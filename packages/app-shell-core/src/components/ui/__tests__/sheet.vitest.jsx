// @covers packages/app-shell-core/src/components/ui/sheet.jsx
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '../sheet.jsx';

// No other test exercises the real SheetContent (the sidebar test mocks it), so this file owns the resizable behaviour.
const open = (contentProps = {}) => render(
  <Sheet open>
    <SheetContent {...contentProps}>
      <SheetTitle>title</SheetTitle>
      <SheetDescription>description</SheetDescription>
    </SheetContent>
  </Sheet>,
);
const panel = () => screen.getByRole('dialog');
const handle = () => screen.getByRole('separator');
const resizable = { resizable: true, side: 'right', defaultWidth: 600, minWidth: 480 };
const STORAGE_KEY = 'sheet-width:stock';

function setViewport(width) {
  window.innerWidth = width;
  act(() => { window.dispatchEvent(new Event('resize')); });
}
function mockMedia(matches) {
  window.matchMedia = vi.fn(() => ({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
}

describe('SheetContent resizable (opt-in)', () => {
  const originalWidth = window.innerWidth;
  beforeEach(() => {
    window.localStorage.clear();
    window.innerWidth = 1000; // max = floor(1000 * 0.95) = 950
  });
  afterEach(() => {
    window.innerWidth = originalWidth;
    delete window.matchMedia;
    vi.restoreAllMocks();
  });

  it('off by default: no handle, and the consumer style reaches the panel untouched', () => {
    open({ style: { width: 321, color: 'red' } });
    expect(screen.queryByRole('separator')).toBeNull();
    expect(panel().style.width).toBe('321px');
    expect(panel().style.maxWidth).toBe('');
  });

  it('exposes a vertical separator with its value, bounds and starting width', () => {
    open(resizable);
    expect(handle()).toHaveAttribute('aria-orientation', 'vertical');
    expect(handle()).toHaveAttribute('aria-valuenow', '600');
    expect(handle()).toHaveAttribute('aria-valuemin', '480');
    expect(handle()).toHaveAttribute('aria-valuemax', '950');
    expect(panel().style.width).toBe('600px');
    expect(panel().style.maxWidth).toBe('none');
  });

  it.each([
    ['ArrowLeft widens by 24', { key: 'ArrowLeft' }, 624],
    ['ArrowRight narrows by 24', { key: 'ArrowRight' }, 576],
    ['Shift+ArrowLeft widens by 96', { key: 'ArrowLeft', shiftKey: true }, 696],
    ['Shift+ArrowRight narrows by 96', { key: 'ArrowRight', shiftKey: true }, 504],
    ['Home goes to the maximum', { key: 'Home' }, 950],
    ['End goes to the minimum', { key: 'End' }, 480],
    ['another key changes nothing', { key: 'a' }, 600],
  ])('keyboard: %s', (_name, event, expected) => {
    open(resizable);
    fireEvent.keyDown(handle(), event);
    expect(handle()).toHaveAttribute('aria-valuenow', String(expected));
    expect(panel().style.width).toBe(`${expected}px`);
  });

  it('keyboard steps never leave the [min, max] range', () => {
    open(resizable);
    for (let i = 0; i < 12; i += 1) fireEvent.keyDown(handle(), { key: 'ArrowLeft', shiftKey: true });
    expect(handle()).toHaveAttribute('aria-valuenow', '950');
    for (let i = 0; i < 12; i += 1) fireEvent.keyDown(handle(), { key: 'ArrowRight', shiftKey: true });
    expect(handle()).toHaveAttribute('aria-valuenow', '480');
  });

  it('dragging follows the pointer from the right edge, clamps to [minWidth, 95vw] and stores the last width', () => {
    open({ ...resizable, storageKey: 'stock' });
    const drag = (clientX) => fireEvent.pointerMove(handle(), { clientX, pointerId: 1 });
    fireEvent.pointerDown(handle(), { button: 0, clientX: 400, pointerId: 1 });
    drag(300);
    expect(panel().style.width).toBe('700px');
    drag(900); // would be 100
    expect(panel().style.width).toBe('480px');
    drag(0); // would be 1000
    expect(panel().style.width).toBe('950px');
    fireEvent.pointerUp(handle(), { pointerId: 1 });
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe('950');
    drag(500); // after the release the pointer no longer resizes
    expect(panel().style.width).toBe('950px');
  });

  it('a secondary mouse button does not start a drag', () => {
    open(resizable);
    fireEvent.pointerDown(handle(), { button: 2, clientX: 400, pointerId: 1 });
    fireEvent.pointerMove(handle(), { clientX: 300, pointerId: 1 });
    expect(panel().style.width).toBe('600px');
  });

  describe('stored width', () => {
    it('restores the width saved under sheet-width:<storageKey>, and a keyboard resize saves it', () => {
      window.localStorage.setItem(STORAGE_KEY, '700');
      open({ ...resizable, storageKey: 'stock' });
      expect(panel().style.width).toBe('700px');
      fireEvent.keyDown(handle(), { key: 'ArrowLeft' });
      expect(window.localStorage.getItem(STORAGE_KEY)).toBe('724');
    });

    it.each([['not a number', 'abc'], ['zero', '0'], ['negative', '-5']])('ignores a stored value that is %s', (_name, raw) => {
      window.localStorage.setItem(STORAGE_KEY, raw);
      open({ ...resizable, storageKey: 'stock' });
      expect(panel().style.width).toBe('600px');
    });

    it('a throwing storage is ignored when reading and when saving', () => {
      const proto = Object.getPrototypeOf(window.localStorage);
      vi.spyOn(proto, 'getItem').mockImplementation(() => { throw new Error('denied'); });
      vi.spyOn(proto, 'setItem').mockImplementation(() => { throw new Error('quota'); });
      open({ ...resizable, storageKey: 'stock' });
      expect(panel().style.width).toBe('600px');
      fireEvent.keyDown(handle(), { key: 'ArrowLeft' });
      expect(panel().style.width).toBe('624px');
    });

    it('a stored width bigger than the viewport is clamped, and follows the viewport when it shrinks', () => {
      window.localStorage.setItem(STORAGE_KEY, '5000');
      open({ ...resizable, storageKey: 'stock' });
      expect(panel().style.width).toBe('950px');
      setViewport(700); // max = 665
      expect(panel().style.width).toBe('665px');
      expect(handle()).toHaveAttribute('aria-valuemax', '665');
    });
  });

  it('is inert below the sm breakpoint: no handle and no inline width', () => {
    mockMedia(false);
    open(resizable);
    expect(screen.queryByRole('separator')).toBeNull();
    expect(panel().style.width).toBe('');
  });

  it('is ignored on a left-side sheet', () => {
    open({ ...resizable, side: 'left' });
    expect(screen.queryByRole('separator')).toBeNull();
    expect(panel().style.width).toBe('');
  });

  it('a consumer style composes with the inline width and maxWidth', () => {
    open({ ...resizable, style: { color: 'red' } });
    expect(panel().style.color).toBe('red');
    expect(panel().style.width).toBe('600px');
    expect(panel().style.maxWidth).toBe('none');
  });

  it('labels the handle with resizeLabel, else with the English text when there is no translation', () => {
    const { unmount } = open({ ...resizable, resizeLabel: 'Ajustar' });
    expect(handle()).toHaveAttribute('aria-label', 'Ajustar');
    unmount();
    open(resizable);
    expect(handle()).toHaveAttribute('aria-label', 'Resize panel');
  });
});
