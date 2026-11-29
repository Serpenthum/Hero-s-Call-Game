// @vitest-environment jsdom
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SURVIVAL_RETURN_MS, useSurvivalReturn } from './survivalReturn';
import { cleanup, render } from '../testing/dom';

let setEnded: (id: string | null) => void = () => {};
const Harness = ({ onReturn, start = null }: { onReturn: () => void; start?: string | null }) => {
  const [ended, set] = useState<string | null>(start);
  setEnded = set;
  useSurvivalReturn(ended, onReturn);
  return null;
};

describe('useSurvivalReturn: an ended Survival battle goes back to the table', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('waits 1200 ms', () => {
    expect(SURVIVAL_RETURN_MS).toBe(1200);
    const onReturn = vi.fn();
    render(<Harness onReturn={onReturn} start="g1" />);
    act(() => { vi.advanceTimersByTime(1199); });
    expect(onReturn).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(onReturn).toHaveBeenCalledTimes(1);
  });

  it('does nothing while no Survival battle has ended', () => {
    const onReturn = vi.fn();
    render(<Harness onReturn={onReturn} />);
    act(() => { vi.advanceTimersByTime(5000); });
    expect(onReturn).not.toHaveBeenCalled();
  });

  it('is called off when the ended battle goes away first (the player left, or a new game began)', () => {
    const onReturn = vi.fn();
    render(<Harness onReturn={onReturn} start="g1" />);
    act(() => { vi.advanceTimersByTime(600); });
    act(() => setEnded(null));
    act(() => { vi.advanceTimersByTime(5000); });
    expect(onReturn).not.toHaveBeenCalled();
  });

  it('is called off on unmount', () => {
    const onReturn = vi.fn();
    render(<Harness onReturn={onReturn} start="g1" />);
    cleanup();
    act(() => { vi.advanceTimersByTime(5000); });
    expect(onReturn).not.toHaveBeenCalled();
  });

  it('uses the latest onReturn', () => {
    const first = vi.fn();
    const second = vi.fn();
    let swap: () => void = () => {};
    const Swapping = () => {
      const [fn, setFn] = useState(() => first);
      swap = () => setFn(() => second);
      useSurvivalReturn('g1', fn);
      return null;
    };
    render(<Swapping />);
    act(() => swap());
    act(() => { vi.advanceTimersByTime(1200); });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
