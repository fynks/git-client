import { useEffect } from "preact/hooks";
import { AlertIcon, CheckCircleIcon, CloseIcon } from "./Icons";

export interface ToastData {
  kind: "success" | "error";
  message: string;
  id: number;
}

export function Toast({
  toast,
  onDismiss,
}: {
  toast: ToastData | null;
  onDismiss: () => void;
}) {
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(onDismiss, 4000);
    return () => clearTimeout(t);
  }, [toast, onDismiss]);

  if (!toast) return null;
  return (
    <div
      className={`toast toast-${toast.kind}`}
      role="status"
      aria-live="polite"
    >
      {toast.kind === "success" ? (
        <CheckCircleIcon width={16} height={16} />
      ) : (
        <AlertIcon width={16} height={16} />
      )}
      <span>{toast.message}</span>
      <button
        type="button"
        className="toast-close"
        aria-label="Dismiss notification"
        title="Dismiss"
        onClick={onDismiss}
      >
        <CloseIcon width={14} height={14} />
      </button>
    </div>
  );
}
