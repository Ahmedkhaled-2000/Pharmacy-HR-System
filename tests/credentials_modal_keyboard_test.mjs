import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeKeyboardScrollAction,
  computeScrollEdgeState,
  isEditableKeyboardTarget
} from '../src/utils/credentialsModalKeyboard.js';

describe('credentialsModalKeyboard - RTL keyboard navigation & scroll state', () => {
  test('ArrowLeft scrolls visually left by -140px and Shift+ArrowLeft by -400px', () => {
    const normal = computeKeyboardScrollAction({ key: 'ArrowLeft' });
    assert.deepEqual(normal, {
      type: 'scroll_by',
      left: -140,
      top: 0,
      behavior: 'smooth',
      preventDefault: true
    });

    const shifted = computeKeyboardScrollAction({ key: 'ArrowLeft', shiftKey: true });
    assert.deepEqual(shifted, {
      type: 'scroll_by',
      left: -400,
      top: 0,
      behavior: 'smooth',
      preventDefault: true
    });
  });

  test('ArrowRight scrolls visually right by +140px and Shift+ArrowRight by +400px', () => {
    const normal = computeKeyboardScrollAction({ key: 'ArrowRight' });
    assert.deepEqual(normal, {
      type: 'scroll_by',
      left: 140,
      top: 0,
      behavior: 'smooth',
      preventDefault: true
    });

    const shifted = computeKeyboardScrollAction({ key: 'ArrowRight', shiftKey: true });
    assert.deepEqual(shifted, {
      type: 'scroll_by',
      left: 400,
      top: 0,
      behavior: 'smooth',
      preventDefault: true
    });
  });

  test('ArrowUp and ArrowDown scroll vertically by -80px / +80px', () => {
    const up = computeKeyboardScrollAction({ key: 'ArrowUp' });
    assert.deepEqual(up, {
      type: 'scroll_by',
      left: 0,
      top: -80,
      behavior: 'smooth',
      preventDefault: true
    });

    const down = computeKeyboardScrollAction({ key: 'ArrowDown' });
    assert.deepEqual(down, {
      type: 'scroll_by',
      left: 0,
      top: 80,
      behavior: 'smooth',
      preventDefault: true
    });
  });

  test('Home and End jump to start (0) and RTL/LTR extreme edge', () => {
    const home = computeKeyboardScrollAction({
      key: 'Home',
      isRtl: true,
      scrollWidth: 1400,
      clientWidth: 1000
    });
    assert.deepEqual(home, {
      type: 'scroll_to',
      left: 0,
      behavior: 'smooth',
      preventDefault: true
    });

    const endRtl = computeKeyboardScrollAction({
      key: 'End',
      isRtl: true,
      scrollWidth: 1400,
      clientWidth: 1000
    });
    assert.deepEqual(endRtl, {
      type: 'scroll_to',
      left: -400,
      behavior: 'smooth',
      preventDefault: true
    });

    const endLtr = computeKeyboardScrollAction({
      key: 'End',
      isRtl: false,
      scrollWidth: 1400,
      clientWidth: 1000
    });
    assert.deepEqual(endLtr, {
      type: 'scroll_to',
      left: 400,
      behavior: 'smooth',
      preventDefault: true
    });
  });

  test('Escape closes sub-modal first if open, otherwise closes main modal (even from inputs)', () => {
    const closeSub = computeKeyboardScrollAction({
      key: 'Escape',
      isSubModalOpen: true,
      isInputTarget: true
    });
    assert.deepEqual(closeSub, {
      type: 'close_submodal',
      preventDefault: true
    });

    const closeMain = computeKeyboardScrollAction({
      key: 'Escape',
      isSubModalOpen: false,
      isInputTarget: true
    });
    assert.deepEqual(closeMain, {
      type: 'close_modal',
      preventDefault: true
    });
  });

  test('Ignores arrow keys and Home/End when focus is inside an editable input target', () => {
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']) {
      const action = computeKeyboardScrollAction({ key, isInputTarget: true });
      assert.deepEqual(action, { type: 'noop', preventDefault: false });
    }
  });

  test('Ignores arrow keys when quick-edit sub-modal is open or modifier keys are held', () => {
    assert.deepEqual(
      computeKeyboardScrollAction({ key: 'ArrowLeft', isSubModalOpen: true }),
      { type: 'noop', preventDefault: false }
    );
    assert.deepEqual(
      computeKeyboardScrollAction({ key: 'ArrowLeft', ctrlKey: true }),
      { type: 'noop', preventDefault: false }
    );
  });

  test('Respects reducedMotion flag by setting behavior to auto', () => {
    const action = computeKeyboardScrollAction({ key: 'ArrowLeft', reducedMotion: true });
    assert.equal(action.behavior, 'auto');
  });

  test('computeScrollEdgeState accurately detects overflow and RTL scroll edges', () => {
    assert.deepEqual(
      computeScrollEdgeState({ scrollLeft: 0, scrollWidth: 1000, clientWidth: 1000, isRtl: true }),
      { hasOverflow: false, canScrollLeft: false, canScrollRight: false }
    );

    assert.deepEqual(
      computeScrollEdgeState({ scrollLeft: 0, scrollWidth: 1300, clientWidth: 1000, isRtl: true }),
      { hasOverflow: true, canScrollLeft: true, canScrollRight: false }
    );

    assert.deepEqual(
      computeScrollEdgeState({ scrollLeft: -150, scrollWidth: 1300, clientWidth: 1000, isRtl: true }),
      { hasOverflow: true, canScrollLeft: true, canScrollRight: true }
    );

    assert.deepEqual(
      computeScrollEdgeState({ scrollLeft: -300, scrollWidth: 1300, clientWidth: 1000, isRtl: true }),
      { hasOverflow: true, canScrollLeft: false, canScrollRight: true }
    );
  });

  test('isEditableKeyboardTarget detects input, textarea, select, and contentEditable', () => {
    assert.equal(isEditableKeyboardTarget({ tagName: 'INPUT' }), true);
    assert.equal(isEditableKeyboardTarget({ tagName: 'textarea' }), true);
    assert.equal(isEditableKeyboardTarget({ tagName: 'SELECT' }), true);
    assert.equal(isEditableKeyboardTarget({ tagName: 'DIV', isContentEditable: true }), true);
    assert.equal(isEditableKeyboardTarget({ tagName: 'DIV', isContentEditable: false }), false);
    assert.equal(isEditableKeyboardTarget(null), false);
  });
});
