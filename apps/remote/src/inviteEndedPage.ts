const TEXT = {
  pt: { lang: 'pt-BR', title: 'Este convite foi revogado ou expirou.', hint: 'Peça um novo link a quem compartilhou o workspace.', enter: 'Entrar no Joinlet' },
  en: { lang: 'en', title: 'This invitation has expired or was revoked.', hint: 'Ask whoever shared the workspace for a new link.', enter: 'Open Joinlet' },
};
export const INVITE_PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

/** What a browser gets for an ended invite link; programs keep the JSON refusal. */
export function inviteEndedPage(portuguese: boolean, app: string): string {
  const text = portuguese ? TEXT.pt : TEXT.en;
  return `<!doctype html><html lang="${text.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Joinlet</title><style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px;box-sizing:border-box}main{max-width:420px;text-align:center}h1{font-size:20px;margin:0 0 8px}p{margin:0 0 20px;opacity:.8}a{display:inline-block;padding:10px 18px;border:1px solid;border-radius:10px;color:inherit;text-decoration:none}</style></head><body><main><h1>${text.title}</h1><p>${text.hint}</p><a href="${app}">${text.enter}</a></main></body></html>`;
}
