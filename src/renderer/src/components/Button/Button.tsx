import type { ComponentProps } from 'react'
import { BackIcon } from '../icons'
import styles from './Button.module.css'

type ButtonVariant = 'primary' | 'secondary' | 'danger'
type ButtonSize = 'small' | 'medium' | 'large'

interface ButtonProps extends ComponentProps<'button'> {
  variant?: ButtonVariant
  size?: ButtonSize
}

// The pill button's look, also for a link that should read as a button, like one that opens a website.
export const buttonClass = (variant: ButtonVariant = 'secondary', size: ButtonSize = 'medium', className?: string): string =>
  [styles.button, styles[variant], styles[size], className].filter(Boolean).join(' ')

// The app's pill button. Primary is the main action in the accent color, secondary sits beside it, and danger
// confirms something that can't be undone.
export function Button({ variant = 'secondary', size = 'medium', type = 'button', className, ...rest }: ButtonProps) {
  return <button type={type} className={buttonClass(variant, size, className)} {...rest} />
}

// The way back from a page, at its top left.
export function BackButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className={styles.back} onClick={onClick}>
      <BackIcon size={16} />
      {label}
    </button>
  )
}
