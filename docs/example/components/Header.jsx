import Link from 'next/link';
import Badge from './Badge';

export default function Header({ title }) {
  return (
    <header>
      <Link href="/">{title}</Link>
      <Badge label="beta" tone="muted" />
    </header>
  );
}
