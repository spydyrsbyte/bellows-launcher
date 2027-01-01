import { $, dialog, icon, make, tell } from "./dom.js";
import { api } from "./transfers.js";

const LANGUAGES = {
  json: ["json", "json map"], javascript: ["javascript", "js mjs cjs ts"], css: ["css", "css scss less"],
  html: ["html", "html htm hbs svg xml"], markdown: ["markdown", "md"]
};
const LIBRARY = "./lib/";
let open = null;

export const isOpen = () => !!open;
const dirty = () => !!open && open.view.text() !== open.saved;

async function codeEditor(text, extension, changed) {
  const load = name => import(`${LIBRARY}${name}`);
  const [{ basicSetup }, { EditorView, keymap }, { Compartment, EditorState }, language, { tags }, { indentWithTab }] = await Promise.all(
    ["codemirror", "@codemirror/view", "@codemirror/state", "@codemirror/language", "@lezer/highlight", "@codemirror/commands"].map(load));
  const extras = [];
  const [known] = Object.values(LANGUAGES).filter(([, list]) => list.split(" ").includes(extension));
  if (known) {
    const pack = await load(`@codemirror/lang-${known[0]}`);
    extras.push(pack[known[0]](extension === "ts" ? { typescript: true } : {}));
    if (extension === "json") {
      const { linter, lintGutter } = await load("@codemirror/lint");
      const check = pack.jsonParseLinter();
      extras.push(lintGutter(), linter(view => view.state.doc.length ? check(view) : []));
    }
  }
  const colours = language.HighlightStyle.define([
    { tag: [tags.keyword, tags.operatorKeyword, tags.modifier], color: "#ff9d76" },
    { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "#b5d98a" },
    { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "#f2c55c" },
    { tag: [tags.propertyName, tags.attributeName], color: "#8fc9f0" },
    { tag: [tags.tagName, tags.typeName, tags.className, tags.heading], color: "#f0a8c8" },
    { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: "#cdb4f6" },
    { tag: tags.comment, color: "#958c9f", fontStyle: "italic" },
    { tag: tags.heading, fontWeight: "bold" }, { tag: tags.link, textDecoration: "underline" }, { tag: tags.invalid, color: "#ff9a85" }
  ]);
  const theme = EditorView.theme({
    "&": { height: "100%", color: "#f3efe6", backgroundColor: "#17151a", fontSize: "14px" },
    ".cm-scroller": { fontFamily: "ui-monospace, Consolas, Menlo, monospace", lineHeight: "1.55" },
    ".cm-content": { caretColor: "#ee9b3a" }, ".cm-cursor": { borderLeftColor: "#ee9b3a" },
    ".cm-gutters": { backgroundColor: "#17151a", color: "#7d7586", border: "0" },
    ".cm-activeLine": { backgroundColor: "#ffffff0a" }, ".cm-activeLineGutter": { backgroundColor: "#ffffff0a", color: "#f3efe6" },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground": { backgroundColor: "#5a4526" },
    ".cm-panels": { backgroundColor: "#211e26", color: "#f3efe6" }, ".cm-textfield": { backgroundColor: "#100e13", border: "1px solid #3d3846" },
    ".cm-button": { backgroundImage: "none", backgroundColor: "#2e2a35", border: "1px solid #3d3846" },
    ".cm-lint-marker-error": { content: "normal", width: "9px", height: "9px", margin: "6px 0 0 2px", borderRadius: "50%", backgroundColor: "#ff6b52" },
    ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "underline wavy #ff6b52" },
    ".cm-lintPoint-error:after": { borderBottomColor: "#ff6b52" },
    ".cm-tooltip": { backgroundColor: "#2e2a35", border: "1px solid #514a5e" }, ".cm-searchMatch": { backgroundColor: "#6b5a1e" }
  }, { dark: true });
  const wrap = new Compartment();
  const shell = make("div", { className: "code" });
  const root = shell.attachShadow({ mode: "open" });
  const box = make("div");
  box.style.height = "100%";
  root.append(box);
  const view = new EditorView({
    root, parent: box,
    state: EditorState.create({
      doc: text,
      extensions: [keymap.of([indentWithTab]), basicSetup, ...extras, theme, language.syntaxHighlighting(colours), wrap.of([]),
        EditorView.updateListener.of(update => update.docChanged && changed())]
    })
  });
  return {
    element: shell, text: () => view.state.doc.toString(), focus: () => view.focus(), destroy: () => view.destroy(),
    wrap: on => view.dispatch({ effects: wrap.reconfigure(on ? EditorView.lineWrapping : []) })
  };
}

