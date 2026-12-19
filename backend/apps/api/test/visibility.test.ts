import { describe, expect, it } from 'vitest';

import { reposByInstallation, withSeedGrant, type Visibility } from '../src/auth/visibility.js';

const github: Visibility = {
  installations: [
    { id: 'inst_a', githubInstallationId: 1, accountLogin: 'a', accountType: 'user' },
    { id: 'inst_seed', githubInstallationId: 2, accountLogin: 'seed', accountType: 'organization' },
  ],
  repos: [
    { githubRepoId: 10, installationId: 'inst_a', canAdmin: false },
    { githubRepoId: 20, installationId: 'inst_seed', canAdmin: false },
  ],
};

describe('withSeedGrant', () => {
  const grant = {
    installation: {
      id: 'inst_seed',
      githubInstallationId: 2,
      accountLogin: 'seed',
      accountType: null,
      suspended: false,
    },
    githubRepoIds: [20, 21],
  };

  it('adds the installation and its repositories as admin, replacing what GitHub said', () => {
    const v = withSeedGrant(github, grant);
    expect(v.installations.map((i) => i.id)).toEqual(['inst_a', 'inst_seed']);
    expect(v.installations[1]?.accountType).toBe('organization');
    expect(v.repos).toEqual([
      { githubRepoId: 10, installationId: 'inst_a', canAdmin: false },
      { githubRepoId: 20, installationId: 'inst_seed', canAdmin: true },
      { githubRepoId: 21, installationId: 'inst_seed', canAdmin: true },
    ]);
  });

  it('works on an empty map and leaves the input unchanged', () => {
    const empty: Visibility = { installations: [], repos: [] };
    expect(withSeedGrant(empty, grant).repos).toHaveLength(2);
    expect(empty.repos).toHaveLength(0);
    expect(github.repos[1]?.canAdmin).toBe(false);
  });
});

describe('reposByInstallation', () => {
  it('groups repositories by AHAL installation ID', () => {
    const m = reposByInstallation(github);
    expect([...m.keys()]).toEqual(['inst_a', 'inst_seed']);
    expect(m.get('inst_a')?.map((r) => r.githubRepoId)).toEqual([10]);
  });
});
