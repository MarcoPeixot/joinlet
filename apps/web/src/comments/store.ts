import { uiText, loadServerMessages } from '../i18n';
import { CommentError, StorageRefused, applyCommentOp, commitComments, emptyComments, findMentions, liveMessages, liveThreads, listCommentFiles, mentionsFor, newThread, parseComments, parseCommentsPath } from '@strukt/workspace';
import type { CommentAnchor, CommentKind, CommentMessage, CommentOp, CommentThread, CommentsFile, StorageAdapter } from '@strukt/workspace';
import { createStore } from 'zustand/vanilla';
import type { Who } from './identity';
import { DETAIL, errorText } from '../i18n/errors';
import './translations';


export interface CommentTarget { kind: CommentKind; slug: string }
export const targetKey = (target: CommentTarget): string => `${target.kind}:${target.slug}`;

export interface ItemSummary { open: number; mentions: number; fresh: number }

/** A place picked for a new conversation, waiting for its first message. */
export interface Draft { anchor: CommentAnchor }

export interface CommentsState {
  target: CommentTarget | null;
  /** What the screen shows: the file on disk with the changes still being written put on top. */
  file: CommentsFile;
  loaded: boolean;
  /** The file cannot be read (conflict markers, a newer format): nothing is written until someone fixes it. */
  broken: string | null;
  warnings: string[];
  /** The last failure, in words (a refused write, a limit). */
  error: string | null;
  /** The conversation open on the canvas or in the doc. */
  active: string | null;
  draft: Draft | null;
  filter: 'open' | 'resolved';
  /** The comment tool: a click on the canvas picks the place of a new conversation. */
  tool: boolean;
  /** The other items' comments (mentions of you, open ones), refreshed now and then. */
  summary: Record<string, ItemSummary>;
  /** By box: the text it sent without an answer, since found in the file. */
  arrived: Record<string, string>;
  /** When this person last looked at the open item's comments. */
  seenAt: number;
}

export interface Outbox {
  /** Where this person's unsent changes to `target` are kept; null when there is nowhere to keep them. */
  slot(target: CommentTarget): string | null;
  list(slot: string): CommentOp[];
  add(slot: string, ops: readonly CommentOp[]): void;
  remove(slot: string, ops: readonly CommentOp[]): void;
}

export interface CommentsDeps {
  adapter(): StorageAdapter | null;
  who(): Who;
  now(): number;
  newId(): string;
  /** Runs `fn` every `ms` until the returned function is called. */
  every(ms: number, fn: () => void): () => void;
  visible?(): boolean;
  /** Says something short to the person (a toast). */
  notify(message: string): void;
  seen: { get(key: string): number; set(key: string, at: number): void };
  /**
   * Changes not yet in the file, kept where a reload finds them. Replaying one that did get in changes nothing
   * (`commitComments`), so an entry is only dropped once the write is confirmed, or refused for good.
   */
  outbox?: Outbox;
  /** The names to look for in a comment's text, to record its mentions. */
  names?(): readonly string[];
  pollMs?: number;
  scanMs?: number;
}

export const POLL_MS = 3000;
export const SCAN_MS = 15_000;
const SCAN_FILES = 40;

const initial = (): CommentsState => ({ target: null, file: emptyComments(), loaded: false, broken: null, warnings: [], error: null, active: null, draft: null, filter: 'open', tool: false, summary: {}, arrived: {}, seenAt: 0 });

const reason = (error: unknown) => errorText(error);
/** The operations that write something new, each from a box of its own. */
type Posting = Extract<CommentOp, { op: 'thread' | 'reply' }>;
const isPosting = (op: CommentOp): op is Posting => op.op === 'thread' || op.op === 'reply';
const written = (op: Posting): CommentMessage => (op.op === 'thread' ? op.thread.messages[0]! : op.message);
const placeOf = (op: Posting): string => (op.op === 'thread' ? `thread:${JSON.stringify(op.thread.anchor)}` : `reply:${op.thread}`);
/** `op` found nothing to change only because what it changes is still waiting to be sent. */
const waits = (op: CommentOp, file: CommentsFile, kept: readonly CommentOp[]): boolean => {
  if (op.op === 'thread') return false;
  const thread = file.threads.find((entry) => entry.id === op.thread);
  if (!thread) return kept.some((other) => other.op === 'thread' && other.thread.id === op.thread);
  if (op.op !== 'edit' && op.op !== 'remove') return false;
  return !thread.messages.some((entry) => entry.id === op.message) && kept.some((other) => other.op === 'reply' && other.message.id === op.message);
};
/**
 * Whoever answers after asking for a removal has changed their mind, the asker included: the conversation holds a
 * message the removal had not seen, or a reply written after it is still waiting.
 */
