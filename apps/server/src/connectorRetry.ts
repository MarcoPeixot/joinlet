export const BUSY_STATUSES = [408, 429, 503];
/** A restart or a short burst passes well within these; a spent quota or a connection too slow for the body never does. */
export const MAX_RETRIES = 5;

/**
 * Sends again after an answer that means "not now" (408, 429, 503), waiting what `Retry-After` asks. Without this a
 * refused upload would only go with the next change of the folder. Returns the refusal after `MAX_RETRIES` or when
 * `signal` aborts.
 */
export async function retryWhileBusy(send: () => Promise<Response>, signal: AbortSignal, waiting: (seconds: number) => void): Promise<Response> {
  for (let retry = 0; ; retry++) {
    const response = await send();
    if (!BUSY_STATUSES.includes(response.status) || signal.aborted || retry === MAX_RETRIES) return response;
    const seconds = Math.min(Number(response.headers.get('retry-after')) || 5, 300);
    waiting(seconds);
    if (signal.aborted) return response;
    await new Promise<void>((done) => {
      const end = () => { clearTimeout(timer); signal.removeEventListener('abort', end); done(); };
      const timer = setTimeout(end, seconds * 1000);
      signal.addEventListener('abort', end);
    });
    if (signal.aborted) return response;
  }
}

/**
 * The upload given up on. It is not sent again by every waiting command, but by itself after a minute, then further
 * apart (up to 15 minutes): a cloud edit must not stay unconfirmed until somebody touches the folder.
 */
export function createGivenUp(again: () => void) {
  let sending: string | undefined, wait = 0, timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => { clearTimeout(timer); sending = undefined; wait = 0; };
  return {
    clear,
    get active() { return wait > 0; },
    holds: (next: string) => next === sending,
    failed(next: string) {
      clearTimeout(timer);
      sending = next;
      wait = Math.min(wait * 2 || 60_000, 15 * 60_000);
      timer = setTimeout(() => { sending = undefined; again(); }, wait);
    },
  };
}
