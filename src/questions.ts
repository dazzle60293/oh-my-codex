import { window } from 'vscode';
import type { Params } from './rpc';

interface Question {
  id: string;
  header: string;
  question: string;
  isOther: boolean;
  isSecret: boolean;
  options: { label: string; description: string }[] | null;
}

async function ask(question: Question) {
  const { header: title, question: prompt, options, isOther, isSecret } = question;
  if (options?.length) {
    const choices = options.map(({ label, description }) => ({
      label: label.replaceAll('$(', '＄('), detail: description.replaceAll('$(', '＄('), answer: label,
    }));
    const other = { label: 'Other…', detail: 'Type your own answer', answer: undefined };
    const selected = await window.showQuickPick(isOther ? [...choices, other] : choices,
      { title, placeHolder: prompt, ignoreFocusOut: true });
    if (!selected || selected.answer !== undefined) return selected?.answer;
  }
  return window.showInputBox({ title, prompt, password: isSecret, ignoreFocusOut: true,
    validateInput: text => text.trim() ? null : 'Enter an answer or press Escape to cancel' });
}

export async function answerQuestions(params: Params): Promise<{ answers: Record<string, { answers: string[] }> }> {
  if (!Array.isArray(params.questions) || !params.questions.length) throw new Error('Codex sent no questions.');
  const answers = new Map<string, { answers: string[] }>();
  for (const question of params.questions) {
    const answer = await ask(question);
    if (answer === undefined) return { answers: {} };
    answers.set(question.id, { answers: [answer] });
  }
  return { answers: Object.fromEntries(answers) };
}
