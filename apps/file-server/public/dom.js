export const $ = id => document.getElementById(id);

export function make(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
}

export function icon(name) {
  const element = make("i", { className: `fa-solid ${name}` });
  element.setAttribute("aria-hidden", "true");
  return element;
}

export function size(bytes) {
  if (bytes === null || bytes === undefined) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++; }
  return `${i && bytes < 100 ? bytes.toFixed(1) : Math.round(bytes)} ${units[i]}`;
}

let last = Promise.resolve();

export function dialog(...content) {
  last = last.then(() => show(...content));
  return last;
}

function show(title, text, fields, buttons) {
  const box = $("dialog");
  const form = box.firstElementChild;
  form.replaceChildren(make("h2", { textContent: title }), ...(text ? [make("p", { textContent: text })] : []), ...fields,
    make("div", { className: "buttons" }, ...buttons.map(([label, value, main]) => {
      const button = make("button", { type: main ? "submit" : "button", value, textContent: label, className: main ? "main" : "" });
      if (!main) button.addEventListener("click", () => box.close(value));
      return button;
    })));
  box.returnValue = "";
  box.showModal();
  (form.querySelector("input[type=text]") ?? form.querySelector(".main")).focus();
  return new Promise(done => box.addEventListener("close", () => done(box.returnValue), { once: true }));
}

export const tell = (title, text) => dialog(title, text, [], [["OK", "", true]]);

export async function askClash(name, old, mine = "", choices = [["Skip", "", false], ["Replace it", "replace", true]]) {
  const all = make("input", { type: "checkbox" });
  const theirs = old.size === null ? "There is already a folder with this name here." : `The one already here is ${size(old.size)}, changed ${new Date(old.modified).toLocaleString()}.`;
  const answer = await dialog(`${name} already exists`, `${theirs} ${mine} If you replace it, the old one goes to the trash.`.replace("  ", " "),
    [make("label", {}, all, "Do the same for the rest")], choices);
  return { answer, all: all.checked };
}
