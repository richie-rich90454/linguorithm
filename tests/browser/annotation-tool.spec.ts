import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";

const toolUrl = pathToFileURL(resolve("tools/annotate/index.html")).href;
const pool = {
    format: "linguorithm-document-annotation-pool-v1",
    generatedAt: "2026-01-01T00:00:00.000Z",
    documents: [
        {
            id: "doc-1",
            text: "He go home. She goes to school.",
        },
    ],
};

test.describe("document annotation mode", () => {
    test.skip(
        ({ browserName }) => browserName !== "chromium",
        "file:// localStorage is only reliable in Chromium.",
    );

    test("marks a selection and exports the span", async ({ page }) => {
        await page.goto(toolUrl);
        await page.evaluate(() => localStorage.clear());
        await page.getByLabel("Annotator").fill("tester");
        await page.locator("#pool-file").setInputFiles({
            name: "document-pool.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify(pool)),
        });
        await expect(page.locator("#document-workspace")).toBeVisible();
        await expect(page.locator("#document-text")).toHaveText(pool.documents[0]!.text);
        await page.evaluate(() => {
            const pre = document.querySelector("#document-text");
            const node = pre?.firstChild;
            if (!pre || !node) throw new Error("Document text is missing.");
            const range = document.createRange();
            range.setStart(node, 0);
            range.setEnd(node, 5);
            const selection = window.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(range);
        });
        await page.locator("#document-category").selectOption("Grammar");
        await page.locator("#document-add").click();
        await expect(page.locator("#document-annotations")).toContainText("Grammar");
        await expect(page.locator("#document-annotations")).toContainText("He go");
        const download = page.waitForEvent("download");
        await page.locator("#document-export").click();
        const file = await download;
        expect(file.suggestedFilename()).toBe("document-annotations-tester.json");
        const path = await file.path();
        expect(path).not.toBeNull();
        expect(existsSync(path!)).toBe(true);
        const exported = JSON.parse(readFileSync(path!, "utf8"));
        expect(exported.poolFormat).toBe(pool.format);
        expect(exported.annotator).toBe("tester");
        expect(exported.documents[0].spans).toEqual([
            { start: 0, end: 5, category: "Grammar", note: "", text: "He go" },
        ]);
    });
});
