/**
 * Pure RTL-aware keyboard navigation and horizontal scroll state helpers
 * for EmployeeCredentialsModal.
 */

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/**
 * Determine whether a keyboard event target is an editable form control.
 * @param {EventTarget | { tagName?: string, isContentEditable?: boolean } | null} target
 * @returns {boolean}
 */
export function isEditableKeyboardTarget(target) {
  if (!target || typeof target !== 'object') return false;
  if (target.isContentEditable) return true;
  const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
  return EDITABLE_TAGS.has(tag);
}

/**
 * Compute horizontal overflow and directional scroll availability.
 * In CSSOM View for `dir="rtl"`, `scrollLeft` starts at 0 on the right edge
 * and becomes negative down to `-(scrollWidth - clientWidth)` at the left edge.
 *
 * @param {{ scrollLeft?: number, scrollWidth?: number, clientWidth?: number, isRtl?: boolean }} params
 * @returns {{ hasOverflow: boolean, canScrollLeft: boolean, canScrollRight: boolean }}
 */
export function computeScrollEdgeState({
  scrollLeft = 0,
  scrollWidth = 0,
  clientWidth = 0,
  isRtl = true
} = {}) {
  const maxScroll = Math.max(0, Number(scrollWidth || 0) - Number(clientWidth || 0));
  const hasOverflow = maxScroll > 2;
  if (!hasOverflow) {
    return { hasOverflow: false, canScrollLeft: false, canScrollRight: false };
  }

  const currentLeft = Number(scrollLeft || 0);
  if (isRtl) {
    return {
      hasOverflow: true,
      canScrollLeft: currentLeft > -(maxScroll - 2),
      canScrollRight: currentLeft < -2
    };
  }

  return {
    hasOverflow: true,
    canScrollLeft: currentLeft > 2,
    canScrollRight: currentLeft < maxScroll - 2
  };
}

/**
 * Map a keyboard event inside the credentials modal to a scroll or close action.
 *
 * @param {{
 *   key?: string,
 *   shiftKey?: boolean,
 *   ctrlKey?: boolean,
 *   metaKey?: boolean,
 *   altKey?: boolean,
 *   isInputTarget?: boolean,
 *   isSubModalOpen?: boolean,
 *   isRtl?: boolean,
 *   scrollWidth?: number,
 *   clientWidth?: number,
 *   reducedMotion?: boolean
 * }} params
 * @returns {{ type: 'scroll_by' | 'scroll_to' | 'close_submodal' | 'close_modal' | 'noop', left?: number, top?: number, behavior?: 'auto' | 'smooth', preventDefault: boolean }}
 */
export function computeKeyboardScrollAction({
  key = '',
  shiftKey = false,
  ctrlKey = false,
  metaKey = false,
  altKey = false,
  isInputTarget = false,
  isSubModalOpen = false,
  isRtl = true,
  scrollWidth = 0,
  clientWidth = 0,
  reducedMotion = false
} = {}) {
  if (ctrlKey || metaKey || altKey) {
    return { type: 'noop', preventDefault: false };
  }

  if (key === 'Escape') {
    return {
      type: isSubModalOpen ? 'close_submodal' : 'close_modal',
      preventDefault: true
    };
  }

  if (isInputTarget || isSubModalOpen) {
    return { type: 'noop', preventDefault: false };
  }

  const behavior = reducedMotion ? 'auto' : 'smooth';
  const horizontalStep = shiftKey ? 400 : 140;
  const maxScroll = Math.max(0, Number(scrollWidth || 0) - Number(clientWidth || 0));

  switch (key) {
    case 'ArrowLeft':
      return {
        type: 'scroll_by',
        left: -horizontalStep,
        top: 0,
        behavior,
        preventDefault: true
      };
    case 'ArrowRight':
      return {
        type: 'scroll_by',
        left: horizontalStep,
        top: 0,
        behavior,
        preventDefault: true
      };
    case 'ArrowUp':
      return {
        type: 'scroll_by',
        left: 0,
        top: -80,
        behavior,
        preventDefault: true
      };
    case 'ArrowDown':
      return {
        type: 'scroll_by',
        left: 0,
        top: 80,
        behavior,
        preventDefault: true
      };
    case 'Home':
      return {
        type: 'scroll_to',
        left: 0,
        behavior,
        preventDefault: true
      };
    case 'End':
      return {
        type: 'scroll_to',
        left: isRtl ? -maxScroll : maxScroll,
        behavior,
        preventDefault: true
      };
    default:
      return { type: 'noop', preventDefault: false };
  }
}
