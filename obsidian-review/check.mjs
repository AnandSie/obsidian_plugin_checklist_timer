// Checks Obsidian's public review of the latest release and fails when it needs
// a look. See "After a release" in docs/release.md.
//
//   node obsidian-review/check.mjs <release commit> [hours to keep trying]
import { appendFileSync, readFileSync } from 'fs';
import { setTimeout as sleep } from 'timers/promises';
import { judgeReview } from './judge-review.mjs';
import { readScorecard } from './read-scorecard.mjs';

const PLUGIN_ID = 'checklist-timer';
const RETRY_MINUTES = 15;
const TITLES = {
	ok: 'Obsidian review: nothing new',
	alert: 'Obsidian review: needs a look',
	unchecked: "Obsidian review: couldn't check",
};

const [releaseCommit, hours = '0'] = process.argv.slice(2);
if (!/^[0-9a-f]{40}$/.test(releaseCommit ?? '')) throw new Error('Give the full commit of the latest release.');
const accepted = JSON.parse(readFileSync(new URL('accepted-findings.json', import.meta.url), 'utf8'));
const deadline = Date.now() + Number(hours) * 60 * 60 * 1000;

async function check() {
	try {
		return judgeReview(await readScorecard(PLUGIN_ID), releaseCommit, accepted);
	} catch (error) {
		return { outcome: 'unchecked', reason: `The page couldn't be read: ${error.message}`, newFindings: [] };
	}
}

let result = await check();
while (result.outcome === 'unchecked' && Date.now() + RETRY_MINUTES * 60 * 1000 <= deadline) {
	console.log(`${new Date().toISOString()} ${result.reason} Trying again in ${RETRY_MINUTES} minutes.`);
	await sleep(RETRY_MINUTES * 60 * 1000);
	result = await check();
}

const report = [
	`## ${TITLES[result.outcome]}`,
	'',
	result.reason,
	'',
	...result.newFindings.flatMap(({ section, text, links }) => [`- **${section}:** ${text}`, ...links.map((l) => `  - ${l}`)]),
	'',
	`https://community.obsidian.md/plugins/${PLUGIN_ID}#scorecard`,
].join('\n');
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
if (result.outcome !== 'ok') {
	if (process.env.GITHUB_ACTIONS) console.log(`::error title=${TITLES[result.outcome]}::${result.reason.split('\n')[0]}`);
	process.exitCode = 1;
}
