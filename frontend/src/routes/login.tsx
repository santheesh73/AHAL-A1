import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/login')({
  component: LoginPage,
});

// S1: finished in phase 4.
function LoginPage() {
  return <main id="main">Sign in</main>;
}
