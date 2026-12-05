import { oldApi } from './legacy';

export function useB() {
  return oldApi() + 1;
}
