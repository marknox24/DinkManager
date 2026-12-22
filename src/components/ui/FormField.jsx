// A labelled form field. `required` (or a label ending in " *", the older
// way of marking one) shows a red asterisk so required fields stand out at a
// glance. `error` replaces the hint with a red message; pair it with
// `invalidInputClass` on the input so the field itself is highlighted too.
import { Children, cloneElement, isValidElement, useId } from 'react';
import Select from './Select';

// When the field holds one plain input, select or textarea, the label is tied
// to it (htmlFor/id), so tapping the label focuses the box, screen readers
// read the label, and phones can match the field for autofill.
const LINKABLE = new Set(['input', 'select', 'textarea', Select]);

export default function FormField({ label, children, hint, error, required = false, className = '' }) {
  const starred = typeof label === 'string' && / \*$/.test(label);
  const text = starred ? label.replace(/ \*$/, '') : label;
  const showStar = required || starred;
  const autoId = useId();
  const only = Children.count(children) === 1 && isValidElement(children) ? children : null;
  const linkable = only && LINKABLE.has(only.type) && only.props.type !== 'file' && only.props.type !== 'checkbox' && only.props.type !== 'radio';
  const fieldId = linkable ? only.props.id || autoId : undefined;
  const field = linkable && !only.props.id ? cloneElement(only, { id: fieldId }) : children;
  return (
    <div className={`flex flex-col gap-1.5 ${className}`} data-invalid={error ? 'true' : undefined}>
      {label && (
        <label htmlFor={fieldId} className={`text-xs font-bold uppercase tracking-wide transition-colors duration-150 ${error ? 'text-rose-600' : 'text-ink-500'}`}>
          {text}
          {showStar && (
            <>
              {' '}
              <span aria-hidden="true" className="text-rose-500">
                *
              </span>
              <span className="sr-only">(required)</span>
            </>
          )}
        </label>
      )}
      {field}
      {error ? (
        <p role="alert" className="text-[11px] font-semibold text-rose-600">
          {error}
        </p>
      ) : (
        hint && <p className="text-[11px] text-ink-400">{hint}</p>
      )}
    </div>
  );
}

export const inputClass =
  'w-full rounded-xl border border-ink-200 px-3.5 py-2.5 text-sm outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-100 bg-white';
export const textareaClass = `${inputClass} min-h-[100px] resize-y`;

// Added after inputClass on a field that needs the player's attention: a red
// border and a faint red wash, which ease in rather than snap.
export const invalidInputClass =
  'border-rose-400 bg-rose-50/50 focus:border-rose-400 focus:ring-rose-100 transition-[border-color,background-color,box-shadow] duration-150';
