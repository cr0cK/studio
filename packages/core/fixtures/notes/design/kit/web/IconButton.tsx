export default function IconButton({ props }: { props: Record<string, unknown> }) {
  return <button type="button" className="icon-button" aria-label={String(props.label)} />;
}
