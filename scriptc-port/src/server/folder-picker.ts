// Backend folder picker. Browser directory pickers cannot reliably return
// absolute paths, so we prefer the desktop-native dialogs and fall back to a
// server-backed folder browser.
import { spawn } from "node:child_process";
import { which } from "./which.ts";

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

function runDialog(command: string, args: string[]): Promise<DialogOutcome> {
  // Probe for the binary first, so a missing dialog program is never mistaken
  // for a user cancellation.
  const bin = which(command);
  if (!bin) return Promise.resolve({ found: false, cancelled: false });

  const { promise, resolve } = Promise.withResolvers<DialogOutcome>();
  const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
  const chunks: Buffer[] = [];
  child.stdout?.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
  });
  child.stderr?.resume(); // drained so a chatty toolkit cannot block the dialog
  child.on("error", () => {
    resolve({ found: false, cancelled: false });
  });
  child.on("close", (code: number | null) => {
    const path = Buffer.concat(chunks).toString("utf8").trim();
    // Non-zero (e.g. kdialog/zenity exit 1 on cancel) means the user dismissed
    // the dialog — stop here rather than falling through to the browser picker.
    resolve(
      code === 0
        ? { found: true, cancelled: false, path: path || undefined }
        : { found: true, cancelled: true },
    );
  });
  return promise;
}

export async function openFolderPicker(
  startPath: string,
): Promise<PickerResult> {
  // Prefer KDE's kdialog on Plasma.
  const kd = await runDialog("kdialog", ["--getexistingdirectory", startPath]);
  if (kd.found && kd.path) return { path: kd.path };
  if (kd.cancelled) return { cancelled: true };

  const zt = await runDialog("zenity", [
    "--file-selection",
    "--directory",
    "--filename",
    `${startPath}/`,
  ]);
  if (zt.found && zt.path) return { path: zt.path };
  if (zt.cancelled) return { cancelled: true };

  return { needsBrowserPicker: true };
}
