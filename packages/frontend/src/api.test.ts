import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoom } from './api';

afterEach(() => {
  vi.useRealTimers();
});

describe('createRoom', () => {
  it('returns the room code on a fast response without calling onSlow', async () => {
    const onSlow = vi.fn();
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ roomCode: 'ABC123' }), { status: 201 }),
    );

    const res = await createRoom({ deckId: 'fibonacci' }, { onSlow, fetchImpl });
    expect(res).toEqual({ roomCode: 'ABC123' });
    expect(onSlow).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('calls onSlow when the request exceeds slowThresholdMs and still resolves', async () => {
    vi.useFakeTimers();
    const onSlow = vi.fn();
    let resolveFetch!: (value: Response) => void;
    const fetchImpl = vi.fn<typeof fetch>(
      () => new Promise<Response>((resolve) => {
        resolveFetch = resolve;
      }),
    );

    const promise = createRoom(
      { deckId: 'fibonacci' },
      { onSlow, slowThresholdMs: 3_000, timeoutMs: 120_000, fetchImpl },
    );

    await vi.advanceTimersByTimeAsync(2_999);
    expect(onSlow).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(onSlow).toHaveBeenCalledTimes(1);

    resolveFetch(new Response(JSON.stringify({ roomCode: 'SLOW99' }), { status: 201 }));
    await expect(promise).resolves.toEqual({ roomCode: 'SLOW99' });
  });

  it('retries once after a transient network or 5xx error and succeeds', async () => {
    vi.useFakeTimers();
    const onSlow = vi.fn();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ roomCode: 'RETRY1' }), { status: 201 }));

    const promise = createRoom(
      { deckId: 'fibonacci' },
      { onSlow, slowThresholdMs: 3_000, retryDelayMs: 5_000, fetchImpl },
    );

    await vi.advanceTimersByTimeAsync(3_000);
    expect(onSlow).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2_000);
    await expect(promise).resolves.toEqual({ roomCode: 'RETRY1' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('does not retry 4xx errors', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status: 400 }));

    await expect(createRoom({ deckId: 'fibonacci' }, { fetchImpl })).rejects.toThrow('Create room failed: 400');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('aborts and rejects when timeoutMs elapses', async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason ?? new Error('Aborted')));
        }),
    );

    const promise = createRoom({ deckId: 'fibonacci' }, { timeoutMs: 10_000, fetchImpl });
    const expectation = expect(promise).rejects.toThrow('Request timed out');
    await vi.advanceTimersByTimeAsync(10_000);
    await expectation;
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
