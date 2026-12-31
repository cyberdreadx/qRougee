import { useEffect } from 'react';
import { NavLink, matchPath, useLocation, useNavigate } from 'react-router-dom';
import { Home, Search, Upload, Library, Wallet } from 'lucide-react';
import { useHideOnScroll } from '../hooks/useHideOnScroll';
import { onGlass, setGlassTab, startGlassBars, type GlassTab } from '../native/glassBars';

const TABS = [
    { to: '/', label: 'Home', icon: Home },
    { to: '/search', label: 'Search', icon: Search },
    { to: '/upload', label: 'Upload', icon: Upload, tip: 'nav-mint' },
    { to: '/library', label: 'Library', icon: Library },
    { to: '/wallet', label: 'Wallet', icon: Wallet, tip: 'nav-wallet' },
];

/** Floating clear-glass tab bar. Slides away while scrolling down, back on the way up. */
export default function MobileNav() {
    const { pathname } = useLocation();
    useHideOnScroll(pathname);
    const active = TABS.findIndex(t => matchPath({ path: t.to, end: t.to === '/' }, pathname));

    // The iOS 26 app draws this bar natively, with real glass (native/glassBars.ts).
    const navigate = useNavigate();
    const tab = active < 0 ? '' : TABS[active].label.toLowerCase() as GlassTab;
    useEffect(() => { setGlassTab(tab); }, [tab]);
    useEffect(() => startGlassBars(), []);
    useEffect(() => onGlass('tab', e => {
        const to = TABS.find(t => t.label.toLowerCase() === e.tab)?.to;
        if (to) navigate(to);
    }), [navigate]);

    return (
        <nav className="mobile-nav" aria-label="Main">
            {/* The selected pane of glass slides to the tab you pick. */}
            <span
                className="mobile-nav-pill"
                aria-hidden
                style={{ width: `calc((100% - 12px) / ${TABS.length})`, transform: `translateX(${Math.max(0, active) * 100}%)`, opacity: active < 0 ? 0 : 1 }}
            />
            {TABS.map(({ to, label, icon: Icon, tip }) => (
                <NavLink key={to} to={to} end={to === '/'} data-tip={tip} className={({ isActive }) => `mobile-nav-item${isActive ? ' active' : ''}`}>
                    <Icon size={20} />
                    <span>{label}</span>
                </NavLink>
            ))}
        </nav>
    );
}
