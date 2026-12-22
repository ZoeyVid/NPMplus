// biome-ignore-all lint/suspicious/noMisplacedAssertion: standalone browser integration assertions
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.env.SMOKE_BASE_URL || "https://127.0.0.1:28183";
assert.ok(["127.0.0.1", "localhost"].includes(new URL(base).hostname));
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined });
try {
	const page = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } });
	const errors = [];
	let signedIn = false;
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("console", (event) => {
		if (!signedIn && event.text().includes("status of 401")) return;
		if (event.type() === "error" && !event.text().includes("status of 400")) errors.push(event.text());
	});
	await page.goto(`${base}/login`, { waitUntil: "load" });
	await page.getByLabel(/email/iu).fill(process.env.SMOKE_ADMIN_EMAIL || "admin@example.test");
	await page.getByLabel(/password/iu).fill(process.env.SMOKE_ADMIN_PASSWORD || "rc5-smoke-password");
	await page.getByRole("button", { name: /sign in|log in/iu }).click();
	await page.getByRole("link", { name: "Open user menu" }).waitFor();
	signedIn = true;
	const fixture = {
		id: 900001,
		name: "Synthetic access policy",
		owner_user_id: 1,
		owner: { id: 1, name: "Fixture owner", avatar: "" },
		created_on: "2026-09-01 00:00:00",
		modified_on: "2026-09-01 00:00:00",
		satisfy_any: false,
		pass_auth: false,
		npmplus_geo_mode: "deny",
		npmplus_geo_countries: [],
		npmplus_geo_status: 444,
		proxy_host_count: 0,
		items: [{ username: "original", password: "" }],
		clients: [],
	};
	let writes = 0;
	await page.route(/\/api\/nginx\/access-lists(?:\/900001)?(?:\?.*)?$/u, (route) => {
		if (route.request().method() !== "GET") {
			writes++;
			return route.fulfill({
				status: 400,
				contentType: "application/json",
				body: JSON.stringify({ error: { message: "error.access.password-required" } }),
			});
		}
		return route.fulfill({
			status: 200,
			contentType: "application/json",
			body: JSON.stringify(new URL(route.request().url()).pathname.endsWith("900001") ? fixture : [fixture]),
		});
	});
	await page.goto(`${base}/nginx/access-lists`, { waitUntil: "load" });
	const row = page.getByRole("row").filter({ hasText: fixture.name });
	await row.locator("button.dropdown-toggle").click();
	await row.getByRole("button", { name: "Edit", exact: true }).click();
	const dialog = page.getByRole("dialog");
	const message = "Enter a password for each new or renamed authorization user";
	await dialog.locator('a[href="#tab-auth"]').click();
	await dialog.locator('#tab-auth input[type="text"]').fill("renamed");
	await dialog.getByRole("button", { name: "Save", exact: true }).click();
	assert.ok(
		await dialog
			.locator('#tab-auth input[type="password"]')
			.evaluate((input) => input.required && input.validity.valueMissing && input.validationMessage.length > 0),
	);
	assert.equal(writes, 0, "blank-password rename must be rejected before the API request");
	await page.screenshot({ path: "backend/.smoke/security-access-list-validation.png", animations: "disabled" });
	await dialog.locator('a[href="#tab-rules"]').click();
	const clientAddress = dialog.locator('#tab-rules input[name="clients.0.address"]');
	await clientAddress.fill("allowed.example.test");
	assert.ok(await clientAddress.evaluate((input) => input.validity.valid), "ordinary hostnames may contain l");
	await clientAddress.fill("");
	await dialog.locator('a[href="#tab-auth"]').click();
	await dialog.locator('#tab-auth input[type="text"]').fill("original");
	const unchanged = page.waitForResponse(
		(response) =>
			response.request().method() === "PUT" && response.url().includes("/api/nginx/access-lists/900001"),
	);
	await dialog.getByRole("button", { name: "Save", exact: true }).click();
	await unchanged;
	assert.equal(writes, 1, "unchanged masked credentials must reach the API");
	await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
	const discard1 = page.getByRole("dialog").filter({ hasText: "Unsaved changes" });
	if (await discard1.count()) await discard1.getByRole("button", { name: "Discard", exact: true }).click();
	await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 0);
	await page.getByRole("button", { name: "Add Access List", exact: true }).click();
	await dialog.getByLabel("Name", { exact: true }).fill("Synthetic rejected create");
	await dialog.locator('a[href="#tab-auth"]').click();
	await dialog.locator('#tab-auth input[type="text"]').fill("new-user");
	await dialog.locator('#tab-auth input[type="password"]').fill("Synthetic-Fixture-Password-1");
	const rejected = page.waitForResponse(
		(response) => response.request().method() === "POST" && response.url().includes("/api/nginx/access-lists"),
	);
	await dialog.getByRole("button", { name: "Save", exact: true }).click();
	assert.equal((await rejected).status(), 400);
	await dialog.getByText(message, { exact: true }).waitFor();
	assert.equal(await dialog.getByRole("button", { name: "Save", exact: true }).isEnabled(), true);
	await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
	const discard2 = page.getByRole("dialog").filter({ hasText: "Unsaved changes" });
	if (await discard2.count()) await discard2.getByRole("button", { name: "Discard", exact: true }).click();
	await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 0);
	fixture.items = [];
	fixture.clients = [{ directive: "deny", address: "all" }];
	await page.reload({ waitUntil: "load" });
	await row.locator("button.dropdown-toggle").click();
	await row.getByRole("button", { name: "Edit", exact: true }).click();
	const denyAllSave = page.waitForResponse(
		(response) =>
			response.request().method() === "PUT" && response.url().includes("/api/nginx/access-lists/900001"),
	);
	await dialog.getByRole("button", { name: "Save", exact: true }).click();
	const denyAllResponse = await denyAllSave;
	assert.equal(denyAllResponse.status(), 400, "deny-all policy must reach the API");
	assert.deepEqual(denyAllResponse.request().postDataJSON().clients, [{ directive: "deny", address: "all" }]);
	await dialog.getByText(message, { exact: true }).waitFor();
	await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
	const discard3 = page.getByRole("dialog").filter({ hasText: "Unsaved changes" });
	if (await discard3.count()) await discard3.getByRole("button", { name: "Discard", exact: true }).click();
	await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 0);
	assert.deepEqual(errors, [], "rejected creates must not raise a rollback TypeError");
	console.log(
		"PASS access-list browser validation, masked credentials, deny-all policy and rejected-create recovery",
	);
} finally {
	await browser.close();
}
