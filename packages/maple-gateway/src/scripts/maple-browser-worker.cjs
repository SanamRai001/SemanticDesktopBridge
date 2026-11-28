'use strict';
// A persistent typed browser worker invoked through the existing Power bridge.
// Modes: owned Chromium fixture, bounded HTTPS, or one-shot selected Firefox tab.
// Firefox is never launched/owned here and requires an explicit extension click.
// One JSON command per stdin line; one sanitized JSON receipt per stdout line.
// No remote server, arbitrary JS, user profiles or uncontrolled writes.
const readline = require('node:readline');
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { createOwnedFixture } = require('./maple-owned-browser-fixture.cjs');
const { createBrowserOperations } = require('./maple-browser-operations.cjs');
const { allowedOrigin, requestAllowed } = require('./maple-browser-https-policy.cjs');
const firefoxMailbox = require('./maple-firefox-capture-mailbox.cjs');
const {createRelay: createObservationRelay,allowedSite,
  validObservations} = require('./maple-firefox-observation-relay.cjs');
const {createTaskBudget,DEFAULT_MS} = require('./maple-task-budget.cjs');

const SCHEMA = 'maple.browser-worker/0.1';
const ROOT = path.resolve(__dirname, '..');
const PLAYWRIGHT = path.join(ROOT, 'tools/browser/node_modules/playwright');
const OBSERVE_SOURCE = fs.readFileSync(path.join(ROOT,
  'tools/firefox-feasibility/observe.js'),'utf8');
const ALLOWED = Object.freeze({
  start: ['rid', 'op', 'mode', 'site'],
  status: ['rid', 'op', 'sessionId', 'pageId'],
  inspect: ['rid', 'op', 'sessionId', 'pageId'],
  observe: ['rid', 'op', 'sessionId', 'pageId'],
  navigate: ['rid', 'op', 'sessionId', 'pageId', 'target'],
  stop: ['rid', 'op', 'sessionId', 'pageId'],
  shutdown: ['rid', 'op']
});

function valid(message) {
  if (!message || Array.isArray(message) || typeof message !== 'object' ||
      !Object.hasOwn(ALLOWED, message.op) ||
      !Number.isSafeInteger(message.rid) || message.rid < 1 || message.rid > 999999 ||
      !Object.keys(message).every(key => ALLOWED[message.op].includes(key))) return false;
  if (message.op === 'start') return (message.mode === 'owned_fixture' && Object.keys(message).length === 3) ||
    (message.mode === 'firefox_observe_tab' && Object.keys(message).length === 4 &&
      allowedSite(message.site) !== null) ||
    (['https_readonly','firefox_selected_tab'].includes(message.mode) &&
      Object.keys(message).length === 4 && allowedOrigin(message.site) !== null);
  if (Object.keys(message).length !== ALLOWED[message.op].length) return false;
  if (message.op === 'shutdown') return true;
  if (typeof message.sessionId !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(message.sessionId) ||
      typeof message.pageId !== 'string' ||
      !/^[a-f0-9-]{36}$/.test(message.pageId)) return false;
  return message.op !== 'navigate' || ['fixture', 'site', 'blank'].includes(message.target);
}
const reject = (reason, status = 'BLOCKED') =>
  ({ status, reason, actionExecuted: false, trustedHostPolicy: false });

