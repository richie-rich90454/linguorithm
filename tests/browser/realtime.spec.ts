import { expect, test, type Page } from "@playwright/test";
import { waitForAnalysis } from "./helpers";

const verbFinding = (page: Page) =>
    page.locator(".finding-item").filter({ hasText: "Check the verb form" });

test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await waitForAnalysis(page);
});

test("typing refreshes findings without pressing Analyze", async ({ page }) => {
    await page.getByRole("button", { name: "Edit text" }).click();
    await page.getByLabel("Essay text").fill("She has wrote a detailed report.");
    await expect(verbFinding(page)).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Reading view" }).click();
    await expect(page.getByLabel("Annotated essay")).toContainText(
        "She has wrote a detailed report.",
    );
});

test("rapid typing settles on the latest text without stale findings", async ({ page }) => {
    await page.getByRole("button", { name: "Edit text" }).click();
    const editor = page.getByLabel("Essay text");
    for (const text of [
        "She",
        "She has",
        "She has wrote",
        "She has wrote a",
        "She has wrote a detailed report.",
    ])
        await editor.fill(text);
    // A visible finding means report.text equals the draft: stale results were discarded.
    await expect(verbFinding(page)).toBeVisible({ timeout: 30_000 });
    await expect(verbFinding(page)).toHaveCount(1);
    await page.getByRole("button", { name: "Reading view" }).click();
    await expect(page.getByLabel("Annotated essay")).toContainText(
        "She has wrote a detailed report.",
    );
});

test("turning off Check as I type restores manual-only behavior and persists", async ({ page }) => {
    const toggle = page.getByRole("checkbox", { name: "Check as I type" });
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await expect(toggle).not.toBeChecked();
    await page.getByRole("button", { name: "Edit text" }).click();
    await page.getByLabel("Essay text").fill("She has wrote a detailed report.");
    await page.waitForTimeout(2000);
    await expect(verbFinding(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Analyze essay" }).click();
    await expect(verbFinding(page)).toBeVisible({ timeout: 30_000 });
    await page.reload();
    await waitForAnalysis(page);
    await expect(page.getByRole("checkbox", { name: "Check as I type" })).not.toBeChecked();
});
