import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

/** Browser stand-in for `createHash('sha256')`, all the repository analysis uses from node:crypto. */
export function createHash(_algorithm: 'sha256') {
  let text = '';
  const hash = {
    update(part: string) { text += part; return hash; },
    digest(_encoding: 'hex') { return bytesToHex(sha256(text)); },
  };
  return hash;
}
