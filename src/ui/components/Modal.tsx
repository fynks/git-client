import { useEffect, useRef } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { CloseIcon } from "./Icons";

/** Stack of open modals. Only the topmost reacts to Escape and traps Tab, so a
 *  modal opened from another modal (folder picker over the clone dialog) closes
 *  one layer at a time instead of both at once. */
const modalStack: symbol[] = [];

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ComponentChildren;
}) {
  const idRef = useRef<symbol | null>(null);
  if (idRef.current === null) idRef.current = Symbol("modal");
  const id = idRef.current;
  const elRef = useRef<HTMLDivElement>(null);

  // Capture the invoking element during render — before the dialog's own
  // autofocus moves focus — so closing can hand focus back to it.
  const restoreRef = useRef<HTMLElement | null | undefined>(undefined);
  if (restoreRef.current === undefined && typeof document !== "undefined") {
    restoreRef.current = document.activeElement as HTMLElement | null;
  }

  // Register in the stack, move focus into the dialog, restore it on close.
  useEffect(() => {
    modalStack.push(id);
    const el = elRef.current;
    const active = document.activeElement as HTMLElement | null;
    // Respect a control that already took focus (e.g. an `autoFocus` input);
    // otherwise start at the first control in the dialog body.
    if (el && (!active || !el.contains(active))) {
      const nodes = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE));
      const body = el.querySelector(".modal-body");
      const target = nodes.find((n) => body?.contains(n)) ?? nodes[0];
      target?.focus();
    }
    const restoreTo = restoreRef.current;
    return () => {
      const at = modalStack.indexOf(id);
      if (at !== -1) modalStack.splice(at, 1);
      if (restoreTo?.isConnected) restoreTo.focus();
    };
  }, [id]);

  // Escape closes only the top modal; Tab cycles focus inside it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (modalStack[modalStack.length - 1] !== id) return;
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const el = elRef.current;
      if (!el) return;
      const nodes = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (nodes.length === 0) return;
      const first = nodes[0]!;
      const last = nodes[nodes.length - 1]!;
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (active === first || !el.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !el.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [id, onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={elRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2>{title}</h2>
          <button
            className="icon-btn"
            aria-label="Close dialog"
            onClick={onClose}
          >
            <CloseIcon width={16} height={16} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}
