import { useRef, useState } from 'react';
import type { ReasoningEffortLevel } from './reasoningEffort';
import styles from './ReasoningEffortControl.module.css';

type Props = {
  levels: ReasoningEffortLevel[];
  value: ReasoningEffortLevel;
  labels: Record<ReasoningEffortLevel, string>;
  ariaLabel: string;
  onChange: (level: ReasoningEffortLevel) => void;
};

const THUMB_SIZE = 32;
// The thumb overhangs each track end so the rounded caps stay hidden beneath it.
const THUMB_OVERHANG = 2;
const TRACK_INSET = THUMB_SIZE / 2 - THUMB_OVERHANG;

// Four-stop slider (ChatGPT-style): a thick pill track, one dot per supported
// level and a white thumb that glides between them. The active tier is
// reported by the caller (inside the model button); the native range input is
// the interaction surface so dragging, clicks and arrow keys behave normally.
export function ReasoningEffortControl({
  levels,
  value,
  labels,
  ariaLabel,
  onChange,
}: Props) {
  const count = levels.length;
  const index = Math.max(0, levels.indexOf(value));
  const trackRef = useRef<HTMLDivElement>(null);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const stop = (at: number) =>
    count > 1
      ? `calc(${TRACK_INSET}px + (100% - ${TRACK_INSET * 2}px) * ${at / (count - 1)})`
      : '50%';
  return (
    <div className={styles.control} data-testid="reasoning-effort-control">
      <div
        ref={trackRef}
        className={styles.track}
        onPointerMove={(event) => {
          const bounds = trackRef.current?.getBoundingClientRect();
          if (!bounds || count < 2) return;
          const relative = (event.clientX - bounds.left) / bounds.width;
          setHoveredIndex(
            Math.min(
              count - 1,
              Math.max(0, Math.round(relative * (count - 1))),
            ),
          );
        }}
        onPointerLeave={() => setHoveredIndex(null)}
      >
        <input
          type="range"
          className={styles.range}
          min={0}
          max={Math.max(0, count - 1)}
          step={1}
          value={index}
          aria-label={ariaLabel}
          aria-valuetext={labels[value]}
          onChange={(event) => {
            const next = levels[Number(event.target.value)];
            if (next) onChange(next);
          }}
        />
        <span
          className={styles.fill}
          aria-hidden="true"
          style={{ width: stop(index) }}
        />
        {levels.map((level, at) => (
          <span
            key={level}
            data-stop={level}
            className={`${styles.dot}${
              at <= index ? ` ${styles.isFilled}` : ''
            }${at === hoveredIndex ? ` ${styles.isHovered}` : ''}`}
            aria-hidden="true"
            style={{ left: stop(at) }}
          />
        ))}
        <span
          className={styles.thumb}
          aria-hidden="true"
          style={{ left: stop(index) }}
        />
      </div>
    </div>
  );
}
