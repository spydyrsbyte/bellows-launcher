export const base = new URL("./", import.meta.url);
export const home = new URL("../", base);

export function make(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
}

export function addStyles(url) {
  document.head.append(make("link", { rel: "stylesheet", href: String(url) }));
}

export async function call(name, body) {
  const response = await fetch(new URL(name, base), body && {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Launcher": "1" },
    body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return { ...data, instance: response.headers.get("X-Launcher-Instance") };
}
