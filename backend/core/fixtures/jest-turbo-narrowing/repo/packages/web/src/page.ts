import { total } from '@acme/core';

export function page(items: number[]) {
  return `Total: ${total(items)}`;
}
