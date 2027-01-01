import type { StepNotices } from '../settings-schema';

// Whether a notice appears. Routine notices (run started, a step's time,
// target passed, paused, resumed) follow the stepNotices setting; everything else (the
// finish notice, warnings) always appears.
export function shouldShowNotice(routine: boolean, setting: StepNotices, sidebarVisible: boolean): boolean {
	if (!routine) return true;
	if (setting === 'always') return true;
	if (setting === 'never') return false;
	return !sidebarVisible;
}
