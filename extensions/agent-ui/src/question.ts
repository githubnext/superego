// A question as it's drawn: the context the agent gave (Markdown), then the question itself, which heads the
// options. The question is the last paragraph, unless that's a list or code: then it's all context.

export type Parts = { context: string; ask: string }

export function partsOf(question: string): Parts {
  const paragraphs = question.trim().split(/\n[ \t]*\n/)
  const last = paragraphs.at(-1)!.trim()
  if (/^([-*+•]\s|\d+[.)]\s|```|>|\|)/.test(last)) return { context: question.trim(), ask: '' }
  return { context: paragraphs.slice(0, -1).join('\n\n').trim(), ask: last }
}

/** What's typed, as an answer: a number picks that option; anything else is the answer itself. */
export function answerOf(typed: string, options: { label: string }[]): string {
  const picked = /^\s*(\d+)\s*$/.exec(typed)
  const option = picked ? options[Number(picked[1]) - 1] : undefined
  return option ? option.label : typed
}
