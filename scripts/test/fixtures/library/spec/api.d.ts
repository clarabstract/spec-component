// https://github.com/clarabstract/spec-component/blob/v0.3/references/library.md

/**
 * Reads a room code such as `2.14`.
 *
 * @spec(room-booking:requirements.rooms.code-format)
 */
export declare function parseRoomCode(
  text: string,
): { floor: number; room: number };
