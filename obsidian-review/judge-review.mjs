/**
 * Judges what readScorecard() returned. `outcome` is one of:
 * - 'ok': the release passed and every finding is accepted
 * - 'alert': the release didn't pass, or it has findings that aren't accepted
 * - 'unchecked': this isn't provably a complete review of the release
 */
export function judgeReview(review, releaseCommit, accepted) {
	const unchecked = (reason) => ({ outcome: 'unchecked', reason, newFindings: [] });

	// "Disclosures" are listed as findings but left out of the page's own total.
	const findings = review.sections.filter((section) => section.name !== 'Passed');
	const listed = findings
		.filter((section) => section.name !== 'Disclosures')
		.flatMap((section) => section.items)
		.reduce((sum, item) => sum + item.count, 0);
	const total = review.summary.match(/^(\d+) issues? found/)?.[1];
	if (!review.status || total === undefined) return unchecked('The review has no result or no issue count.');
	if (Number(total) !== listed) return unchecked(`The review says ${total} issues, but ${listed} could be read.`);

	// Only links to code say which commit was scanned; the page's version number
	// could change before the scan is done.
	const commits = new Set(review.sections.flatMap((s) => s.items).flatMap((i) => i.links.map((l) => parseLink(l).commit)));
	if (commits.size === 0) return unchecked('No finding links to code, so the scanned commit is unknown.');
	if (commits.size > 1 || !commits.has(releaseCommit)) {
		return unchecked(`The review is about commit ${[...commits].join(', ')}, not the latest release.`);
	}

	const newFindings = findings.flatMap((section) =>
		section.items.flatMap((item) => {
			const known = accepted.find((entry) => entry.text === item.text);
			const links = item.links.filter((link) => !known?.files.includes(parseLink(link).file));
			return known && links.length === 0 ? [] : [{ section: section.name, text: item.text, links }];
		}),
	);
	const passed = review.status === 'Passed';
	if (passed && newFindings.length === 0) return { outcome: 'ok', reason: 'Passed, nothing new.', newFindings };
	const reason = passed ? 'Passed, with new findings.' : `The result is "${review.status}" instead of "Passed".`;
	return { outcome: 'alert', reason, newFindings };
}

function parseLink(link) {
	const [, commit, file] = link.match(/\/blob\/([^/]+)\/([^#]+)/) ?? [];
	return { commit, file };
}
