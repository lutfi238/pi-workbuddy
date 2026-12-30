import assert from "node:assert/strict";
import { test } from "node:test";
import { CREDIT_STATUS_KEY, CREDIT_WIDGET_KEY, formatCreditBalance, registerPendantTooltip } from "../src/native-tooltip-controller.js";
import { TOOLTIP_STATUS_KEY } from "../src/pendant-tooltip.js";

const snapshot = () => ({ creditsTotal: 125, creditsRemaining: 90, creditsUsed: 35, packageCount: 2, fetchedAt: 1000, source: "remote", stale: false });
const tick = () => new Promise(resolve => setImmediate(resolve));
function setup({ enabled = false, showBalance = false, showWidget = false, now } = {}) {
  const handlers = new Map(), statuses = [], balances = [], widgets = [], notices = [], reads = []; let command, authCalls = 0;
  let read = async () => snapshot();
  const reader = { read(...args) { reads.push(args); return read(...args); }, clear() {} };
  const ctx = { mode: "rpc", model: { provider: "workbuddy", id: "deepseek-v4.1-flash" },
    sessionManager: { getSessionId: () => "session-1" },
    ui: { setStatus: (key,text) => {
      if (key === CREDIT_STATUS_KEY) balances.push(text);
      else { assert.equal(key,TOOLTIP_STATUS_KEY); statuses.push(text === undefined ? undefined : JSON.parse(text)); }
    }, setWidget: (key,lines) => { assert.equal(key,CREDIT_WIDGET_KEY); widgets.push(lines); },
      notify: text => notices.push(text) },
    modelRegistry: { async getApiKeyAndHeaders(model) { authCalls++; assert.equal(model.provider,"workbuddy"); return { ok: true, apiKey:"SYNTHETIC_ACCESS", baseUrl:"https://www.workbuddy.ai/v2", headers:{"X-User-Id":"mock-user","X-Domain":"www.workbuddy.ai"} }; } },
  };
  const pi = { on(name,fn) { handlers.set(name,fn); }, registerCommand(name,config) { assert.equal(name,"workbuddy-tooltip"); command = config.handler; } };
  const controller = registerPendantTooltip(pi,{reader,enabled,showBalance,showWidget,...(now ? { now } : {})});
  return { ctx, controller, statuses, balances, widgets, notices, reads, set read(fn) {read=fn;}, get authCalls(){return authCalls;},
    event: name => handlers.get(name)({},ctx), command: action => command(action,ctx) };
}

test("plain credit balance starts automatically in TUI and RPC, refreshes after a turn, and returns after reopening", async () => {
  for (const mode of ["tui", "rpc"]) {
    const s = setup({ showBalance: true });
    s.ctx.mode = mode;
    await s.event("session_start");
    await s.controller.refresh(s.ctx);
    assert.equal(s.balances.at(-1), "WorkBuddy credits: 90 left");
    assert.deepEqual(s.statuses, []);
    s.read = async () => ({ ...snapshot(), creditsRemaining: 0, stale: true });
    await s.event("agent_end");
    await s.controller.refresh(s.ctx);
    assert.equal(s.reads.at(-1)[1].force, true);
    assert.equal(s.balances.at(-1), "WorkBuddy credits: 0 left (stale)");
    await s.event("session_shutdown");
    assert.equal(s.balances.at(-1), undefined);
    await s.event("session_start");
    await s.controller.refresh(s.ctx);
    assert.equal(s.balances.at(-1), "WorkBuddy credits: 0 left (stale)");
    s.ctx.model = { provider: "other", id: "selected" };
    await s.event("model_select");
    assert.equal(s.balances.at(-1), undefined);
  }
});

test("Pendant widget appears automatically with the balance and leaves with the provider", async () => {
  const s = setup({ showBalance: true, showWidget: true });
  await s.event("session_start");
  await s.controller.refresh(s.ctx);
  assert.deepEqual(s.widgets, [["WorkBuddy credits: 90 left"]], "no loading placeholder before the first balance");
  await s.event("agent_end");
  await s.controller.refresh(s.ctx);
  assert.deepEqual(s.widgets.slice(1), [["WorkBuddy credits: loading…"], ["WorkBuddy credits: 90 left"]]);
  s.ctx.model = { provider: "other", id: "selected" };
  await s.event("model_select");
  assert.equal(s.widgets.at(-1), undefined);
  s.ctx.model = { provider: "workbuddy", id: "deepseek-v4.1-flash" };
  await s.controller.refresh(s.ctx);
  assert.deepEqual(s.widgets.at(-1), ["WorkBuddy credits: 90 left"]);
  await s.event("session_shutdown");
  assert.equal(s.widgets.at(-1), undefined);
});

