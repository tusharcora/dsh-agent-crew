/** The card vocabulary: what `show_ui` accepts and what the browser draws. Named after the shadcn/ui components. */

/** Button and badge looks. */
export type Variant = 'default' | 'secondary' | 'outline' | 'ghost' | 'link' | 'destructive'

/** Continues the chat with `message`, or opens `href`. With `submit`, the card's field values go along. */
export interface ButtonNode {
  readonly type: 'button'
  readonly label: string
  readonly message?: string | undefined
  readonly href?: string | undefined
  readonly submit?: boolean | undefined
  readonly variant?: Variant | undefined
}

/** A titled container. */
export interface CardNode {
  readonly type: 'card'
  readonly title?: string | undefined
  readonly description?: string | undefined
  readonly badge?: string | undefined
  readonly image?: string | undefined
  readonly imageAlt?: string | undefined
  readonly action?: ButtonNode | undefined
  readonly children?: readonly UiNode[] | undefined
  readonly footer?: readonly UiNode[] | undefined
}

/** One labelled group of nodes, a tab or an accordion section. */
export interface Panel {
  readonly label: string
  readonly children: readonly UiNode[]
}

/** One row of a `list`. */
export interface ListItem {
  readonly title: string
  readonly description?: string | undefined
  readonly meta?: string | undefined
  readonly badge?: string | undefined
  readonly badgeVariant?: Variant | undefined
  readonly image?: string | undefined
  readonly href?: string | undefined
  readonly action?: ButtonNode | undefined
}

/** A form field; `name` must be unique within one `show_ui` call. */
export interface FieldNode {
  readonly type: 'field'
  readonly name: string
  readonly label: string
  readonly input: 'text' | 'email' | 'url' | 'tel' | 'number' | 'date' | 'textarea' | 'select' | 'radio' | 'checkbox' | 'switch'
  readonly description?: string | undefined
  readonly placeholder?: string | undefined
  readonly options?: readonly string[] | undefined
  readonly value?: string | undefined
  readonly required?: boolean | undefined
}

/** One step of a `canvas`. */
export interface CanvasStep {
  readonly id: string
  readonly title: string
  readonly description?: string | undefined
  readonly text?: string | undefined
  readonly footer?: string | undefined
}

/** One component. */
export type UiNode =
  | CardNode
  | ButtonNode
  | FieldNode
  | { readonly type: 'tabs'; readonly tabs: readonly Panel[] }
  | { readonly type: 'accordion'; readonly items: readonly Panel[] }
  | { readonly type: 'grid'; readonly columns?: number | undefined; readonly children: readonly UiNode[] }
  | { readonly type: 'row'; readonly children: readonly UiNode[] }
  | { readonly type: 'text'; readonly text: string; readonly muted?: boolean | undefined }
  | { readonly type: 'heading'; readonly text: string }
  | { readonly type: 'badge'; readonly text: string; readonly variant?: Variant | undefined }
  | { readonly type: 'alert'; readonly title: string; readonly text?: string | undefined; readonly variant?: 'default' | 'destructive' | undefined }
  | { readonly type: 'image'; readonly src: string; readonly alt: string }
  | { readonly type: 'separator' }
  | { readonly type: 'list'; readonly items: readonly ListItem[] }
  | { readonly type: 'table'; readonly columns: readonly string[]; readonly rows: readonly (readonly string[])[] }
  | { readonly type: 'stat'; readonly label: string; readonly value: string; readonly change?: string | undefined }
  | { readonly type: 'progress'; readonly label: string; readonly value: number }
  | {
    readonly type: 'chart'
    readonly kind: 'bar' | 'line'
    readonly label: string
    readonly data: readonly { readonly label: string; readonly value: number }[]
  }
  | { readonly type: 'artifact'; readonly title: string; readonly description?: string | undefined; readonly code: string; readonly language?: string | undefined }
  | { readonly type: 'attachment'; readonly name: string; readonly description?: string | undefined; readonly image?: string | undefined; readonly href?: string | undefined }
  | {
    readonly type: 'agent'
    readonly name: string
    readonly model?: string | undefined
    readonly instructions?: string | undefined
    readonly tools?: readonly { readonly name: string; readonly description?: string | undefined }[] | undefined
    readonly output?: string | undefined
  }
  | {
    readonly type: 'canvas'
    readonly steps: readonly CanvasStep[]
    readonly links: readonly { readonly from: string; readonly to: string; readonly dashed?: boolean | undefined }[]
  }

/** What one `show_ui` call shows. */
export interface Ui {
  readonly children: readonly UiNode[]
}
