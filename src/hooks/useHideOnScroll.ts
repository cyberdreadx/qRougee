import { useEffect } from 'react';

const STEP = 8;

/**
 * Marks <html data-nav-hidden> while the page is being scrolled down, so the
 * floating bars can slide out of the way (styles-ios.css). Resets on a new page.
 */
export function useHideOnScroll(page: string) {
    useEffect(() => {
        const root = document.documentElement;
        const set = (hidden: boolean) => root.toggleAttribute('data-nav-hidden', hidden);
        set(false);
        let last = document.querySelector('.page-content')?.scrollTop ?? 0;
        let frame = 0;
        let el: HTMLElement | null = null;
        const update = () => {
            frame = 0;
            if (!el) return;
            // Clamped, so the bounce at either end doesn't count as scrolling back.
            const y = Math.max(0, Math.min(el.scrollTop, el.scrollHeight - el.clientHeight));
            if (y <= 64) set(false);
            else if (Math.abs(y - last) > STEP) set(y > last);
            if (Math.abs(y - last) > STEP || y <= 64) last = y;
        };
        // Scroll events don't bubble; capture hears the page's own scroller.
        const onScroll = (e: Event) => {
            if (!(e.target instanceof HTMLElement) || !e.target.classList.contains('page-content')) return;
            el = e.target;
            if (!frame) frame = requestAnimationFrame(update);
        };
        document.addEventListener('scroll', onScroll, { capture: true, passive: true });
        return () => {
            document.removeEventListener('scroll', onScroll, { capture: true });
            cancelAnimationFrame(frame);
            set(false);
        };
    }, [page]);
}
