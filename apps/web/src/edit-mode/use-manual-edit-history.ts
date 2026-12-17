import { useEffect, useRef, useState } from 'react';

type Burst = {
  offset: number;
  lastClick: number;
  done: Promise<boolean>;
  finish: boolean;
  wake?: () => void;
};

type Write = (offset: number, collect: () => Promise<number>, committed: (steps: number) => void) => Promise<boolean>;

// Positive offsets move backwards. The outstanding offset includes any write
// already in flight, so a reversal during that write schedules the correct tail.
export function useManualEditHistory(
  identity: string,
  undoCount: number,
  redoCount: number,
  serialize: (drain: () => Promise<boolean>) => Promise<boolean>,
  write: Write,
) {
  const active = useRef<Burst | null>(null);
  const [offset, setOffset] = useState<number | null>(null);
  const writeRef = useRef(write);
  writeRef.current = write;

  useEffect(() => {
    setOffset(null);
    return () => {
      active.current?.wake?.();
      active.current = null;
    };
  }, [identity]);

  // Allow revision checks and scroll capture to run during the quiet period.
  // Continuous input still commits periodically, and closing the panel wakes it.
  async function collect(burst: Burst, deadline: number) {
    while (!burst.finish && active.current === burst) {
      const remaining = Math.min(deadline, burst.lastClick + 120) - Date.now();
      if (remaining <= 0) break;
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, remaining);
        burst.wake = () => { clearTimeout(timer); resolve(); };
      });
      delete burst.wake;
    }
    return active.current === burst ? burst.offset : 0;
  }

  async function drain(burst: Burst) {
    while (active.current === burst && burst.offset) {
      const deadline = Date.now() + 450;
      const ok = await writeRef.current(burst.offset, () => collect(burst, deadline), steps => {
        if (active.current !== burst) return;
        burst.offset -= steps;
        setOffset(burst.offset);
      });
      if (!ok) return false;
    }
    return active.current === burst;
  }

  function request(direction: 1 | -1) {
    const previous = active.current;
    const next = (previous?.offset ?? 0) + direction;
    if (next > undoCount || next < -redoCount || previous?.finish) return;
    setOffset(next);
    if (previous) {
      previous.offset = next;
      previous.lastClick = Date.now();
      return;
    }
    const burst: Burst = { offset: next, lastClick: Date.now(), finish: false, done: Promise.resolve(true) };
    active.current = burst;
    burst.done = serialize(() => drain(burst)).finally(() => {
      if (active.current !== burst) return;
      active.current = null;
      setOffset(null);
    });
  }

  function flush() {
    const burst = active.current;
    if (!burst) return Promise.resolve(true);
    burst.finish = true;
    burst.wake?.();
    return burst.done;
  }

  return {
    pending: offset !== null,
    canUndo: undoCount > (offset ?? 0),
    canRedo: redoCount > -(offset ?? 0),
    undo: () => request(1),
    redo: () => request(-1),
    flush,
  };
}
