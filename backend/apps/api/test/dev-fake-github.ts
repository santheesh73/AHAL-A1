// Dev-only fake GitHub for a local dashboard login against the seeded mock world (`pnpm db:seed:mock-world`).
// Every consent logs in as the mock user. Point the API at it with
//   GITHUB_CLIENT_ID=dev-client GITHUB_CLIENT_SECRET=dev-secret
//   GITHUB_OAUTH_URL=http://localhost:4010 GITHUB_API_URL=http://localhost:4010
// Never used in production: GitHub URLs other than https are accepted only for localhost (lib/config).
import { startFakeGitHubOAuth } from './fake-github-oauth.js';
import { MOCK_LOGIN, useMockWorld } from './mock-world-github.js';

const port = Number(process.env.FAKE_GITHUB_PORT || 4010);
const api = process.env.API_ORIGIN || `http://localhost:${process.env.API_PORT || 4000}`;

const github = await startFakeGitHubOAuth({
  clientId: process.env.GITHUB_CLIENT_ID || 'dev-client',
  clientSecret: process.env.GITHUB_CLIENT_SECRET || 'dev-secret',
  callbackUrl: `${api}/api/v1/auth/github/callback`,
  port,
});
useMockWorld(github);

process.stdout.write(
  `fake GitHub on ${github.url}: every login is ${MOCK_LOGIN}; callback ${api}\n`,
);
const stop = () => void github.close().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
