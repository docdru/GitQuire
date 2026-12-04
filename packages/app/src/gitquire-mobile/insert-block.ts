export function slashTriggerText(textBeforeCaret: string): string {
  return textBeforeCaret === '' || /\s$/.test(textBeforeCaret) ? '/' : ' /';
}
