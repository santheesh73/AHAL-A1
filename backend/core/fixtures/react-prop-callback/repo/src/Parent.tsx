import { Child } from './Child';

export function Parent() {
  const save = () => 1;
  return <Child onSave={save} />;
}
