# @deepseek-ai/dsh-crew-cards

The `show_ui` tool: an agent describes interactive cards and the user sees them beneath the answer. [crew-cards-ui](../crew-cards-ui) draws them.

- **Input:** `children`, a list of components named after shadcn/ui: cards, grids, tabs, accordions, lists, tables, stats, charts, form fields, buttons, artifacts, attachments, agents and flow diagrams. The tool description lists every property; `src/types.ts` holds the types.
- **Checks:** every description is validated before it is shown. A bad one returns an error that says where the problem is, so the agent can fix it. Links must be `http(s)` or `mailto`, and images `https`.
- **No secrets:** there is no password field, because a submitted value becomes a chat message.
- **`./preset`:** a row for crew presets that hides the `dsh-genui` plugin's instructions, so members learn one card format.
