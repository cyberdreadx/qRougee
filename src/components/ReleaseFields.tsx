import { useState, type ReactNode } from 'react';

/** A big tappable choice, like a radio button with an explanation. */
export function Choice({ on, onPick, title, text }: { on: boolean; onPick: () => void; title: string; text: string }) {
    return (
        <button type="button" role="radio" aria-checked={on} className={`release-choice${on ? ' on' : ''}`} onClick={onPick}>
            <span className="release-choice-dot" aria-hidden />
            <span>
                <strong>{title}</strong>
                <span className="text-sm text-muted">{text}</span>
            </span>
        </button>
    );
}

/**
 * A number box you can clear and retype. The form gets every valid number as it's
 * typed; anything outside the limits is put right when you leave the box.
 */
export function NumberField({ id, label, value, onChange, min, max, decimals, hint }: {
    id: string;
    label: string;
    value: number;
    onChange: (n: number) => void;
    min: number;
    max?: number;
    decimals?: boolean;
    hint?: ReactNode;
}) {
    const [typing, setTyping] = useState<string | null>(null);
    const parse = (s: string) => (decimals ? parseFloat(s) : parseInt(s, 10));
    const clamp = (n: number) => Math.min(max ?? Infinity, Math.max(min, n));
    return (
        <div className="form-group">
            <label className="form-label" htmlFor={id}>{label}</label>
            <input id={id} type="number" className="form-input" min={min} max={max} step={decimals ? 'any' : 1}
                inputMode={decimals ? 'decimal' : 'numeric'}
                value={typing ?? value}
                onChange={e => {
                    setTyping(e.target.value);
                    const n = parse(e.target.value);
                    if (Number.isFinite(n)) onChange(clamp(n));
                }}
                onBlur={() => setTyping(null)} />
            {hint && <p className="form-hint">{hint}</p>}
        </div>
    );
}
