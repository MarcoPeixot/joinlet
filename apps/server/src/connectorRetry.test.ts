import { afterEach, describe, expect, it, vi } from 'vitest';
import { retryWhileBusy } from './connectorRetry';

afterEach(() => vi.useRealTimers());
const answer = (status: number, after?: string) => new Response(null, { status, headers: after ? { 'retry-after': after } : {} });

describe('the connector when the server says not now', () => {
  it('sends again by itself after 429, 503 and 408, waiting what Retry-After asks', async () => {
    vi.useFakeTimers();
    const answers = [answer(429, '60'), answer(503, '2'), answer(408), answer(200)];
    const send = vi.fn(async () => answers.shift()!), waits: number[] = [];
    const result = retryWhileBusy(send, new AbortController().signal, (seconds) => waits.push(seconds));
    await vi.advanceTimersByTimeAsync(59_000);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(8_000);
    expect((await result).status).toBe(200);
    expect(waits).toEqual([60, 2, 5]);
  });
  it('gives up on a refusal that never ends', async () => {
    vi.useFakeTimers();
    const send = vi.fn(async () => answer(429));
    const result = retryWhileBusy(send, new AbortController().signal, () => {});
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect((await result).status).toBe(429);
    expect(send).toHaveBeenCalledTimes(6);
  });
  it('returns any other answer at once, and stops waiting when the connector stops', async () => {
    const stop = new AbortController();
    expect((await retryWhileBusy(async () => answer(400), stop.signal, () => {})).status).toBe(400);
    const waiting = retryWhileBusy(async () => answer(503, '300'), stop.signal, () => stop.abort());
    expect((await waiting).status).toBe(503);
  });
});
