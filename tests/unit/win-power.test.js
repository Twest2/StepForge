'use strict';

// Recording raises process priority on Windows (app/win-power.js); stopping puts it back.

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { keepProcessesResponsive, restorePriorities } = require('../../app/win-power');

test('processes go back to the priority they had when recording stops', () => {
  const current = new Map([[10, 0], [20, -7]]); // Normal, Above normal
  const priorities = {
    getPriority: (pid) => { if (!current.has(pid)) throw new Error('no such process'); return current.get(pid); },
    setPriority: (pid, value) => { if (!current.has(pid)) throw new Error('no such process'); current.set(pid, value); },
  };
  const scripts = [];
  const spawn = () => {
    const child = Object.assign(new EventEmitter(), { unref() {}, killed: false, kill() { this.killed = true; } });
    scripts.push(child);
    return child;
  };
  const raise = (pids) => keepProcessesResponsive(pids, { platform: 'win32', spawn, priorities });

  raise([10, 20, 30]);
  for (const pid of current.keys()) current.set(pid, -14); // what the script does
  raise([10]); // raised again mid-recording: the first reading still counts
  scripts[0].emit('exit');

  current.set(40, 0);
  raise([40]);
  current.set(40, 0); // that process ended and another took its id
  const set = priorities.setPriority;
  priorities.setPriority = (pid, value) => { assert.notEqual(pid, 40, 'left alone'); set(pid, value); };

  restorePriorities({ priorities });
  current.delete(40);
  assert.deepEqual([...current], [[10, 0], [20, -7]]);
  assert.equal(scripts[0].killed, false, 'a finished script is left alone');
  assert.equal(scripts.at(-1).killed, true, 'a script still running cannot raise a process afterwards');

  current.set(10, -7);
  restorePriorities({ priorities });
  assert.equal(current.get(10), -7, 'nothing is left to restore');
});

test('nothing happens outside Windows', () => {
  keepProcessesResponsive([10], { platform: 'linux', spawn: () => assert.fail('no script'), priorities: {} });
  restorePriorities({ priorities: { setPriority: () => assert.fail('nothing was raised') } });
});
