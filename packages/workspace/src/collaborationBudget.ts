import { CollaborationRefusal } from './collaborationSanitize';

/** The host has no memory left for this room (or for its growth). Not a refused edit: the client keeps it and retries. */
export class CollaborationBusy extends CollaborationRefusal {}

interface Ceiling {
  /** Weight (about the bytes of the files) of the rooms open at once, and of one owner's. */
  total: number;
  perOwner: number;
}

/** The ceiling of everything open; `large` is the one, inside it, for the rooms above `SMALL_ROOM`. */
export interface RoomLimits extends Ceiling {
  /** Who pays for a room of this scope. */
  owner(scope: string): string;
  large: Ceiling;
}

/** A diagram of about 500 nodes, or any document. Large rooms of others never keep one of these out. */
export const SMALL_ROOM = 100_000;

/**
 * Measured on the server: a diagram room holds up to 180 times its file bytes. With the headroom for growth the total
 * reaches about 8 MB of weight, under the 9 MB a 2 GB container was seen to stand.
 */
export const ROOM_LIMITS = { total: 6_500_000, perOwner: 3_400_000, large: { total: 5_000_000, perOwner: 3_000_000 } };

const OWNER_FULL = 'Há diagramas grandes demais abertos nesta conta. Feche alguns: este abre sozinho quando houver espaço. Nada foi perdido. / Too many large diagrams are open on this account. Close some: this one opens by itself once there is room. Nothing was lost.';
const OWNER_MANY = 'Há muitos itens abertos nesta conta. Feche algumas abas: este abre sozinho quando houver espaço. Nada foi perdido. / Too many items are open on this account. Close some tabs: this one opens by itself once there is room. Nothing was lost.';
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
     * Records what `name` weighs, or throws. A small room is refused only when the total is used up; a large one also
     * when the large ones pass their own ceiling. A room already open may grow a little past both, so that whoever is
     * editing is seldom the one refused. An owner's only room (and the server's only one) is always taken, and so is
     * an only large room that no ceiling would hold: no limit here may make the largest diagram impossible to open.
     */
    take(name: string, scope: string, weight: number, growing = false): void {
      const owner = rooms.get(name)?.owner ?? limits.owner(scope);
      const large = weight > SMALL_ROOM;
      const mine = { small: 0, large: 0 }, all = { small: 0, large: 0 };
      for (const [other, room] of rooms) {
        if (other === name) continue;
        const kind = room.weight > SMALL_ROOM ? 'large' : 'small';
        all[kind] += room.weight;
        if (room.owner === owner) mine[kind] += room.weight;
      }
      const passed = (open: typeof mine, total: number, largeTotal: number, slack: number): 'large' | 'total' | null => {
        if (large && !open.large && weight > largeTotal) return null;
        if (large && open.large && open.large + weight > largeTotal * slack) return 'large';
        // A small room that is opening counts the large ones up to their ceiling only: their growth never takes its part.
        const others = open.small + (large || growing ? open.large : Math.min(open.large, largeTotal));
        return others && others + weight > total * slack ? 'total' : null;
      };
      if (!growing || weight > (rooms.get(name)?.weight ?? 0)) {
        const account = passed(mine, limits.perOwner, limits.large.perOwner, growing ? 1.5 : 1);
        if (account) throw new CollaborationBusy(account === 'large' ? OWNER_FULL : OWNER_MANY);
        if (passed(all, limits.total, limits.large.total, growing ? 1.25 : 1)) throw new CollaborationBusy(SERVER_FULL);
      }
      rooms.set(name, { owner, weight });
    },
    free(name: string): void { rooms.delete(name); },
  };
}
