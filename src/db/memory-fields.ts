/** The Agent's default memory.md starts with a short list of preferences. */
export const memoryFields = ['核心项目', '运行环境', '偏好'] as const;
type MemoryField = (typeof memoryFields)[number];

function preferenceBlock(content: string) {
  const newline = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(newline);
  let start = 0;
  if (/^#\s/.test(lines[0])) start++;
  while (start < lines.length && !lines[start].trim()) start++;
  let end = start;
  while (end < lines.length && /^[-*] /.test(lines[end])) end++;
  return { lines, start, end, newline };
}

function findField(content: string, field: MemoryField) {
  const block = preferenceBlock(content);
  const pattern = new RegExp(`^([-*] +${field}[：:] *)(.*)$`);
  for (let i = block.start; i < block.end; i++) {
    const match = pattern.exec(block.lines[i]);
    if (match) return { ...block, index: i, prefix: match[1], value: match[2] };
  }
  return { ...block, index: -1, prefix: `- ${field}：`, value: '' };
}

export function readMemoryField(content: string, field: MemoryField) {
  return findField(content, field).value;
}

export function editMemoryField(content: string, field: MemoryField, value: string) {
  const { lines, index, end, prefix, newline } = findField(content, field);
  const line = prefix + value;
  if (index >= 0) lines[index] = line;
  else if (value) {
    if (!content) return line;
    const insertAt = end === lines.length && lines.at(-1) === '' ? end - 1 : end;
    lines.splice(insertAt, 0, line);
  }
  return lines.join(newline);
}
