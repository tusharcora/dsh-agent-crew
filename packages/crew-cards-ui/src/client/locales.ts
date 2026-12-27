/** Copy around the crew's own card content. */
export const en = {
  yes: 'Yes', no: 'No', choose: 'Choose…', required: 'This is required.', missing: 'Fill in: {fields}.',
  failed: 'That didn’t go through. Try again.', broken: 'This card couldn’t be shown.', sends: 'Sends: {message}',
  copy: 'Copy', copied: 'Copied', open: 'Open',
  'agent.instructions': 'Instructions', 'agent.tools': 'Tools', 'agent.output': 'Output',
}

/** Keys shared by every dictionary. */
export type CrewCardsKey = keyof typeof en

export const zh: Record<CrewCardsKey, string> = {
  yes: '是', no: '否', choose: '请选择…', required: '此项必填。', missing: '请填写：{fields}。',
  failed: '未能发送，请重试。', broken: '无法显示此卡片。', sends: '将发送：{message}',
  copy: '复制', copied: '已复制', open: '打开',
  'agent.instructions': '指令', 'agent.tools': '工具', 'agent.output': '输出',
}
