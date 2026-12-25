import React from 'react'

interface FootnoteLinkProps {
  href: string
  children: React.ReactNode
  rest: Record<string, unknown>
}

export function FootnoteLink({ href, children, rest }: FootnoteLinkProps) {
  return (
    <a href={href} {...rest}>
      {children}
    </a>
  )
}
