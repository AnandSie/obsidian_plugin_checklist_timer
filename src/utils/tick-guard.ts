// After a tick in the run card, the next step's checkbox appears in the same
// spot, so the second click of a double-click would check that one off too,
// with a time of about zero. This decides which clicks count: none while a tick
// is being written, and none just after the card moved to another step.

export const STEP_CHANGE_PAUSE_MS = 500;

export class TickGuard {
	private step: string | null = null;
	private changedAt = 0;
	private ticking = false;

	// Called on every draw of the card with the step it shows (null for none);
	// only a different step starts the pause.
	showsStep(step: string | null, now: number): void {
		if (step === this.step) return;
		this.step = step;
		this.changedAt = now;
	}

	// Whether a click now counts. If so, further clicks don't until endTick.
	beginTick(now: number): boolean {
		if (this.ticking || now - this.changedAt < STEP_CHANGE_PAUSE_MS) return false;
		this.ticking = true;
		return true;
	}

	endTick(): void {
		this.ticking = false;
	}
}
