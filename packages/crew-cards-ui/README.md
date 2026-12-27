# @deepseek-ai/dsh-crew-cards-ui

Draws the cards that [crew-cards](../crew-cards) records, beneath the answer of the turn that showed them. Works for direct `show_ui` calls and for calls from a `run_code` program, and draws the cards again when a chat is reopened.

- **Look:** the shadcn/ui design on dsh's theme colours, in light and dark. The components are written for this package; no shadcn code is included.
- **Buttons:** a button sends its message to the chat as the user, or opens a link. Its tooltip shows the exact message. A submit button adds the card's field values. The text in the message box is left alone.
- **Failures:** a picture that cannot load is left out, and a card that cannot be drawn becomes a short note.
