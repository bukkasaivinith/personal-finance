import { Link } from 'react-router';
import { navItemPath, type NavItem } from '@/lib/navigation';
import './page-switcher.css';

export function PageSwitcher({ label, items, currentPage, sidebar = false, onSelect }: {
  label: string;
  items: NavItem[];
  currentPage: string;
  sidebar?: boolean;
  onSelect?: () => void;
}) {
  return (
    <nav className={sidebar ? 'page-switcher page-switcher-sidebar' : 'page-switcher page-switcher-ribbon'} aria-label={label}>
      {items.map((item) => {
        const path = navItemPath(item);
        return (
          <Link key={path} to={path} aria-current={path === currentPage ? 'page' : undefined} onClick={onSelect}>
            <item.icon aria-hidden="true" />
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
