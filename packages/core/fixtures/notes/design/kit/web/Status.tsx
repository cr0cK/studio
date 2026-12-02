export default function Status({ variant, props }: { variant: Record<string, string>; props: Record<string, unknown> }) {
  return <span className={`status status--${variant.kind ?? 'info'}`}>{String(props.label)}</span>;
}
