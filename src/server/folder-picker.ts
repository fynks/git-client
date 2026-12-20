// Backend folder picker. Browser directory pickers cannot reliably return
// absolute paths, so we prefer the desktop-native dialogs and fall back to a
// server-backed folder browser.
import { spawn } from "bun";

export interface PickerResult {
  path?: string;
  needsBrowserPicker?: boolean;
  error?: string;
}

async function runDialog(args: string[]): Promise<string | null> {
  const proc = spawn(args, { stdout: "pipe", stderr: "pipe" });
  const [out] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr as ReadableStream).text(),
  ]);
  const code = await proc.exited;
  if (code !== 0) return null;
  const txt = out.trim();
  return txt || null;
}

export async function openFolderPicker(
  startPath: string,
): Promise<PickerResult> {
  // Prefer KDE's kdialog on Plasma.
  try {
    const kd = await runDialog([
      "kdialog",
      "--getexistingdirectory",
      startPath || "",
    ]);
    if (kd) return { path: kd };
  } catch {
    /* fall through */
  }
  try {
    const zt = await runDialog([
      "zenity",
      "--file-selection",
      "--directory",
      "--filename",
      `${startPath}/`,
    ]);
    if (zt) return { path: zt };
  } catch {
    /* fall through */
  }
  return { needsBrowserPicker: true };
}
