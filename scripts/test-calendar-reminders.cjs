'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function harness(initialEvents, initialTime) {
  let now = Date.parse(initialTime || '2026-03-20T09:00:00Z');
  let timer;
  let events = initialEvents;
  const badge = { hidden: true, textContent: '', setAttribute: function(name, value) { this[name] = value; } };
  const nodes = {};
  function node() {
    return {
      textContent: '', style: { setProperty: function() {} }, listeners: {},
      setAttribute: function(name, value) { this[name] = value; },
      addEventListener: function(name, fn) { this.listeners[name] = fn; },
      contains: function() { return false; }
    };
  }
  const host = node();
  Object.defineProperty(host, 'innerHTML', {
    get: function() { return this.html || ''; },
    set: function(value) {
      this.html = value;
      if (value) ['.calendar-reminder', '.calendar-reminder-open', '.calendar-reminder-close',
        '.calendar-reminder-kicker', '.calendar-reminder-title', '.calendar-reminder-detail']
        .forEach(function(key) { nodes[key] = node(); });
    }
  });
  host.setAttribute = function() {};
  host.querySelector = function(selector) { return nodes[selector]; };
  const document = {
    hidden: false,
    body: { appendChild: function() {} },
    createElement: function() { return host; },
    getElementById: function() { return host; },
    querySelectorAll: function() { return [badge]; },
    querySelector: function(selector) {
      return selector === '.tabs' ? { getBoundingClientRect: function() { return { bottom: 60 }; } } : null;
    },
    addEventListener: function() {}
  };
  class ClockDate extends Date {
    constructor(value) { super(value === undefined ? now : value); }
    static now() { return now; }
  }
  const opened = [];
  const window = {
    S: { page: 'app', user: 'fondateur', authRole: 'fondateur', sessionToken: 'test' },
    USERS: { fondateur: { tabs: ['calendrier'] } },
    document: document,
    setInterval: function(fn) { timer = fn; return 1; },
    clearInterval: function() { timer = null; },
    addEventListener: function() {},
    fetch: async function() {
      if (events instanceof Error) throw events;
      return { ok: true, json: async function() { return { ok: true, events: events }; } };
    },
    open: function(url, target, features) { opened.push({ url: url, target: target, features: features }); },
    BoanCalendar: { openReminder: function(item) { opened.push({ event: item }); } }
  };
  const context = vm.createContext({ window: window, Date: ClockDate, console: { error: function() {} } });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'services', 'calendar-reminders.js'), 'utf8'), context);
  return {
    window: window, badge: badge, host: host, nodes: nodes, opened: opened,
    advance: function(ms) { now += ms; timer(); },
    setEvents: function(value) { events = value; },
    settle: async function() { for (let i = 0; i < 8; i++) await Promise.resolve(); }
  };
}

function event(id, date, start) {
  return { id: id, date: date, start: start, title: id, concernedRoles: ['fondateur'] };
}

