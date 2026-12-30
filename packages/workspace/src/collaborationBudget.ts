import { CollaborationRefusal } from './collaborationSanitize';

/** The host has no memory left for this room (or for its growth). Not a refused edit: the client keeps it and retries. */
export class CollaborationBusy extends CollaborationRefusal {}

export interface RoomLimits {
  /** Who pays for a room of this scope. */
  owner(scope: string): string;
  /** Weight (about the bytes of the files) of every room open at once, and of one owner's. */
  total: number;
  perOwner: number;
}

/**
 * Measured on the server: a diagram room holds up to 180 times its file bytes, so 6 MB of weight is about 1 GB of a
 * 2 GB container. A real diagram of 100 nodes weighs ~20 KB.
 */
export const ROOM_LIMITS = { total: 6_000_000, perOwner: 3_000_000 };

const OWNER_FULL = 'Há diagramas grandes demais abertos nesta conta. Feche alguns: este abre sozinho quando houver espaço. Nada foi perdido. / Too many large diagrams are open on this account. Close some: this one opens by itself once there is room. Nothing was lost.';
const SERVER_FULL = 'O servidor está sem espaço para abrir este item agora. Ele abre sozinho quando houver espaço. Nada foi perdido. / The server has no room to open this item right now. It opens by itself once there is room. Nothing was lost.';

/** Text costs far less memory than the records of a diagram; every room costs something. */
export const roomWeight = (files: Record<string, string | null>, text: boolean): number => {
  const bytes = Object.values(files).reduce((sum, file) => sum + (file ? Buffer.byteLength(file) : 0), 0);
  return Math.max(10_000, text ? bytes / 10 : bytes);
};

export function createRoomBudget(limits: RoomLimits) {
  const rooms = new Map<string, { owner: string; weight: number }>();
  return {
    /**
     * Records what `name` weighs, or throws. A room that is opening never passes either limit; one already open may
     * grow to half as much again, so that whoever is editing is not the one refused. An owner's only room (and the
     * server's only one) is always taken: no limit here may make the largest diagram impossible to open.
     */
    take(name: string, scope: string, weight: number, growing = false): void {
      const owner = rooms.get(name)?.owner ?? limits.owner(scope);
      let mine = 0, all = 0;
      for (const [other, room] of rooms) {
        if (other === name) continue;
        all += room.weight;
        if (room.owner === owner) mine += room.weight;
      }
      if (growing) {
        if (mine && weight > (rooms.get(name)?.weight ?? 0) && mine + weight > limits.perOwner * 1.5) throw new CollaborationBusy(OWNER_FULL);
      } else {
        if (mine && mine + weight > limits.perOwner) throw new CollaborationBusy(OWNER_FULL);
        if (all && all + weight > limits.total) throw new CollaborationBusy(SERVER_FULL);
      }
      rooms.set(name, { owner, weight });
    },
    free(name: string): void { rooms.delete(name); },
  };
}
