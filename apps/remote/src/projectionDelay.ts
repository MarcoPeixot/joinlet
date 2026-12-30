/** A Cloud write is a SQLite row, so "Salvo" can come within 2 s; a GitHub write is a commit on the person's branch. */
export const projectionDelay = (repo: string): number => repo.startsWith('cloud:') ? 1000 : 2500;
