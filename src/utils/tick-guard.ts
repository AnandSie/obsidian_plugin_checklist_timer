// After a tick in the run card, something else moves under the pointer: the next
// step's checkbox, or, once the run ends and the card is gone, a step in the
// list. The second click of a double-click would tick that too. This recognises
// such a click: the same spot, while the tick is being handled or just after.

export const REPEAT_CLICK_MS = 500;
// A hand moves a little between two clicks; less than a checkbox is wide.
const SAME_SPOT_PX = 10;

export interface ClickSpot {
	x: number;
	y: number;
}

export class TickGuard {
	private ticking = false;
	// Where and when the last tick was handled; the spot is null for a tick from
	// the keyboard, which leaves nothing under a pointer.
	private spot: ClickSpot | null = null;
	private endedAt = -Infinity;

	// False while an earlier tick is still being handled: this one doesn't count.
	beginTick(spot: ClickSpot | null): boolean {
		if (this.ticking) return false;
		this.ticking = true;
		this.spot = spot;
		return true;
	}

	endTick(now: number): void {
		this.ticking = false;
		this.endedAt = now;
	}

	isRepeat(click: ClickSpot, now: number): boolean {
		if (!this.spot) return false;
		if (!this.ticking && now - this.endedAt >= REPEAT_CLICK_MS) return false;
		return Math.abs(click.x - this.spot.x) <= SAME_SPOT_PX && Math.abs(click.y - this.spot.y) <= SAME_SPOT_PX;
	}
}
