// Optional, version-pinned adapter preparation. Never writes to the installed host.
import { readFileSync, writeFileSync, mkdirSync, realpathSync } from "node:fs";
import { resolve, dirname, relative, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createTooltipAdapter, TOOLTIP_STATUS_KEY } from "../../src/pendant-tooltip.js";

const KEY = JSON.stringify(TOOLTIP_STATUS_KEY);
const hash = value => createHash("sha256").update(value).digest("hex");
function replaceOnce(source, before, after) {
  const index = source.indexOf(before);
  if (index < 0 || source.indexOf(before, index + before.length) >= 0) throw new Error("Pendant adapter anchor is absent or ambiguous.");
  return source.slice(0, index) + after + source.slice(index + before.length);
}
/** Patch one method only, so an anchor cannot match unrelated bundle code. */
function patchSection(source, startMarker, endMarker, edit) {
  const start = source.indexOf(startMarker), end = source.indexOf(endMarker, start);
  if (start < 0 || end < 0) throw new Error("Pendant adapter anchor is absent or ambiguous.");
  const original = source.slice(start, end);
  return replaceOnce(source, original, edit(original));
}
function patchModelTooltip(source, render, find) {
  return patchSection(source, "renderModelTooltipFor(e){", "prepareModelTooltipFor(e){", section => {
    const lookup = find + "(this.options.getModels(),e.provider,e.modelId)";
    const model = replaceOnce(section, "return " + render + "(" + lookup + ",",
      "let __wbModel=" + lookup + ";let __wbBase=" + render + "(__wbModel,");
    return replaceOnce(model, ",n.error)}", ",n.error);return __piWorkbuddyTooltip.append(__wbBase,this.__piWorkbuddyEntries??[],{provider:e.provider,sessionId:this.options.getState().sessionId,modelAvailable:!!__wbModel},Date.now())}");
  });
}

// Every supported host is an exact, reviewed build. Minified names differ between builds,
// so a new version needs its own entry; never relax the hashes to make one fit.
export const HOSTS = Object.freeze({
  "0.41.0": {
    webviewSha256: "88c02dc6b1474e83fb5b8762ef1f26ae2d07abe04145b1b04f0ba519039bc38c",
    extensionSha256: "8c449489dfba9f04fb8e96c2f09640b7ddf69900f6ca0e88ca1a4389b43714d6",
    webview(source) {
      const output = patchModelTooltip(source, "s$", "xn");
      return patchSection(output, "setExtensionStatus(e){", "setExtensionStatusSurface(e){", section => {
        const status = replaceOnce(section, "setExtensionStatus(e){this.extensionStatus.entries=e.map(",
          "setExtensionStatus(e){this.__piWorkbuddyEntries=e.filter(n=>n.key===" + KEY +
          ");this.extensionStatus.entries=e.filter(n=>n.key!==" + KEY + ").map(");
        return replaceOnce(status, "this.ui.footerTooltipController.refresh(this.options.extensionStatusButton,t)}",
          "this.ui.footerTooltipController.refresh(this.options.extensionStatusButton,t);this.ui.footerTooltipController.refreshActive()}");
      });
    },
    extension(source) {
      // A hidden status surface must not drop the private tooltip transport. Other entries stay hidden.
      const output = patchSection(source, "broadcastExtensionStatus(){", "waitForSidebarWebviewReady(", () =>
        "broadcastExtensionStatus(){let visible=this.extensionStatusSurface===\"panel\"||this.extensionStatusSurface===\"both\";let targets=[...this.view?[{source:\"sidebar\"}]:[],...[...this.editorSurfaces.values()].map(n=>({source:\"editor\",surfaceId:n.id}))];for(let target of targets){let entries=this.extensionUiHost.getStatusSnapshot(B(target));if(!visible)entries=entries.filter(entry=>entry.key===" + KEY + ");this.postMessage({type:\"extension_status\",entries},target)}}");
      // Never expose the encoded transport in VS Code's separate status bar either.
      return replaceOnce(output, "refreshStatusBar(){let e=this.getStatusSnapshot(),n=e.flatMap(",
        "refreshStatusBar(){let e=this.getStatusSnapshot().filter(entry=>entry.key!==" + KEY + "),n=e.flatMap(");
    },
  },
  "1.3.0": {
    webviewSha256: "7d46e681945391f2050985789aa98f78e9954b03aa52bed416459c0c2440b001",
    extensionSha256: "549d3cc10b5fed8c83acd032b8e1f883be56b00c9229ebefd2c15858ccc4bff9",
    webview(source) {
      const output = patchModelTooltip(source, "TB", "Vt");
      // renderExtensionStatus() already refreshes an open tooltip in this build. Filter before
      // seenKeys is updated so the transport is not offered in the status visibility menu.
      return replaceOnce(output, "setExtensionStatus(e){this.extensionStatus.entries=e.map(",
        "setExtensionStatus(e){this.__piWorkbuddyEntries=e.filter(n=>n.key===" + KEY +
        ");e=e.filter(n=>n.key!==" + KEY + ");this.extensionStatus.entries=e.map(");
    },
    extension(source) {
      let output = patchSection(source, "broadcastExtensionStatus(){", "waitForSidebarWebviewReady(", section => {
        const gate = replaceOnce(section, "if(this.extensionStatusSurface!==\"panel\"&&this.extensionStatusSurface!==\"both\")return;",
          "let __wbVisible=this.extensionStatusSurface===\"panel\"||this.extensionStatusSurface===\"both\";");
        return replaceOnce(gate, "entries:this.extensionUiHost.getStatusSnapshot(s)}",
          "entries:this.extensionUiHost.getStatusSnapshot(s).filter(entry=>__wbVisible||entry.key===" + KEY + ")}");
      });
      output = replaceOnce(output, "refreshStatusBar(){let e=this.getStatusSnapshot();",
        "refreshStatusBar(){let e=this.getStatusSnapshot().filter(entry=>entry.key!==" + KEY + ");");
      return replaceOnce(output, "async pickVisibleStatuses(){let e=this.getStatusSnapshot(),",
        "async pickVisibleStatuses(){let e=this.getStatusSnapshot().filter(entry=>entry.key!==" + KEY + "),");
    },
  },
});
const hostFor = (field, source) => Object.values(HOSTS).find(host => host[field] === hash(source));

