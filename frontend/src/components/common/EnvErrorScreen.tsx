/** Shown instead of the app when import.meta.env fails validation (src/lib/env.ts). */
export function EnvErrorScreen({ issues }: { issues: string[] }) {
  return (
    <main className="mx-auto max-w-2xl p-6">
      <h1 className="text-2xl font-semibold">AHAL can&rsquo;t start: the environment is invalid</h1>
      <p className="mt-2 text-muted-foreground">
        Fix these variables in <code>frontend/.env.local</code> (see <code>.env.example</code>) and
        reload.
      </p>
      <ul className="mt-4 list-disc pl-6 font-mono text-xs">
        {issues.map((issue) => (
          <li key={issue}>{issue}</li>
        ))}
      </ul>
    </main>
  );
}
