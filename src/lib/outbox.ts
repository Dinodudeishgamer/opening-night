// Check-ins made with no signal. At the door Dino keeps tapping; a tap the
// network could not carry is kept here, in order, on the phone, and sent as
// soon as there is signal again. Every call kept here is safe to send twice
// (checking in, filling a missing prediction, marking paid, undoing), so a
// call whose answer was lost does no harm when it goes again.
//
// Pure, so it is unit-tested directly.

export type DoorCall =
  | { id: string; kind: 'door'; participantId: string; name: string; prediction: number | null; paid: boolean; queuedAt: string }
  | { id: string; kind: 'undo'; participantId: string; name: string; queuedAt: string };

export type Sent = { outcome: 'done'; problem?: string | null } | { outcome: 'offline' } | { outcome: 'refused'; message: string };

/** What a waiting call shows on its row until it is sent. */
export function patchOf(call: DoorCall): { checkedIn?: boolean; predicted?: boolean; paid?: boolean } {
  if (call.kind === 'undo') return { checkedIn: false };
  return { checkedIn: true, ...(call.prediction !== null ? { predicted: true } : {}), ...(call.paid ? { paid: true } : {}) };
}

/**
 * Sends the waiting calls in order. Stops at the first one the network still
 * cannot carry, keeping it and everything after it (so one person's check-in
 * and undo never swap). A call the server refuses is dropped and reported;
 * one that went through may carry a note to show (a prediction they had
 * already made).
 */
export async function flush(
  queue: DoorCall[],
  send: (call: DoorCall) => Promise<Sent>,
): Promise<{ left: DoorCall[]; sent: DoorCall[]; refused: { call: DoorCall; message: string }[]; notes: { call: DoorCall; problem: string }[] }> {
  const sent: DoorCall[] = [];
  const refused: { call: DoorCall; message: string }[] = [];
  const notes: { call: DoorCall; problem: string }[] = [];
  for (let index = 0; index < queue.length; index += 1) {
    const call = queue[index];
    const result = await send(call);
    if (result.outcome === 'offline') return { left: queue.slice(index), sent, refused, notes };
    if (result.outcome === 'refused') refused.push({ call, message: result.message });
    else {
      sent.push(call);
      if (result.problem) notes.push({ call, problem: result.problem });
    }
  }
  return { left: [], sent, refused, notes };
}
