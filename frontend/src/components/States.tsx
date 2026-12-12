import { ApiError } from '../api/client';
import { t } from '../i18n/lv';
import { ta } from '../i18n/lv-admin';
import { Icon } from './Icon';

export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`animate-pulse rounded-card bg-surface-2 ${className}`} />;
}

function Message({
  icon,
  title,
  text,
  action,
}: {
  icon: string;
  title: string;
  text: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div className="mx-auto mt-6 flex max-w-md flex-col items-center gap-3 rounded-card border border-line bg-surface p-6 text-center sm:mt-10 sm:p-8">
      <Icon name={icon} className="size-10 text-muted" />
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="text-sm text-muted">{text}</p>
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="tap mt-2 h-11 rounded-xl bg-accent px-5 text-sm font-medium text-bg sm:hover:opacity-90"
        >
          {action.label}
        </button>
      )}
    </div>
  );
}

/** Maps API/network errors to friendly messages. */
export function ErrorState({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (error instanceof ApiError) {
    if (error.status === 401) {
      return (
        <Message
          icon="lock"
          title={t.errors.sessionTitle}
          text={t.errors.sessionText}
          action={{ label: t.errors.reload, onClick: () => window.location.reload() }}
        />
      );
    }
    if (error.status === 403 && error.code === 'guest_expired') {
      return <Message icon="lock" title={ta.guest.expiredTitle} text={ta.guest.expiredText} />;
    }
    if (error.status === 403) {
      return <Message icon="lock" title={t.errors.forbiddenTitle} text={t.errors.forbiddenText} />;
    }
    if (error.status === 503 && error.code === 'remote_disabled') {
      return <Message icon="power" title={t.remote.offTitle} text={t.remote.offText} />;
    }
    if (error.status === 502) {
      return (
        <Message
          icon="offline"
          title={t.errors.homeOfflineTitle}
          text={t.errors.homeOfflineText}
          action={{ label: t.retry, onClick: onRetry }}
        />
      );
    }
  }
  return (
    <Message
      icon="alert"
      title={t.errors.genericTitle}
      text={t.errors.genericText}
      action={{ label: t.retry, onClick: onRetry }}
    />
  );
}
