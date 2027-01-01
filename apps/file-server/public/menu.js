import { icon, make } from "./dom.js";

const menu = make("div", { id: "menu", hidden: true });
menu.setAttribute("role", "menu");
document.body.append(menu);
let before = null;

export function closeMenu(refocus = false) {
  if (menu.hidden) return;
  menu.hidden = true;
  if (refocus) before?.focus();
}

export function openMenu(x, y, items) {
  const entries = items.filter((item, i) => item && (item !== "-" || (i && items.slice(i + 1).some(Boolean))));
  if (menu.hidden) before = document.activeElement;
  menu.replaceChildren(...entries.map(item => {
    if (item === "-") return make("hr");
    const button = make("button", { type: "button", disabled: item.off === true },
      icon(item.icon), make("span", { textContent: item.label }), make("kbd", { textContent: item.keys ?? "" }));
    button.setAttribute("role", "menuitem");
    button.addEventListener("click", () => {
      closeMenu(true);
      item.run();
    });
    return button;
  }));
  menu.hidden = false;
  const { offsetWidth: width, offsetHeight: height } = menu;
  menu.style.left = `${Math.max(4, x + width > innerWidth - 4 ? Math.min(x, innerWidth) - width : x)}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - height - 4))}px`;
  menu.querySelector("button:not(:disabled)")?.focus();
}

menu.addEventListener("keydown", event => {
  const buttons = [...menu.querySelectorAll("button:not(:disabled)")];
  const at = buttons.indexOf(document.activeElement);
  const steps = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 };
  if (event.key in steps) buttons.at(steps[event.key] % buttons.length).focus();
  else if (event.key === "Escape" || event.key === "Tab") closeMenu(true);
  else return;
  event.preventDefault();
  event.stopPropagation();
});
menu.addEventListener("pointermove", event => event.target.closest("button:not(:disabled)")?.focus());
menu.addEventListener("contextmenu", event => event.preventDefault());
addEventListener("pointerdown", event => {
  if (!menu.contains(event.target)) closeMenu();
}, true);
addEventListener("blur", () => closeMenu());
addEventListener("resize", () => closeMenu());
document.addEventListener("scroll", () => closeMenu(), true);
