import { own } from '@strukt/core';
import { plainName } from './registry';
import index from './simple-index.json';

/**
 * Short names, without punctuation, of icons the library has under another one. Only names that mean one product:
 * a generic word (`proxy`, `workers`) stays unknown instead of becoming somebody's logo.
 * After a change, run `bun scripts/build-icon-subset.ts`.
 */
export const NICKNAMES: Record<string, string> = {
  apollo: 'si:apollographql',
  aspnet: 'si:dotnet',
  bash: 'si:gnubash',
  cpp: 'si:cplusplus',
  csharp: 'si:dotnet',
  css3: 'si:css',
  golang: 'si:go',
  java: 'si:openjdk',
  materialui: 'si:mui',
  nest: 'si:nestjs',
  radix: 'si:radixui',
  rails: 'si:rubyonrails',
  reactnative: 'si:react',
  tailwind: 'si:tailwindcss',
  vue: 'si:vuedotjs',

  cockroach: 'si:cockroachlabs',
  cockroachdb: 'si:cockroachlabs',
  influx: 'si:influxdb',
  scylla: 'si:scylladb',
  timescaledb: 'si:timescale',

  argocd: 'si:argo',
  dockercompose: 'si:docker',
  envoy: 'si:envoyproxy',
  gitlabci: 'si:gitlab',
  hashicorpvault: 'si:vault',
  juniper: 'si:junipernetworks',
  jwt: 'si:jsonwebtokens',
  mosquitto: 'si:eclipsemosquitto',
  nats: 'si:natsdotio',
  openapi: 'si:openapiinitiative',
  openshift: 'si:redhatopenshift',
  sonarqube: 'si:sonarqubeserver',
  traefik: 'si:traefikproxy',

  copilot: 'si:githubcopilot',
  gemini: 'si:googlegemini',
  mcp: 'si:modelcontextprotocol',
  mistral: 'si:mistralai',
  rstudio: 'si:rstudioide',
  chrome: 'si:googlechrome',
  godot: 'si:godotengine',

  athena: 'logos:aws-athena',
  aurora: 'logos:aws-aurora',
  cloudfront: 'logos:aws-cloudfront',
  cloudwatch: 'logos:aws-cloudwatch',
  cognito: 'logos:aws-cognito',
  dynamodb: 'logos:aws-dynamodb',
  ec2: 'logos:aws-ec2',
  ecs: 'logos:aws-ecs',
  eks: 'logos:aws-eks',
  elasticache: 'logos:aws-elasticache',
  eventbridge: 'logos:aws-eventbridge',
  fargate: 'logos:aws-fargate',
  kinesis: 'logos:aws-kinesis',
  rds: 'logos:aws-rds',
  redshift: 'logos:aws-redshift',
  route53: 'logos:aws-route53',
  s3: 'logos:aws-s3',
  sns: 'logos:aws-sns',
  sqs: 'logos:aws-sqs',
  stepfunctions: 'logos:aws-step-functions',

  alibaba: 'si:alibabacloud',
  bigquery: 'si:googlebigquery',
  bigtable: 'si:googlebigtable',
  cloudrun: 'gcp:cloud-run',
  cloudstorage: 'si:googlecloudstorage',
  cosmosdb: 'azure:azure-cosmos-db',
  dataflow: 'si:googledataflow',
  dataproc: 'si:googledataproc',
  firestore: 'gcp:firestore',
  pubsub: 'si:googlepubsub',
  spanner: 'si:googlecloudspanner',
  yandex: 'si:yandexcloud',
};

const brands = index as [slug: string, title: string][];
const slugs = new Set(brands.map(([slug]) => slug));
/** A title always beats an Apache project called without "Apache" (`airflow`). */
const titles = new Map([...brands.map(([slug, title]) => [plainName(title).replace(/^apache/, ''), slug] as const), ...brands.map(([slug, title]) => [plainName(title), slug] as const)]);

export const isBrand = (slug: string): boolean => slugs.has(slug);

/** The name the registry resolves for one it does not: a brand's title, punctuation and a final "js" aside, or a nickname. */
export function iconNamed(written: string): string | undefined {
  const name = plainName(written);
  for (const key of [name, name.replace(/js$/, '')]) {
    const slug = key && titles.get(key);
    const found = own(NICKNAMES, key) ?? (slug ? `si:${slug}` : undefined);
    if (found) return found;
  }
  return undefined;
}
