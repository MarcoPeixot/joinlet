import { ALIASES } from './registry';

/** Names offered while writing one. Apart from the registry: only the code panel and the icon picker need them. */
export const ICON_SUGGESTIONS = [
  ...Object.keys(ALIASES),
  'server', 'database', 'user', 'users', 'globe', 'shield', 'lock', 'key', 'cloud', 'box', 'layers', 'cpu',
  'redis', 'postgresql', 'mysql', 'mongodb', 'docker', 'kubernetes', 'nginx', 'react', 'graphql', 'rabbitmq',
  'elasticsearch', 'stripe', 'github', 'slack', 'python', 'go',
  'aws-ec2', 'aws-lambda', 'aws-s3', 'aws-rds', 'aws-api-gateway', 'aws-dynamodb', 'aws-sqs', 'aws-sns',
  'microsoft-azure', 'terraform',
].sort();
