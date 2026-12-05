export async function load(name: string) {
  const mod = await import('./plugins/' + name);
  return mod.init();
}

export async function loadA() {
  const mod = await import('./plugins/a');
  return mod.init();
}