async function run() {
  const opening = harness([event('A', '2026-03-20', '10:00')]);
  opening.window.BoanReminders.start();
  await opening.settle();
  assert.equal(opening.badge.textContent, '1');
  opening.advance(3999);
  assert.equal(opening.host.innerHTML, '');
  opening.advance(1);
  assert.equal(opening.nodes['.calendar-reminder-title'].textContent, 'A');
  opening.nodes['.calendar-reminder'].listeners.mouseenter();
  opening.advance(7000);
  assert.notEqual(opening.host.innerHTML, '', 'hover pauses the opening card');
  opening.nodes['.calendar-reminder'].listeners.mouseleave();
  opening.advance(1999);
  assert.notEqual(opening.host.innerHTML, '');
  opening.advance(1);
  assert.equal(opening.host.innerHTML, '', 'distant opening card closes six unpaused seconds after opening the app');

  const thirty = harness([event('A', '2026-03-20', '09:30')]);
  thirty.window.BoanReminders.start();
  await thirty.settle();
  thirty.advance(4000);
  thirty.advance(2000);
  assert.notEqual(thirty.host.innerHTML, '', 'an event within 30 minutes keeps its six-second opening card');
  thirty.advance(4000);
  assert.equal(thirty.host.innerHTML, '');

  const justOverThirty = harness([event('A', '2026-03-20', '09:30')], '2026-03-20T08:59:58Z');
  justOverThirty.window.BoanReminders.start();
  await justOverThirty.settle();
  justOverThirty.advance(4000);
  assert.notEqual(justOverThirty.host.innerHTML, '');
  justOverThirty.advance(2000);
  assert.equal(justOverThirty.host.innerHTML, '', 'the 30-minute threshold is measured at app opening');

  const slowLoad = harness([event('A', '2026-03-20', '10:00')]);
  slowLoad.window.BoanReminders.start();
  slowLoad.advance(7000);
  await slowLoad.settle();
  assert.equal(slowLoad.host.innerHTML, '', 'a distant reminder is not shown after its opening window has elapsed');

  const meeting = event('Meet', '2026-03-20', '09:10');
  meeting.meetUrl = 'https://meet.google.com/abc-defg-hij';
  const withMeet = harness([meeting]);
  withMeet.window.BoanReminders.start();
  await withMeet.settle();
  assert.match(withMeet.nodes['.calendar-reminder-open']['aria-label'], /Google Meet/);
  withMeet.nodes['.calendar-reminder-open'].listeners.click();
  assert.deepEqual(withMeet.opened[0], { url: meeting.meetUrl, target: '_blank', features: 'noopener,noreferrer' });
  const withoutMeet = harness([event('Sans lien', '2026-03-20', '09:10')]);
  withoutMeet.window.BoanReminders.start();
  await withoutMeet.settle();
  withoutMeet.nodes['.calendar-reminder-open'].listeners.click();
  assert.equal(withoutMeet.opened[0].event.title, 'Sans lien', 'events without a Meet link open in the calendar');

  const boundary = harness([
    event('quarter', '2026-03-20', '09:16'),
    event('day', '2026-03-21', '09:00'),
    event('later', '2026-03-21', '09:01')
  ]);
  boundary.window.BoanReminders.start();
  await boundary.settle();
  assert.equal(boundary.badge.textContent, '2', '24 hours is included; later is excluded');
  boundary.advance(60000);
  assert.equal(boundary.badge.textContent, '3', 'the event enters at exactly 24 hours');
  assert.equal(boundary.nodes['.calendar-reminder-kicker'].textContent, 'Dans 15 min');
  assert.equal(boundary.nodes['.calendar-reminder-title'].textContent, 'quarter');
  boundary.nodes['.calendar-reminder-close'].listeners.click();
  boundary.advance(1000);
  assert.equal(boundary.host.innerHTML, '', 'closed occurrence does not reappear');
  boundary.setEvents(new Error('offline'));
  await boundary.window.BoanReminders.refresh(true);
  assert.equal(boundary.host.innerHTML, '', 'a failed read never displays a stale card');
  assert.equal(boundary.badge.hidden, true, 'a failed read clears the unconfirmed count');
  boundary.setEvents([]);
  await boundary.window.BoanReminders.refresh(true);
  assert.equal(boundary.badge.hidden, true, 'removed events clear the badge');

  const queue = harness([event('A', '2026-03-20', '09:10'), event('B', '2026-03-20', '09:10')]);
  queue.window.BoanReminders.start();
  await queue.settle();
  assert.equal(queue.nodes['.calendar-reminder-title'].textContent, 'A');
  queue.nodes['.calendar-reminder-close'].listeners.click();
  assert.equal(queue.nodes['.calendar-reminder-title'].textContent, 'B', 'simultaneous reminders queue');
  queue.setEvents([]);
  await queue.window.BoanReminders.refresh(true);
  assert.equal(queue.host.innerHTML, '', 'deletion removes a displayed reminder');
  const moved = harness([event('A', '2026-03-20', '09:10')]);
  moved.window.BoanReminders.start();
  await moved.settle();
  moved.setEvents([event('A', '2026-03-20', '11:00')]);
  await moved.window.BoanReminders.refresh(true);
  assert.equal(moved.host.innerHTML, '', 'moving an imminent event outside the window removes its card');
  assert.equal(moved.badge.textContent, '1', 'the moved event stays in the 24-hour count');
  queue.window.S.page = 'login';
  queue.window.BoanReminders.sync();
  assert.equal(queue.host.innerHTML, '');
  console.log('Calendar reminders: timing, thresholds, queue and invalidation passed.');
}

run().catch(function(error) { console.error(error); process.exitCode = 1; });
