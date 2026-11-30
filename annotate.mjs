// Turns the report `tolkbot validate --json` writes into GitHub annotations
// and a job summary. It decides nothing about what is wrong: every finding
// comes from the CLI, which reports through `@tolkbot/quality` (DUO-368).
// This file only says where each finding goes.
//
// No dependencies, so the action runs it with the runner's Node and nothing
// to install: `node annotate.mjs <report.json>`.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** @typedef {"error" | "warning" | "info"} IssueLevel */

/**
 * @typedef {object} ValidationIssue
 * @property {IssueLevel} level
 * @property {string} rule
 * @property {string} message
 * @property {string} [file] Relative to the repository root when tolkbot.json
 *   pins a pattern, and to the working directory when the files came from a
 *   scan.
 * @property {string} [locale]
 * @property {string} [key] Dot path, with the namespace in front when the
 *   project has namespaces.
 */

/**
 * @typedef {object} ValidationReport
 * @property {boolean} valid
 * @property {boolean} strict
 * @property {{ filesChecked: number, totalKeys: number, format: string | null, baseLocale: string | null, locales: string[], pattern: string | null }} stats
 * @property {Record<IssueLevel, number>} counts
 * @property {ValidationIssue[]} issues
 */

/** @type {Record<IssueLevel, string>} */
const COMMAND = { error: "error", warning: "warning", info: "notice" };

/** Rows in the job summary; the counts above the table say how many more. */
const SUMMARY_ROWS = 100;

/** @param {string} value */
function escapeData(value) {
    return value
        .replace(/%/g, "%25")
        .replace(/\r/g, "%0D")
        .replace(/\n/g, "%0A");
}

/** @param {string} value */
function escapeProperty(value) {
    return escapeData(value).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

/** @param {string} value */
function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The line a key is declared on, 1-based, or undefined when it cannot be told.
 *
 * Walks the key's segments in order: each one is the first declaration of
 * that name after the line of the one before it, which is where it sits in a
 * JSON or TS locale file. It reads the text, not the syntax, so it is only a
 * place to put the annotation; the message names the key either way. A key
 * whose first segment is a namespace (the file's name, not a key in it) is
 * tried without that segment too.
 *
 * @param {string} content
 * @param {string} key
 * @returns {number | undefined}
 */
export function findKeyLine(content, key) {
    const lines = content.split(/\r?\n/);
    const segments = key.split(".");

    /** @param {string[]} path */
    const walk = (path) => {
        let from = 0;
        let found = -1;
        for (const segment of path) {
            const declaration = new RegExp(
                `(^|[\\s{,])(["'\`]?)${escapeRegExp(segment)}\\2\\s*:`,
            );
            found = -1;
            for (let i = from; i < lines.length; i++) {
                if (declaration.test(lines[i] ?? "")) {
                    found = i;
                    break;
                }
            }
            if (found === -1) return undefined;
            from = found + 1;
        }
        return found + 1;
    };

    return (
        walk(segments) ??
        (segments.length > 1 ? walk(segments.slice(1)) : undefined)
    );
}

/**
 * Where an issue's file is, relative to the workspace, or undefined when it
 * is not in it. The report's path is relative to the repository root or to
 * the working directory (see `ValidationIssue`), so both are tried. The
 * workspace stands in for the repository root when git cannot say where it
 * is; a checkout puts the repository there.
 *
 * @param {string} file
 * @param {{ cwd: string, repoRoot: string | null, workspace: string }} dirs
 * @returns {{ relative: string, absolute: string } | undefined}
 */
export function locateFile(file, dirs) {
    const candidates = [
        path.resolve(dirs.cwd, file),
        path.resolve(dirs.repoRoot ?? dirs.workspace, file),
    ];
    const absolute = candidates.find((candidate) => fs.existsSync(candidate));
    if (!absolute) return undefined;
    const relative = path.relative(dirs.workspace, absolute);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
        return undefined;
    }
    return { relative: relative.split(path.sep).join("/"), absolute };
}

/**
 * One workflow command per issue.
 *
 * @param {ValidationReport} report
 * @param {{ cwd: string, repoRoot: string | null, workspace: string, read?: (file: string) => string }} context
 * @returns {string[]}
 */
export function workflowCommands(report, context) {
    const read =
        context.read ??
        ((/** @type {string} */ f) => fs.readFileSync(f, "utf8"));

    return report.issues.map((issue) => {
        /** @type {string[]} */
        const properties = [];
        const located = issue.file
            ? locateFile(issue.file, context)
            : undefined;
        if (located) {
            properties.push(`file=${escapeProperty(located.relative)}`);
            if (issue.key) {
                let line;
                try {
                    line = findKeyLine(read(located.absolute), issue.key);
                } catch {
                    line = undefined;
                }
                if (line) properties.push(`line=${line}`);
            }
        }
        properties.push(`title=${escapeProperty(`tolkbot: ${issue.rule}`)}`);

        // A finding without a file in the workspace still names it.
        const where = issue.file && !located ? ` (${issue.file})` : "";
        return `::${COMMAND[issue.level]} ${properties.join(",")}::${escapeData(issue.message + where)}`;
    });
}

/** @param {string} value */
function cell(value) {
    return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/**
 * The job summary: the result, what was checked, and a table of findings.
 * GitHub shows at most ten error and ten warning annotations per step, so
 * the table is where a long report is read.
 *
 * @param {ValidationReport} report
 * @returns {string}
 */
export function summaryMarkdown(report) {
    const { counts, stats } = report;
    const tally = /** @type {const} */ (["error", "warning", "info"])
        .filter((level) => counts[level] > 0)
        .map(
            (level) =>
                `${counts[level]} ${level}${counts[level] === 1 ? "" : "s"}`,
        )
        .join(", ");

    const out = [
        `### ${report.valid ? "✅" : "❌"} tolkbot validate ${report.valid ? "passed" : "failed"}`,
        "",
    ];
    if (tally) out.push(`${tally}${report.strict ? " (strict)" : ""}`, "");
    if (stats.locales.length > 0) {
        out.push(
            `${stats.filesChecked} ${stats.format ?? ""} file(s), ${stats.totalKeys} keys. Locales: ${stats.locales.join(", ")}${stats.baseLocale ? ` (base: ${stats.baseLocale})` : ""}.${stats.pattern ? ` Pattern: \`${stats.pattern}\`.` : ""}`,
            "",
        );
    }
    if (report.issues.length > 0) {
        out.push(
            "| Level | Rule | Where | Finding |",
            "| --- | --- | --- | --- |",
        );
        for (const issue of report.issues.slice(0, SUMMARY_ROWS)) {
            const where = [issue.file, issue.key].filter(Boolean).join(" · ");
            out.push(
                `| ${issue.level} | \`${issue.rule}\` | ${cell(where)} | ${cell(issue.message)} |`,
            );
        }
        if (report.issues.length > SUMMARY_ROWS) {
            out.push(
                "",
                `${report.issues.length - SUMMARY_ROWS} more not shown. Run \`npx tolkbot validate\` locally for all of them.`,
            );
        }
        out.push("");
    }
    return out.join("\n");
}

