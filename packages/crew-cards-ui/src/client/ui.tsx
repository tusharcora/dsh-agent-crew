/** shadcn/ui-style building blocks, drawn with dsh's theme colours. */
import { useId, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from 'react'
import type { Variant } from '@deepseek-ai/dsh-crew-cards/types'
import css from './ui.module.css'

const join = (...names: (string | undefined | false)[]): string => names.filter(Boolean).join(' ')

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { readonly variant?: Variant | undefined; readonly size?: 'default' | 'sm' }

/** An action. */
export function Button({ variant = 'default', size = 'default', className, ...props }: ButtonProps) {
  return <button type="button" className={join(css.button, className)} data-variant={variant} data-size={size} {...props} />
}

/** A link that looks like a button; it opens outside the chat. */
export function LinkButton({ href, variant = 'default', size = 'default', children }: {
  readonly href: string
  readonly variant?: Variant | undefined
  readonly size?: 'default' | 'sm'
  readonly children: ReactNode
}) {
  return (
    <a className={css.button} data-variant={variant} data-size={size} href={href} target="_blank" rel="noopener noreferrer">
      {children}<ExternalIcon />
    </a>
  )
}

/** A bordered surface. */
export function Card({ children, media = false }: { readonly children: ReactNode; readonly media?: boolean }) {
  return <section className={css.card} data-media={media || undefined}>{children}</section>
}

/** Title, description and an optional corner action. */
export function CardHeader({ title, description, badge, action }: {
  readonly title?: string | undefined
  readonly description?: string | undefined
  readonly badge?: string | undefined
  readonly action?: ReactNode
}) {
  return (
    <header className={css.cardHeader}>
      <div className={css.cardHeading}>
        {(title !== undefined || badge !== undefined) && <h3 className={css.cardTitle}>{title}{badge !== undefined && <Badge variant="secondary">{badge}</Badge>}</h3>}
        {description !== undefined && <p className={css.cardDescription}>{description}</p>}
      </div>
      {action !== undefined && <div className={css.cardAction}>{action}</div>}
    </header>
  )
}

export const CardContent = ({ children }: { readonly children: ReactNode }) => <div className={css.cardContent}>{children}</div>
export const CardFooter = ({ children }: { readonly children: ReactNode }) => <footer className={css.cardFooter}>{children}</footer>
export const Separator = () => <hr className={css.separator} />

/** A small label. */
export function Badge({ variant = 'default', children }: { readonly variant?: Variant | undefined; readonly children: ReactNode }) {
  return <span className={css.badge} data-variant={variant}>{children}</span>
}

/** A callout. */
export function Alert({ title, text, variant = 'default' }: {
  readonly title: string
  readonly text?: string | undefined
  readonly variant?: 'default' | 'destructive' | undefined
}) {
  return (
    <div className={css.alert} data-variant={variant} role={variant === 'destructive' ? 'alert' : 'note'}>
      <InfoIcon />
      <div><p className={css.alertTitle}>{title}</p>{text !== undefined && <p className={css.muted}>{text}</p>}</div>
    </div>
  )
}

/** A web image that removes itself when it cannot load. */
export function Picture({ src, alt, className }: { readonly src: string; readonly alt: string; readonly className?: string | undefined }) {
  const [failed, setFailed] = useState(false)
  if (failed) return null
  return <img className={className} src={src} alt={alt} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => { setFailed(true) }} />
}

/** Tabs with arrow-key navigation. Every panel stays mounted, so typed values and scroll positions survive a switch. */
export function Tabs({ tabs }: { readonly tabs: readonly { readonly label: string; readonly content: ReactNode }[] }) {
  const [active, setActive] = useState(0)
  const id = useId()
  const list = useRef<HTMLDivElement>(null)
  const onKeyDown = (event: KeyboardEvent): void => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (step === 0) return
    event.preventDefault()
    const next = (active + step + tabs.length) % tabs.length
    setActive(next)
    list.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus()
  }
  return (
    <div className={css.tabs}>
      <div ref={list} className={css.tabsList} role="tablist" onKeyDown={onKeyDown}>
        {tabs.map((tab, index) => (
          <button key={index} type="button" role="tab" id={`${id}-t${String(index)}`} aria-controls={`${id}-p${String(index)}`}
            aria-selected={index === active} tabIndex={index === active ? 0 : -1} className={css.tab} onClick={() => { setActive(index) }}>
            {tab.label}
          </button>
        ))}
      </div>
      {tabs.map((tab, index) => (
        <div key={index} role="tabpanel" id={`${id}-p${String(index)}`} aria-labelledby={`${id}-t${String(index)}`} hidden={index !== active}
          className={css.stack}>{tab.content}</div>
      ))}
    </div>
  )
}

/** Sections that open one by one. */
export function Accordion({ items }: { readonly items: readonly { readonly label: string; readonly content: ReactNode }[] }) {
  return (
    <div className={css.accordion}>
      {items.map((item, index) => (
        <details key={index} className={css.accordionItem} open={index === 0}>
          <summary className={css.accordionTrigger}>{item.label}<ChevronIcon /></summary>
          <div className={css.accordionContent}>{item.content}</div>
        </details>
      ))}
    </div>
  )
}

const Icon = ({ children }: { readonly children: ReactNode }) => (
  <svg className={css.icon} viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
    strokeLinejoin="round" aria-hidden="true">{children}</svg>
)
export const ExternalIcon = () => <Icon><path d="M7 17 17 7M8 7h9v9" /></Icon>
export const ChevronIcon = () => <Icon><path d="m6 9 6 6 6-6" /></Icon>
export const CheckIcon = () => <Icon><path d="m5 12 5 5L20 7" /></Icon>
export const InfoIcon = () => <Icon><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></Icon>
export const FileIcon = () => <Icon><path d="M14 3H6v18h12V7zM14 3v4h4" /></Icon>
export const BotIcon = () => <Icon><rect x="4" y="9" width="16" height="11" rx="2" /><path d="M12 5v4M9 14h.01M15 14h.01" /></Icon>