function worker({launchBrowser, idleTimeoutMs = 300000,
  taskBudgetMs = DEFAULT_MS.browser} = {}) {
  let active = null;
  const observationRelay = createObservationRelay();
  let exiting = false;
  let expired = false;
  let idleTimer = null;
  let taskTimer = null;
  let expiredReason = null;
  let deadlineCleanupPending = false;
  let deadlineCleanupVerified = null;
  let lastDeadlineStep = null;
  const budgetMs = Number.isInteger(taskBudgetMs) && taskBudgetMs >= 50 &&
    taskBudgetMs <= DEFAULT_MS.browser ? taskBudgetMs : DEFAULT_MS.browser;
  const timeoutMs = Number.isInteger(idleTimeoutMs) && idleTimeoutMs >= 50 &&
    idleTimeoutMs <= 300000 ? idleTimeoutMs : 300000;
  const cancelIdle = () => { if (idleTimer) clearTimeout(idleTimer); idleTimer = null; };
  const cancelDeadline = () => { if(taskTimer) clearTimeout(taskTimer); taskTimer=null; };
  const startTime = Date.now();

  async function closeOwned(owned) {
    if (!owned) return {cleanupVerified: true, browserDisconnected: true};
    if (owned.mode === 'firefox_observe_tab') {
      const result = await observationRelay.close(owned);
      return {cleanupVerified:result.cleanupVerified,
        browserDisconnected:'NOT_OWNED',firefoxTabClosed:false};
    }
    if (owned.mode === 'firefox_selected_tab') {
      const result = firefoxMailbox.close(owned);
      return {cleanupVerified: result.cleanupVerified,
        browserDisconnected: 'NOT_OWNED', firefoxTabClosed: false};
    }
    let closed = true;
    try { await owned.context?.close(); } catch { closed = false; }
    try { await owned.browser?.close(); } catch { closed = false; }
    try { await owned.fixture?.close(); } catch { closed = false; }
    const browserDisconnected = !owned.browser?.isConnected();
    return {cleanupVerified: closed && browserDisconnected, browserDisconnected};
  }
  function scheduleDeadline(owned) {
    cancelDeadline();
    const remaining=owned.taskBudget.remainingMs();
    if(remaining===0) {
      expireTask(owned);
      return;
    }
    taskTimer=setTimeout(()=>expireTask(owned),remaining);
    taskTimer.unref();
  }
  function expireTask(owned) {
    if(active!==owned)return;
    cancelIdle();cancelDeadline();
    active=null;expired=true;expiredReason='task_deadline_exceeded';
    lastDeadlineStep=owned.taskBudget.snapshot().lastVerifiedStep;
    owned.taskBudget.stop();
    deadlineCleanupPending=true;
    deadlineCleanupVerified=null;
    closeOwned(owned).then(result=>{
      deadlineCleanupVerified=result.cleanupVerified;
    },()=>{deadlineCleanupVerified=false;}).finally(()=>{
      deadlineCleanupPending=false;
    });
  }
  function timeoutReceipt() {
    return {status:'TIMED_OUT',reason:'task_deadline_exceeded',
      lastVerifiedStep:lastDeadlineStep,actionExecuted:false,
      retryDisposition:'SAFE_TO_RETRY',
      cleanupVerified:deadlineCleanupPending?'UNKNOWN':deadlineCleanupVerified,
      deadlineEnforcement:'LOCAL_COOPERATIVE'};
  }
  function scheduleIdle() {
    if(!active)return;
    cancelIdle();
    idleTimer = setTimeout(() => {
      const previous = active;
      active = null;
      expired = !!previous;
      expiredReason='idle_expired';
      cancelDeadline();
      previous?.taskBudget?.stop();
      closeOwned(previous).catch(() => {});
    }, timeoutMs);
    idleTimer.unref();
  }
  function assertPage(owned) {
    if (!owned.browser.isConnected() ||
        owned.browser.contexts().length !== 1 ||
        owned.context.pages().length !== 1 ||
        owned.context.pages()[0] !== owned.page ||
        owned.page.isClosed() || owned.extraPage ||
        owned.page.url() !== (owned.location === 'blank' ? 'about:blank' :
          owned.location === 'fixture' ? owned.fixture?.url : owned.siteOrigin + '/'))
      throw Error('session_page_changed');
  }
  async function handle(message) {
    if (!valid(message)) return reject('invalid_command');
    if (exiting) return reject('worker_shutting_down');
    const {op} = message;
    if (op === 'shutdown') {
      if(deadlineCleanupPending || deadlineCleanupVerified===false)
        return {status:'UNKNOWN',reason:'previous_task_cleanup_unverified',
          actionExecuted:false,cleanupVerified:false};
      exiting = true;
      cancelIdle();cancelDeadline();
      const previous = active; active = null;
      previous?.taskBudget?.stop();
      const cleanup = await closeOwned(previous);
      return {status: cleanup.cleanupVerified ? 'CLOSED' : 'UNKNOWN',
        reason: cleanup.cleanupVerified ? null : 'cleanup_unverified',
        ...cleanup, actionExecuted: false, shutdown: true};
    }
    if (op === 'start') {
      if (deadlineCleanupPending || deadlineCleanupVerified === false)
        return reject('previous_task_cleanup_unverified');
      if (active) return reject('one_session_already_active');
      if (message.mode === 'firefox_observe_tab') {
        const owned = {mode:message.mode,
          taskBudget:createTaskBudget('browser',{durationMs:budgetMs,
            cleanupReserveMs:Math.min(2000,Math.floor(budgetMs/10))}),
          sessionId:randomUUID(),pageId:randomUUID(),
          site:allowedSite(message.site),location:'awaiting_user_click'};
        const started=await observationRelay.start({...owned,
          durationMs:Math.max(50,owned.taskBudget.remainingMs())});
        if(started.status!=='AWAITING_USER')return {...started,actionExecuted:false};
        active=owned;expired=false;expiredReason=null;
        scheduleIdle();scheduleDeadline(owned);
        return {status:'READY',sessionId:owned.sessionId,pageId:owned.pageId,
          mode:owned.mode,page:'awaiting_user_click',
          approvalRequired:'explicit_firefox_toolbar_click',
          nativeHostConnected:'NOT_ATTESTED',actionExecuted:false,
          trustedHostPolicy:false};
      }
      if (message.mode === 'firefox_selected_tab') {
        // Firefox is NOT our Playwright browser. Await one explicitly clicked
        // snapshot through the existing Windows native messaging host.
        const owned = {mode: message.mode,
          taskBudget:createTaskBudget('browser',{durationMs:budgetMs,
            cleanupReserveMs:Math.min(2000,Math.floor(budgetMs/10))}),
          sessionId: randomUUID(),
          pageId: randomUUID(), site: new URL(message.site).host,
          location: 'awaiting_user_click'};
        const started = firefoxMailbox.start(owned);
        if (started.status !== 'AWAITING_USER') return {
          ...started, actionExecuted: false, trustedHostPolicy: false};
        active = owned;
        expired = false;expiredReason=null;
        scheduleIdle();scheduleDeadline(owned);
        return {status:'READY',sessionId:owned.sessionId,pageId:owned.pageId,
          mode:owned.mode,page:'awaiting_user_click',browserReused:false,
          approvalRequired:'explicit_firefox_toolbar_click',
          nativeHostConnected:'NOT_ATTESTED',actionExecuted:false,
          trustedHostPolicy:false};
      }
      if (!fs.existsSync(path.join(PLAYWRIGHT, 'package.json')) ||
          require(path.join(PLAYWRIGHT, 'package.json')).version !== '1.64.1')
        return reject('pinned_playwright_unavailable', 'UNKNOWN');
      const { chromium } = require(PLAYWRIGHT);
      if (!fs.existsSync(chromium.executablePath()))
        return reject('chromium_unavailable', 'UNKNOWN');
      const owned = {fixture: null, browser: null, context: null,
        page: null, extraPage: false, location: 'blank',
        mode: message.mode, siteOrigin: message.mode === 'https_readonly' ? allowedOrigin(message.site) : null,
        sessionId: randomUUID(), pageId: randomUUID(), startedAt: Date.now(),
        taskBudget:createTaskBudget('browser',{durationMs:budgetMs,
            cleanupReserveMs:Math.min(2000,Math.floor(budgetMs/10))})};
      try {
        if (owned.mode === 'owned_fixture')
          owned.fixture = await createOwnedFixture({variant: 'normal'});
        owned.browser = await (launchBrowser || chromium.launch.bind(chromium))({
          headless:true,timeout:Math.min(15000,Math.max(1,owned.taskBudget.remainingMs()))});
        owned.context = await owned.browser.newContext({
          serviceWorkers: 'block', acceptDownloads: false, permissions: [],
          storageState: {cookies: [], origins: []}
        });
        owned.context.setDefaultTimeout(3000);
        owned.context.setDefaultNavigationTimeout(5000);
        await owned.context.route('**/*', route => {
          const request = route.request();
          let u;
          try { u = new URL(request.url()); } catch { return route.abort('blockedbyclient'); }
          if (owned.mode === 'owned_fixture' && request.method() === 'GET' &&
              request.url() === owned.fixture.url &&
              u.origin === owned.fixture.origin)
            return route.continue();
          if (owned.mode === 'https_readonly' &&
              requestAllowed(request.url(), request.method(), owned.siteOrigin))
            return route.continue();
          return route.abort('blockedbyclient');
        });
        if (typeof owned.context.routeWebSocket === 'function')
          await owned.context.routeWebSocket('**/*', ws => ws.close());
        owned.page = await owned.context.newPage();
        owned.context.on('page', p => {
          if (p !== owned.page) { owned.extraPage = true; p.close().catch(() => {}); }
        });
        owned.page.on('dialog', dialog => dialog.dismiss().catch(() => {}));
        assertPage(owned);
        owned.taskBudget.check();
        active = owned;
        expired = false;expiredReason=null;
        scheduleIdle();scheduleDeadline(owned);
        return {status: 'READY', sessionId: owned.sessionId, pageId: owned.pageId,
          mode: owned.mode, page: 'blank', browserReused: false,
          actionExecuted: false, trustedHostPolicy: false};
      } catch {
        const cleanup = await closeOwned(owned);
        return {status: 'UNKNOWN', reason: 'browser_start_failed', ...cleanup,
          actionExecuted: false};
      }
    }
    const owned = active;
    if (!owned) return expiredReason==='task_deadline_exceeded'
      ? timeoutReceipt() : reject(expired ? 'idle_expired' : 'no_active_session');
    if (message.sessionId !== owned.sessionId || message.pageId !== owned.pageId)
      return reject('session_or_page_identity_mismatch');
    if (op === 'stop') {
      cancelIdle();cancelDeadline();
      owned.taskBudget.stop();
      active = null;
      const cleanup = await closeOwned(owned);
      return {status: cleanup.cleanupVerified ? 'CLOSED' : 'UNKNOWN',
        reason: cleanup.cleanupVerified ? null : 'cleanup_unverified',
        ...cleanup, actionExecuted: false, sessionClosed: true,
        serverAttempts: owned.fixture?.record.attempts ?? 0,
        serverEffects: owned.fixture?.record.effects ?? 0};
    }
    if (owned.taskBudget.remainingMs()===0) {
      expireTask(owned);
      return timeoutReceipt();
    }
    cancelIdle();
    try {
      if (owned.mode === 'firefox_observe_tab') {
        if(op==='navigate'){scheduleIdle();return reject('firefox_navigation_not_supported');}
        if(owned.captureConsumed){scheduleIdle();return {
          status:op==='inspect'?'BLOCKED':'SNAPSHOT_CONSUMED',
          reason:op==='inspect'?'snapshot_already_consumed':'new_grant_required',
          sessionId:owned.sessionId,pageId:owned.pageId,mode:owned.mode,
          actionExecuted:false};}
        if(op==='status'){
          const info=observationRelay.status(owned);scheduleIdle();
          return {...info,sessionId:owned.sessionId,pageId:owned.pageId,
            mode:owned.mode,actionExecuted:false};
        }
        if(op==='inspect'||op==='observe'){
          const info=observationRelay.inspect(owned);
          if(info.status==='READONLY_OK'){
            if(active!==owned||owned.taskBudget.remainingMs()===0)
              return timeoutReceipt();
            owned.taskBudget.verify('selected_tab_observed');
            owned.captureConsumed=true;
            const clean=await observationRelay.close(owned);
            info.adapterRequestClosed=clean.cleanupVerified;
          }
          scheduleIdle();
          return {...info,sessionId:owned.sessionId,pageId:owned.pageId,
            mode:owned.mode,actionExecuted:false};
        }
        scheduleIdle();return reject('unsupported_firefox_operation');
      }
      if (owned.mode === 'firefox_selected_tab') {
        if (op === 'navigate') { scheduleIdle(); return reject('firefox_navigation_not_supported'); }
        if (op === 'status') {
          if (owned.captureConsumed) { scheduleIdle(); return {
            status:'SNAPSHOT_CONSUMED',reason:'new_session_and_click_required',
            sessionId:owned.sessionId,pageId:owned.pageId,mode:owned.mode,
            liveTabIdentityProven:false,actionExecuted:false}; }
          const info = firefoxMailbox.status(owned);
          scheduleIdle();
          return {...info,sessionId:owned.sessionId,pageId:owned.pageId,
            mode:owned.mode,actionExecuted:false,
            liveTabIdentityProven:false};
        }
        if (op === 'inspect') {
          if (owned.captureConsumed) { scheduleIdle(); return reject('snapshot_already_consumed'); }
          const info = firefoxMailbox.inspect(owned);
          if (info.status === 'READONLY_OK') {
            if(active!==owned || owned.taskBudget.remainingMs()===0)
              return timeoutReceipt();
            owned.taskBudget.verify('selected_tab_inspected');
            owned.captureConsumed = true;
            const clean = firefoxMailbox.close(owned);
            info.adapterRequestClosed = clean.cleanupVerified;
          }
          scheduleIdle();
          return {...info,sessionId:owned.sessionId,pageId:owned.pageId,
            mode:owned.mode,actionExecuted:false};
        }
        scheduleIdle();
        return reject('unsupported_firefox_operation');
      }
      assertPage(owned);
      if (op === 'status') {
        scheduleIdle();
        return {status: 'READONLY_OK', sessionId: owned.sessionId,
          pageId: owned.pageId, mode: owned.mode, page: owned.location,
          browserReused: true, connected: true, actionExecuted: false};
      }
      if (op === 'observe') {
        if(owned.location==='blank'){scheduleIdle();return reject('page_not_ready');}
        const result=await owned.page.evaluate(OBSERVE_SOURCE);
        assertPage(owned);
        if(active!==owned || owned.taskBudget.remainingMs()===0)
          return timeoutReceipt();
        if(result?.schema!=='maple.selected-tab-observation/0.1'||
          result?.readOnly!==true||result?.inputValuesIncluded!==false||
          !validObservations(result.observations)){
          scheduleIdle();return reject('semantic_observation_unavailable');
        }
        owned.taskBudget.verify('semantic_observation');
        scheduleIdle();
        return {status:'READONLY_OK',sessionId:owned.sessionId,
          pageId:owned.pageId,mode:owned.mode,page:owned.location,
          observations:result.observations,readOnly:true,
          actionExecuted:false,inputValuesRead:false,pageTextRead:true,
          source:'maple_managed_browser'};
      }
      if (op === 'inspect') {
        const ops = createBrowserOperations({page: owned.page,
          assertPage: async () => assertPage(owned)});
        const info = await ops.inspectControls({limit: 30});
        if(active!==owned || owned.taskBudget.remainingMs()===0)
          return timeoutReceipt();
        owned.taskBudget.verify('control_inspection');
        scheduleIdle();
        return {status: 'READONLY_OK', sessionId: owned.sessionId,
          pageId: owned.pageId, page: owned.location,
          roleCounts: info.counts, truncated: info.truncated,
          inputValuesRead: false, pageTextRead: false, actionExecuted: false};
      }
      if (op === 'navigate') {
        if (message.target === 'fixture' && owned.mode !== 'owned_fixture' ||
            message.target === 'site' && owned.mode !== 'https_readonly')
          return reject('target_outside_session_scope');
        const targetUrl = message.target === 'fixture' ? owned.fixture.url :
          message.target === 'site' ? owned.siteOrigin + '/' : 'about:blank';
        try {
          const response = await owned.page.goto(targetUrl, {
            waitUntil: 'domcontentloaded',
            timeout: Math.min(10000,Math.max(1,owned.taskBudget.remainingMs()))
          });
          if(active!==owned || owned.taskBudget.remainingMs()===0)
            return timeoutReceipt();
          if (message.target === 'site' &&
             (!response || response.status() < 200 || response.status() >= 400 ||
              response.url() !== targetUrl ||
              !/^text\/html|^application\/xhtml\+xml/i.test(response.headers()['content-type'] || '')))
            throw Error('unverified_https_document');
          owned.location = message.target;
          assertPage(owned);
          if (owned.location !== 'blank' && await owned.page.locator('body').count() !== 1)
            throw Error('document_missing');
          if(active!==owned || owned.taskBudget.remainingMs()===0)
            return timeoutReceipt();
          owned.taskBudget.verify('page_navigated');
          scheduleIdle();
          return {status: 'VERIFIED', sessionId: owned.sessionId,
            pageId: owned.pageId, page: owned.location,
            verification: 'fresh_owned_page_url_and_document',
            actionExecuted: true, externalWrites: false};
        } catch {
          // A navigation may have occurred. Do not repeat it blindly.
          if(active!==owned || owned.taskBudget.remainingMs()===0)
            return timeoutReceipt();
          scheduleIdle();
          return {status: 'UNKNOWN', reason: 'navigation_outcome_uncertain',
            actionExecuted: true, externalWrites: false};
        }
      }
    } catch {
      if(active!==owned || owned.taskBudget.remainingMs()===0)
        return timeoutReceipt();
      scheduleIdle();
      return {status: 'UNKNOWN', reason: 'page_or_browser_unavailable',
        actionExecuted: false};
    }
    return reject('unsupported_operation');
  }
  async function cleanup() {
    exiting = true;
    cancelIdle();cancelDeadline();
    const old = active; active = null;
    old?.taskBudget?.stop();
    return closeOwned(old);
  }
  return {handle, cleanup, startedAt: startTime, shouldExit: () => exiting};
}
function serve() {
  const core = worker();
  const input = readline.createInterface({input: process.stdin, crlfDelay: Infinity,
    terminal: false});
  let queue = Promise.resolve();
  let closed = false;
  const write = (rid, result) => process.stdout.write(JSON.stringify({
    schema: SCHEMA, rid: Number.isSafeInteger(rid) ? rid : null, ...result
  }) + '\n');
  input.on('line', line => {
    queue = queue.then(async () => {
      let request;
      try { if (Buffer.byteLength(line, 'utf8') > 2048) throw Error(); request = JSON.parse(line); }
      catch { write(null, reject('invalid_json_or_size')); return; }
      const receipt = await core.handle(request).catch(() => reject('worker_error', 'UNKNOWN'));
      write(request?.rid, receipt);
      if (core.shouldExit()) { closed = true; input.close(); }
    });
  });
  input.on('close', () => {
    queue.finally(async () => {
      await core.cleanup();
      if (closed) process.exitCode = 0;
    }).catch(() => { process.exitCode = 2; });
  });
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => {
      input.close();
      queue.finally(() => core.cleanup()).finally(() => { process.exitCode = 0; });
    });
}
module.exports = { worker, valid };
if (require.main === module) serve();
