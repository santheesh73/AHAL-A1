export function Child(props: { onSave: () => void }) {
  return <button onClick={() => props.onSave()}>save</button>;
}
