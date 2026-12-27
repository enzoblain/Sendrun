import { h } from "./dom.ts";

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/** A labelled control with its help and its error, tied together for screen readers. */
export interface Field {
  readonly root: HTMLElement;
  readonly control: Control;
  readonly label: string;
  /** Shows an error, or removes it. */
  fail(message?: string): void;
}

/**
 * Waits for the end of a click in progress: an error that appears under the
 * pointer moves the button away, and the click is lost.
 */
function afterPress(run: () => void): void {
  if (!pressed) return run();
  const done = (): void => {
    removeEventListener("pointerup", done);
    removeEventListener("pointercancel", done);
    setTimeout(run);
  };
  addEventListener("pointerup", done);
  addEventListener("pointercancel", done);
}

let pressed = false;
addEventListener("pointerdown", () => (pressed = true), true);
for (const end of ["pointerup", "pointercancel"]) addEventListener(end, () => (pressed = false), true);

/**
 * @param check run when the visitor leaves the field, never while typing
 */
export function field(label: string, control: Control, options: { hint?: string; check?: () => string | undefined } = {}): Field {
  const { id } = control;
  const error = h("p", { class: "field-error", id: `${id}-error`, "aria-live": "polite" });
  const hint = options.hint !== undefined && h("p", { class: "hint", id: `${id}-hint` }, options.hint);
  control.setAttribute("aria-describedby", hint ? `${id}-hint ${id}-error` : `${id}-error`);
  const fail = (message?: string) => {
    error.textContent = message ?? "";
    if (message === undefined) control.removeAttribute("aria-invalid");
    else control.setAttribute("aria-invalid", "true");
  };
  control.addEventListener("input", () => fail());
  if (options.check) {
    const { check } = options;
    // An empty field left behind is not a mistake yet: submitting tells.
    control.addEventListener("blur", () => afterPress(() => control.value.trim() !== "" && fail(check())));
  }
  return { root: h("div", { class: "field" }, h("label", { for: id }, label), hint, control, error), control, label, fail };
}

/** A text field for `field`. Browsers neither complete nor correct it: it holds addresses and amounts. */
export const input = (id: string, props: Record<string, string> = {}): HTMLInputElement =>
  h("input", { id, name: id, type: "text", autocomplete: "off", spellcheck: "false", ...props });

/** A list for `field`, with `value` chosen. */
export const select = (id: string, options: readonly (readonly [value: string, text: string])[], value: string): HTMLSelectElement => {
  const element = h("select", { id, name: id }, ...options.map(([key, text]) => h("option", { value: key }, text)));
  element.value = value;
  return element;
};
