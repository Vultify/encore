import { serverAddress } from '@shared/serverAddress'

interface Props {
  address?: string
  credentials?: 'password' | 'passwords' | 'setup token and password'
  className: string
}

export function HttpWarning({ address = window.location.origin, credentials = 'password', className }: Props) {
  if (!serverAddress(address)?.startsWith('http://')) return null
  return (
    <p className={className} role="status">
      HTTP sends your {credentials} without encryption. Use HTTPS instead.
    </p>
  )
}