const answered = (op: Extract<CommentOp, { op: 'delete' }>, file: CommentsFile, later: readonly CommentOp[]): boolean =>
  later.some((other) => other.op === 'reply' && other.thread === op.thread)
  || !!file.threads.find((thread) => thread.id === op.thread)?.messages.some((entry) => entry.deleted === undefined && !op.seen?.includes(entry.id));
const tryApply = (file: CommentsFile, op: CommentOp): CommentsFile => { try { return applyCommentOp(file, op); } catch { return file; } };

/**
 * The comments of the open diagram or doc. Writes go to `.arch/comments/<kind>-<slug>.json` through the workspace's
 * adapter (the owner's folder, or the host's REST surface for a guest): each change is shown at once, written on top
 * of the file as it is on disk (`commitComments`) and shared by polling the file every `POLL_MS`.
 */
export function createCommentsStore(deps: CommentsDeps) {
  const store = createStore<CommentsState>()(() => initial());
  const set = (patch: Partial<CommentsState>) => store.setState(patch);
  const get = store.getState;

  /** What is on disk (as last read or written) and the changes still going out. */
  let base: CommentsFile = emptyComments();
  let lastText: string | null = null;
  let pending: CommentOp[] = [];
  let epoch = 0;
  let stops: Array<() => void> = [];
  let jobs: Array<{ ops: CommentOp[]; slot: string | null; done(ok: boolean): void; epoch: number }> = [];
  /** By box: what it last sent and did not get saved. Emptying the box gives that up. */
  const unsaved = new Map<string, CommentOp>();
  /** The open item's kept changes are still to be sent again (once its file has been read). */
  let resend = false;
  let draining = false;
  let polling = false;

  const view = () => pending.reduce(tryApply, base);
  const show = () => {
    const next = view();
    // A poll that finds nothing new must not hand the screen a new object.
    if (JSON.stringify(next) !== JSON.stringify(get().file)) set({ file: next });
  };

  const adopt = (text: string | null, kind: CommentKind) => {
    lastText = text;
    const parsed = parseComments(text, kind);
    base = parsed.file;
    set({ broken: parsed.broken ? parsed.warnings[0]! : null, warnings: parsed.broken ? [] : parsed.warnings, loaded: true });
    show();
    const { target } = get();
    // What a box sent without an answer is in the file after all: the box is told, and nothing is left to resend.
    for (const [box, op] of unsaved) {
      if (!target || !isPosting(op)) continue;
      const { id, text: words } = written(op);
      if (!base.threads.some((thread) => thread.messages.some((entry) => entry.id === id))) continue;
      unsaved.delete(box);
      const slot = deps.outbox?.slot(target);
      if (slot) deps.outbox!.remove(slot, [op]);
      set({ arrived: { ...get().arrived, [box]: words } });
    }
    if (!resend || !target || parsed.broken || !deps.who().canWrite) return;
    resend = false;
    const slot = deps.outbox?.slot(target);
    // One at a time: a change that no longer fits (its conversation is gone) does not hold the others back.
    const kept = slot ? deps.outbox!.list(slot) : [];
    for (const [index, op] of kept.entries()) {
      if (op.op === 'delete' && answered(op, base, kept.slice(index + 1))) {
        deps.outbox!.remove(slot!, [op]);
        deps.notify(uiText("A conversa recebeu uma resposta depois que você pediu para excluí-la: ela não foi excluída."));
      } else void submit([op]);
    }
  };

  async function poll(): Promise<void> {
    const { target } = get();
    const adapter = deps.adapter();
    if (!target || !adapter || polling || draining || jobs.length || deps.visible?.() === false) return;
    const mine = epoch;
    polling = true;
    try {
      const text = await adapter.read(`comments/${target.kind}-${target.slug}.json`);
      if (mine !== epoch || draining || jobs.length) return;
      if (!get().loaded || text !== lastText) adopt(text, target.kind);
    } catch (error) {
      if (mine === epoch && !get().loaded) set({ loaded: true, error: reason(error) });
    } finally { polling = false; }
  }

  /** The summary of the other items: one read per comments file, a few at a time. */
  async function scan(): Promise<void> {
    const adapter = deps.adapter();
    if (!adapter || deps.visible?.() === false) return;
    const mine = epoch;
    try {
      const files = listCommentFiles(await adapter.list()).slice(0, SCAN_FILES);
      const who = deps.who();
      const summary: Record<string, ItemSummary> = {};
      for (const entry of files) {
        const parsed = parseComments(await adapter.read(entry.path), entry.kind);
        const key = targetKey(entry);
        const mentions = mentionsFor(parsed.file, who.name, who.owner, deps.seen.get(key));
        summary[key] = { open: liveThreads(parsed.file).filter((thread) => thread.status === 'open').length, mentions: mentions.threads.length, fresh: mentions.fresh };
      }
      if (mine === epoch && JSON.stringify(summary) !== JSON.stringify(get().summary)) set({ summary });
    } catch { /* the next scan tries again */ }
  }

  async function drain(): Promise<void> {
    if (draining) return;
    draining = true;
    try {
      while (jobs.length) {
        const job = jobs.shift()!;
        const { target } = get();
        const adapter = deps.adapter();
        if (job.epoch !== epoch || !target || !adapter) { pending = pending.filter((op) => !job.ops.includes(op)); job.done(false); continue; }
        let ok = false;
        try {
          const result = await commitComments(adapter, target.kind, target.slug, job.ops, { wait: (attempt) => new Promise((resolve) => setTimeout(resolve, 40 * attempt + Math.random() * 60)) });
          if (job.slot && !result.refused.length) {
            const kept = deps.outbox!.list(job.slot);
            deps.outbox!.remove(job.slot, job.ops.filter((op) => !waits(op, result.file, kept)));
          }
          if (job.epoch === epoch) {
            lastText = result.text;
            base = result.file;
            ok = result.refused.length === 0;
            set({ error: ok ? null : result.refused[0]!.message, broken: null });
            if (!ok) deps.notify(result.refused[0]!.message);
          }
        } catch (error) {
          await loadServerMessages();
          // Only a refusal for good drops the copy: no network, a restart or a request cancelled by F5 keep it.
          const refused = error instanceof StorageRefused;
          if (refused && job.slot) deps.outbox!.remove(job.slot, job.ops);
          // The reason's technical detail goes after everything the person has to read.
          const [why, detail] = reason(error).split(DETAIL);
          // The browser's own words for "no answer" say nothing to the person.
          const said = error instanceof TypeError || error instanceof SyntaxError ? uiText("Não foi possível salvar o comentário.") : uiText("Não foi possível salvar o comentário: {0}", [why]);
          // What is kept may be a deletion: there is no text of theirs to clear then.
          const kept = job.ops.every((op) => op.op === 'delete')
            ? uiText("A exclusão fica guardada neste navegador e é enviada quando este item for aberto de novo; se alguém responder antes, ela é descartada.")
            : uiText("Ele fica guardado neste navegador e é enviado quando este item for aberto de novo, a menos que você apague o texto da caixa ou envie outro no lugar.");
          const sentence = error instanceof CommentError ? errorText(error)
            : refused || !job.slot ? said
            : `${said} ${kept}${
              // A Cloud guest is someone else to the host once the access lapses: the copy is not theirs to send then.
              deps.who().owner.startsWith('g:') ? ` ${uiText("Como convidado, isso vale só enquanto este acesso durar, no máximo 24 horas.")}` : ''}`;
          const message = detail === undefined || error instanceof CommentError ? sentence : `${sentence}${DETAIL}${detail}`;
          if (job.epoch === epoch) set({ error: message });
          deps.notify(message);
        }
        pending = pending.filter((op) => !job.ops.includes(op));
        if (job.epoch === epoch) show();
        job.done(ok);
      }
    } finally { draining = false; }
  }

  /** Applies the changes on screen now and writes them; resolves true when they are in the file. */
  function submit(ops: CommentOp[], replaces: readonly CommentOp[] = []): Promise<boolean> {
    const { target, broken } = get();
    const who = deps.who();
    if (!target || !deps.adapter()) return Promise.resolve(false);
    if (!who.canWrite) {
      deps.notify(uiText("Este link só permite ver os comentários."));
      return Promise.resolve(false);
    }
    if (broken) {
      deps.notify(uiText("{0} Corrija ou apague o arquivo em .arch/comments/ antes de comentar.", [broken]));
      return Promise.resolve(false);
    }
    try { ops.reduce(applyCommentOp, view()); }
    catch (error) {
      return loadServerMessages().then(() => {
        const message = reason(error);
        set({ error: message });
        deps.notify(message);
        return false;
      });
    }
    pending = [...pending, ...ops];
    const slot = deps.outbox?.slot(target) ?? null;
    if (slot) {
      deps.outbox!.remove(slot, replaces);
      deps.outbox!.add(slot, ops);
    }
    show();
    return new Promise((done) => {
      jobs.push({ ops, slot, done, epoch });
      void drain().then(() => poll());
    });
  }

  /**
   * Sends a new conversation or reply. The same words for the same place, after no answer, go under the same ids: they
   * may be in the file already, and are never written twice. Other words are another comment, which takes the place of
   * the kept copy and never edits what may have been published.
   */
  async function post(made: Posting, box = placeOf(made)): Promise<{ ok: boolean; op: Posting }> {
    const { target } = get();
    const slot = target ? deps.outbox?.slot(target) : null;
    const place = placeOf(made);
    const same = (op: CommentOp): op is Posting => isPosting(op) && placeOf(op) === place && written(op).text === written(made).text;
    const last = unsaved.get(box);
    const before = (slot ? deps.outbox!.list(slot) : []).find(same) ?? (last && same(last) ? last : undefined);
    const op = before ?? made;
    const sent = epoch;
    if (get().arrived[box] !== undefined) set({ arrived: Object.fromEntries(Object.entries(get().arrived).filter(([key]) => key !== box)) });
    const ok = await submit([op], !before && last && isPosting(last) && placeOf(last) === place ? [last] : []);
    if (ok) unsaved.delete(box);
    else if (sent === epoch) unsaved.set(box, op);
    return { ok, op };
  }

  const textOps = (text: string): { text: string; mentions: string[] } => ({ text, mentions: findMentions(text, deps.names?.() ?? []) });
  const message = (text: string): CommentMessage => {
    const who = deps.who();
    const mentions = textOps(text).mentions;
    return { id: deps.newId(), owner: who.owner, author: { name: who.name, color: who.color }, text, at: deps.now(), ...(mentions.length ? { mentions } : {}) };
  };
  const threadOf = (id: string) => get().file.threads.find((thread) => thread.id === id);
  const messageOf = (thread: CommentThread, id: string) => liveMessages(thread).find((entry) => entry.id === id);
  /** Only your own messages, unless you moderate. */
  const mayChange = (entry: CommentMessage | undefined) => !!entry && (entry.owner === deps.who().owner || deps.who().moderator);
  const refuse = (words: string) => { deps.notify(words); return Promise.resolve(false); };

  function attach(target: CommentTarget | null): void {
      stops.forEach((stop) => stop());
      stops = [];
      epoch++;
      base = emptyComments();
      lastText = null;
      pending = [];
      jobs = [];
      unsaved.clear();
      polling = false;
      resend = true;
      set({ ...initial(), summary: get().summary, filter: get().filter, target, seenAt: target ? deps.seen.get(targetKey(target)) : 0 });
      if (!target) return;
      void poll();
      void scan();
      stops.push(deps.every(deps.pollMs ?? POLL_MS, () => void poll()), deps.every(deps.scanMs ?? SCAN_MS, () => void scan()));
  }

  return {
    store,
    attach,
    refresh: poll,
    scan,
    detach: () => attach(null),

    setFilter: (filter: CommentsState['filter']) => set({ filter }),
    open: (id: string | null) => set({ active: id, draft: id ? null : get().draft }),
    startDraft: (anchor: CommentAnchor) => set({ draft: { anchor }, active: null, tool: false }),
    setTool: (tool: boolean) => set({ tool, draft: tool ? null : get().draft }),
    cancelDraft: () => set({ draft: null }),
    /** The person emptied a box: what it could not send is not sent later either. */
    discard(box: string): void {
      const op = unsaved.get(box);
      const { target } = get();
      if (!op || !target) return;
      unsaved.delete(box);
      const slot = deps.outbox?.slot(target);
      if (slot) deps.outbox!.remove(slot, [op]);
    },
    /** The person looked at the comments: what mentions them is no longer new. */
    markSeen(): void {
      const { target } = get();
      if (!target) return;
      const at = deps.now();
      deps.seen.set(targetKey(target), at);
      set({ seenAt: at });
    },

    async createThread(anchor: CommentAnchor, text: string, box?: string): Promise<boolean> {
      const id = deps.newId();
      const { ok, op } = await post({ op: 'thread', thread: newThread({ id, anchor, message: message(text) }) }, box);
      if (ok && op.op === 'thread') set({ draft: null, active: op.thread.id });
      return ok;
    },
    reply(threadId: string, text: string, box?: string): Promise<boolean> {
      const thread = threadOf(threadId);
      if (!thread || thread.deleted !== undefined) return refuse(uiText("Esta conversa não existe mais."));
      return post({ op: 'reply', thread: threadId, message: message(text) }, box).then((sent) => sent.ok);
    },
    async edit(threadId: string, messageId: string, text: string, box = `edit:${messageId}`): Promise<boolean> {
      const thread = threadOf(threadId);
      const entry = thread && messageOf(thread, messageId);
      if (!thread || !mayChange(entry)) return refuse(uiText("Só dá para editar os próprios comentários."));
      const { text: clean, mentions } = textOps(text);
      const op: CommentOp = { op: 'edit', thread: threadId, message: messageId, text: clean, mentions, at: Math.max(deps.now(), (entry!.edited ?? 0) + 1) };
      const last = unsaved.get(box);
      const sent = epoch;
      const ok = await submit([op], last ? [last] : []);
      if (ok) unsaved.delete(box);
      else if (sent === epoch) unsaved.set(box, op);
      return ok;
    },
    remove(threadId: string, messageId: string): Promise<boolean> {
      const thread = threadOf(threadId);
      if (!thread || !mayChange(messageOf(thread, messageId))) return refuse(uiText("Só dá para excluir os próprios comentários."));
      return submit([{ op: 'remove', thread: threadId, message: messageId, at: deps.now() }]);
    },
    setStatus(threadId: string, status: 'open' | 'resolved'): Promise<boolean> {
      const who = deps.who();
      if (!threadOf(threadId)) return refuse(uiText("Esta conversa não existe mais."));
      return submit([{ op: 'status', thread: threadId, status, by: { name: who.name, color: who.color }, at: deps.now() }]);
    },
    deleteThread(threadId: string): Promise<boolean> {
      const thread = threadOf(threadId);
      if (!thread || (thread.by !== deps.who().owner && !deps.who().moderator)) return refuse(uiText("Só quem começou a conversa pode excluí-la."));
      return submit([{ op: 'delete', thread: threadId, at: deps.now(), seen: thread.messages.map((entry) => entry.id) }]);
    },
  };
}

export type CommentsStore = ReturnType<typeof createCommentsStore>;

/** The kind and slug of a comments path, for a caller that has the path. */
export const targetOfPath = (path: string): CommentTarget | null => parseCommentsPath(path);
