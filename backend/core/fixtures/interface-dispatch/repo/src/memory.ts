import type { Repo } from './repo';

export class MemoryRepo implements Repo {
  find(id: string) {
    return `mem:${id}`;
  }
}
