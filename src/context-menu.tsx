import { Check } from "lucide-react";
import {
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";

export type MenuAction = {
  label: string;
  icon: ReactNode;
  run: () => void;
  divider?: boolean;
  danger?: boolean;
  checked?: boolean;
  description?: string;
};

export type MenuRequest = {
  label: string;
  x: number;
  y: number;
  anchor: HTMLElement;
  actions: MenuAction[];
  toggleAnchor?: boolean;
};

export function ContextMenu({
  menu,
  close,
}: {
  menu: MenuRequest;
  close: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    const position = () => {
      element.style.left = `${Math.max(6, Math.min(menu.x, window.innerWidth - element.offsetWidth - 6))}px`;
      element.style.top = `${Math.max(6, Math.min(menu.y, window.innerHeight - element.offsetHeight - 6))}px`;
    };
    position();
    element.querySelector("button")?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (event.target instanceof Node && !element.contains(event.target)) {
        if (menu.toggleAnchor && menu.anchor.contains(event.target)) return;
        close();
      }
    };
    const blur = () => close();
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("scroll", outside, true);
    window.addEventListener("resize", position);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", position);
      window.removeEventListener("blur", blur);
    };
  }, [menu, close]);

  function dismiss() {
    close();
    menu.anchor.focus({ preventScroll: true });
  }

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      dismiss();
      return;
    }
    if (event.key === "Tab") {
      dismiss();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? buttons.length - 1
          : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) %
            buttons.length;
    buttons[next]?.focus();
  }

  return (
    <div
      ref={panel}
      className="context-menu"
      role="menu"
      aria-label={menu.label}
      onKeyDown={handleKey}
      onContextMenu={(event) => event.preventDefault()}
    >
      {menu.actions.map((action) => (
        <div key={action.label} role="none">
          {action.divider && (
            <div className="context-divider" role="separator" />
          )}
          <button
            type="button"
            role={action.checked === undefined ? "menuitem" : "menuitemradio"}
            aria-checked={action.checked}
            tabIndex={-1}
            className={action.danger ? "danger" : undefined}
            onClick={() => {
              dismiss();
              action.run();
            }}
          >
            {action.icon}
            <span className="context-action-label">
              {action.label}
              {action.description && <small>{action.description}</small>}
            </span>
            {action.checked && (
              <Check
                size={15}
                className="context-choice-check"
                aria-hidden="true"
              />
            )}
          </button>
        </div>
      ))}
    </div>
  );
}
