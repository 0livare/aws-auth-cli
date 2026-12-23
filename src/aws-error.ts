/**
 * Turn the AWS CLI's one-line error into short lines: drops the
 * "aws: [ERROR]: An error occurred (Code) when calling the X operation"
 * preamble, and puts each validation error on its own line.
 */
export function awsErrorLines(stderr: string): string[] {
  return stderr
    .split('\n')
    .map((line) => line.trim().replace(/^aws: \[ERROR\]:\s*/, ''))
    .filter(Boolean)
    .flatMap((line) => {
      const match = line.match(
        /^An error occurred \(([^)]+)\) when calling the \S+ operation(?: \([^)]*\))?:\s*(.*)$/,
      )
      if (!match) return [line]
      const [, code, message] = match
      const validation = message.match(
        /^\d+ validation errors? detected: (.*)$/,
      )
      if (!validation) return [`${code}: ${message}`]
      return [
        `${code}:`,
        ...validation[1].split(/; (?=Value )/).map((error) => `- ${error}`),
      ]
    })
}

/** Word-wrap to the terminal so continuation lines keep the indent */
export function indentAndWrap(
  lines: string[],
  indent: string,
  columns = process.stderr.columns || Infinity,
): string {
  const width = Math.max(columns - indent.length, 20)
  const out: string[] = []
  for (const line of lines) {
    const hang = line.startsWith('- ') ? '  ' : ''
    let current = ''
    for (const word of line.split(' ')) {
      if (current && current.length + 1 + word.length > width) {
        out.push(current)
        current = hang + word
      } else {
        current = current ? `${current} ${word}` : word
      }
    }
    out.push(current)
  }
  return out.map((line) => indent + line).join('\n')
}
