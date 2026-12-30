// Finding a written passage, ignoring case and accents. A pattern over the original text (not a folded copy), so the
// positions are the editor's own and nothing has to be indexed or kept in step with the documents.
let accented: Map<string, string> | undefined;
function variants(): Map<string, string> {
  if (accented) return accented;
  accented = new Map();
  for (const [first, last] of [[0xc0, 0x24f], [0x370, 0x4ff], [0x1e00, 0x1fff]] as const) {
    for (let code = first; code <= last; code++) {
      const char = String.fromCharCode(code), base = char.normalize('NFD')[0]!.toLowerCase();
      if (base !== char) accented.set(base, (accented.get(base) ?? '') + char);
    }
  }
  return accented;
}

const MAX_QUERY = 120;
export function passagePattern(query: string): RegExp | null {
  // Kana voicing marks and Hangul jamo are part of the letter, so only these scripts lose their marks.
  const plain = [...query.normalize('NFC').toLowerCase().trim().slice(0, MAX_QUERY)]
    .map((char) => (/^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]\p{M}+$/u.test(char.normalize('NFD')) ? char.normalize('NFD')[0]! : char)).join('');
  if (plain.length < 2) return null;
  const source = plain.split(/\s+/).map((word) => [...word].map((char) => {
    const more = variants().get(char);
    const escaped = char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // A text may also carry the accent as a separate combining mark.
    const split = char.normalize('NFD');
    return `${more ? `[${char}${more}]` : split === char ? escaped : `(?:${char}|${split})`}\\p{M}*`;
  }).join('')).join('\\s+');
  return new RegExp(source, 'iu');
}

export function findPassage(text: string, query: string): { from: number; to: number } | null {
  const match = passagePattern(query)?.exec(text);
  return match ? { from: match.index, to: match.index + match[0].length } : null;
}

export interface PassageHit { slug: string; title: string; snippet: string }

/** The documents whose body has the query, in the workspace's order, each with the words around the first match. */
export function searchDocs(docs: readonly { slug: string; title: string }[], text: (slug: string) => string | undefined, query: string, limit = 8): PassageHit[] {
  const pattern = passagePattern(query);
  const hits: PassageHit[] = [];
  if (!pattern) return hits;
  for (const { slug, title } of docs) {
    const body = text(slug), match = body ? pattern.exec(body) : null;
    if (!match) continue;
    const from = Math.max(0, match.index - 30), to = match.index + match[0].length + 60;
    hits.push({ slug, title, snippet: `${from ? '…' : ''}${body!.slice(from, to).replace(/\s+/g, ' ').trim()}${to < body!.length ? '…' : ''}` });
    if (hits.length === limit) break;
  }
  return hits;
}
