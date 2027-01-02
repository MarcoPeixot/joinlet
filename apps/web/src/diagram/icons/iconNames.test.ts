import { REPOSITORY_TECHNOLOGIES } from '@strukt/workspace/repository-technologies';
import { describe, expect, it, vi } from 'vitest';
import { NICKNAMES } from './iconNames';
import { loadIcon } from './registry';
import index from './simple-index.json';

describe('icon names as people write them', () => {
  it.each([
    ['rails', 'si:rubyonrails'],
    ['Ruby on Rails', 'si:rubyonrails'],
    ['node.js', 'si:nodedotjs'],
    ['.NET', 'si:dotnet'],
    ['C++', 'si:cplusplus'],
    ['C#', 'si:dotnet'],
    ['socket-io', 'si:socketdotio'],
    ['Weights & Biases', 'si:weightsandbiases'],
    ['vue', 'si:vuedotjs'],
    ['vue.js', 'si:vuedotjs'],
    ['React.js', 'si:react'],
    ['expressjs', 'si:express'],
    ['cassandra', 'si:apachecassandra'],
    ['tomcat', 'si:apachetomcat'],
    ['Apache Arrow', 'si:apachearrow'],
    ['java', 'si:openjdk'],
    ['Pub/Sub', 'si:googlepubsub'],
    ['s3', 'logos:aws-s3'],
    ['google+', 'si:google'],
    ['Apple TV+', 'si:appletv'],
  ])('%s is %s', async (written, name) => {
    expect(await loadIcon(written)).toEqual(await loadIcon(name));
    expect(await loadIcon(written)).not.toBeNull();
  });

  it('answers to the title of every brand, and to an Apache project without "Apache" unless that is a common word', async () => {
    const lost: string[] = [];
    for (const title of index.map((brand) => brand[1]!).flatMap((title) => [title, title.replace(/^Apache (?=.)/, '')])) if (!(await loadIcon(title))) lost.push(title);
    expect(lost).toEqual(['Ant', 'Arrow', 'Storm']);
  });

  it('answers to the technologies a repository scan names', async () => {
    for (const { id, name } of REPOSITORY_TECHNOLOGIES) for (const written of [id, name]) expect(await loadIcon(written), written).not.toBeNull();
  });

  it('has no nickname that means something else already, or that leads nowhere', async () => {
    for (const [nickname, name] of Object.entries(NICKNAMES)) {
      expect(await loadIcon(name), name).not.toBeNull();
      expect(await loadIcon(nickname), nickname).toEqual(await loadIcon(name));
    }
  });

  it('leaves a generic word, or a name without letters, unknown: it is nobody’s logo', async () => {
    for (const written of ['frontend', 'proxy', 'workers', 'pages', 'docs', 'messages', 'chart', 'notepad', 'net', 'Env', 'arrow', 'ant', 'storm', 'R#', '🚀', '--', ' ', 'constructor']) expect(await loadIcon(written), written).toBeNull();
  });

  it('finds a library by its name with "js", and does not take another one for the brand before it', async () => {
    for (const library of ['React', 'Express', 'Nuxt', 'Angular', 'Svelte', 'D3', 'Mongoose', 'Tailwind', 'TensorFlow']) for (const written of [`${library}.js`, `${library}JS`]) expect(await loadIcon(written), written).toEqual(await loadIcon(library));
    for (const written of ['airbrake-js', 'airtable.js', 'Asciidoctor.js', 'Auth0.js', 'AureliaJS', 'BiomeJS', 'BitcoinJS', 'CapacitorJS', 'CesiumJS', 'ClerkJS', 'clickhouse-js', 'CodeMirrorJS',
      'contentful.js', 'Cucumber.js', 'dgraph-js', 'ECharts.js', 'Elasticsearch.js', 'elevenlabs-js', 'EthereumJS', 'FFmpeg.js', 'firebase-js', 'huggingface.js', 'ImmerJS', 'Inertia.js', 'KafkaJS',
      'keycloak-js', 'KeystoneJS', 'LangChain.js', 'LangGraph.js', 'Less.js', 'Mailgun.js', 'Mapbox.js', 'MapillaryJS', 'minio-js', 'misskey-js', 'mixpanel-js', 'MQTT.js', 'nats.js', 'npmjs',
      'ollama-js', 'ONNX.js', 'OpenCV.js', 'opentelemetry-js', 'paypal-js', 'PinoJS', 'Polkadot.js', 'PostCSS.js', 'posthog-js', 'pusher-js', 'Redis.js', 'rollbar.js', 'sass.js', 'sentry-js', 'SharpJS',
      'supabase-js', 'surrealdb.js', 'swagger-js', 'VuetifyJS']) {
      expect(await loadIcon(written), written).not.toBeNull();
      expect(await loadIcon(written), written).toEqual(await loadIcon(written.replace(/[.-]?js$/i, '')));
    }
    for (const written of ['GoJS', 'CJS', 'xjs', 'r.js', 'net.js', 'ArrowJS', 'CanvasJS', 'ElkJS', 'Glide.js', 'ShellJS', 'Tether.js', 'Velocity.js']) expect(await loadIcon(written), written).toBeNull();
  });

  it('draws a nickname, and gives up on an unknown name, without downloading the whole brand package', async () => {
    vi.resetModules();
    vi.doMock('simple-icons', () => { throw new Error('~5 MB'); });
    const fresh = await import('./registry');
    for (const nickname of Object.keys(NICKNAMES)) expect(await fresh.loadIcon(nickname), `${nickname}: run \`bun scripts/build-icon-subset.ts\``).not.toBeNull();
    expect(await fresh.loadIcon('no-such-icon')).toBeNull();
    vi.doUnmock('simple-icons');
  });
});
