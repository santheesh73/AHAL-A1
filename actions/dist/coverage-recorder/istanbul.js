// Reduces Istanbul's coverage-final.json (Vitest's v8/istanbul providers and Jest both write it) to the executed line
// ranges of each repo-relative source file. Line numbers only: the source text is never read.
import { isAbsolute, relative, sep } from 'node:path';
/** Sorted, merged inclusive ranges of a set of lines (adjacent lines join). */
export function toRanges(lines) {
    const sorted = [...new Set(lines)]
        .filter((l) => Number.isInteger(l) && l >= 1)
        .sort((a, b) => a - b);
    const out = [];
    for (const l of sorted) {
        const last = out[out.length - 1];
        if (last && l <= last[1] + 1)
            last[1] = Math.max(last[1], l);
        else
            out.push([l, l]);
    }
    return out;
}
/** A repo-relative POSIX path, or null for files outside the repository, in node_modules, or the test file itself. */
export function repoPath(root, file) {
    const abs = isAbsolute(file) ? file : `${root}${sep}${file}`;
    const rel = relative(root, abs).split(sep).join('/');
    if (rel === '' || rel.startsWith('../') || rel === '..' || isAbsolute(rel))
        return null;
    if (rel.split('/').some((s) => s === 'node_modules' || s === '.' || s === '..'))
        return null;
    return rel;
}
/** Entries for one test file's run: every source file with at least one executed statement. */
export function reduceCoverage(coverage, root, testFile, maxPathLength = 1024) {
    if (!coverage || typeof coverage !== 'object')
        return [];
    const out = [];
    for (const [key, value] of Object.entries(coverage)) {
        const file = repoPath(root, value?.path ?? key);
        if (!file || file === testFile || file.length > maxPathLength)
            continue;
        const lines = [];
        for (const [id, count] of Object.entries(value?.s ?? {})) {
            if (!(count > 0))
                continue;
            const loc = value.statementMap?.[id];
            if (!loc)
                continue;
            for (let l = loc.start.line; l <= loc.end.line; l++)
                lines.push(l);
        }
        const ranges = toRanges(lines);
        if (ranges.length)
            out.push({ testFile, file, ranges });
    }
    return out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}