export function patchWebview(source) {
  const host = hostFor("webviewSha256", source);
  if (!host) throw new Error("Unsupported Pendant webview hash; refusing to patch.");
  // This is a module-local helper; no global account cache, network API, or credentials enter the webview.
  return "// pi-workbuddy optional Pendant tooltip adapter v1\nconst __piWorkbuddyTooltip=(" + createTooltipAdapter.toString() + ")();\n" + host.webview(source);
}
export function patchHostExtension(source) {
  const host = hostFor("extensionSha256", source);
  if (!host) throw new Error("Unsupported Pendant broker hash; refusing to patch.");
  return host.extension(source);
}
function within(child, parent) {
  const path = relative(parent, child);
  return path === "" || !path.startsWith("..") && !isAbsolute(path);
}
export function prepareAdapter(sourceDirectory, outputDirectory) {
  const sourceRoot = realpathSync(sourceDirectory);
  const parent = realpathSync(dirname(resolve(outputDirectory)));
  const output = join(parent, resolve(outputDirectory).split(/[\\/]/).at(-1));
  if (within(output, sourceRoot)) throw new Error("Output must not be inside the installed Pendant directory.");
  const pkg = JSON.parse(readFileSync(join(sourceRoot, "package.json"), "utf8"));
  if (pkg.publisher !== "cdervis" || pkg.name !== "vscode-pi" || !Object.hasOwn(HOSTS, pkg.version)) {
    throw new Error("Only cdervis.vscode-pi " + Object.keys(HOSTS).join(" or ") + " is supported by this experimental adapter.");
  }
  const original = readFileSync(join(sourceRoot, "dist", "webview.js"));
  const brokerOriginal = readFileSync(join(sourceRoot, "dist", "extension.js"));
  const host = HOSTS[pkg.version];
  if (hash(original) !== host.webviewSha256 || hash(brokerOriginal) !== host.extensionSha256) {
    throw new Error("Pendant bundle hash does not match the reviewed " + pkg.version + " build; refusing to patch.");
  }
  const patched = patchWebview(original.toString("utf8"));
  const brokerPatched = patchHostExtension(brokerOriginal.toString("utf8"));
  for (const [source, esm] of [[patched, true], [brokerPatched, false]]) {
    const checked = spawnSync(process.execPath, [...(esm ? ["--input-type=module"] : []), "--check"], { input: source, encoding: "utf8", timeout: 15000 });
    if (checked.error || checked.status !== 0) throw new Error("Prepared adapter failed syntax validation; nothing was written.");
  }
  const manifest = { adapter: "pi-workbuddy-tooltip-v2", hostVersion: pkg.version, originalSha256: hash(original),
    preparedSha256: hash(patched), target: "dist/webview.js", brokerOriginalSha256: hash(brokerOriginal),
    brokerPreparedSha256: hash(brokerPatched), brokerTarget: "dist/extension.js", applied: false };
  mkdirSync(output); // Fail if output already exists; never overwrite a previous artifact.
  writeFileSync(join(output, "webview.js"), patched, { flag: "wx" });
  writeFileSync(join(output, "extension.js"), brokerPatched, { flag: "wx" });
  writeFileSync(join(output, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
  return manifest;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 4) throw new Error("Usage: node integrations/pendant/prepare.mjs PENDANT_DIRECTORY NEW_OUTPUT_DIRECTORY");
    const manifest = prepareAdapter(process.argv[2], process.argv[3]);
    console.log(JSON.stringify(manifest, null, 2));
    console.log("Prepared only. Installed Pendant files have NOT been changed.");
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
