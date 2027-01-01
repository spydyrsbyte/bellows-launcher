import { call, home, make } from "../../common.js";

const box = make("form", { id: "launcher-login", className: "application standard-form framed" });

const content = make("div", { className: "launcher-content" });
const tabs = make("nav", { className: "launcher-login-tabs", ariaLabel: "Login type" });
let theirs = null;
let onUser = false;

export async function showLogin(purpose) {
  const { enabled, discord, linked } = await call("account/status");
  if (!enabled) return;
  const id = purpose === "join" ? "join-game-form" : "setup-authentication";
  const place = () => {
    theirs = document.querySelector(`#${id}:not(template)`);
    if (!theirs) return;
    for (const option of theirs.querySelectorAll(':is(select[name="userid"], select[name="userId"]) option')) {
      if (linked.includes(option.value)) option.remove();
    }
    if (theirs.previousElementSibling !== box) theirs.before(box);
    const card = onUser ? box : theirs.matches("form") ? theirs : theirs.querySelector("form");
    if (card && card.firstElementChild !== tabs) card.prepend(tabs);
  };
  const choose = user => {
    onUser = user;
    document.body.classList.toggle("launcher-user-login", user);
    for (const [i, tab] of [...tabs.children].entries()) tab.ariaPressed = String(user === (i === 1));
    place();
  };
  tabs.append(...["Foundry", "User"].map((text, i) => {
    const tab = make("button", { type: "button", textContent: text });
    tab.addEventListener("click", () => {
      choose(i === 1);
      tab.focus();
    });
    return tab;
  }));
  box.append(content);
  start(purpose, discord);
  const returning = !!discord && location.hash === "#discord";
  choose(returning);
  if (returning) {
    history.replaceState(null, "", location.pathname + location.search);
    finishDiscord();
  }
  new MutationObserver(place).observe(document.body, { childList: true, subtree: true });
}

function field(label, icon, properties, tag = "input") {
  const input = make(tag, { required: true, ariaLabel: label, ...properties });
  if (tag === "input") input.placeholder = label;
  const group = make("div", { className: "form-group" },
    make("label", { className: "icon", title: label }, make("i", { className: `fa-solid ${icon}` })),
    make("div", { className: "form-fields" }, input));
  return { input, group };
}

function screen(title, hint, groups, submit, send) {
  const problem = make("p", { className: "launcher-problem", role: "alert" });
  const button = make("button", { type: "submit", className: "bright" },
    make("i", { className: "fa-solid fa-check" }), make("span", { textContent: submit }));
  box.onsubmit = async event => {
    event.preventDefault();
    event.stopPropagation();
    button.disabled = true;
    problem.textContent = "";
    try {
      follow(await send());
    } catch (error) {
      problem.textContent = error.message;
      button.disabled = false;
    }
  };
  content.replaceChildren(make("h2", { className: "divider", textContent: title }),
    ...(hint ? [make("p", { className: "hint", textContent: hint })] : []), ...groups, problem,
    make("footer", { className: "form-footer" }, button));
}

async function finishDiscord() {
  try {
    follow(await call("account/discord", {}));
  } catch (error) {
    content.querySelector(".launcher-problem").textContent = error.message;
  }
}

function start(purpose, discord) {
  const name = field("Name", "fa-user", { type: "text", autocomplete: "username" });
  const password = field("Password", "fa-key", { type: "password", autocomplete: "current-password" });
  screen("Log in with your account", "", [name.group, password.group], "Log in",
    () => call("account/login", { name: name.input.value, password: password.input.value, purpose }));
  if (!discord) return;
  const button = make("button", { type: "button", className: "launcher-discord" },
    make("i", { className: "fa-brands fa-discord" }), make("span", { textContent: "Log in with Discord" }));
  button.addEventListener("click", () => {
    location.href = `${discord}?purpose=${purpose}`;
  });
  content.querySelector("h2").after(button);
}

function follow(result) {
  if (result.step === "done") {
    location.href = new URL(result.go, home);
    return;
  }
  if (result.step === "password") {
    const password = field("New password", "fa-key", { type: "password", autocomplete: "new-password", minLength: 8 });
    screen("Choose your password", "The one you were given only works once.", [password.group], "Save and continue",
      () => call("account/password", { ticket: result.ticket, password: password.input.value }));
  }
  if (result.step === "link") {
    const user = field("User", "fa-user", {}, "select");
    user.input.append(make("option", { value: "", textContent: "Choose your user" }),
      ...result.users.map(entry => make("option", { value: entry.id, textContent: entry.name })));
    const password = field("That user's Foundry password", "fa-key", { type: "password", autocomplete: "off", required: false });
    screen("Which user are you?", `You only need to do this once for ${result.world}. If you are not listed, ask your GM to add you.`,
      [user.group, password.group], "Link and join",
      () => call("account/link", { ticket: result.ticket, user: user.input.value, password: password.input.value }));
  }
  content.querySelector("input, select").focus();
}
