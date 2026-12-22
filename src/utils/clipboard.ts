/** Copies text and tells the user how it went. Browsers refuse, for example, on pages without HTTPS or without focus. */
export async function copyText(text: string, notify: (msg: string) => void, doneMsg: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    notify(doneMsg);
    return true;
  } catch {
    notify('Your browser blocked copying. Select the text and copy it by hand.');
    return false;
  }
}
