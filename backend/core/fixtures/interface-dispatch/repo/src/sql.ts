import type { Repo } from './repo';

export class SqlRepo implements Repo {
  find(id: string) {
    return `sql:${id}`;
  }
}
