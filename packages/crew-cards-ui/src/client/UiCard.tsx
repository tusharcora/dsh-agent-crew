/** Draws one checked `show_ui` description and sends what the user chooses back to the chat. */
import { Component, createContext, useContext, useId, useMemo, useState, type ReactNode } from 'react'
import { CodeBlock } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ButtonNode, FieldNode, ListItem, Ui, UiNode } from '@deepseek-ai/dsh-crew-cards/types'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { Canvas, Chart } from './graphics.tsx'
import { Accordion, Alert, Badge, BotIcon, Button, Card, CardContent, CardFooter, CardHeader, CheckIcon, FileIcon, LinkButton, Picture, Separator, Tabs } from './ui.tsx'
import type {} from './index.ts'
import css from './ui.module.css'

/** Sends a message to the chat as the user; false when it was not accepted. */
export type SendFn = (text: string) => Promise<boolean>
type T = TranslateNS<'crewCards'>

interface FormState {
  readonly values: Readonly<Record<string, string>>
  readonly set: (name: string, value: string) => void
  /** Whether a submit was tried, which turns on the messages under missing fields. */
  readonly tried: boolean
  readonly busy: boolean
  /** The button whose message was sent last. */
  readonly sent: string | undefined
  readonly press: (button: ButtonNode) => void
  readonly t: T
}

const Form = createContext<FormState | undefined>(undefined)

function useForm(): FormState {
  const form = useContext(Form)
  if (form === undefined) throw new Error('crew-cards-ui: a component was drawn outside its card')
  return form
}

/**
 * Every field of a description, in drawing order.
 * @param nodes - components.
 * @returns the fields.
 */
export function fieldsOf(nodes: readonly UiNode[]): readonly FieldNode[] {
  return nodes.flatMap((node): readonly FieldNode[] => {
    switch (node.type) {
      case 'field': return [node]
      case 'card': return fieldsOf([...node.children ?? [], ...node.footer ?? []])
      case 'grid': case 'row': return fieldsOf(node.children)
      case 'tabs': return node.tabs.flatMap(tab => fieldsOf(tab.children))
      case 'accordion': return node.items.flatMap(item => fieldsOf(item.children))
      default: return []
    }
  })
}

const isToggle = (field: FieldNode): boolean => field.input === 'checkbox' || field.input === 'switch'
const missing = (field: FieldNode, value: string): boolean => field.required === true && (isToggle(field) ? value !== 'true' : value.trim() === '')

/**
 * The chat message a button sends.
 * @param button - the pressed button.
 * @param fields - the card's fields.
 * @param values - their values by name.
 * @param t - copy.
 * @returns the button's message, followed by the filled-in fields for a submit button.
 */
export function messageOf(button: ButtonNode, fields: readonly FieldNode[], values: Readonly<Record<string, string>>, t: T): string {
  const lines = button.submit !== true ? [] : fields.flatMap((field) => {
    const value = values[field.name] ?? ''
    if (isToggle(field)) return [`- ${field.label}: ${t(value === 'true' ? 'yes' : 'no')}`]
    return value.trim() === '' ? [] : [`- ${field.label}: ${value.trim()}`]
  })
  return [button.message ?? '', ...lines].join('\n')
}

function UiButton({ node, size = 'default' }: { readonly node: ButtonNode; readonly size?: 'default' | 'sm' }) {
  const { press, busy, sent, t } = useForm()
  if (node.href !== undefined) return <LinkButton href={node.href} variant={node.variant} size={size}>{node.label}</LinkButton>
  // The title shows exactly what pressing says on the user's behalf.
  return (
    <Button variant={node.variant} size={size} disabled={busy} title={t('sends', { message: node.message ?? '' })} onClick={() => { press(node) }}>
      {sent === node.message && <CheckIcon />}{node.label}
    </Button>
  )
}

