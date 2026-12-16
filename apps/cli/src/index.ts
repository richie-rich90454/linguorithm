import { readFileSync } from "node:fs";
import {
    analyzeText,
    summarize,
    toJson,
    writingIntentValues,
    type AnalysisReport,
    type WritingIntent,
} from "../../../packages/engine/src/index.ts";

const VERSION = (
    JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
        version?: string;
    }
).version ?? "0.0.0";

const USAGE = `linguorithm - local grammar analysis

Usage:
  linguorithm analyze <file|-> [--json] [--style] [--intent <intent>]
  linguorithm summary <file|->
  linguorithm --help
  linguorithm --version

Options:
  --json     Emit the versioned JSON report (analyze only)
  --style    Include style observations (analyze only)
  --intent   Writing intent, one of: ${writingIntentValues.join(", ")}
  -          Read the text from standard input

Exit codes: 0 no findings, 2 findings, 1 error`;

class UsageError extends Error {}

function readInput(file: string): string {
    if (file === "-") return readFileSync(0, "utf8");
    try {
        return readFileSync(file, "utf8");
    } catch {
        throw new Error(`Cannot read "${file}".`);
    }
}

function lineCol(text: string, offset: number): string {
    const before = text.slice(0, offset);
    return `${before.split("\n").length}:${offset - before.lastIndexOf("\n")}`;
}

function summaryLine(report: AnalysisReport): string {
    const summary = summarize(report);
    const categories = Object.entries(summary.byCategory)
        .map(([category, count]) => `${category} ${count}`)
        .join(", ");
    const noun = summary.findings === 1 ? "finding" : "findings";
    return `${summary.findings} ${noun}${categories ? ` (${categories})` : ""}`;
}

function printFindings(report: AnalysisReport): void {
    for (const d of report.diagnostics)
        console.log(
            `${lineCol(report.text, d.start)} ${d.category} ${d.certainty} ${d.title}`,
        );
    console.log(summaryLine(report));
}

function printSummary(report: AnalysisReport): void {
    const summary = summarize(report);
    console.log(`findings: ${summary.findings}`);
    const categories = Object.entries(summary.byCategory)
        .map(([category, count]) => `${category} ${count}`)
        .join(", ");
    console.log(`category: ${categories || "none"}`);
    const certainties = Object.entries(summary.byCertainty)
        .map(([certainty, count]) => `${certainty} ${count}`)
        .join(", ");
    console.log(`certainty: ${certainties || "none"}`);
}

function main(argv: readonly string[]): number {
    const [command, ...rest] = argv;
    if (command === undefined || command === "--help" || command === "-h") {
        console.log(USAGE);
        return 0;
    }
    if (command === "--version" || command === "-v") {
        console.log(VERSION);
        return 0;
    }
    if (command !== "analyze" && command !== "summary")
        throw new UsageError(`Unknown command "${command}". Run linguorithm --help.`);

    let file: string | undefined;
    let json = false;
    let style = false;
    let intent: WritingIntent = "general";

    for (let i = 0; i < rest.length; i++) {
        const arg = rest[i]!;
        if (arg === "--help" || arg === "-h") {
            console.log(USAGE);
            return 0;
        }
        if (command === "analyze" && arg === "--json") json = true;
        else if (command === "analyze" && arg === "--style") style = true;
        else if (command === "analyze" && arg === "--intent") {
            const value = rest[++i];
            if (value === undefined) throw new UsageError("--intent requires a value.");
            if (!writingIntentValues.includes(value as WritingIntent))
                throw new UsageError(
                    `Unknown intent "${value}". Expected one of: ${writingIntentValues.join(", ")}.`,
                );
            intent = value as WritingIntent;
        } else if (arg === "-" || !arg.startsWith("-")) {
            if (file !== undefined) throw new UsageError(`Unexpected argument "${arg}".`);
            file = arg;
        } else throw new UsageError(`Unknown option "${arg}".`);
    }

    if (file === undefined) throw new UsageError("Missing <file|->. Run linguorithm --help.");
    const report = analyzeText(readInput(file), { style, intent });
    if (command === "summary") {
        printSummary(report);
        return report.diagnostics.length > 0 ? 2 : 0;
    }
    if (json) console.log(toJson(report));
    else printFindings(report);
    return report.diagnostics.length > 0 ? 2 : 0;
}

try {
    process.exitCode = main(process.argv.slice(2));
} catch (error) {
    console.error(`linguorithm: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
}
