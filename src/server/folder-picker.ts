// Backend folder picker. Browser directory pickers cannot reliably return
// absolute paths, so we prefer the desktop-native dialogs and fall back to a
// server-backed folder browser.
import { spawn, type Subprocess } from "bun";

export interface PickerResult {
  path?: string;
  needsBrowserPicker?: boolean;
  cancelled?: boolean;
  error?: string;
}

interface DialogOutcome {
  found: boolean;
  cancelled: boolean;
  path?: string;
}

async function runDialog(args: string[]): Promise<DialogOutcome> {
  // Probe for the binary first: Bun.spawn does not throw when it is missing, it
  // just yields a process that exits nonzero, which would otherwise be mistaken
  // for a user cancellation.
  const bin = Bun.which(args[0]);
  if (!bin) return { found: false, cancelled: false };
  let proc: Subprocess<"ignore", "pipe", "pipe">;
  try {
    proc = spawn([bin, ...args.slice(1)], {
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch {
    return { found: false, cancelled: false };
  }
  const [out] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr as ReadableStream).text(),
  ]);
  const code = await proc.exited;
  if (code === 0)
    return { found: true, cancelled: false, path: out.trim() || undefined };
  // Non-zero (e.g. kdialog/zenity exit 1 on cancel) means the user dismissed the
  // dialog — stop here rather than falling through to the browser picker.
  return { found: true, cancelled: true };
}

export async function openFolderPicker(
  startPath: string,
): Promise<PickerResult> {
  // Prefer KDE's kdialog on Plasma.
  const kd = await runDialog([
    "kdialog",
    "--getexistingdirectory",
    startPath || "",
  ]);
  if (kd.found && kd.path) return { path: kd.path };
  if (kd.cancelled) return { cancelled: true };

  const zt = await runDialog([
    "zenity",
    "--file-selection",
    "--directory",
    "--filename",
    `${startPath}/`,
  ]);
  if (zt.found && zt.path) return { path: zt.path };
  if (zt.cancelled) return { cancelled: true };

  return { needsBrowserPicker: true };
}
