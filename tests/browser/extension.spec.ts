import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Approach: harness. Playwright cannot click the browser action, and activeTab is
// granted only by that real user gesture, so chrome.scripting injection cannot be
// exercised from a test without host permissions (which this extension must not
// have). Instead we load the built IIFE content script into a fixture page exactly
// as chrome.scripting would, and assert the panel behavior and offline guarantees.
const dist = resolve("apps/extension/dist");

const fixture = `<!doctype html>
<html lang="en">
    <head><meta charset="utf-8" /><title>Extension fixture</title></head>
    <body>
        <label for="essay">Essay text</label>
        <textarea id="essay" rows="6" cols="60"></textarea>
        <script>
            window.received = [];
            document.getElementById("essay").addEventListener("input", (event) => {
                window.received.push({ inputType: event.inputType, value: event.target.value });
            });
        </script>
    </body>
</html>`;

test("flags a known verb-form error, applies through host events, and stays offline", async ({
    page,
    browserName,
}) => {
    test.skip(browserName !== "chromium", "The extension targets Chromium.");
    const requests: string[] = [];
    page.on("request", (request) => requests.push(request.url()));

    await page.setContent(fixture);
    await page.addScriptTag({ path: resolve(dist, "content.js") });

    const field = page.getByLabel("Essay text");
    await field.click();
    await page.keyboard.type("She has wrote a detailed report.");

    const host = page.locator("[data-linguorithm]");
    const panel = host.locator(".panel");
    await expect(panel).toContainText("Check the verb form", { timeout: 20_000 });
    await expect(panel).toContainText("Grammar · Likely error");
    await expect(panel).toContainText("wrote → written");

    await panel
        .getByRole("button", { name: /Apply suggestion/ })
        .first()
        .click();
    await expect(field).toHaveValue("She has written a detailed report.");
    const last = await page.evaluate(() =>
        (
            window as unknown as {
                received: { inputType: string; value: string }[];
            }
        ).received.at(-1),
    );
    expect(last?.inputType).toBe("insertReplacementText");

    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();

    const external = requests.filter((url) => !/^(about|data|file):/.test(url));
    expect(external).toEqual([]);
});

test("manifest is MV3 with no host permissions and no content_scripts", () => {
    const manifest = JSON.parse(readFileSync(resolve("apps/extension/manifest.json"), "utf8")) as {
        manifest_version: number;
        permissions: string[];
        host_permissions?: string[];
        content_scripts?: unknown[];
        background: { service_worker: string };
    };
    expect(manifest.manifest_version).toBe(3);
    expect([...manifest.permissions].sort()).toEqual(["activeTab", "scripting", "storage"]);
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.content_scripts).toBeUndefined();
    expect(manifest.background.service_worker).toBe("background.js");
});
