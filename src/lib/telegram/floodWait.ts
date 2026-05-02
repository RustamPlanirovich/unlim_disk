export function getFloodWaitSeconds(error: unknown): number | null {
  const err = error as { seconds?: unknown; errorMessage?: unknown; message?: unknown } | null;
  const seconds = Number(err?.seconds);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.ceil(seconds);
  }

  const text = `${String(err?.errorMessage ?? '')} ${String(err?.message ?? '')} ${String(error ?? '')}`;
  const floodMatch = /FLOOD(?:_PREMIUM)?_WAIT_?(\d+)?/i.exec(text);
  if (floodMatch) {
    const floodSeconds = Number(floodMatch[1]);
    return Number.isFinite(floodSeconds) && floodSeconds > 0 ? floodSeconds : 60;
  }

  const waitMatch =
    /\bwait\s+of\s+(\d+)\s+seconds?\s+is\s+required\b/i.exec(text) ??
    /\bwait\s+(\d+)\s+seconds?\b/i.exec(text) ??
    /\bretry\s+after\s+(\d+)\s+seconds?\b/i.exec(text);
  if (!waitMatch) return null;

  const waitSeconds = Number(waitMatch[1]);
  return Number.isFinite(waitSeconds) && waitSeconds > 0 ? waitSeconds : null;
}

export function getFloodWaitMs(error: unknown): number | null {
  const seconds = getFloodWaitSeconds(error);
  return seconds === null ? null : seconds * 1000;
}
