import { useLayoutEffect, useRef, useState } from 'react';

interface TaskHeaderTitleProps {
  location: string;
  name: string;
  designFilesCollapsed: boolean;
  readOnly: boolean;
  status?: string;
  onRename: (name: string) => void;
}

export function TaskHeaderTitle({
  location,
  name,
  designFilesCollapsed,
  readOnly,
  status,
  onRename,
}: TaskHeaderTitleProps) {
  const lineRef = useRef<HTMLSpanElement>(null);
  const locationRef = useRef<HTMLSpanElement>(null);
  const separatorRef = useRef<HTMLSpanElement>(null);
  const nameRef = useRef<HTMLSpanElement>(null);
  const [overflowing, setOverflowing] = useState(false);

  useLayoutEffect(() => {
    const line = lineRef.current;
    const locationLabel = locationRef.current;
    const separator = separatorRef.current;
    const nameLabel = nameRef.current;
    if (!line || !locationLabel || !separator || !nameLabel) return;

    const measure = () => {
      if (line.clientWidth === 0) return;
      // The container query hides the location in very narrow layouts.
      const locationHidden = separator.offsetWidth === 0;
      const gap = parseFloat(getComputedStyle(line).columnGap) || 0;
      const naturalWidth = locationLabel.scrollWidth + separator.offsetWidth
        + nameLabel.scrollWidth + gap * 2;
      setOverflowing(locationHidden || naturalWidth > line.clientWidth);
    };

    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(line);
    document.fonts?.addEventListener('loadingdone', measure);
    return () => {
      observer?.disconnect();
      document.fonts?.removeEventListener('loadingdone', measure);
    };
  }, [location, name, designFilesCollapsed]);

  const tooltip = overflowing
    ? [`${location} / ${name}`, status].filter(Boolean).join(' · ')
    : status;

  return (
    <span
      ref={lineRef}
      className="chat-project-title-line has-project-location od-tooltip"
      data-design-files-collapsed={designFilesCollapsed ? '' : undefined}
      data-overflowing={overflowing ? '' : undefined}
      data-tooltip={tooltip}
      data-tooltip-placement="bottom"
      data-tooltip-align="start"
    >
      <span ref={locationRef} className="chat-project-path">{location}</span>
      <span ref={separatorRef} className="chat-project-path-separator" aria-hidden>/</span>
      <span
        ref={nameRef}
        className={`title${readOnly ? ' readonly' : ' editable'}`}
        data-testid="project-title"
        tabIndex={readOnly && !tooltip ? -1 : 0}
        role={readOnly ? undefined : 'textbox'}
        suppressContentEditableWarning
        contentEditable={!readOnly}
        onBlur={(event) => {
          if (!readOnly) onRename(event.currentTarget.textContent ?? '');
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
      >
        {name}
      </span>
    </span>
  );
}
