export default function ListItem({ props }: { props: Record<string, unknown> }) {
  return (
    <div className="list-item">
      <span className="list-item__title">{String(props.title)}</span>
      <span className="list-item__subtitle">{String(props.subtitle ?? '')}</span>
    </div>
  );
}
