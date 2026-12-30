/**
 * Sends again after an answer that means "not now" (408, 429, 503), waiting what `Retry-After` asks. Without this a
 * refused upload would only go with the next change of the folder. Stops when `signal` aborts.
 */
export async function retryWhileBusy(send: () => Promise<Response>, signal: AbortSignal, waiting: (seconds: number) => void): Promise<Response> {
  for (;;) {
    const response = await send();
    if (![408, 429, 503].includes(response.status) || signal.aborted) return response;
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
