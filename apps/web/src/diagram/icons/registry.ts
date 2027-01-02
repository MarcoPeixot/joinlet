import genericKeys from './lucide-keys.json';
const knownGeneric=new Set(genericKeys);
import coreBrands from './simple-core.json';
import coreGeneric from './lucide-core.json';
import type { IconifyJSON } from '@iconify-json/logos';
import { own } from '@strukt/core';
import type { Theme } from '../../ui/theme';
import { legibleBrandColor, logoPlate } from '../palette';

export interface IconDef {
  viewBox: string;
  body: string;
  darkBody?: string;
  /** stroke = lucide line glyph, fill = single-color brand mark, color = multicolor logo (paints itself). */
  mode: 'stroke' | 'fill' | 'color';
  color?: string;
  /** The theme on whose card the mark hardly shows: there it gets a plate (`logoPlate`). */
  faint?: Theme;
}

type IconNode = [string, Record<string, string | number>][];

/**
 * Eraser-style names → concrete icons. `lucide:` = generic glyphs (ISC), `si:` = simple-icons brands (CC0),
 * `logos:` = colored logos from @iconify-json/logos (CC0) — AWS/GCP/Azure service icons and the brands the
 * others lack, from the committed subset `logos-subset.json` (`scripts/build-logos-subset.ts`).
 */
export const ALIASES: Record<string, string> = {
  bitcoin: 'si:bitcoin',
  api: 'lucide:plug',
  gateway: 'lucide:door-open',
  queue: 'lucide:list-ordered',
  cache: 'lucide:zap',
  db: 'lucide:database',
  storage: 'lucide:hard-drive',
  bucket: 'lucide:archive',
  document: 'lucide:file-text',
  function: 'lucide:square-function',
  client: 'lucide:monitor-smartphone',
  browser: 'lucide:globe',
  web: 'lucide:globe',
  mobile: 'lucide:smartphone',
  cdn: 'lucide:globe',
  dns: 'lucide:globe',
  'load-balancer': 'lucide:split',
  loadbalancer: 'lucide:split',
  auth: 'lucide:shield-check',
  security: 'lucide:shield',
  email: 'lucide:mail',
  notification: 'lucide:bell',
  worker: 'lucide:cog',
  scheduler: 'lucide:clock',
  analytics: 'lucide:chart-bar',
  ai: 'lucide:sparkles',
  llm: 'lucide:sparkles',
  kafka: 'si:apachekafka',
  postgres: 'si:postgresql',
  mongo: 'si:mongodb',
  k8s: 'si:kubernetes',
  gcp: 'logos:google-cloud',
  'google-cloud': 'logos:google-cloud',
  'aws-simple-storage-service': 'logos:aws-s3',
  node: 'si:nodedotjs',
  nodejs: 'si:nodedotjs',
  next: 'si:nextdotjs',
  nextjs: 'si:nextdotjs',
};

const PROVIDER_FALLBACK: [string, string][] = [
  ['aws-', 'logos:aws'],
  ['azure-', 'logos:microsoft-azure'],
  ['gcp-', 'logos:google-cloud'],
  ['k8s-', 'si:kubernetes'],
];

const cache = new Map<string, IconDef | null>();

/**
 * A file of icons, downloaded once, when first needed. The browser keeps one that failed for as long as the page is
 * open, so the next try asks for it at another address (in Safari a new `#` is not enough, and the error does not say
 * which file it was: the address comes from the code that asks for it).
 */
