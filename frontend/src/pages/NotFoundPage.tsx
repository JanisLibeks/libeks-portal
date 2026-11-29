import { Link } from 'react-router';
import { t } from '../i18n/lv';

export function NotFoundPage() {
  return (
    <div className="mt-16 text-center">
      <p className="text-5xl font-semibold text-muted">404</p>
      <h1 className="mt-2 text-lg">{t.notFound}</h1>
      <Link to="/" className="mt-4 inline-block text-accent hover:underline">
        {t.toHome}
      </Link>
    </div>
  );
}
