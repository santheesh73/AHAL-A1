import { page } from '../src/page';

export function checkPage() {
  return page([1]) === 'Total: 1';
}