test("Pendant widget is replaced by the hover and returns when the hover is turned off", async () => {
  const s = setup({ showBalance: true, showWidget: true });
  await s.controller.refresh(s.ctx);
  await s.command("on");
  assert.equal(s.widgets.at(-1), undefined);
  assert.equal(s.statuses.at(-1).state, "ready");
  await s.command("off");
  assert.deepEqual(s.widgets.at(-1), ["WorkBuddy credits: 90 left"]);
});

test("Pendant widget stays hidden when credits are unreadable, disabled, or in the TUI", async () => {
  const failed = setup({ showBalance: true, showWidget: true });
  failed.read = async () => { throw new Error("PRIVATE upstream"); };
  await failed.controller.refresh(failed.ctx);
  assert.deepEqual(failed.widgets, []);
  assert.equal(failed.balances.at(-1), "WorkBuddy credits: unavailable");
  const lost = setup({ showBalance: true, showWidget: true });
  await lost.controller.refresh(lost.ctx);
  lost.read = async () => { throw new Error("PRIVATE upstream"); };
  await lost.controller.refresh(lost.ctx, true);
  assert.equal(lost.widgets.at(-1), undefined);
  const tui = setup({ showBalance: true, showWidget: true });
  tui.ctx.mode = "tui";
  await tui.controller.refresh(tui.ctx);
  assert.deepEqual(tui.widgets, []);
  for (const options of [{ showBalance: true }, { showWidget: true }]) {
    const off = setup(options);
    await off.controller.refresh(off.ctx);
    assert.deepEqual(off.widgets, []);
  }
});

test("a host with missing or failing widgets still gets the plain balance", async () => {
  for (const setWidget of [undefined, () => { throw new Error("unsupported"); }]) {
    const s = setup({ showBalance: true, showWidget: true });
    s.ctx.ui.setWidget = setWidget;
    await s.controller.refresh(s.ctx);
    assert.equal(s.balances.at(-1), "WorkBuddy credits: 90 left");
  }
});

test("turning off the RPC tooltip keeps the plain credit balance", async () => {
  const s = setup({ enabled: true, showBalance: true });
  await s.event("session_start");
  await s.controller.refresh(s.ctx);
  assert.equal(s.statuses.at(-1).state, "ready");
  await s.command("off");
  assert.equal(s.statuses.at(-1), undefined);
  assert.equal(s.balances.at(-1), "WorkBuddy credits: 90 left");
});

test("tooltip relay is silent and does no auth/network work until explicitly enabled", async () => {
  const s=setup(); await s.event("session_start"); await s.event("agent_end");
  assert.equal(s.reads.length,0); assert.equal(s.authCalls,0); assert.deepEqual(s.statuses,[]);
  await s.command("on"); assert.equal(s.reads.length,1); assert.equal(s.statuses.at(-1).state,"ready");
  assert.doesNotMatch(JSON.stringify(s.statuses),/SYNTHETIC|mock-user|Authorization/);
});

test("relay uses Pi's resolved account headers without reading auth.json or inventing identity", async () => {
  const s=setup({enabled:true}); await s.event("session_start");
  const [credential,options]=s.reads[0];
  assert.equal(credential.userId,"mock-user"); assert.equal(credential.access,"SYNTHETIC_ACCESS");
  assert.equal(credential.origin,"https://www.workbuddy.ai"); assert.equal(credential.refresh,undefined);
  assert.equal(options.force,false); assert.ok(options.signal); assert.equal(s.statuses.at(-1).sessionId,"session-1");
  await s.command("refresh"); assert.equal(s.reads.at(-1)[1].force,true);
});

test("RPC-only opt-in does not dump encoded status in the normal CLI footer", async () => {
  const s=setup(); s.ctx.mode="tui"; await s.command("on");
  assert.equal(s.reads.length,0); assert.deepEqual(s.statuses,[]); assert.match(s.notices[0],/RPC/);
});