function Field({ node }: { readonly node: FieldNode }) {
  const { values, set, tried, t } = useForm()
  const id = useId()
  const value = values[node.name] ?? ''
  const wrong = tried && missing(node, value)
  const props = {
    id, name: node.name, required: node.required, 'aria-invalid': wrong || undefined,
    'aria-describedby': wrong || node.description !== undefined ? `${id}-d` : undefined,
  }
  const change = (event: { readonly target: { readonly value: string } }): void => { set(node.name, event.target.value) }
  const label = <>{node.label}{node.required === true && <span className={css.required} aria-hidden="true">*</span>}</>
  const note = (wrong || node.description !== undefined) && (
    <p id={`${id}-d`} className={css.fieldNote} data-wrong={wrong || undefined}>{wrong ? t('required') : node.description}</p>
  )
  if (isToggle(node)) {
    return (
      <div className={css.toggleField}>
        <input {...props} type="checkbox" role={node.input === 'switch' ? 'switch' : undefined} className={node.input === 'switch' ? css.switch : css.checkbox}
          checked={value === 'true'} onChange={(event) => { set(node.name, String(event.target.checked)) }} />
        <div><label className={css.fieldLabel} htmlFor={id}>{label}</label>{note}</div>
      </div>
    )
  }
  if (node.input === 'radio') {
    return (
      <fieldset className={css.field} aria-describedby={props['aria-describedby']}>
        <legend className={css.fieldLabel}>{label}</legend>
        <div className={css.options}>
          {node.options?.map(option => (
            <label key={option} className={css.option}>
              <input type="radio" name={id} value={option} checked={value === option} onChange={change} />{option}
            </label>
          ))}
        </div>
        {note}
      </fieldset>
    )
  }
  return (
    <div className={css.field}>
      <label className={css.fieldLabel} htmlFor={id}>{label}</label>
      {node.input === 'textarea'
        ? <textarea {...props} className={css.input} rows={3} placeholder={node.placeholder} value={value} onChange={change} />
        : node.input === 'select'
          ? (
            <select {...props} className={css.input} value={value} onChange={change}>
              <option value="">{node.placeholder ?? t('choose')}</option>
              {node.options?.map(option => <option key={option} value={option}>{option}</option>)}
            </select>
          )
          : <input {...props} className={css.input} type={node.input} placeholder={node.placeholder} value={value} onChange={change} autoComplete="off" />}
      {note}
    </div>
  )
}

function Item({ item }: { readonly item: ListItem }) {
  return (
    <li className={css.item}>
      {item.image !== undefined && <Picture className={css.itemImage} src={item.image} alt="" />}
      <div className={css.itemBody}>
        <p className={css.itemTitle}>
          {item.href === undefined ? item.title : <a href={item.href} target="_blank" rel="noopener noreferrer">{item.title}</a>}
          {item.badge !== undefined && <Badge variant={item.badgeVariant ?? 'secondary'}>{item.badge}</Badge>}
        </p>
        {item.description !== undefined && <p className={css.muted}>{item.description}</p>}
        {item.meta !== undefined && <p className={css.meta}>{item.meta}</p>}
      </div>
      {item.action !== undefined && <UiButton node={{ variant: 'outline', ...item.action }} size="sm" />}
    </li>
  )
}

const Nodes = ({ nodes }: { readonly nodes: readonly UiNode[] }) => <>{nodes.map((node, index) => <Node key={index} node={node} />)}</>

