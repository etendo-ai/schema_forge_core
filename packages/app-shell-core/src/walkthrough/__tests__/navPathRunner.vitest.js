// @covers packages/app-shell-core/src/walkthrough/navPathRunner.js
/**
 * navPath hops are scrolled into view before the cursor travels to them.
 *
 * jsdom has no layout, so the root element and the hop get stubbed rects, and
 * `scrollIntoView` is a mock that moves the hop's rect the way a scroll would.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NAV_PATH_ERROR, runNavPath } from '../navPathRunner.js';

const HOP_HEIGHT = 20;

function setRect(el, top) {
  el.getBoundingClientRect = () => ({
    top, left: 10, width: 100, height: HOP_HEIGHT,
    right: 110, bottom: top + HOP_HEIGHT, x: 10, y: top,
  });
}

function buildHop({ startTop = 900 } = {}) {
  const el = document.createElement('button');
  el.setAttribute('data-testid', 'menu-item-calendar');
  document.body.appendChild(el);
  let top = startTop;
  setRect(el, top);
  el.moveTo = (next) => { top = next; setRect(el, top); };
  return el;
}

const HOPS = [{ target: '[data-testid="menu-item-calendar"]', durationMs: 500, timeoutMs: 100 }];

describe('runNavPath scroll-into-view', () => {
  let rootSpy;

  beforeEach(() => {
    vi.useFakeTimers();
    rootSpy = vi.spyOn(document.documentElement, 'getBoundingClientRect')
      .mockReturnValue({ top: 0, left: 0, width: 1280, height: 800, right: 1280, bottom: 800 });
  });

  afterEach(() => {
    rootSpy.mockRestore();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('scrolls an off-screen hop into view and aims the cursor at its final position', async () => {
    const el = buildHop();
    const order = [];
    el.scrollIntoView = vi.fn(() => { order.push('scroll'); el.moveTo(400); });
    const moveCursor = vi.fn(async () => { order.push('move'); });
    const click = vi.fn(() => { order.push('click'); });

    const run = runNavPath(HOPS, { moveCursor, click });
    await vi.advanceTimersByTimeAsync(1500);
    await run;

    expect(el.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(el.scrollIntoView).toHaveBeenCalledWith({
      block: 'nearest', inline: 'nearest', behavior: 'smooth',
    });
    expect(order).toEqual(['scroll', 'move', 'click']);
    expect(moveCursor.mock.calls[0][0].y).toBe(400 + HOP_HEIGHT / 2);
  });

  it('waits for a smooth scroll to settle before moving the cursor', async () => {
    const el = buildHop();
    el.scrollIntoView = vi.fn(() => {
      setTimeout(() => el.moveTo(700), 50);
      setTimeout(() => el.moveTo(550), 100);
      setTimeout(() => el.moveTo(400), 150);
    });
    const moveCursor = vi.fn(async () => {});

    const run = runNavPath(HOPS, { moveCursor, click: vi.fn() });
    await vi.advanceTimersByTimeAsync(120);
    expect(moveCursor).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1500);
    await run;

    expect(moveCursor).toHaveBeenCalledTimes(1);
    expect(moveCursor.mock.calls[0][0].y).toBe(400 + HOP_HEIGHT / 2);
  });

  it('scrolls instantly under reduced motion and still moves with zero duration and clicks', async () => {
    const el = buildHop();
    el.scrollIntoView = vi.fn(() => el.moveTo(400));
    const moveCursor = vi.fn(async () => {});
    const click = vi.fn();

    const run = runNavPath(HOPS, { moveCursor, click, reducedMotion: true });
    await vi.advanceTimersByTimeAsync(0);
    await run;

    expect(el.scrollIntoView).toHaveBeenCalledWith({
      block: 'nearest', inline: 'nearest', behavior: 'auto',
    });
    expect(moveCursor).toHaveBeenCalledWith({ x: 60, y: 410 }, 0);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('does not scroll or stall when the document has no layout (plain jsdom)', async () => {
    rootSpy.mockReturnValue({ top: 0, left: 0, width: 0, height: 0 });
    const el = buildHop();
    el.scrollIntoView = vi.fn();
    const click = vi.fn();

    const run = runNavPath(HOPS, { moveCursor: vi.fn(async () => {}), click });
    await vi.advanceTimersByTimeAsync(0);
    await run;

    expect(el.scrollIntoView).not.toHaveBeenCalled();
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('aborting while the scroll settles reaches neither moveCursor nor click', async () => {
    const el = buildHop();
    el.scrollIntoView = vi.fn(() => {
      // The rect moves at 30 ms, so the abort below lands mid-settle; the
      // final position would only arrive at 400 ms.
      setTimeout(() => el.moveTo(500), 30);
      setTimeout(() => el.moveTo(400), 400);
    });
    const moveCursor = vi.fn(async () => {});
    const click = vi.fn();
    const controller = new AbortController();

    const run = runNavPath(HOPS, { moveCursor, click, signal: controller.signal });
    const settled = run.catch((error) => error);
    await vi.advanceTimersByTimeAsync(60);
    controller.abort();
    await vi.advanceTimersByTimeAsync(200);

    expect((await settled).code).toBe(NAV_PATH_ERROR.ABORTED);
    expect(moveCursor).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it('still moves and clicks when the scroll never settles', async () => {
    const el = buildHop();
    let top = 900;
    el.scrollIntoView = vi.fn(() => {
      setInterval(() => { top -= 10; el.moveTo(top); }, 25);
    });
    const moveCursor = vi.fn(async () => {});
    const click = vi.fn();

    const run = runNavPath(HOPS, { moveCursor, click });
    await vi.advanceTimersByTimeAsync(1500);
    await run;

    expect(moveCursor).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
  });
});
