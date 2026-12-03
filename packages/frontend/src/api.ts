import type { CreateRoomRequest, CreateRoomResponse } from '@scrum-poker/shared';
import { SERVER_URL } from './socket/socket';

export const WAKING_UP_DELAY_MS = 3_000;
export const CREATE_ROOM_TIMEOUT_MS = 120_000;
export const CREATE_ROOM_RETRY_DELAY_MS = 5_000;

export interface CreateRoomOptions {
  /** Called once if the request takes longer than `slowThresholdMs` (e.g. cold start). */
  onSlow?: () => void;
  slowThresholdMs?: number;
  timeoutMs?: number;
  retryDelayMs?: number;
  fetchImpl?: typeof fetch;
}

class NonRetryableError extends Error {}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('Aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Calls `POST /api/rooms` with cold-start handling: invokes `onSlow` after ~3 s,
 * enforces a ~2 min overall timeout via `AbortController`, and retries once on
 * network or 5xx errors before failing.
 */
export async function createRoom(
  request: CreateRoomRequest,
  options: CreateRoomOptions = {},
): Promise<CreateRoomResponse> {
  const {
    onSlow,
    slowThresholdMs = WAKING_UP_DELAY_MS,
    timeoutMs = CREATE_ROOM_TIMEOUT_MS,
    retryDelayMs = CREATE_ROOM_RETRY_DELAY_MS,
    fetchImpl = fetch,
  } = options;

  const controller = new AbortController();
  const timeoutTimer = setTimeout(() => controller.abort(new Error('Request timed out')), timeoutMs);
  const slowTimer = onSlow ? setTimeout(onSlow, slowThresholdMs) : undefined;

  const attempt = async (): Promise<CreateRoomResponse> => {
    const res = await fetchImpl(`${SERVER_URL}/api/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
      signal: controller.signal,
    });
    if (!res.ok) {
      const err = new Error(`Create room failed: ${res.status}`);
      if (res.status >= 400 && res.status < 500) {
        throw new NonRetryableError(err.message);
      }
      throw err;
    }
    return (await res.json()) as CreateRoomResponse;
  };

  try {
    try {
      return await attempt();
    } catch (err) {
      if (err instanceof NonRetryableError || controller.signal.aborted) {
        throw err;
      }
      await delay(retryDelayMs, controller.signal);
      return await attempt();
    }
  } finally {
    clearTimeout(timeoutTimer);
    if (slowTimer !== undefined) clearTimeout(slowTimer);
  }
}
