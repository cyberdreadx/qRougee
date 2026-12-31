import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MoreHorizontal } from 'lucide-react';

export interface SongMenuItem {
    label: string;
    icon: ReactNode;
    onSelect: () => void;
    danger?: boolean;
    disabled?: boolean;
}

/** The "…" button on the song page and its menu. */
export default function SongMenu({ items }: { items: SongMenuItem[] }) {
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!open) return;
        const onDown = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
        document.addEventListener('pointerdown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
            document.removeEventListener('pointerdown', onDown);
            document.removeEventListener('keydown', onKey);
        };
    }, [open]);

    return (
        <div ref={ref}>
            <button className="song-icon" onClick={() => setOpen(o => !o)} aria-label="More" aria-expanded={open}>
                <MoreHorizontal />
            </button>
            {open && (
                <div className="song-menu">
                    {items.map(it => (
                        <button
                            key={it.label}
                            disabled={it.disabled}
                            className={it.danger ? 'danger' : undefined}
                            onClick={() => { setOpen(false); it.onSelect(); }}
                        >
                            {it.icon} {it.label}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
