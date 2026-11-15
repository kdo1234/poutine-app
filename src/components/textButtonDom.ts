// The one place outside `TextButton` that spells the text-button role classes. `TextButton`
// (React) and `createTextButtonElement` (imperative DOM, e.g. measurement fixtures or
// non-React overlays) both emit this markup:
//   <button class="button-base button-text text-button …">
//     <span class="text-button-icon" aria-hidden="true">…</span>
//     <span class="text-button-label">…</span>
//   </button>
// The `no-raw-text-button` lint rule (eslint-rules/textButtonPrimitive.mjs) rejects the raw
// classes anywhere else.

export type TextButtonVariant = 'default' | 'danger' | 'subtle'

export function textButtonClassName(variant: TextButtonVariant = 'default') {
  const classes = ['button-base button-text text-button']
  if (variant === 'danger') classes.push('button-danger')
  if (variant === 'subtle') classes.push('button-subtle text-button-subtle')
  return classes.join(' ')
}

export type TextButtonElementOptions = {
  label: string
  /** Leading icon node (an SVG or any element); wrapped in the shared `.text-button-icon` slot. */
  icon?: Node | null
  className?: string
  variant?: TextButtonVariant
  type?: 'button' | 'submit' | 'reset'
  ariaLabel?: string
  disabled?: boolean
  onClick?: (event: MouseEvent) => void
}

export type TextButtonElement = {
  button: HTMLButtonElement
  icon: HTMLSpanElement | null
  label: HTMLSpanElement
}

/** Imperative twin of `TextButton`: same classes, same icon and label slots. */
export function createTextButtonElement(options: TextButtonElementOptions, doc: Document = document): TextButtonElement {
  const button = doc.createElement('button')
  button.type = options.type ?? 'button'
  button.className = options.className
    ? `${textButtonClassName(options.variant)} ${options.className}`
    : textButtonClassName(options.variant)
  if (options.ariaLabel) button.setAttribute('aria-label', options.ariaLabel)
  if (options.disabled) button.disabled = true
  if (options.onClick) button.addEventListener('click', options.onClick)

  let icon: HTMLSpanElement | null = null
  if (options.icon) {
    icon = doc.createElement('span')
    icon.className = 'text-button-icon'
    icon.setAttribute('aria-hidden', 'true')
    icon.append(options.icon)
    button.append(icon)
  }
  const label = doc.createElement('span')
  label.className = 'text-button-label'
  label.textContent = options.label
  button.append(label)
  return { button, icon, label }
}
