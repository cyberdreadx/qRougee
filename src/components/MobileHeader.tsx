import { Menu, CircleHelp } from 'lucide-react';
import { useOnboarding } from './Onboarding';
import { useSidebar } from '../hooks/useSidebar';

export default function MobileHeader() {
    const { open } = useSidebar();
    const { openHelp } = useOnboarding();

    return (
        <div className="mobile-header">
            <button className="mobile-menu-btn" onClick={open}>
                <Menu size={22} />
            </button>
            <h1 className="mobile-logo">
                q<span>Rougee</span>
            </h1>
            <button className="mobile-menu-btn mobile-help-btn" onClick={openHelp} aria-label="New to crypto? Help">
                <CircleHelp size={21} />
            </button>
        </div>
    );
}
