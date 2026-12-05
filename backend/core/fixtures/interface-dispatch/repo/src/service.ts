import type { Repo } from './repo';

export class Service {
  constructor(private repo: Repo) {}

  get(id: string) {
    return this.repo.find(id);
  }
}