function file<T>(load: () => Promise<T>): () => Promise<T> {
  let loading: Promise<T> | undefined, ask = load;
  const again = () => {
    const path = /\bimport\(["'`](.+?)["'`]\)/.exec(String(load))?.[1];
    if (!path) return load();
    const url = new URL(path, import.meta.url);
    url.searchParams.set('t', String(Date.now())); // What Vite itself calls a newer copy of a file.
    // The last step is what each `load` below takes from its file.
    return import(/* @vite-ignore */ url.href).then((mod) => mod.default ?? mod.icons ?? mod);
  };
  return () => loading ??= ask().catch((error: unknown) => {
    loading = undefined;
    ask = again;
    throw error;
  });
}

type SimpleBrand = { path: string; hex: string; faint?: string };
type CloudIconSet = Record<string, { viewBox: string; body: string; darkBody?: string }>;

const lucide = file(() => import('lucide').then((mod) => mod.icons as unknown as Record<string, IconNode>));
/** The brands the app references (`scripts/build-icon-subset.ts`), a few hundred KB instead of the whole package. */
const simpleSubset = file(() => import('./simple-subset.json').then((mod) => mod.default as Record<string, SimpleBrand>));
/** The whole simple-icons package, only for a brand outside the subset. */
const simple = file(() => import('simple-icons') as unknown as Promise<Record<string, SimpleBrand>>);
const logos = file(() => import('./logos-subset.json').then((mod) => mod.default as IconifyJSON));
const specialist = file(() => import('./specialist-icons.json').then((mod) => mod.default));
const iconNames = file(() => import('./iconNames'));
const clouds = {
  aws: file<CloudIconSet>(() => import('./cloud/aws.json').then((mod) => mod.default)),
  azure: file<CloudIconSet>(() => import('./cloud/azure.json').then((mod) => mod.default)),
  gcp: file<CloudIconSet>(() => import('./cloud/gcp.json').then((mod) => mod.default)),
};

/** Asks now for the files most icons come from. */
export const askForIcons = () => { for (const load of [lucide, simpleSubset]) void load().catch(() => {}); };

export const iconKey = (name: string) => name.trim().toLowerCase();
/** A name as simple-icons writes a slug: `C++` → `cplusplus`, `Météo-France` → `meteofrance`. */
export const plainName = (name: string) =>
  name.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/\+/g, 'plus').replace(/#/g, 'sharp').replace(/[^a-z0-9]/g, '');

/** The PascalCase keys lucide names resolve through (deprecated aliases included), for the picker's catalog. */
export async function lucideKeys(): Promise<string[]> {
  return Object.keys(await lucide());
}

const escapeAttr = (value: string | number) => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const pascal = (name: string) =>
  name
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');

function lineIcon(node: IconNode): IconDef {
  const body = node
    .map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${escapeAttr(v)}"`).join(' ')}/>`)
    .join('');
  return { viewBox: '0 0 24 24', body, mode: 'stroke' };
}

/** Drawn for a name the library does not have: the space of an icon is never left empty. */
export const UNKNOWN_ICON = lineIcon(coreGeneric.CircleHelp as unknown as IconNode);

async function fromLucide(name: string): Promise<IconDef | null> {
  if(!knownGeneric.has(pascal(name)))return null;
  const node = own(coreGeneric as unknown as Record<string,IconNode>,pascal(name)) ?? own(await lucide(), pascal(name));
  return node ? lineIcon(node) : null;
}

async function fromSimple(slug: string): Promise<IconDef | null> {
  const icon = own(coreBrands as Record<string,SimpleBrand>,slug) ?? own(await simpleSubset(), slug) ?? await outsideSubset(slug);
  if (!icon) return null;
  return { viewBox: '0 0 24 24', body: `<path d="${escapeAttr(icon.path)}"/>`, mode: 'fill', color: `#${icon.hex}`, ...(icon.faint ? { faint: icon.faint as Theme } : {}) };
}

async function outsideSubset(slug: string): Promise<SimpleBrand | undefined> {
  const { isBrand, faintOn } = await iconNames();
  const icon = isBrand(slug) ? own(await simple(), `si${pascal(slug)}`) : undefined;
  return icon && { ...icon, faint: faintOn(slug) };
}

/**
 * Upstream logos reuse ids for different gradients (`SVGeyciVcvH` in aws-ec2 and aws-lambda); ids are global in
 * a page or an exported SVG, so two logos would paint with whichever definition comes first. Scope them per icon.
 */
const scopeIds = (body: string, scope: string) =>
  body
    .replace(/ id="([^"]+)"/g, ` id="${scope}$1"`)
    .replace(/url\(#([^)]+)\)/g, `url(#${scope}$1)`)
    .replace(/href="#([^"]+)"/g, `href="#${scope}$1"`);

/** Multicolor logos the dark card swallows: the letters of AWS, the thin red of Oracle. Every other one was measured and shows. */
const FAINT_LOGOS = new Set(['aws', 'oracle']);

/** Prefers the square mark (`slack-icon`) over the wordmark (`slack`). */
async function fromLogos(name: string): Promise<IconDef | null> {
  const set = await logos();
  const alias = set.aliases && own(set.aliases, name);
  const key = [`${name}-icon`, name, alias?.parent].find((k) => k !== undefined && Object.hasOwn(set.icons, k));
  if (!key) return null;
  const icon = set.icons[key]!;
  const w = icon.width ?? set.width ?? 16;
  const h = icon.height ?? set.height ?? 16;
  return { viewBox: `${icon.left ?? 0} ${icon.top ?? 0} ${w} ${h}`, body: scopeIds(icon.body, `logos-${key}-`), mode: 'color', ...(FAINT_LOGOS.has(key) ? { faint: 'dark' as const } : {}) };
}

async function fromCloud(provider: keyof typeof clouds, name: string): Promise<IconDef | null> {
  const icon = own(await clouds[provider](), name);
  return icon ? {
    viewBox: icon.viewBox,
    body: scopeIds(icon.body, `cloud-${provider}-${name}-`),
    ...(icon.darkBody ? { darkBody: scopeIds(icon.darkBody, `cloud-${provider}-${name}-dark-`) } : {}),
    mode: 'color',
  } : null;
}

async function resolve(key: string): Promise<IconDef | null> {
  const target = own(ALIASES, key) ?? key;
  if (target.startsWith('domain:')) {
    const icon = (await specialist()).find(entry => entry.name === target);
    return icon ? { viewBox: '0 0 24 24', body: icon.body, mode: 'stroke' } : null;
  }
  if (target.startsWith('lucide:')) return fromLucide(target.slice('lucide:'.length));
  if (target.startsWith('si:')) return fromSimple(target.slice('si:'.length));
  if (target.startsWith('logos:')) return fromLogos(target.slice('logos:'.length));
  const cloud = /^(aws|azure|gcp):(.+)$/.exec(target);
  if (cloud) return fromCloud(cloud[1] as keyof typeof clouds, cloud[2]!);
  const direct = (await fromLucide(key)) ?? (await fromSimple(plainName(key))) ?? (await fromLogos(key));
  if (direct) return direct;
  const other = PROVIDER_FALLBACK.find(([prefix]) => key.startsWith(prefix))?.[1] ?? (await iconNames()).iconNamed(key);
  return other ? resolve(other) : null;
}

export async function loadIcon(name: string): Promise<IconDef | null> {
  const key = iconKey(name);
  if (!key) return null;
  if (cache.has(key)) return cache.get(key)!;
  const icon = await resolve(key);
  cache.set(key, icon);
  return icon;
}

/** Everyone whose file did not download asks again together: one clock, however many icons are on screen. */
const late = new Set<() => void>();
let round: ReturnType<typeof setTimeout> | undefined;

/** Loads what the screen draws with icons. While a file of them does not download, asks again every 5 s. Returns how to stop. */
export function untilDrawn<T>(load: () => Promise<T>, draw: (value: T) => void, waiting?: () => void): () => void {
  let stopped = false;
  const ask = () => void load().then((value) => { if (!stopped) draw(value); }, () => {
    if (stopped) return;
    waiting?.();
    late.add(ask);
    round ??= setTimeout(() => {
      round = undefined;
      const all = [...late];
      late.clear();
      for (const again of all) again();
    }, 5000);
  });
  ask();
  return () => { stopped = true; late.delete(ask); };
}

/** Synchronous cache read: undefined = not loaded yet, null = unknown icon. */
export function peekIcon(name: string): IconDef | null | undefined {
  const key = iconKey(name);
  return key ? cache.get(key) : null;
}

/** How far the plate of a logo goes past it, on the canvas and in the exported image. */
export const plateEdge = (size: number) => Math.round(size * 0.15);

/**
 * An icon as a nested `<svg>`; with `theme`, a brand mark that would vanish on it is painted with `color` instead, or gets
 * a plate behind it (`on`: the colored surface it sits on, if any).
 */
export function iconSvg(icon: IconDef, x: number, y: number, size: number, color: string, theme?: Theme, on?: string): string {
  const brand = icon.color && theme ? legibleBrandColor(icon.color, theme) : icon.color;
  const paint =
    icon.mode === 'color'
      ? ''
      : icon.mode === 'fill'
        ? ` fill="${brand ?? color}"`
        : ` fill="none" stroke="${color}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"`;
  const body = theme === 'dark' && icon.darkBody ? icon.darkBody : icon.body;
  const plate = theme && logoPlate(icon, theme, on), edge = plateEdge(size);
  const behind = plate ? `<rect x="${x - edge}" y="${y - edge}" width="${size + 2 * edge}" height="${size + 2 * edge}" rx="${edge + 3}" fill="${plate}"/>` : '';
  return `${behind}<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="${icon.viewBox}"${paint}>${body}</svg>`;
}