function Node({ node }: { readonly node: UiNode }): ReactNode {
  const { t } = useForm()
  switch (node.type) {
    case 'card':
      return (
        <Card media={node.image !== undefined}>
          {node.image !== undefined && <Picture className={css.cardImage} src={node.image} alt={node.imageAlt ?? node.title ?? ''} />}
          {node.image !== undefined && node.badge !== undefined && <div className={css.cardMediaBadge}><Badge>{node.badge}</Badge></div>}
          {(node.title !== undefined || node.description !== undefined || node.action !== undefined
            || (node.badge !== undefined && node.image === undefined)) && (
            <CardHeader title={node.title} description={node.description} badge={node.image === undefined ? node.badge : undefined}
              action={node.action === undefined ? undefined : <UiButton node={{ variant: 'outline', ...node.action }} size="sm" />} />
          )}
          {node.children !== undefined && node.children.length > 0 && <CardContent><Nodes nodes={node.children} /></CardContent>}
          {node.footer !== undefined && node.footer.length > 0 && <CardFooter><Nodes nodes={node.footer} /></CardFooter>}
        </Card>
      )
    case 'tabs': return <Tabs tabs={node.tabs.map(tab => ({ label: tab.label, content: <Nodes nodes={tab.children} /> }))} />
    case 'accordion': return <Accordion items={node.items.map(item => ({ label: item.label, content: <Nodes nodes={item.children} /> }))} />
    case 'grid': return <div className={css.grid} data-columns={node.columns ?? 2}><Nodes nodes={node.children} /></div>
    case 'row': return <div className={css.row}><Nodes nodes={node.children} /></div>
    case 'text': return <p className={node.muted === true ? css.muted : css.text}>{node.text}</p>
    case 'heading': return <h4 className={css.heading}>{node.text}</h4>
    case 'badge': return <Badge variant={node.variant}>{node.text}</Badge>
    case 'alert': return <Alert title={node.title} text={node.text} variant={node.variant} />
    case 'image': return <Picture className={css.image} src={node.src} alt={node.alt} />
    case 'separator': return <Separator />
    case 'list': return <ul className={css.list}>{node.items.map((item, index) => <Item key={index} item={item} />)}</ul>
    case 'table':
      return (
        <div className={css.tableWrap}>
          <table className={css.table}>
            <thead><tr>{node.columns.map((column, index) => <th key={index} scope="col">{column}</th>)}</tr></thead>
            <tbody>{node.rows.map((row, index) => <tr key={index}>{row.map((cell, place) => <td key={place}>{cell}</td>)}</tr>)}</tbody>
          </table>
        </div>
      )
    case 'stat':
      return (
        <div className={css.stat}>
          <p className={css.muted}>{node.label}</p>
          <p className={css.statValue}>{node.value}{node.change !== undefined && <span className={css.statChange}>{node.change}</span>}</p>
        </div>
      )
    case 'progress':
      return (
        <div className={css.progress}>
          <p className={css.progressLabel}><span>{node.label}</span><span>{Math.round(node.value)}%</span></p>
          <div className={css.progressTrack} role="progressbar" aria-label={node.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={node.value}>
            <div style={{ width: `${String(node.value)}%` }} />
          </div>
        </div>
      )
    case 'chart': return <Chart {...node} />
    case 'canvas': return <Canvas {...node} />
    case 'artifact':
      return (
        <Card>
          <CardHeader title={node.title} description={node.description} />
          <div className={css.code}><CodeBlock code={node.code} lang={node.language} lineNumbers copyLabel={t('copy')} copiedLabel={t('copied')} /></div>
        </Card>
      )
    case 'attachment':
      return (
        <div className={css.attachment}>
          <span className={css.attachmentMedia}>{node.image === undefined ? <FileIcon /> : <Picture src={node.image} alt="" />}</span>
          <div className={css.itemBody}>
            <p className={css.itemTitle}>{node.name}</p>
            {node.description !== undefined && <p className={css.meta}>{node.description}</p>}
          </div>
          {node.href !== undefined && <LinkButton href={node.href} variant="ghost" size="sm">{t('open')}</LinkButton>}
        </div>
      )
    case 'agent':
      return (
        <Card>
          <CardHeader title={node.name} badge={node.model} action={<BotIcon />} />
          <CardContent>
            {node.instructions !== undefined && <div><h4 className={css.label}>{t('agent.instructions')}</h4><p className={css.panel}>{node.instructions}</p></div>}
            {node.tools !== undefined && node.tools.length > 0 && (
              <div>
                <h4 className={css.label}>{t('agent.tools')}</h4>
                <Accordion items={node.tools.map(tool => ({
                  label: tool.name, content: <p className={css.muted}>{tool.description}</p>,
                }))} />
              </div>
            )}
            {node.output !== undefined && <div><h4 className={css.label}>{t('agent.output')}</h4><pre className={css.panel}>{node.output}</pre></div>}
          </CardContent>
        </Card>
      )
    case 'field': return <Field node={node} />
    case 'button': return <UiButton node={node} />
    // A newer version of the tool may have recorded a component this build does not know.
    default: return null
  }
}

/** Keeps a card that cannot be drawn from taking the chat down with it. */
class Boundary extends Component<{ readonly fallback: ReactNode; readonly children: ReactNode }, { readonly failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError(): { readonly failed: boolean } { return { failed: true } }
  override render(): ReactNode { return this.state.failed ? this.props.fallback : this.props.children }
}

function Body({ ui, send, t }: { readonly ui: Ui; readonly send: SendFn; readonly t: T }) {
  const fields = useMemo(() => fieldsOf(ui.children), [ui])
  const [values, setValues] = useState<Readonly<Record<string, string>>>(() => Object.fromEntries(fields.map(field => [field.name, field.value ?? ''])))
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState<string | undefined>(undefined)
  const [notice, setNotice] = useState('')
  const press = (button: ButtonNode): void => {
    const empty = button.submit === true ? fields.filter(field => missing(field, values[field.name] ?? '')) : []
    setTried(button.submit === true)
    if (empty.length > 0) { setNotice(t('missing', { fields: empty.map(field => field.label).join(', ') })); return }
    setBusy(true)
    setNotice('')
    void send(messageOf(button, fields, values, t)).catch(() => false).then((ok) => {
      setBusy(false)
      if (ok) setSent(button.message)
      else setNotice(t('failed'))
    })
  }
  const set = (name: string, value: string): void => { setValues(last => ({ ...last, [name]: value })) }
  return (
    <Form.Provider value={{ values, set, tried, busy, sent, press, t }}>
      <div className={css.root} data-crew-card="">
        <Nodes nodes={ui.children} />
        <p className={css.notice} role="status">{notice}</p>
      </div>
    </Form.Provider>
  )
}

/**
 * Draw one card.
 * @param props - checked description, send function and copy.
 * @returns the card, or a short note when it cannot be drawn.
 */
export function UiCard(props: { readonly ui: Ui; readonly send: SendFn; readonly t: T }) {
  return <Boundary fallback={<p className={css.muted}>{props.t('broken')}</p>}><Body {...props} /></Boundary>
}
