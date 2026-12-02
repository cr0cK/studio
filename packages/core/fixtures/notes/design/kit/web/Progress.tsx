import type { KitProps } from './types';

export default function Progress({ props }: KitProps) {
  const value = typeof props.value === 'number' ? props.value : undefined;
  return (
    <div className="progress">
      <span className="progress__label">{String(props.label)}</span>
      <progress
        className="progress__bar"
        max={100}
        value={value}
        aria-label={String(props.label)}
      />
    </div>
  );
}
