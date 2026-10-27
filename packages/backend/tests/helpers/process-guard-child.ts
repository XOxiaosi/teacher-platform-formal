import type { ChildProcess } from 'node:child_process';

interface Termination { code: number | null; signal: string | null; at: string; source: string }
export interface ProcessGuardChild {
  child: ChildProcess;
  port: number;
  stdout: string;
  stderr: string;
  startedAt: string;
  exit: Termination | null;
  close: Termination | null;
  spawnError: { name: string; message: string } | null;
  health: { probes: number; at: string; kind: string; status?: number; error?: string } | null;
  cleanupRequestedAt?: string;
  refreshTermination: () => void;
  exitResult: Promise<Termination>;
  closeResult: Promise<Termination>;
  redactValues: readonly string[];
}

/** Attach synchronously immediately after spawn, before health probing can yield. */
export function observeProcessGuardChild(child: ChildProcess, port: number, redactValues: readonly string[] = []): ProcessGuardChild {
  let resolveExit!: (value: Termination) => void;
  let resolveClose!: (value: Termination) => void;
  const handle: ProcessGuardChild = {
    child, port, stdout: '', stderr: '', startedAt: new Date().toISOString(), exit: null, close: null,
    spawnError: null, health: null, redactValues,
    exitResult: new Promise(resolve => { resolveExit = resolve; }),
    closeResult: new Promise(resolve => { resolveClose = resolve; }),
    refreshTermination: () => {
      if (!handle.exit && (child.exitCode !== null || child.signalCode !== null)) recordExit(child.exitCode, child.signalCode, 'properties');
    },
  };
  function recordExit(code: number | null, signal: string | null, source: string) {
    if (!handle.exit) { handle.exit = { code, signal, at: new Date().toISOString(), source }; resolveExit(handle.exit); }
  }
  child.on('exit', (code, signal) => recordExit(code, signal, 'exit'));
  child.on('close', (code, signal) => {
    recordExit(code, signal, 'close');
    if (!handle.close) { handle.close = { code, signal, at: new Date().toISOString(), source: 'close' }; resolveClose(handle.close); }
  });
  child.on('error', error => { handle.spawnError = { name: error.name, message: error.message }; });
  child.stdout?.on('data', (chunk: Buffer) => { handle.stdout += chunk.toString(); });
  child.stderr?.on('data', (chunk: Buffer) => { handle.stderr += chunk.toString(); });
  handle.refreshTermination();
  return handle;
}

export function processGuardDiagnostics(handle: ProcessGuardChild): string {
  const redact = (text: string) => {
    let result = text;
    for (const value of [...handle.redactValues].filter(Boolean).sort((a, b) => b.length - a.length)) result = result.replaceAll(value, '<redacted>');
    return result.replace(/\bpostgres(?:ql)?:\/\/[^\s"'<>]+/gi, '<redacted-database-url>')
      .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer <redacted>');
  };
  // Keep raw capture for the existing log assertions; only diagnostics are redacted/bounded.
  return JSON.stringify({ pid: handle.child.pid ?? null, port: handle.port, startedAt: handle.startedAt,
    observedAt: new Date().toISOString(), exit: handle.exit, close: handle.close,
    spawnError: handle.spawnError ? { name: handle.spawnError.name, message: redact(handle.spawnError.message).slice(-500) } : null,
    health: handle.health ? { ...handle.health, ...(handle.health.error ? { error: redact(handle.health.error).slice(-500) } : {}) } : null,
    cleanupRequestedAt: handle.cleanupRequestedAt ?? null,
    stdoutChars: handle.stdout.length, stderrChars: handle.stderr.length,
    stdoutTail: redact(handle.stdout).slice(-4000), stderrTail: redact(handle.stderr).slice(-4000) });
}

function failure(handle: ProcessGuardChild, reason: string): Error {
  handle.refreshTermination();
  return new Error(`${reason}: ${processGuardDiagnostics(handle)}`);
}

export async function waitForProcessGuardHealth(handle: ProcessGuardChild, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let probes = 0;
  const checkExit = () => {
    handle.refreshTermination();
    if (handle.exit || handle.spawnError) throw failure(handle, 'server exited early');
  };
  while (Date.now() < deadline) {
    checkExit();
    probes++;
    try {
      const response = await fetch(`http://127.0.0.1:${handle.port}/api/v1/health/live`, { signal: AbortSignal.timeout(500) });
      handle.health = { probes, at: new Date().toISOString(), kind: 'http', status: response.status };
      if (response.ok) return;
    } catch (error) {
      handle.health = { probes, at: new Date().toISOString(), kind: 'fetch-error', error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) };
    }
    checkExit();
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw failure(handle, 'health probe timeout');
}

async function recordedTermination(handle: ProcessGuardChild, kind: 'exit' | 'close', timeoutMs: number): Promise<{ code: number | null; signal: string | null }> {
  handle.refreshTermination();
  const saved = kind === 'exit' ? handle.exit : handle.close;
  if (saved) return { code: saved.code, signal: saved.signal };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([kind === 'exit' ? handle.exitResult : handle.closeResult,
      new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(failure(handle, `child did not ${kind} in time`)), timeoutMs); })]);
    return { code: result.code, signal: result.signal };
  } finally { clearTimeout(timer); }
}

export function waitForProcessGuardExit(handle: ProcessGuardChild, timeoutMs = 10_000) { return recordedTermination(handle, 'exit', timeoutMs); }
export function waitForProcessGuardClose(handle: ProcessGuardChild, timeoutMs = 10_000) { return recordedTermination(handle, 'close', timeoutMs); }
