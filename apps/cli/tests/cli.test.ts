import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

function run(input: string) {
    return spawnSync("pnpm exec tsx apps/cli/src/index.ts analyze - --json", {
        cwd: root,
        input,
        encoding: "utf8",
        shell: true,
    });
}

describe("linguorithm CLI", () => {
    it("exits 2 and emits the JSON report for an error text", { timeout: 120_000 }, () => {
        const result = run("She has wrote an essay.");
        expect(result.status).toBe(2);
        const parsed = JSON.parse(result.stdout) as {
            schema: string;
            findings: unknown[];
        };
        expect(parsed.schema).toBe("linguorithm-analysis-v1");
        expect(parsed.findings.length).toBeGreaterThan(0);
    });

    it("exits 0 for a clean text", { timeout: 120_000 }, () => {
        const result = run("The students are ready.");
        expect(result.status).toBe(0);
        const parsed = JSON.parse(result.stdout) as { findings: unknown[] };
        expect(parsed.findings).toEqual([]);
    });
});
