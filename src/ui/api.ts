// Thin client for the backend API.
import type {
  ApiError,
  DiffResult,
  FsEntry,
  RepoStatus,
} from "../shared/types";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const hasBody = init?.body !== undefined;
  const res = await fetch(path, {
    ...init,
    ...(hasBody
      ? {
          headers: {
            "content-type": "application/json",
            ...(init?.headers ?? {}),
          },
        }
      : {}),
  });
  if (!res.ok) {
    let message = `Request failed (${res.status}).`;
    try {
      const body = (await res.json()) as ApiError;
      if (body?.error) message = body.error;
    } catch {
      /* ignore */
    }
    throw new Error(message);
  }
  return (await res.json()) as T;
}

export function getStatus(): Promise<RepoStatus> {
  return request<RepoStatus>("/api/status");
}

/** What the backend says about itself; `features` lists optional ones. */
export interface Health {
  ok: boolean;
  version: string;
  git: { available: boolean };
  features?: string[];
}

export function getHealth(): Promise<Health> {
  return request<Health>("/api/health");
}

/** What the dashboard shows. Only a backend that lists `server-info` has it. */
export interface ServerInfo {
  ok: boolean;
  name: string;
  version: string;
  /** The login name this server runs as. */
  user?: string;
  pid: number;
  port: number;
  uptimeSeconds: number;
  memoryKiB: number;
  tabs: number;
  repoPath: string | null;
  host: { localOnly: boolean; trustedHosts: string[]; features: string[] };
  limits: {
    maxBodyBytes: number;
    maxHeaders: number;
    headersTimeoutMs: number;
    requestTimeoutMs: number;
    keepAliveMs: number;
  };
}

export function getServerInfo(): Promise<ServerInfo> {
  return request<ServerInfo>("/api/server");
}

/** Stop the backend on purpose. It answers first, then exits. */
export function shutdownServer(): Promise<{ ok: boolean; stopping: boolean }> {
  return request<{ ok: boolean; stopping: boolean }>("/api/shutdown", {
    method: "POST",
    body: "{}",
  });
}

/** Announce this tab, so the backend knows the app is open. */
export function announceTab(client: string): Promise<unknown> {
  return request("/api/hello", {
    method: "POST",
    body: JSON.stringify({ client }),
  });
}

/**
 * Say goodbye as the page goes away. `navigator.sendBeacon` is the one request
 * a browser guarantees to deliver during unload; a fetch would be cancelled.
 */
export function sendBye(client: string): void {
  navigator.sendBeacon(
    "/api/bye",
    new Blob([JSON.stringify({ client })], { type: "application/json" }),
  );
}

export async function openRepo(path: string): Promise<RepoStatus> {
  return request<RepoStatus>("/api/open", {
    method: "POST",
    body: JSON.stringify({ path }),
  });
}

export async function closeRepo(): Promise<RepoStatus> {
  return request<RepoStatus>("/api/close", { method: "POST" });
}

export async function stageFile(
  path: string,
  oldPath?: string,
): Promise<RepoStatus> {
  return request<RepoStatus>("/api/stage", {
    method: "POST",
    body: JSON.stringify({ path, oldPath }),
  });
}

export async function unstageFile(
  path: string,
  oldPath?: string,
): Promise<RepoStatus> {
  return request<RepoStatus>("/api/unstage", {
    method: "POST",
    body: JSON.stringify({ path, oldPath }),
  });
}

export async function stageAll(): Promise<RepoStatus> {
  return request<RepoStatus>("/api/stage-all", { method: "POST" });
}

export async function unstageAll(): Promise<RepoStatus> {
  return request<RepoStatus>("/api/unstage-all", { method: "POST" });
}

export async function commit(message: string): Promise<RepoStatus> {
  return request<RepoStatus>("/api/commit", {
    method: "POST",
    body: JSON.stringify({ message }),
  });
}

export async function fetchRemote(): Promise<RepoStatus> {
  return request<RepoStatus>("/api/fetch", { method: "POST" });
}

export async function pull(): Promise<RepoStatus> {
  return request<RepoStatus>("/api/pull", { method: "POST" });
}

export async function push(): Promise<RepoStatus> {
  return request<RepoStatus>("/api/push", { method: "POST" });
}

export async function clone(
  url: string,
  destination: string,
): Promise<RepoStatus> {
  return request<RepoStatus>("/api/clone", {
    method: "POST",
    body: JSON.stringify({ url, destination }),
  });
}

export interface PickerResult {
  path?: string;
  needsBrowserPicker?: boolean;
}
export async function pickFolder(startPath?: string): Promise<PickerResult> {
  return request<PickerResult>("/api/picker", {
    method: "POST",
    body: JSON.stringify({ startPath: startPath ?? "" }),
  });
}

export async function listFs(
  path: string,
): Promise<{ path: string; entries: FsEntry[] }> {
  return request<{ path: string; entries: FsEntry[] }>(
    `/api/fs/list?path=${encodeURIComponent(path)}`,
  );
}

export async function getDiff(
  path: string,
  staged: boolean,
  kind?: string,
): Promise<DiffResult> {
  const query = new URLSearchParams({
    path,
    staged: staged ? "1" : "0",
    ...(kind ? { kind } : {}),
  });
  return request<DiffResult>(`/api/diff?${query}`);
}