test("switching provider or disposing cancels pending work and cannot republish old data", async () => {
  const s=setup({enabled:true}); let release;
  s.read=()=>new Promise(resolve=>{release=resolve;});
  const pending=s.event("session_start"); await tick();
  const signal=s.reads[0][1].signal;
  s.ctx.model={provider:"other",id:"selected"}; await s.event("model_select");
  assert.equal(signal.aborted,true); assert.equal(s.statuses.at(-1),undefined);
  release(snapshot()); await pending; assert.equal(s.statuses.at(-1),undefined);
  s.controller.dispose();
});

test("late auth completions cannot publish into another session", async () => {
  const s=setup({enabled:true}); let release;
  s.ctx.modelRegistry.getApiKeyAndHeaders=()=>new Promise(resolve=>{release=resolve;});
  const pending=s.event("session_start"); await tick();
  s.ctx.sessionManager.getSessionId=()=>"other-session";
  release({ok:true,apiKey:"PRIVATE",headers:{"X-User-Id":"PRIVATE"}}); await pending;
  assert.equal(s.reads.length,0); assert.equal(s.statuses.some(p=>p?.state==="ready"),false);
});

test("auth failures and malformed/foreign auth are unavailable, without exposing raw errors", async () => {
  for(const auth of [{ok:false,error:"PRIVATE"},{ok:true,baseUrl:"https://evil.example",apiKey:"PRIVATE"}]) {
    const s=setup({enabled:true}); s.ctx.modelRegistry.getApiKeyAndHeaders=async()=>auth;
    await s.event("session_start"); assert.equal(s.statuses.at(-1).state,"unavailable");
    assert.equal(s.reads.length,0); assert.doesNotMatch(JSON.stringify(s.statuses),/PRIVATE|evil/);
  }
  const s=setup({enabled:true}); s.read=async()=>{throw new Error("PRIVATE");};
  await s.event("session_start"); assert.equal(s.statuses.at(-1).state,"unavailable");
  assert.doesNotMatch(JSON.stringify(s.statuses),/PRIVATE/);
});

test("offline policy reaches the reader and shutdown disables further reads", async () => {
  const s=setup({enabled:true}), original=process.env.PI_OFFLINE; process.env.PI_OFFLINE="1";
  try { await s.event("session_start"); assert.equal(s.reads[0][1].allowNetwork,false); }
  finally { if(original===undefined)delete process.env.PI_OFFLINE;else process.env.PI_OFFLINE=original; }
  await s.event("session_shutdown"); assert.equal(s.statuses.at(-1),undefined);
  await s.event("agent_end"); assert.equal(s.reads.length,1);
});

test("concurrent events deduplicate reads; disabling prevents late publication", async () => {
  const s=setup({enabled:true}); let release;
  s.read=()=>new Promise(resolve=>{release=resolve;});
  const a=s.event("session_start"), b=s.event("agent_end"); await tick(); assert.equal(s.reads.length,1);
  await s.command("off"); release(snapshot()); await Promise.all([a,b]);
  assert.equal(s.statuses.at(-1),undefined);
});

test("unsupported status surfaces disable the opt-in relay without breaking the host", async () => {
  const s=setup({enabled:true});s.ctx.ui.setStatus=()=>{throw new Error("PRIVATE");};
  await s.event("session_start");assert.equal(s.authCalls,0);assert.equal(s.reads.length,0);
  await s.event("agent_end");assert.equal(s.authCalls,0);
});

test("status reports relay payload state without querying credits or exposing account data", async () => {
  const s=setup();await s.command("on");const reads=s.reads.length;
  await s.command("status");assert.match(s.notices.at(-1),/payload=ready/);assert.equal(s.reads.length,reads);
  assert.doesNotMatch(s.notices.at(-1),/SYNTHETIC|mock-user|90|125/);
  await s.command("off");await s.command("status");assert.match(s.notices.at(-1),/payload=disabled\. Turn it on with \/workbuddy-tooltip on\./);
});