/** @param {string} dir */
function gitToplevel(dir) {
    try {
        return execFileSync("git", ["rev-parse", "--show-toplevel"], {
            cwd: dir,
            stdio: ["ignore", "pipe", "ignore"],
        })
            .toString()
            .trim();
    } catch {
        return null;
    }
}

/**
 * @param {string} reportPath
 * @returns {number} 0 when the report was read, 1 when it was not.
 */
function main(reportPath) {
    /** @type {ValidationReport} */
    let report;
    try {
        report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
        if (!Array.isArray(report.issues)) throw new Error("no issues array");
    } catch {
        // The CLI failed before it wrote a report (a usage error, a Node too
        // old for it). Its stderr is already in the log; the action exits with
        // the CLI's own code.
        return 1;
    }

    const cwd = process.cwd();
    const workspace = process.env.GITHUB_WORKSPACE ?? cwd;
    for (const command of workflowCommands(report, {
        cwd,
        repoRoot: gitToplevel(cwd),
        workspace,
    })) {
        console.log(command);
    }

    const summaryFile = process.env.GITHUB_STEP_SUMMARY;
    if (summaryFile) fs.appendFileSync(summaryFile, summaryMarkdown(report));

    const outputFile = process.env.GITHUB_OUTPUT;
    if (outputFile) {
        fs.appendFileSync(
            outputFile,
            [
                `valid=${report.valid}`,
                `errors=${report.counts.error}`,
                `warnings=${report.counts.warning}`,
                "",
            ].join("\n"),
        );
    }
    return 0;
}

/**
 * Whether Node is running this file, rather than a test importing it. Node
 * resolves symlinks in the module's own URL but not in `process.argv`, so
 * both sides are compared as real paths: under `/var/run` (a link to `/run`
 * in act's runner image) or a symlinked runner directory, comparing the
 * paths as given said no, and the script exited having done nothing.
 */
function isMain() {
    const invoked = process.argv[1];
    if (!invoked) return false;
    try {
        return fileURLToPath(import.meta.url) === fs.realpathSync(invoked);
    } catch {
        return false;
    }
}

if (isMain()) {
    const reportPath = process.argv[2];
    if (!reportPath) {
        console.error("usage: node annotate.mjs <report.json>");
        process.exit(2);
    }
    process.exitCode = main(reportPath);
}
