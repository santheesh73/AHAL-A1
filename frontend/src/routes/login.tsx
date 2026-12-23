import { useQueryClient } from '@tanstack/react-query';
import { createFileRoute, useRouter } from '@tanstack/react-router';
import { useEffect } from 'react';

import { loginSearch } from './-search';

import { GitHubMark } from '@/components/common/GitHubMark';
import { PageSkeleton } from '@/components/common/PageSkeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useMe } from '@/features/auth/hooks/useMe';
import { ANALYTICS } from '@/lib/analytics';
import { githubLoginUrl } from '@/lib/api';
import { env } from '@/lib/env';
import { queryKeys } from '@/lib/query';

export const Route = createFileRoute('/login')({
  validateSearch: loginSearch,
  component: LoginPage,
});

function errorMessage(error: string | undefined): string | null {
  if (!error) return null;
  return error === 'access_denied'
    ? 'Sign-in was cancelled. Try again.'
    : 'Sign-in failed. Try again.';
}

/** S1. Signed-in visitors go straight to `returnTo`. */
function LoginPage() {
  const { returnTo, error } = Route.useSearch();
  const me = useMe();
  const router = useRouter();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (me.data) void router.navigate({ href: returnTo, replace: true });
  }, [me.data, returnTo, router]);

  const signIn = async () => {
    if (__AHAL_MOCKS__ && env.VITE_API_MODE === 'mock') {
      // Mock mode has no OAuth server: become the mock user and continue (E04 back to default).
      const { setMockState } = await import('@/mocks/state');
      setMockState('E04', 'default');
      await queryClient.resetQueries({ queryKey: queryKeys.me() });
      return;
    }
    window.location.assign(githubLoginUrl(returnTo));
  };

  if (me.data || me.isPending) {
    return (
      <main id="main" tabIndex={-1} className="mx-auto max-w-md p-6 outline-none">
        <PageSkeleton cards={0} rows={3} />
      </main>
    );
  }

  const message = errorMessage(error);
  return (
    <main
      id="main"
      tabIndex={-1}
      className="flex min-h-svh items-center justify-center p-6 outline-none"
    >
      <Card className="w-full max-w-sm">
        <CardHeader className="text-center">
          <CardTitle>
            <h1 className="text-2xl font-bold tracking-tight">AHAL</h1>
          </CardTitle>
          <CardDescription>See what a pull request will break before you merge it.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {message && (
            <Alert variant="destructive">
              <AlertDescription>{message}</AlertDescription>
            </Alert>
          )}
          <Button
            type="button"
            className="w-full"
            size="lg"
            data-analytics={ANALYTICS.signIn}
            onClick={() => void signIn()}
          >
            <GitHubMark />
            Sign in with GitHub
          </Button>
          <p className="text-muted-foreground text-center text-xs">
            AHAL requests read-only access.
          </p>
        </CardContent>
      </Card>
    </main>
  );
}