function plainEditor(text, changed) {
  const area = make("textarea", { value: text, spellcheck: false, ariaLabel: "File contents", wrap: "off" });
  area.addEventListener("input", changed);
  return { element: area, text: () => area.value, focus: () => area.focus(), destroy() {}, wrap: on => { area.wrap = on ? "soft" : "off"; } };
}

export async function edit(path, saved) {
  if (open && !await close()) return;
  let file;
  try {
    file = await api(`text?path=${encodeURIComponent(path)}`);
  } catch (error) {
    return tell(`${path.split("/").pop()} cannot be opened here`, error.message);
  }
  const name = path.split("/").pop();
  const extension = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  const mark = file.text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const windows = (file.text.match(/\r\n/g)?.length ?? 0) * 2 > (file.text.match(/\n/g)?.length ?? 0);
  const text = file.text.slice(mark.length).replace(/\r\n?/g, "\n");
  const view = await codeEditor(text, extension, status).catch(error => {
    console.warn("Using the plain editor:", error);
    return plainEditor(text, status);
  });
  open = { path, name, extension, mark, windows, view, saved: text, modified: file.modified, done: saved, wrapped: false };
  $("editor-body").replaceChildren(view.element);
  $("editor-name").textContent = path;
  $("editor-wrap").ariaPressed = "false";
  $("editor").hidden = false;
  status();
  view.focus();
}

function status(text) {
  if (!open) return;
  const changed = dirty();
  $("editor-state").textContent = typeof text === "string" ? text : changed ? "Not saved" : "";
  $("editor-save").disabled = !changed;
}

export async function save(force = false) {
  if (!open || (!force && !dirty()) || open.saving) return true;
  const file = open;
  const text = file.view.text();
  if (file.extension === "json" && !force) {
    try {
      JSON.parse(text);
    } catch (error) {
      const answer = await dialog("This JSON has a mistake in it", `${error.message}. Foundry may not be able to read the file.`, [], [["Save anyway", "yes", false], ["Keep editing", "", true]]);
      if (answer !== "yes") return false;
    }
  }
  file.saving = true;
  status("Saving…");
  let problem = null;
  try {
    const contents = file.mark + (file.windows ? text.replaceAll("\n", "\r\n") : text);
    ({ modified: file.modified } = await api("text", { path: file.path, text: contents, modified: file.modified, force }));
    file.saved = text;
    file.done();
  } catch (error) {
    problem = error;
  }
  file.saving = false;
  status(problem ? undefined : dirty() ? "Not saved" : "Saved");
  if (!problem) return true;
  if (!problem.changed) {
    await tell("The file was not saved", problem.message);
    return false;
  }
  const answer = await dialog("This file changed while you were editing", "Saving now replaces the newer version on the server with yours.", [], [["Replace it with mine", "yes", false], ["Keep editing", "", true]]);
  return answer === "yes" ? save(true) : false;
}

export async function close() {
  if (dirty()) {
    const answer = await dialog(`Save changes to ${open.name}?`, "", [], [["Keep editing", "", false], ["Don't save", "drop", false], ["Save", "save", true]]);
    if (!answer || (answer === "save" && !await save())) return false;
  }
  open?.view.destroy();
  open = null;
  $("editor").hidden = true;
  $("editor-body").replaceChildren();
  $("files").focus();
  return true;
}

$("editor-save").addEventListener("click", () => save());
$("editor-close").addEventListener("click", close);
$("editor-wrap").addEventListener("click", () => {
  open.wrapped = !open.wrapped;
  open.view.wrap(open.wrapped);
  $("editor-wrap").ariaPressed = String(open.wrapped);
});
addEventListener("keydown", event => {
  if (!open || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "s") return;
  event.preventDefault();
  if (!$("dialog").open) save();
}, true);
addEventListener("beforeunload", event => {
  if (dirty()) event.preventDefault();
});
