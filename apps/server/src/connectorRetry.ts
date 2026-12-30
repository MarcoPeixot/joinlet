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