test("balance formatter shows per-package breakdown and remaining expiry to the left of the total", () => {
  const now = Date.UTC(2030, 4, 1, 0, 0, 0);
  const hour = 3_600_000, day = 86_400_000;
  const items = Object.freeze([
    Object.freeze({ kind: "bonus", total: 30, remaining: 10, used: 20, expiresAt: now + 2 * day + 5 * hour, expiresText: null, ResourceId: "PRIVATE" }),
    Object.freeze({ kind: "base", total: 100, remaining: 80, used: 20, expiresAt: now + 14 * day + 3 * hour, expiresText: null }),
    Object.freeze({ kind: "topup", total: 50, remaining: 25, used: 25, expiresAt: now + 5 * hour + 30 * 60_000, expiresText: null }),
  ]);
  const text = formatCreditBalance("ready", { ...snapshot(), creditsRemaining: 115,
    packageDetails: { state: "complete", count: 3, items } }, now);
  assert.equal(text, "WorkBuddy credits: (Base 80 · exp 14d | Top-up 25 · exp 5h 30m | Bonus 10 · exp 2d 5h) 115 left");
  assert.doesNotMatch(text, /PRIVATE|ResourceId/);
  assert.equal(items[0].kind, "bonus", "formatting must not mutate frozen package items");
});

test("balance formatter handles short/expired durations, server wall-clock time, unknown values, truncation, and partial state", () => {
  const now = Date.UTC(2030, 4, 1, 0, 0, 0);
  const minute = 60_000, hour = 3_600_000, day = 86_400_000;
  const short = formatCreditBalance("ready", { ...snapshot(), creditsRemaining: 40, stale: true,
    packageDetails: { state: "complete", count: 4, items: [
      { kind: "daily", total: 10, remaining: 5, used: 5, expiresAt: null, expiresText: "2030-05-01 23:59:59" },
      { kind: "bonus", total: 10, remaining: 10, used: 0, expiresAt: now - 1000, expiresText: null },
      { kind: "bonus", total: 10, remaining: 10, used: 0, expiresAt: now + 30_000, expiresText: null },
      { kind: "other", total: 15, remaining: 15, used: 0, expiresAt: now + 45 * minute, expiresText: null },
    ] } }, now);
  assert.equal(short, "WorkBuddy credits: (Daily 5 · exp 2030-05-01 23:59:59 server | Bonus 10 · expired | Bonus 10 · exp <1m | Pack 15 · exp 45m) 40 left (stale)");

  const truncated = formatCreditBalance("ready", { ...snapshot(), creditsRemaining: 100,
    packageDetails: { state: "partial", count: 6, items: [
      { kind: "base", total: 50, remaining: null, used: null, expiresAt: null, expiresText: "PRIVATE\nINJECT" },
      { kind: "bonus", total: 10, remaining: 10, used: 0, expiresAt: now + 2 * hour, expiresText: null },
      { kind: "bonus", total: 10, remaining: 10, used: 0, expiresAt: now + 3 * day, expiresText: null },
      { kind: "bonus", total: 10, remaining: 10, used: 0, expiresAt: now + 8 * day, expiresText: null },
      { kind: "bonus", total: 10, remaining: 10, used: 0, expiresAt: now + 9 * day, expiresText: null },
    ] } }, now);
  assert.equal(truncated, "WorkBuddy credits: (Base ? · exp ? | Bonus 10 · exp 2h | Bonus 10 · exp 3d | Bonus 10 · exp 8d | +2 more | partial) 100 left");
  assert.doesNotMatch(truncated, /PRIVATE|INJECT/);

  assert.equal(formatCreditBalance("ready", { ...snapshot(), packageDetails: { state: "unavailable", count: 0, items: [] } }, now),
    "WorkBuddy credits: 90 left");
});

test("automatic credit balance in TUI and RPC includes per-package breakdown and expiry", async () => {
  const now = Date.UTC(2030, 4, 1, 0, 0, 0);
  const day = 86_400_000;
  for (const mode of ["tui", "rpc"]) {
    const s = setup({ showBalance: true, now: () => now });
    s.ctx.mode = mode;
    s.read = async () => ({ ...snapshot(), packageDetails: { state: "complete", count: 2, items: [
      { kind: "base", total: 100, remaining: 80, used: 20, expiresAt: now + 10 * day, expiresText: null },
      { kind: "bonus", total: 25, remaining: 10, used: 15, expiresAt: now + 3 * day, expiresText: null },
    ] } });
    await s.event("session_start");
    await s.controller.refresh(s.ctx);
    assert.equal(s.balances.at(-1), "WorkBuddy credits: (Base 80 · exp 10d | Bonus 10 · exp 3d) 90 left");
  }
});
