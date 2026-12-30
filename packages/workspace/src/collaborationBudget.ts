import { CollaborationRefusal } from './collaborationSanitize';

/** The host has no memory left for this room (or for its growth). Not a refused edit: the client keeps it and retries. */
export class CollaborationBusy extends CollaborationRefusal {}

interface Pool {
  /** Weight (about the bytes of the files) of every room of the pool open at once, and of one owner's. */
  total: number;
  perOwner: number;
}

/** The pool is the one for large rooms; `small` is the reserve that rooms up to `SMALL_ROOM` live in. */
export interface RoomLimits extends Pool {
  /** Who pays for a room of this scope. */
  owner(scope: string): string;
  small: Pool;
}

/** A diagram of about 500 nodes, or any document. What others open never keeps one of these out. */
export const SMALL_ROOM = 100_000;

/**
 * Measured on the server: a diagram room holds up to 180 times its file bytes. With the headroom for growth the two
 * pools add up to about 8 MB of weight, under the 9 MB a 2 GB container was seen to stand.
 */
export const ROOM_LIMITS = { total: 5_000_000, perOwner: 3_000_000, small: { total: 1_500_000, perOwner: 400_000 } };

const OWNER_FULL = 'Há diagramas grandes demais abertos nesta conta. Feche alguns: este abre sozinho quando houver espaço. Nada foi perdido. / Too many large diagrams are open on this account. Close some: this one opens by itself once there is room. Nothing was lost.';
const SERVER_FULL = 'O servidor está sem espaço para abrir este item agora. Ele abre sozinho quando houver espaço. Nada foi perdido. / The server has no room to open this item right now. It opens by itself once there is room. Nothing was lost.';

/** Text costs far less memory than the records of a diagram; every room costs something. */
export const roomWeight = (files: Record<string, string | null>, text: boolean): number => {
  const bytes = Object.values(files).reduce((sum, file) => sum + (file ? Buffer.byteLength(file) : 0), 0);
  return Math.max(1_000, text ? bytes / 10 : bytes);
};

export function createRoomBudget(limits: RoomLimits) {
  const rooms = new Map<string, { owner: string; weight: number }>();
  return {
    /**
     * Records what `name` weighs, or throws. Small and large rooms are counted apart. A room that is opening never
     * passes either limit of its pool; one already open may grow a little past them, so that whoever is editing is
     * seldom the one refused. An owner's only room of a pool (and the server's only one) is always taken: no limit
     * here may make the largest diagram impossible to open.
     */
    take(name: string, scope: string, weight: number, growing = false): void {
      const owner = rooms.get(name)?.owner ?? limits.owner(scope);
      const small = weight <= SMALL_ROOM, pool = small ? limits.small : limits;
      let mine = 0, all = 0;
      for (const [other, room] of rooms) {
        if (other === name || (room.weight <= SMALL_ROOM) !== small) continue;
        all += room.weight;
        if (room.owner === owner) mine += room.weight;
      }
      if (!growing || weight > (rooms.get(name)?.weight ?? 0)) {
        if (mine && mine + weight > pool.perOwner * (growing ? 1.5 : 1)) throw new CollaborationBusy(OWNER_FULL);
        if (all && all + weight > pool.total * (growing ? 1.25 : 1)) throw new CollaborationBusy(SERVER_FULL);
      }
      rooms.set(name, { owner, weight });
    },
    free(name: string): void { rooms.delete(name); },
  };
}
