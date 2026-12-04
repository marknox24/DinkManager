import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MoreHorizontal } from 'lucide-react';

// The row's "⋯" overflow menu. Portaled with fixed positioning because the
// registration cards clip their content (overflow-hidden), and it scales in
// from the corner nearest its trigger.
// items: [{ label, icon, onClick, danger?, disabledReason?, divider? }]
const MENU_WIDTH = 208; // w-52

export default function RowActionsMenu({ items, label = 'More actions' }) {
  const [pos, setPos] = useState(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);

  const close = () => setPos(null);

  const toggle = () => {
    if (pos) return close();
    const rect = triggerRef.current.getBoundingClientRect();
    const menuHeight = 44 * items.length + 16;
    const spaceBelow = window.innerHeight - rect.bottom - 14;
    const spaceAbove = rect.top - 14;
    // Open downward when it fits (or when there's more room below).
    const openUp = menuHeight > spaceBelow && spaceAbove > spaceBelow;
    // Right-aligned to the trigger, unless that would push it off the left
    // edge (the ⋯ sits at the left of a row on phones): then left-aligned.
    const alignLeft = rect.right < MENU_WIDTH + 8;
    setPos({
      right: alignLeft ? undefined : Math.max(8, window.innerWidth - rect.right),
      left: alignLeft ? Math.max(8, Math.min(rect.left, window.innerWidth - MENU_WIDTH - 8)) : undefined,
      top: openUp ? undefined : rect.bottom + 6,
      bottom: openUp ? window.innerHeight - rect.top + 6 : undefined,
      maxHeight: Math.max(160, openUp ? spaceAbove : spaceBelow),
      origin: `${openUp ? 'bottom' : 'top'} ${alignLeft ? 'left' : 'right'}`,
    });
  };

  useEffect(() => {
    if (!pos) return;
    const onDown = (e) => {
      if (!menuRef.current?.contains(e.target) && !triggerRef.current?.contains(e.target)) close();
    };
    const onKey = (e) => e.key === 'Escape' && close();
    // Page scroll closes it; scrolling a long menu itself doesn't.
    const onScroll = (e) => {
      if (!menuRef.current?.contains(e.target)) close();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
    };
  }, [pos]);

  return (
    <>
      <button
        ref={triggerRef}
        onClick={toggle}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={Boolean(pos)}
        className={`press-scale flex h-9 w-9 items-center justify-center rounded-full text-ink-500 transition-colors ${pos ? 'bg-ink-100' : 'hover:bg-ink-100'}`}
      >
        <MoreHorizontal size={16} />
      </button>
      {pos &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            className="animate-popover-in fixed z-[8000] w-52 overflow-y-auto overscroll-contain rounded-xl border border-ink-100 bg-white p-1 shadow-xl"
            style={{ top: pos.top, bottom: pos.bottom, right: pos.right, left: pos.left, maxHeight: pos.maxHeight, transformOrigin: pos.origin }}
          >
            {items.map((item) => (
              <div key={item.label}>
                {item.divider && <div className="my-1 border-t border-ink-100" />}
                <button
                  role="menuitem"
                  disabled={Boolean(item.disabledReason)}
                  title={item.disabledReason || undefined}
                  onClick={() => {
                    close();
                    item.onClick();
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    item.danger ? 'text-rose-600 hover:bg-rose-50' : 'text-ink-700 hover:bg-ink-50'
                  }`}
                >
                  <item.icon size={15} className="shrink-0" /> {item.label}
                </button>
              </div>
            ))}
          </div>,
          document.body
        )}
    </>
  );
}
