/** The agent authorization that sent the person here to sign in (`?agent=<state>`), as the page to go back to. */
export function agentReturn(search = location.search): { state: string; consent: string } | null {
  const state = new URLSearchParams(search).get('agent');
  // Only the pending request's id is taken from the address, never a destination.
  return state && /^[\w-]{43}$/.test(state) ? { state, consent: `/mcp/consent?state=${state}` } : null;
}
