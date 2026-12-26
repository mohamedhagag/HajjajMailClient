import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { persist, stored } from "./data";

const minimum = 210;
const maximum = 660;

export function MessageListDivider() {
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const [width, setWidth] = useState<number | null>(() => {
    const saved = stored<number | null>("messageListWidth", null);
    return typeof saved === "number" && Number.isFinite(saved) ? saved : null;
  });
  const measuredWidth = () =>
    handle.current?.parentElement?.getBoundingClientRect().width ?? 0;
  const apply = (requested: number | null) => {
    const workspace = handle.current?.closest<HTMLElement>(".workspace");
    if (!workspace) return;
    if (requested === null) {
      workspace.style.removeProperty("--preferred-message-list-width");
    } else {
      workspace.style.setProperty(
        "--preferred-message-list-width",
        `${requested}px`,
      );
    }
  };
  useLayoutEffect(() => {
    apply(width);
  }, [width]);

  function update(next: number | null) {
    if (next === null) {
      apply(null);
      setWidth(null);
      persist("messageListWidth", null);
      return;
    }
    apply(Math.min(maximum, Math.max(minimum, next)));
    const actual = measuredWidth();
    if (actual) {
      setWidth(actual);
      persist("messageListWidth", actual);
    }
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    const next = drag.current.width + event.clientX - drag.current.x;
    apply(Math.min(maximum, Math.max(minimum, next)));
  }

  return (
    <div
      ref={handle}
      className="message-list-divider"
      tabIndex={0}
      role="separator"
      aria-label="Resize message list"
      aria-orientation="vertical"
      aria-valuemin={minimum}
      aria-valuemax={maximum}
      aria-valuenow={width ?? 355}
      title="Drag to resize the message list. Double-click to reset."
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        drag.current = { x: event.clientX, width: measuredWidth() };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={move}
      onPointerUp={(event) => {
        if (!drag.current) return;
        const { x, width } = drag.current;
        drag.current = null;
        if (Math.abs(event.clientX - x) > 1) update(width + event.clientX - x);
      }}
      onLostPointerCapture={() => {
        if (drag.current) {
          drag.current = null;
          apply(width);
        }
      }}
      onDoubleClick={() => update(null)}
      onKeyDown={(event) => {
        const current = measuredWidth();
        const next =
          event.key === "ArrowLeft"
            ? current - 24
            : event.key === "ArrowRight"
              ? current + 24
              : event.key === "Home"
                ? minimum
                : event.key === "End"
                  ? maximum
                  : undefined;
        if (next === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        update(next);
      }}
    />
  );
}
