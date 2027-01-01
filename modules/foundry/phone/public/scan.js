import { draw } from "./qr.js";

const LOGOUT = "#sidebar :is([data-action=logout], [data-app=logout]), .app :is([data-action=logout], [data-app=logout]), .application :is([data-action=logout], [data-app=logout])";

export function addScanButton(base, make) {
  const add = () => {
    for (const logout of document.querySelectorAll(LOGOUT)) {
      if (logout.parentElement.querySelector(".launcher-phone-scan")) continue;
      const button = make("button", { type: "button", className: "launcher-phone-scan" }, make("i", { className: "fas fa-mobile-screen" }), " Use My Phone");
      button.addEventListener("click", () => show(base, make));
      logout.before(button);
    }
  };
  Hooks.on("renderSettings", add);
  add();
}

function address(base) {
  const link = new URL("phone/link", base);
  if (!/^(localhost|127\..*|\[::1\])$/.test(link.hostname)) return link;
  const { local } = game.data.addresses ?? {};
  if (!local) throw new Error("Foundry does not know this PC's network address. Open Foundry by its network address and try again.");
  return new URL(link.pathname, local);
}

function show(base, make) {
  const canvas = make("canvas");
  const text = make("p", { textContent: "Scan this with your phone's camera." });
  const where = make("small");
  const close = make("button", { type: "button", textContent: "Close" });
  const dialog = make("dialog", { id: "launcher-phone-code" }, text, canvas, where, close);
  let timer;

  const renew = () => game.socket.emit("launcher.phone.key", ({ key, lifetime, error }) => {
    if (!dialog.open) return;
    try {
      if (error) throw new Error(error);
      const link = address(base);
      where.textContent = link.host;
      link.hash = key;
      draw(canvas, link.href);
      timer = setTimeout(renew, lifetime - 10_000);
    } catch (problem) {
      canvas.hidden = true;
      text.textContent = problem.message;
    }
  });
  const used = () => {
    dialog.close();
    ui.notifications.info("Your phone is signed in.");
  };

  game.socket.on("launcher.phone.used", used);
  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    clearTimeout(timer);
    game.socket.off("launcher.phone.used", used);
    dialog.remove();
  });
  document.body.append(dialog);
  dialog.showModal();
  renew();
}
