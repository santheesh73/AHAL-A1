// Maps any commit to the first-parent ("mainline") commit that brought it into the default branch (pure).
// In a merge workflow, a blamed commit usually sits on a feature branch; its mainline owner is the merge.

/**
 * `mainline` is the first-parent line, oldest first; `parentsOf` covers every commit reachable from its head.
 * Each commit is owned by the earliest mainline commit that has it as an ancestor (or is it).
 */
export function mainlineOwners(
  mainline: readonly string[],
  parentsOf: ReadonlyMap<string, readonly string[]>,
): Map<string, string> {
  const owner = new Map<string, string>();
  for (const m of mainline) {
    const stack = [m];
    while (stack.length > 0) {
      const sha = stack.pop()!;
      if (owner.has(sha)) continue;
      owner.set(sha, m);
      for (const p of parentsOf.get(sha) ?? []) if (!owner.has(p)) stack.push(p);
    }
  }
  return owner;
}
