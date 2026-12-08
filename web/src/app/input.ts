/** File in: drag and drop anywhere on the page, paste, or the file picker. */

interface InputOptions {
  drop: HTMLElement;
  input: HTMLInputElement;
  veil: HTMLElement;
  onFile: (file: File) => void;
}

function hasFiles(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}

export function wireInput({ drop, input, veil, onFile }: InputOptions): void {
  let depth = 0;
  const setOver = (on: boolean): void => {
    veil.classList.toggle("is-on", on);
    drop.classList.toggle("is-over", on);
  };

  window.addEventListener("dragenter", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
    setOver(true);
  });
  window.addEventListener("dragover", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  });
  window.addEventListener("dragleave", (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) setOver(false);
  });
  window.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    setOver(false);
    const file = e.dataTransfer?.files[0];
    if (file) onFile(file);
  });

  window.addEventListener("paste", (e) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest("textarea, input")) return; // let the prompt box paste text
    const file = e.clipboardData?.files[0];
    if (file) {
      e.preventDefault();
      onFile(file);
    }
  });

  input.addEventListener("change", () => {
    const file = input.files?.[0];
    if (file) onFile(file);
    input.value = ""; // allow picking the same file again
  });
}
