import { chromium } from 'playwright-core';

/** Reads a plugin's public Scorecard tab in a fresh browser, so no attempt can see an earlier page. */
export async function readScorecard(pluginId) {
	const browser = await chromium.launch({ channel: 'chrome' });
	try {
		const page = await browser.newPage();
		const response = await page.goto(`https://community.obsidian.md/plugins/${pluginId}`);
		if (!response?.ok()) throw new Error(`the plugin page answered ${response?.status()}`);
		await page.getByRole('listitem').filter({ hasText: /^Scorecard$/ }).click();
		await page.locator('#scorecard h2', { hasText: /^Review$/ }).waitFor();
		return await page.evaluate(extractReview);
	} finally {
		await browser.close();
	}
}

/** Runs inside the page, so it can't use anything outside its own body. */
function extractReview() {
	const text = (el) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
	const heading = [...document.querySelectorAll('#scorecard h2')].find((h) => text(h) === 'Review');
	const review = heading.closest('section');
	const sections = [...review.querySelectorAll('h3')].map((h3) => {
		const count = text(h3.querySelector('span'));
		const name = text(h3).slice(0, count ? -count.length : undefined).trim();
		const items = [...h3.parentElement.children]
			.filter((el) => el !== h3)
			.map((el) => {
				const row = el.querySelector('summary') ?? el;
				const [message, times] = row.querySelectorAll(':scope > span');
				return {
					text: text(message ?? row),
					count: Number(text(times)) || 1,
					links: [...el.querySelectorAll('a[href*="/blob/"]')].map((a) => a.href),
				};
			});
		return { name, count: Number(count), items };
	});
	return {
		status: text(heading.parentElement.querySelector('span')),
		summary: text([...review.querySelectorAll('div')].find((d) => !d.children.length && /automated scan/.test(text(d)))),
		sections,
	};
}
