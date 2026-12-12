import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { X } from 'lucide-react';

export function ModalShell({
  eyebrow,
  title,
  labelId,
  onClose,
  className,
  children,
}: {
  eyebrow: string;
  title: string;
  labelId: string;
  onClose: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={className ? `modal ${className}` : 'modal'} role="dialog" aria-modal="true" aria-labelledby={labelId}>
        <div className="modal-heading">
          <div>
            <div className="eyebrow">{eyebrow}</div>
            <h2 id={labelId}>{title}</h2>
          </div>
          <button className="icon-button" type="button" aria-label="Close" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function SectionHeading({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="section-heading">
      <div>
        <h2>{title}</h2>
        {description ? <p>{description}</p> : null}
      </div>
      {action ? <div className="heading-actions">{action}</div> : null}
    </div>
  );
}

export function Metric({
  label,
  value,
  foot,
  icon,
  action,
  className,
}: {
  label: string;
  value: string;
  foot: ReactNode;
  icon: ReactNode;
  action?: Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'aria-expanded' | 'aria-controls'>;
  className?: string;
}) {
  const content = (
    <>
      <span className="metric-top">
        <span>{label}</span>
        <i className="metric-icon" aria-hidden="true">{icon}</i>
      </span>
      <strong className="metric-value">{value}</strong>
      <small className="metric-foot">{foot}</small>
    </>
  );
  return action
    ? <button className={className ? `metric-card ${className}` : 'metric-card'} type="button" {...action}>{content}</button>
    : <article className={className ? `metric-card ${className}` : 'metric-card'}>{content}</article>;
}

export function EmptyPanel({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-panel">
      <i className="metric-icon">{icon}</i>
      <h3>{title}</h3>
      <p>{description}</p>
      {action}
    </div>
  );
}

export function ProgressRow({
  label,
  detail,
  progress,
}: {
  label: string;
  detail: ReactNode;
  progress: number;
}) {
  const width = Math.min(100, Math.max(0, progress));
  return (
    <div className="budget-row">
      <div className="budget-meta">
        <span className="budget-name">{label}</span>
        <span className="budget-numbers">{detail}</span>
      </div>
      <div className="progress-track">
        <span style={{ width: `${width}%` }} />
      </div>
    </div>
  );
}
