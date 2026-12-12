import { createContext, useContext, useState, useEffect, useCallback, type ReactNode } from 'react';

type Theme = 'light' | 'dark';

interface ThemeContextType {
    theme: Theme;
    toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextType | null>(null);

const STORE_KEY = 'qrougee-theme';
const systemTheme = (): Theme =>
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

export function ThemeProvider({ children }: { children: ReactNode }) {
    // Follow the device's light/dark setting until the person picks one.
    const [chosen, setChosen] = useState<Theme | null>(() => {
        try {
            const stored = localStorage.getItem(STORE_KEY);
            return stored === 'dark' || stored === 'light' ? stored : null;
        } catch {
            return null;
        }
    });
    const [system, setSystem] = useState<Theme>(systemTheme);
    const theme = chosen ?? system;

    useEffect(() => {
        const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
        if (!mq) return;
        const onChange = () => setSystem(mq.matches ? 'dark' : 'light');
        mq.addEventListener('change', onChange);
        return () => mq.removeEventListener('change', onChange);
    }, []);

    useEffect(() => {
        document.documentElement.setAttribute('data-theme', theme);
        // Status bar / browser chrome colour follows the theme.
        document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#000000' : '#ffffff');
    }, [theme]);

    const toggleTheme = useCallback(() => {
        const next: Theme = theme === 'light' ? 'dark' : 'light';
        setChosen(next);
        try { localStorage.setItem(STORE_KEY, next); } catch { /* ignore */ }
    }, [theme]);

    return (
        <ThemeContext.Provider value={{ theme, toggleTheme }}>
            {children}
        </ThemeContext.Provider>
    );
}

// eslint-disable-next-line react-refresh/only-export-components -- hook co-located with its provider
export function useTheme() {
    const ctx = useContext(ThemeContext);
    if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
    return ctx;
}
