const handlers: Record<string, () => number> = {};

export function run(key: string) {
  return handlers[key]();
}

export function helper() {
  return 1;
}
