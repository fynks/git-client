// Icon set — Lucide icons (https://lucide.dev, ISC license) wrapped for this app.
//
// Every icon is imported by name as its own component, so the bundler
// tree-shakes the rest of the set out of the build (lucide-react ships with
// `sideEffects: false`): only the icons actually rendered ship to the browser.
// Each wrapper keeps the app-wide icon contract — 16px default size,
// `currentColor` stroke, decorative (`aria-hidden`) unless the caller passes
// its own accessibility props.
//
// `LogoIcon` is the app's own brand mark, not a Lucide icon.
import type { SVGProps } from "react";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowDownUp,
  ArrowUp,
  ArrowUpToLine,
  Check,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  ClipboardCopy,
  CloudDownload,
  Copy,
  Diff,
  Folder,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  Minus,
  Plus,
  Power,
  RefreshCw,
  Server,
  TriangleAlert,
  X,
  type LucideIcon,
} from "lucide-react";

type IconProps = SVGProps<SVGSVGElement>;

/** Adapt a Lucide icon to the app's icon props (`width`/`height` + SVG props). */
function wrap(Icon: LucideIcon) {
  return function AppIcon({ width = 16, height = 16, ...rest }: IconProps) {
    return <Icon width={width} height={height} {...rest} />;
  };
}

/** The brand mark: a circled plus, used in the toolbar, welcome tile and favicon. */
export function LogoIcon(props: IconProps) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={true}
      focusable={false}
      {...props}
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M9 12h6" />
      <path d="M12 9v6" />
    </svg>
  );
}

export const RefreshIcon = wrap(RefreshCw);
export const PullIcon = wrap(ArrowDownToLine);
export const PushIcon = wrap(ArrowUpToLine);
export const OpenIcon = wrap(FolderOpen);
export const CloneIcon = wrap(Copy);
export const PlusIcon = wrap(Plus);
export const MinusIcon = wrap(Minus);
export const CheckIcon = wrap(Check);
export const CloseIcon = wrap(X);
export const FolderIcon = wrap(Folder);
export const WarningIcon = wrap(TriangleAlert);
export const BranchIcon = wrap(GitBranch);
export const ChevronRightIcon = wrap(ChevronRight);
export const DiffIcon = wrap(Diff);
export const CommitIcon = wrap(GitCommitHorizontal);
export const SyncIcon = wrap(CloudDownload);
export const CheckCircleIcon = wrap(CircleCheck);
export const AlertIcon = wrap(CircleAlert);
export const ArrowUpIcon = wrap(ArrowUp);
export const ArrowDownIcon = wrap(ArrowDown);
export const CopyPathIcon = wrap(ClipboardCopy);
export const SyncAltIcon = wrap(ArrowDownUp);

/** The server dashboard: what the program is and what it is doing. */
export const ServerIcon = wrap(Server);
/** Stop the server on purpose, from the dashboard. */
export const PowerIcon = wrap(Power);
