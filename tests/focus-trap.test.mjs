import test from 'node:test';
import assert from 'node:assert/strict';
import { trapDialogFocus } from '../src/lib/focus-trap.ts';

function focusable(name) {
  return {
    name,
    focused: 0,
    focus() {
      this.focused += 1;
    },
  };
}

test('dialog focus stays inside the modal and wraps at both ends', () => {
  const close = focusable('close');
  const name = focusable('name');
  const submit = focusable('submit');
  const items = [close, name, submit];

  assert.equal(trapDialogFocus(items, null, false), true);
  assert.equal(close.focused, 1);

  assert.equal(trapDialogFocus(items, null, true), true);
  assert.equal(submit.focused, 1);

  assert.equal(trapDialogFocus(items, submit, false), true);
  assert.equal(close.focused, 2);

  assert.equal(trapDialogFocus(items, close, true), true);
  assert.equal(submit.focused, 2);

  assert.equal(trapDialogFocus(items, name, false), false);
  assert.equal(name.focused, 0);
});
