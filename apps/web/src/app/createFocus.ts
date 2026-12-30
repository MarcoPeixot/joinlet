import type { ItemKind } from '@strukt/workspace';
import { uiText } from '../i18n';
import { workspace } from '../workspace/appWorkspace';

/**
 * Where the keys go between asking for a new item and seeing it. An off-screen textarea takes them natively (accents,
 * composition, Enter, paste), so none reaches the item that is still on screen or the canvas shortcuts. A document
 * gets the text when its editor opens (`takeTyping`); a diagram or sketch drops it and takes the focus.
 * Plain DOM so that the focus moves in the same task as the key that asked for the item.
 */
interface Pending {
  kind: ItemKind;
  box: HTMLTextAreaElement;
  /** What holds the focus for now: the box, then the board. */
  target: HTMLElement;
  /** The person clicked or tabbed elsewhere. */
  left: boolean;
  /** Documents already there: only an editor of another one is the new document's. */
  known: Set<string>;
  source: unknown;
  stop(): void;
  composing: boolean;
  waiting?: () => void;
  timer?: ReturnType<typeof setTimeout>;
}
let pending: Pending | null = null;

/** How long a created document may take to show its editor before the text is handed back on screen. */
const EDITOR_WAIT_MS = 20_000;
const SETTLE_MS = 600;

const takesText = (el: Element | null) => !!el && (el.matches('input, textarea, select') || (el as HTMLElement).isContentEditable);
/** A dialog keeps its own focus, and a field the person is in keeps theirs. */
const busy = (el: Element | null) => takesText(el) || !!el?.closest('[role="dialog"], [role="menu"]');

function begin(kind: ItemKind): Pending {
  // A second creation before the first one opened: that text goes back to the person, not away.
  if (pending) giveBack(pending);
  const box = document.createElement('textarea');
  box.setAttribute('aria-label', uiText("Abrindo o novo item. Pode começar a digitar."));
  box.className = 'sr-only';
  document.body.append(box);
  const { data, source } = workspace.store.getState();
  // A click or Tab is the person going somewhere else: the focus is theirs from then on.
  const leave = (event: Event) => { if (event.type === 'pointerdown' || (event as KeyboardEvent).key === 'Tab') own.left = true; };
  // A closing menu gives the focus back to its button.
  const keep = (event: FocusEvent) => { if (!own.left && !own.target.contains(event.target as Node) && !busy(event.target as Element)) own.target.focus({ preventScroll: true }); };
  window.addEventListener('pointerdown', leave, true);
  window.addEventListener('keydown', leave, true);
  document.addEventListener('focusin', keep);
  const own: Pending = {
    kind, box, target: box, left: false, source, composing: false,
    known: new Set(data?.manifest.docs.map((doc) => doc.slug)),
    stop: () => {
      window.removeEventListener('pointerdown', leave, true);
      window.removeEventListener('keydown', leave, true);
      document.removeEventListener('focusin', keep);
    },
  };
  box.addEventListener('compositionstart', () => { own.composing = true; });
  box.addEventListener('compositionend', () => { own.composing = false; setTimeout(() => own.waiting?.()); });
  // At once, from the name field that asked; and again once the menu or dialog that asked has let go of the focus.
  box.focus({ preventScroll: true });
  setTimeout(() => { if (pending === own && !own.left && !takesText(document.activeElement)) box.focus({ preventScroll: true }); });
  return pending = own;
}

/** Whether the new item may take the focus: not from someone who went elsewhere, typing or in a dialog. */
const free = (own: Pending) => !own.left && (document.activeElement === own.box || !busy(document.activeElement));

function end(own: Pending): void {
  own.stop();
  clearTimeout(own.timer);
  own.box.remove();
  if (pending === own) pending = null;
}

/** The item did not open: what was typed stays on screen until the person has taken it. */
function giveBack(own: Pending): void {
  if (pending !== own) return;
  const text = own.box.value;
  end(own);
  if (own.kind !== 'doc' || !text) return;
  const card = document.createElement('div');
  card.setAttribute('role', 'alertdialog');
  card.setAttribute('aria-label', uiText("Texto digitado"));
  card.className = 'sk-float fixed bottom-20 left-1/2 z-50 flex w-[min(560px,92vw)] -translate-x-1/2 flex-col gap-2 p-3 text-caption text-ink';
  const message = document.createElement('p');
  message.textContent = uiText("O documento não abriu. O que você digitou está aqui: copie antes de fechar.");
  const area = document.createElement('textarea');
  area.readOnly = true;
  area.rows = 5;
  area.value = text;
  area.setAttribute('aria-label', uiText("Texto digitado"));
  area.className = 'w-full rounded-control border border-line bg-panel-2 p-2 font-mono';
  area.onfocus = () => area.select();
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = uiText("Fechar");
  close.className = 'self-end rounded-control border border-line-strong px-3 py-1 hover:bg-panel-2';
  close.onclick = () => card.remove();
  card.append(message, area, close);
  document.body.append(card);
}

/** Called by a document editor once it is on screen. `insert` puts the text at the cursor and, with `focus`, focuses it. */
export function takeTyping(slug: string, insert: (text: string, focus: boolean) => void): void {
  const own = pending;
  if (!own || own.kind !== 'doc' || own.known.has(slug) || own.source !== workspace.store.getState().source) return;
  // An accent or IME word half typed finishes in the box first.
  if (own.composing) { own.waiting = () => takeTyping(slug, insert); return; }
  const text = own.box.value;
  const focus = free(own);
  end(own);
  insert(text, focus);
}

function focusBoard(own: Pending): void {
  const selector = own.kind === 'sketch' ? '.excalidraw' : '.react-flow';
  const group = '[data-editor-group][data-focused="true"] ';
  const until = Date.now() + EDITOR_WAIT_MS;
  const look = () => {
    if (pending !== own) return;
    const board = document.querySelector<HTMLElement>(group + selector) ?? document.querySelector<HTMLElement>(selector);
    if (!board) { if (Date.now() < until) own.timer = setTimeout(look, 50); else end(own); return; }
    if (!free(own)) { end(own); return; }
    if (!board.hasAttribute('tabindex')) board.tabIndex = -1;
    if (own.kind === 'diagram') board.setAttribute('aria-label', uiText("Quadro do diagrama"));
    own.target = board;
    board.focus({ preventScroll: true });
    own.box.remove();
    // A dialog or menu still closing gives the focus back to what opened it: the board stays ours for that long.
    own.timer = setTimeout(() => end(own), SETTLE_MS);
  };
  // Two frames: the new item is rendered over the previous one.
  requestAnimationFrame(() => requestAnimationFrame(look));
}

/** Runs a creation the person asked for, leaving the cursor in the new item. */
export async function createFocused<T>(kind: ItemKind, create: () => Promise<T>): Promise<T> {
  // A touch screen does not open its keyboard by itself.
  if (typeof document === 'undefined' || window.matchMedia?.('(pointer: coarse)').matches) return create();
  const own = begin(kind);
  let result: T;
  try {
    result = await create();
  } catch (error) {
    giveBack(own);
    throw error;
  }
  if (pending !== own) return result;
  if (result === false) giveBack(own);
  else if (kind === 'doc') own.timer = setTimeout(() => giveBack(own), EDITOR_WAIT_MS);
  else focusBoard(own);
  return result;
}
