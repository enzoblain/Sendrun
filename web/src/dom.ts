type Child = Node | string | false | null | undefined;
type Props = Record<string, string | number | boolean | undefined | ((event: Event) => void)>;

/**
 * Creates an element. Text always goes through text nodes, never through HTML:
 * most of what this page shows was written by strangers.
 *
 * @param props attributes, or listeners when the name starts with `on`
 */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (typeof value === "function") element.addEventListener(name.slice(2), value);
    else element.setAttribute(name, value === true ? "" : String(value));
  }
  element.append(...children.filter((child): child is Node | string => child !== false && child !== null && child !== undefined));
  return element;
}

/** Replaces the content of an element. */
export function fill(element: Element, ...children: Child[]): void {
  element.replaceChildren(...children.filter((child): child is Node | string => child !== false && child !== null && child !== undefined));
}

/** A link to another site. */
export const outside = (href: string, text: string): HTMLAnchorElement => h("a", { href, target: "_blank", rel: "noopener noreferrer" }, text);

/** Moves focus to a title that was just added, so that it is read and seen. */
export function focusOn(element: HTMLElement, block: "nearest" | "start" = "nearest"): void {
  element.tabIndex = -1;
  element.focus({ preventScroll: true });
  element.scrollIntoView({ block });
}

/**
 * Says something to screen readers without moving focus. The region has to be
 * in the page before its text changes.
 */
export function announce(text: string): void {
  let region = document.getElementById("live");
  if (!region) {
    region = h("div", { id: "live", role: "status", class: "visually-hidden" });
    document.body.append(region);
  }
  region.textContent = text;
}

/** A button that copies a text and says so. */
export function copyButton(label: string, text: string, kind = "secondary", onCopied?: () => void): HTMLButtonElement {
  const button = h("button", { type: "button", class: kind }, label);
  let timer: ReturnType<typeof setTimeout> | undefined;
  button.addEventListener("click", async () => {
    let done = "Copied";
    try {
      await navigator.clipboard.writeText(text);
      onCopied?.();
    } catch {
      done = "Select the text to copy it";
    }
    button.textContent = done;
    announce(done);
    clearTimeout(timer);
    timer = setTimeout(() => (button.textContent = label), 2_500);
  });
  return button;
}

/**
 * A button for something that takes time: it says what is going on, and a
 * second click does nothing. It keeps focus, unlike a disabled button.
 */
export function actionButton(label: string, action: (say: (text: string) => void) => Promise<void>, kind = "primary"): HTMLButtonElement {
  const button = h("button", { type: "button", class: kind }, label);
  button.addEventListener("click", () => void busy(button, action));
  return button;
}

/** Runs an action behind a button, as `actionButton` does. */
export async function busy(button: HTMLButtonElement, action: (say: (text: string) => void) => Promise<void>): Promise<void> {
  if (button.getAttribute("aria-busy") === "true") return;
  const label = button.textContent ?? "";
  button.setAttribute("aria-busy", "true");
  button.setAttribute("aria-disabled", "true");
  try {
    await action((text) => {
      button.textContent = text;
      announce(text);
    });
  } finally {
    button.removeAttribute("aria-busy");
    button.removeAttribute("aria-disabled");
    button.textContent = label;
  }
}

/**
 * Replaces the content of a panel that may have focus, and gives it to the
 * same button in the new content, or else to its title.
 */
export function refill(panel: HTMLElement, heading: HTMLElement, ...children: Parameters<typeof fill>[1][]): void {
  const active = document.activeElement;
  const key = panel.contains(active) && active instanceof HTMLElement ? (active.dataset.key ?? "") : undefined;
  fill(panel, ...children);
  if (key === undefined || panel.contains(document.activeElement)) return;
  const same = key === "" ? undefined : [...panel.querySelectorAll<HTMLElement>("[data-key]")].find((element) => element.dataset.key === key);
  if (same) same.focus({ preventScroll: true });
  else focusOn(heading);
}
