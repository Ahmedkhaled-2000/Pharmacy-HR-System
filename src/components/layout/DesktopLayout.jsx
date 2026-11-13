import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useLiveRealTime } from '../../hooks/useLiveRealTime';
import { getCycleDateRange } from '../../utils/periodEngine';
import { getNotificationTarget, getNotificationTargetTab, isRequestNotification } from '../../utils/notificationEngine';
import { triggerAndroidApkDownload } from '../../utils/nativeAppUpdater';
import { getPublicSystemUrl } from '../../utils/systemUrlHelper';
import { isModuleAllowed, isUserEligibleForSwitcher } from '../../utils/permissionUtils';
import AndroidSettingsModal from '../modals/AndroidSettingsModal';
import OwnerOverrideModal from '../common/OwnerOverrideModal';
import { useData } from '../../context/DataContext';

// ── تحميل استباقي ذكي وخامل لأقسام النظام مع منع التكرار وإلغاء الاستدعاءات العشوائية ──
let prefetchDebounceTimer = null;
const preloadedTabsSet = new Set();

const preloadTabModule = (targetTab) => {
  if (!targetTab || preloadedTabsSet.has(targetTab)) return;
  preloadedTabsSet.add(targetTab);
  try {
    switch (targetTab) {
      case 'payroll':
      case 'payroll-group':
        import('../payroll/PayrollModule');
        break;
      case 'employees':
      case 'attendance':
      case 'electronic-attendance':
      case 'roster':
        import('../employees/EmployeesHubModule');
        break;
      case 'branches':
        import('../branches/BranchManagementModule');
        break;
      case 'requests':
        import('../requests/RequestsModule');
        break;
      case 'leaves-tracking':
        import('../leaves/LeavesTrackingModule');
        break;
      case 'adjustments-module':
        import('../adjustments/AdjustmentsModule');
        break;
      case 'settings':
        import('../settings/SettingsModule');
        break;
      default:
        break;
    }
  } catch { }
};

const scheduleTabPreload = (targetTab) => {
  if (!targetTab || preloadedTabsSet.has(targetTab)) return;
  if (prefetchDebounceTimer) clearTimeout(prefetchDebounceTimer);
  prefetchDebounceTimer = setTimeout(() => {
    if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
      window.requestIdleCallback(() => preloadTabModule(targetTab), { timeout: 3000 });
    } else {
      preloadTabModule(targetTab);
    }
  }, 600);
};

const cancelTabPreload = () => {
  if (prefetchDebounceTimer) {
    clearTimeout(prefetchDebounceTimer);
    prefetchDebounceTimer = null;
  }
};

// ── مكون ذري فائق الأداء لعرض التوقيت اللحظي دون إعادة رسم شريط القوائم والغلاف الرئيسي ──
const DesktopLiveClockBadge = React.memo(function DesktopLiveClockBadge({ variant = 'full' }) {
  const liveTime = useLiveRealTime(1000);

  if (variant === 'compact') {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }} title={liveTime.isServerSynced ? '🌐 التوقيت الفعلي الموثق من الخادم' : '⏱️ التوقيت المباشر'}>
        <span style={{
          width: '6px',
          height: '6px',
          borderRadius: '50%',
          background: liveTime.isServerSynced ? '#22c55e' : '#f59e0b'
        }} />
        <span style={{ fontWeight: 800, fontFamily: 'monospace', color: 'var(--primary)' }}>
          ⏰ {liveTime.formatted12Time}
        </span>
      </div>
    );
  }

  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      gap: '8px',
      padding: '4px 10px',
      background: 'var(--surface-muted)',
      borderRadius: '8px',
      border: '1px solid var(--border)',
      fontSize: '11.5px',
      boxShadow: '0 2px 5px rgba(0,0,0,0.03)'
    }} title={liveTime.isServerSynced ? '🌐 التوقيت الفعلي الموثق من الخادم' : '⏱️ التوقيت المباشر'}>
      <span style={{
        width: '7px',
        height: '7px',
        borderRadius: '50%',
        background: liveTime.isServerSynced ? '#22c55e' : '#f59e0b',
        boxShadow: liveTime.isServerSynced ? '0 0 6px #22c55e' : 'none',
        flexShrink: 0
      }} />
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', lineHeight: '1.2' }}>
        <span style={{ fontWeight: 'bold', color: 'var(--primary)', fontFamily: 'monospace', fontSize: '11.5px' }}>
          ⏰ {liveTime.formatted12Time}
        </span>
        <span style={{ color: 'var(--text-muted)', fontSize: '10px' }}>
          {liveTime.fullArabicDate}
        </span>
      </div>
    </div>
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 🌟 ADAPTIVE DROPDOWN ITEM WITH SMART BIDIRECTIONAL FLYOUT (Anti-Clipping Engine)
// ─────────────────────────────────────────────────────────────────────────────
function DesktopNavDropdownItem({
  child,
  isChildActive,
  hasSubChildren,
  isFlyoutOpen,
  isFocused,
  isFlyoutFocused,
  focusedFlyoutIndex,
  buttonRef,
  flyoutButtonRefs,
  onHover,
  onLeave,
  onFlyoutSubHover,
  handleSubItemClick,
  activeTab,
  activeSubTab
}) {
  const itemContainerRef = useRef(null);
  const [flyoutPlacement, setFlyoutPlacement] = useState({
    direction: 'left', // 'left' or 'right'
    top: '-4px',
    bottom: 'auto',
    maxHeight: 'calc(100vh - 40px)'
  });

  useEffect(() => {
    if (!isFlyoutOpen || !itemContainerRef.current) return;

    const calculatePlacement = () => {
      if (!itemContainerRef.current) return;
      const rect = itemContainerRef.current.getBoundingClientRect();
      const flyoutWidth = 330;
      const padding = 12;

      // Available space on left and right of this item container
      const spaceLeft = rect.left - padding;
      const spaceRight = window.innerWidth - rect.right - padding;

      // In RTL, default direction is left.
      // BUT if space on the left is less than flyoutWidth and space on right has more clearance:
      let direction = 'left';
      if (spaceLeft < flyoutWidth && spaceRight > spaceLeft) {
        direction = 'right';
      } else if (spaceLeft >= flyoutWidth) {
        direction = 'left';
      } else {
        direction = spaceRight >= spaceLeft ? 'right' : 'left';
      }

      // Calculate vertical space
      const subItemsCount = child.subChildren?.length || 4;
      const estimatedHeight = Math.min(subItemsCount * 56 + 24, 620);
      let top = '-4px';
      let bottom = 'auto';

      if (rect.top + estimatedHeight > window.innerHeight - padding) {
        if (rect.bottom >= estimatedHeight + padding) {
          top = 'auto';
          bottom = '-4px';
        } else {
          // If neither top nor bottom fits directly, shift upwards smoothly
          const overflowBottom = (rect.top + estimatedHeight) - (window.innerHeight - padding);
          top = `-${Math.max(4, overflowBottom)}px`;
          bottom = 'auto';
        }
      }

      const availableHeight = Math.min(620, window.innerHeight - 24);

      setFlyoutPlacement({
        direction,
        top,
        bottom,
        maxHeight: `${availableHeight}px`
      });
    };

    calculatePlacement();
    window.addEventListener('resize', calculatePlacement);
    return () => window.removeEventListener('resize', calculatePlacement);
  }, [isFlyoutOpen, child.subChildren]);

  return (
    <div
      ref={itemContainerRef}
      style={{ position: 'relative' }}
      onMouseEnter={onHover}
      onMouseLeave={onLeave}
    >
      <button
        ref={buttonRef}
        type="button"
        tabIndex={isFocused ? 0 : -1}
        onClick={() => handleSubItemClick(child)}
        className={`desktop-menu-item-btn ${isFocused ? 'is-keyboard-focused' : ''}`}
        style={{
          display: 'flex',
          alignItems: 'flex-start',
          gap: '10px',
          padding: '9px 12px',
          borderRadius: '8px',
          border: isFocused ? '2px solid #059669' : '2px solid transparent',
          background: isFocused
            ? 'rgba(16, 185, 129, 0.1)'
            : isChildActive
              ? 'var(--primary-light)'
              : isFlyoutOpen
                ? 'var(--hover)'
                : 'transparent',
          boxShadow: isFocused ? '0 0 0 2.5px rgba(16, 185, 129, 0.25), 0 2px 8px rgba(0, 0, 0, 0.08)' : 'none',
          color: 'var(--text, #1e293b)',
          cursor: 'pointer',
          textAlign: 'right',
          width: '100%',
          transition: 'background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease',
          outline: 'none'
        }}
        onMouseEnter={() => {
          scheduleTabPreload(child.targetTab || child.id);
        }}
        onTouchStart={() => {
          preloadTabModule(child.targetTab || child.id);
        }}
        onMouseLeave={() => {
          cancelTabPreload();
        }}
      >
        <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <span style={{ fontSize: '18px', marginTop: '1px' }}>
            {child.icon}
          </span>
          {child.badge > 0 && (
            <span
              style={{
                position: 'absolute',
                top: '-4px',
                right: '-4px',
                background: '#dc2626',
                color: '#ffffff',
                borderRadius: '50%',
                minWidth: '16px',
                height: '16px',
                padding: '0 3px',
                fontSize: '10px',
                fontWeight: '900',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: '0 0 6px rgba(220, 38, 38, 0.6)',
                border: '1.5px solid var(--surface)'
              }}
            >
              {child.badge > 99 ? '99+' : child.badge}
            </span>
          )}
        </div>

        <div style={{ flex: 1, overflow: 'hidden' }}>
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '6px'
          }}>
            <span style={{
              fontWeight: isChildActive ? 800 : (isFocused ? 750 : 600),
              fontSize: '13px',
              color: isChildActive ? 'var(--primary)' : 'var(--text)'
            }}>
              {child.label}
            </span>

            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              {Boolean(child.badge) && (
                <span style={{
                  background: typeof child.badge === 'string' ? '#059669' : 'var(--danger)',
                  color: '#ffffff',
                  fontSize: '10px',
                  fontWeight: 800,
                  padding: '1px 6px',
                  borderRadius: '99px'
                }}>
                  {child.badge}
                </span>
              )}

              {hasSubChildren && (
                <span style={{
                  fontSize: '11px',
                  color: (isChildActive || isFocused) ? 'var(--primary)' : 'var(--muted)',
                  opacity: 0.8,
                  transform: isFlyoutOpen ? (flyoutPlacement.direction === 'right' ? 'translateX(2px)' : 'translateX(-2px)') : 'none',
                  transition: 'transform 0.15s ease'
                }}>
                  {flyoutPlacement.direction === 'right' ? '▶' : '◀'}
                </span>
              )}
            </div>
          </div>

          {child.desc && (
            <p style={{
              margin: '2px 0 0',
              fontSize: '11px',
              color: 'var(--muted)',
              lineHeight: 1.3,
              whiteSpace: 'normal'
            }}>
              {child.desc}
            </p>
          )}
        </div>
      </button>

      {hasSubChildren && isFlyoutOpen && (
        <div
          className={`desktop-flyout-animate ${flyoutPlacement.direction === 'right' ? 'flyout-to-right' : 'flyout-to-left'}`}
          style={{
            position: 'absolute',
            top: flyoutPlacement.top,
            bottom: flyoutPlacement.bottom,
            right: flyoutPlacement.direction === 'left' ? 'calc(100% + 6px)' : 'auto',
            left: flyoutPlacement.direction === 'right' ? 'calc(100% + 6px)' : 'auto',
            minWidth: '280px',
            maxWidth: '340px',
            maxHeight: flyoutPlacement.maxHeight,
            overflowY: 'auto',
            overflowX: 'hidden',
            background: 'var(--surface)',
            border: '1px solid var(--border)',
            borderRadius: '12px',
            boxShadow: '0 14px 35px rgba(0,0,0,0.22)',
            padding: '6px',
            zIndex: 1100,
            display: 'flex',
            flexDirection: 'column',
            gap: '3px',
            direction: 'rtl'
          }}
          onMouseEnter={onHover}
          onMouseLeave={onLeave}
        >
          {child.subChildren.map((subChild, subIdx) => {
            const isSubChildActive = subChild.targetTab === activeTab && (!subChild.targetSubTab || activeSubTab === subChild.targetSubTab);
            const isSubFocused = isFlyoutFocused && focusedFlyoutIndex === subIdx;

            return (
              <button
                key={subChild.id}
                ref={(el) => {
                  if (flyoutButtonRefs?.current) {
                    flyoutButtonRefs.current[subIdx] = el;
                  }
                }}
                type="button"
                tabIndex={isSubFocused ? 0 : -1}
                onClick={() => handleSubItemClick(subChild)}
                className={`desktop-menu-item-btn ${isSubFocused ? 'is-keyboard-focused' : ''}`}
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '10px',
                  padding: '8px 12px',
                  borderRadius: '8px',
                  border: isSubFocused ? '2px solid #059669' : '2px solid transparent',
                  background: isSubFocused
                    ? 'rgba(16, 185, 129, 0.1)'
                    : isSubChildActive
                      ? 'var(--primary-light)'
                      : 'transparent',
                  boxShadow: isSubFocused ? '0 0 0 2.5px rgba(16, 185, 129, 0.25), 0 2px 8px rgba(0, 0, 0, 0.08)' : 'none',
                  color: 'var(--text, #1e293b)',
                  cursor: 'pointer',
                  textAlign: 'right',
                  width: '100%',
                  transition: 'background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease',
                  outline: 'none'
                }}
                onMouseEnter={() => {
                  onFlyoutSubHover?.(subIdx);
                }}
                onMouseLeave={() => {}}
              >
                <span style={{ fontSize: '17px', marginTop: '1px', flexShrink: 0 }}>
                  {subChild.icon}
                </span>

                <div style={{ flex: 1, overflow: 'hidden' }}>
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '6px'
                  }}>
                    <span style={{
                      fontWeight: isSubChildActive ? 800 : (isSubFocused ? 750 : 600),
                      fontSize: '12.5px',
                      color: isSubChildActive ? 'var(--primary)' : 'var(--text)'
                    }}>
                      {subChild.label}
                    </span>

                    {Boolean(subChild.badge) && (
                      <span style={{
                        background: typeof subChild.badge === 'string' ? '#059669' : 'var(--danger, #ef4444)',
                        color: '#ffffff',
                        fontSize: '10px',
                        fontWeight: 800,
                        padding: '1px 6px',
                        borderRadius: '99px',
                        boxShadow: '0 1px 4px rgba(0,0,0,0.2)'
                      }}>
                        {subChild.badge}
                      </span>
                    )}
                  </div>

                  {subChild.desc && (
                    <p style={{
                      margin: '2px 0 0',
                      fontSize: '11px',
                      color: 'var(--muted)',
                      lineHeight: 1.3,
                      whiteSpace: 'normal'
                    }}>
                      {subChild.desc}
                    </p>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 🌟 ADAPTIVE MAIN NAV DROPDOWN (Boundary & Space-Aware with Keyboard Engine)
// ─────────────────────────────────────────────────────────────────────────────
function DesktopNavDropdown({
  menu,
  isOpen,
  hoveredFlyoutId,
  setHoveredFlyoutId,
  handleSubItemClick,
  activeTab,
  activeSubTab,
  onClose,
  onNavigateNextMenu,
  onNavigatePrevMenu
}) {
  const dropdownRef = useRef(null);
  const [dropdownPlacement, setDropdownPlacement] = useState({
    right: 0,
    left: 'auto',
    maxWidth: '380px'
  });

  const [focusedChildIndex, setFocusedChildIndex] = useState(0);
  const [isFlyoutFocused, setIsFlyoutFocused] = useState(false);
  const [focusedFlyoutIndex, setFocusedFlyoutIndex] = useState(0);

  const itemButtonRefs = useRef([]);
  const flyoutButtonRefs = useRef([]);
  const isKeyboardNavRef = useRef(false);

  // Reset keyboard focus index on dropdown open
  useEffect(() => {
    if (isOpen) {
      isKeyboardNavRef.current = false;
      setFocusedChildIndex(0);
      setIsFlyoutFocused(false);
      setFocusedFlyoutIndex(0);
    }
  }, [isOpen, menu.id]);

  // Adjust positioning within screen boundaries
  useEffect(() => {
    if (!isOpen || !dropdownRef.current) return;

    const adjustDropdown = () => {
      if (!dropdownRef.current) return;
      const rect = dropdownRef.current.getBoundingClientRect();
      const padding = 12;

      // If the dropdown spills off the left edge of the screen:
      if (rect.left < padding) {
        setDropdownPlacement({
          right: 'auto',
          left: 0,
          maxWidth: `${Math.min(380, window.innerWidth - padding * 2)}px`
        });
      } else if (rect.right > window.innerWidth - padding) {
        setDropdownPlacement({
          right: 0,
          left: 'auto',
          maxWidth: `${Math.min(380, window.innerWidth - padding * 2)}px`
        });
      }
    };

    adjustDropdown();
    window.addEventListener('resize', adjustDropdown);
    return () => window.removeEventListener('resize', adjustDropdown);
  }, [isOpen]);

  // Scroll active item into view and set focus ONLY if keyboard navigating
  useEffect(() => {
    if (!isOpen || !isKeyboardNavRef.current) return;
    isKeyboardNavRef.current = false;
    if (isFlyoutFocused) {
      flyoutButtonRefs.current[focusedFlyoutIndex]?.scrollIntoView({ block: 'nearest' });
      flyoutButtonRefs.current[focusedFlyoutIndex]?.focus();
    } else {
      itemButtonRefs.current[focusedChildIndex]?.scrollIntoView({ block: 'nearest' });
      itemButtonRefs.current[focusedChildIndex]?.focus();
    }
  }, [isOpen, focusedChildIndex, isFlyoutFocused, focusedFlyoutIndex]);

  // Global KeyDown listener while dropdown is open
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e) => {
      const activeEl = document.activeElement;
      if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA') && !dropdownRef.current?.contains(activeEl)) {
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        if (isFlyoutFocused) {
          setIsFlyoutFocused(false);
          setHoveredFlyoutId(null);
        } else {
          onClose?.();
        }
        return;
      }

      const children = menu.children || [];
      if (!children.length) return;

      if (['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
        isKeyboardNavRef.current = true;
      }

      if (isFlyoutFocused) {
        const activeChild = children[focusedChildIndex];
        const subChildren = activeChild?.subChildren || [];
        if (!subChildren.length) {
          setIsFlyoutFocused(false);
          return;
        }

        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setFocusedFlyoutIndex(prev => (prev + 1) % subChildren.length);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          setFocusedFlyoutIndex(prev => (prev - 1 + subChildren.length) % subChildren.length);
        } else if (e.key === 'Home') {
          e.preventDefault();
          setFocusedFlyoutIndex(0);
        } else if (e.key === 'End') {
          e.preventDefault();
          setFocusedFlyoutIndex(subChildren.length - 1);
        } else if (e.key === 'Enter' || e.code === 'Enter' || e.code === 'NumpadEnter' || e.key === ' ') {
          e.preventDefault();
          const targetSubChild = subChildren[focusedFlyoutIndex];
          if (targetSubChild) {
            handleSubItemClick(targetSubChild);
          }
        } else if (e.key === 'ArrowRight') {
          // In RTL, ArrowRight leaves flyout back to parent item
          e.preventDefault();
          setIsFlyoutFocused(false);
          setHoveredFlyoutId(null);
        } else if (e.key === 'Tab') {
          onClose?.();
        }
        return;
      }

      // In main dropdown
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setFocusedChildIndex(prev => (prev + 1) % children.length);
        setHoveredFlyoutId(null);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (focusedChildIndex === 0) {
          onClose?.();
          return;
        }
        setFocusedChildIndex(prev => (prev - 1 + children.length) % children.length);
        setHoveredFlyoutId(null);
      } else if (e.key === 'Home') {
        e.preventDefault();
        setFocusedChildIndex(0);
        setHoveredFlyoutId(null);
      } else if (e.key === 'End') {
        e.preventDefault();
        setFocusedChildIndex(children.length - 1);
        setHoveredFlyoutId(null);
      } else if (e.key === 'Enter' || e.code === 'Enter' || e.code === 'NumpadEnter' || e.key === ' ') {
        e.preventDefault();
        const activeChild = children[focusedChildIndex];
        if (activeChild?.subChildren?.length > 0) {
          setHoveredFlyoutId(activeChild.id);
          setIsFlyoutFocused(true);
          setFocusedFlyoutIndex(0);
        } else if (activeChild) {
          handleSubItemClick(activeChild);
        }
      } else if (e.key === 'ArrowLeft') {
        // In RTL, ArrowLeft enters flyout if available; otherwise moves to next top menu
        const activeChild = children[focusedChildIndex];
        if (activeChild?.subChildren?.length > 0) {
          e.preventDefault();
          setHoveredFlyoutId(activeChild.id);
          setIsFlyoutFocused(true);
          setFocusedFlyoutIndex(0);
        } else if (onNavigateNextMenu) {
          e.preventDefault();
          onNavigateNextMenu();
        }
      } else if (e.key === 'ArrowRight') {
        // In RTL, ArrowRight moves to previous top menu
        if (onNavigatePrevMenu) {
          e.preventDefault();
          onNavigatePrevMenu();
        }
      } else if (e.key === 'Tab') {
        onClose?.();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, menu, focusedChildIndex, isFlyoutFocused, focusedFlyoutIndex, onClose, onNavigateNextMenu, onNavigatePrevMenu, handleSubItemClick, setHoveredFlyoutId]);

  if (!isOpen || !menu.children) return null;

  return (
    <div
      ref={dropdownRef}
      className="desktop-dropdown-animate"
      style={{
        position: 'absolute',
        top: 'calc(100% + 4px)',
        right: dropdownPlacement.right,
        left: dropdownPlacement.left,
        minWidth: '310px',
        maxWidth: dropdownPlacement.maxWidth,
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: '12px',
        boxShadow: '0 12px 35px rgba(0,0,0,0.15)',
        zIndex: 1000,
        padding: '6px',
        display: 'flex',
        flexDirection: 'column',
        gap: '3px'
      }}
    >
      {menu.children.map((child, index) => {
        const isChildActive = child.targetTab === activeTab && (!child.targetSubTab || activeSubTab === child.targetSubTab || (child.targetTab === 'branches' && child.targetSubTab === 'list' && (!activeSubTab || activeSubTab === 'branches' || activeSubTab === 'list')));
        const hasSubChildren = child.subChildren && child.subChildren.length > 0;
        const isFlyoutOpen = hoveredFlyoutId === child.id;
        const isFocused = focusedChildIndex === index;

        return (
          <DesktopNavDropdownItem
            key={child.id}
            child={child}
            index={index}
            isChildActive={isChildActive}
            hasSubChildren={hasSubChildren}
            isFlyoutOpen={isFlyoutOpen}
            isFocused={isFocused && !isFlyoutFocused}
            isFlyoutFocused={isFlyoutFocused && isFlyoutOpen}
            focusedFlyoutIndex={focusedFlyoutIndex}
            buttonRef={(el) => (itemButtonRefs.current[index] = el)}
            flyoutButtonRefs={flyoutButtonRefs}
            onHover={() => {
              isKeyboardNavRef.current = false;
              setFocusedChildIndex(index);
              setIsFlyoutFocused(false);
              if (hasSubChildren) setHoveredFlyoutId(child.id);
            }}
            onLeave={() => {
              if (hasSubChildren && !isFlyoutFocused) setHoveredFlyoutId(null);
            }}
            onFlyoutSubHover={(subIdx) => {
              setIsFlyoutFocused(true);
              setFocusedFlyoutIndex(subIdx);
            }}
            handleSubItemClick={handleSubItemClick}
            activeTab={activeTab}
            activeSubTab={activeSubTab}
          />
        );
      })}
    </div>
  );
}

export default function DesktopLayout({
  currentRole,
  currentBranch,
  userProfile,
  orgSettings = {},
  isSyncing = false,
  lastSyncTime = 'الآن',
  isOffline = false,
  pendingSyncCount = 0,
  onTriggerSync,
  activeTab,
  setActiveTab,
  activeSubTab = 'cards',
  setActiveSubTab,
  onLogout,
  pendingCount = 0,
  resignationCount = 0,
  bylawsCount = 0,
  notifications = [],
  systemNotifications = null,
  requestNotifications = null,
  unreadSystemCount = null,
  unreadRequestCount = null,
  onMarkNotificationRead,
  onMarkAllNotificationsRead,
  onDeleteNotification,
  onClearReadNotifications,
  themeMode,
  toggleTheme,
  onExportExcel,
  adminFilterMode = 'month',
  setAdminFilterMode,
  monthPicker,
  setMonthPicker,
  adminCustomFrom,
  setAdminCustomFrom,
  adminCustomTo,
  setAdminCustomTo,
  children
}) {
  const { state } = useData();

  const pendingFinancesCount = useMemo(() => {
    return (state?.finances || state?.transactions || []).filter(t => t && t.approvalStatus === 'pending').length;
  }, [state?.finances, state?.transactions]);

  // حساب أعداد الطلبات قيد الاعتماد لحظياً لكل نوع من أنواع الطلبات
  const pendingCountsByType = useMemo(() => {
    const deletedIdsSet = new Set((state?._deletedIds || []).map(String));
    const adminHiddenSet = new Set((state?.adminHiddenRequestIds || []).map(String));
    const loansList = state?.loans || [];

    const isLoanReconciledApproved = (r, idStr) => {
      const isLoanType = r.type === 'loan' || r.type === 'meds' || r.type === 'credit_medicine' || r.type === 'advance';
      if (!isLoanType) return false;
      const rAmt = parseFloat(r.amount || r.totalAmount) || 0;
      const matchingLoan = loansList.find((l) => {
        if (!l) return false;
        if (String(l.id) === idStr || String(l.requestId) === idStr || String(r.requestId) === String(l.id)) return true;
        if (String(l.employeeId) === String(r.employeeId)) {
          const lAmt = parseFloat(l.amount || l.totalAmount) || 0;
          if (rAmt > 0 && lAmt > 0 && Math.abs(rAmt - lAmt) < 0.01) return true;
        }
        return false;
      });
      if (matchingLoan) {
        return (
          matchingLoan.status === 'approved' ||
          matchingLoan.status === 'paid' ||
          matchingLoan.status === 'partial' ||
          matchingLoan.adminApproved === true ||
          parseFloat(matchingLoan.paidAmount) > 0 ||
          (Array.isArray(matchingLoan.paymentsHistory) && matchingLoan.paymentsHistory.length > 0)
        );
      }
      return parseFloat(r.paidAmount) > 0 || (Array.isArray(r.paymentsHistory) && r.paymentsHistory.length > 0);
    };

    const isBiometricAlreadyResolved = (r) => {
      const isBio = r.type === 'biometric_verification' || r.type === 'تأكيد بصمة الوجه' || r.type === 'تأكيد بصمة اليد' || r.requestType === 'biometric_verification';
      if (!isBio) return false;
      const reqDate = r.date || (r.createdAt ? r.createdAt.slice(0, 10) : '');
      const actionType = r.targetAction || r.actionType;
      const empShifts = (state?.shifts || []).filter(s =>
        (String(s.employeeId) === String(r.employeeId) || (r.employeeCode && String(s.employeeCode) === String(r.employeeCode))) &&
        s.date === reqDate
      );
      if (empShifts.some(s => s.adminApproved === true && (s.id === r.shiftId || (actionType === 'shift_end' && s.timeOut) || (actionType === 'shift_start' && s.timeIn)))) {
        return true;
      }
      return false;
    };

    const isPending = (r) => {
      if (!r || !r.id) return false;
      const idStr = String(r.id);
      if (deletedIdsSet.has(idStr)) return false;
      if (r.hiddenFromAdmin || adminHiddenSet.has(idStr)) return false;
      // Resignations are counted exclusively via resignationCount
      if (r.type === 'resignation' || r.type === 'withdraw' || r.type === 'resignation_request' || idStr.startsWith('res_')) return false;
      if (isLoanReconciledApproved(r, idStr)) return false;
      if (isBiometricAlreadyResolved(r)) return false;
      if (
        (r.type === 'penalty' || r.type === 'late_penalty' || r.subType === 'lateness' || idStr.startsWith('req_late_inc_') || idStr.startsWith('req_inc_')) &&
        (r.source === 'system' || r.source === 'late_penalty_engine' || r.subType === 'lateness' || idStr.startsWith('req_late_inc_') || r.adminApproved || r.status === 'approved') &&
        r.type !== 'penalty_objection' && !idStr.startsWith('obj_')
      ) {
        return false;
      }
      if (r.adminApproved === true || r.status === 'approved' || r.status === 'paid' || r.status === 'partial' || r.status === 'rejected' || r.status === 'cancelled') {
        return false;
      }
      return !r.status || r.status === 'pending' || r.status === 'pending_admin' || r.status === 'pending_target' || r.status === 'pending_local' || r.status === 'queued' || r.status === 'syncing';
    };

    const counts = {
      all: 0,
      leaves: 0,
      schedule_deviations: 0,
      manual_punches: 0,
      overtimes: 0,
      permissions: 0,
      loans: 0,
      meds: 0,
      penalty_objections: 0,
      swaps: 0,
      shift_adjustments: 0,
      roster_edits: 0,
      biometrics: 0,
      expenses: 0,
      comp_offs: 0,
      complaints: 0
    };

    const seenIds = new Set();
    const registerCount = (id, key) => {
      const sId = String(id || '');
      if (sId && seenIds.has(sId)) return;
      if (sId) seenIds.add(sId);
      if (counts[key] !== undefined) counts[key]++;
      counts.all++;
    };

    // 1. طلبات الإجازات (كافة أنواع الإجازات موحدة)
    (state?.leaveRequests || []).forEach(lr => {
      if (isPending(lr)) {
        registerCount(lr.id || `leave_${lr.startDate}_${lr.employeeId}`, 'leaves');
      }
    });

    // 2. السلف المالية
    (state?.loans || []).forEach(ln => {
      if (isPending(ln)) {
        registerCount(ln.id || `loan_${ln.employeeId}_${ln.amount}`, 'loans');
      }
    });

    // 3. تبديل الورديات
    (state?.shiftSwaps || []).forEach(sw => {
      if (isPending(sw)) {
        registerCount(sw.id || `swap_${sw.fromEmployeeId}_${sw.date}`, 'swaps');
      }
    });

    // 4. تظلمات الجزاءات من وقائع التأخير
    (state?.lateIncidents || []).forEach(inc => {
      if (inc && inc.objection && (inc.objection.status === 'pending' || inc.status === 'objection_pending')) {
        const oId = `obj_inc_${inc.id}`;
        if (!deletedIdsSet.has(oId) && !adminHiddenSet.has(oId)) {
          registerCount(oId, 'penalty_objections');
        }
      }
    });

    // 5. تظلمات الخصومات المالية
    (state?.adjustments || []).forEach(adj => {
      if (adj && adj.objection && adj.objection.status === 'pending') {
        const oId = `obj_adj_${adj.id}`;
        if (!deletedIdsSet.has(oId) && !adminHiddenSet.has(oId)) {
          registerCount(oId, 'penalty_objections');
        }
      }
    });

    // 6. فواتير ومصروفات الفروع (تحسب فقط إذا كانت معلقة وتحت الاعتماد)
    const allFin = [...(state?.finances || []), ...(state?.transactions || [])];
    allFin.forEach(tx => {
      if (tx && tx.approvalStatus === 'pending') {
        const txId = String(tx.id || '');
        if (!deletedIdsSet.has(txId) && !adminHiddenSet.has(txId)) {
          registerCount(txId, 'expenses');
        }
      }
    });

    // 7. جدول الطلبات العام
    (state?.requests || []).forEach(r => {
      if (!isPending(r)) return;
      const type = r.type;

      // فحص الإجازات بكافة أنواعها
      if (type === 'long_leave' || type === 'leave' || type === 'leave_request' || type === 'annual_leave' || type === 'sick_leave' || type === 'unpaid_leave' || type === 'casual_leave' || String(r.id || '').startsWith('req_leave_') || r.leaveType) {
        registerCount(r.id, 'leaves');
      } else if (type === 'schedule_deviation' || type === 'deviation' || type === 'عدم الالتزام بالجدول' || (r.details && r.details.includes('عدم الالتزام بالجدول'))) {
        registerCount(r.id, 'schedule_deviations');
      } else if ((r.submittedByBranchManager && (type === 'manual_punch' || type === 'branch_punch_edit' || type === 'punch_correction' || String(r.id || '').startsWith('req_punch_') || r.subType?.includes('punch'))) || r.subType === 'punch_correction' || r.subType === 'manual_punch_request' || String(r.id || '').startsWith('req_punch_') || type === 'branch_punch_edit' || type === 'manual_punch' || type === 'manual_punch_request') {
        registerCount(r.id, 'manual_punches');
      } else if (type === 'overtime' || type === 'extra_hours' || type === 'overtime_request' || (parseFloat(r.overtimeHours) > 0)) {
        registerCount(r.id, 'overtimes');
      } else if (type === 'permission' || type === 'perm') {
        registerCount(r.id, 'permissions');
      } else if (type === 'loan' || type === 'advance') {
        registerCount(r.id, 'loans');
      } else if (type === 'meds' || type === 'credit_medicine') {
        registerCount(r.id, 'meds');
      } else if (type === 'penalty_objection' || type === 'objection' || r.penaltyId) {
        registerCount(r.id, 'penalty_objections');
      } else if (type === 'swap' || type === 'shift_swap') {
        registerCount(r.id, 'swaps');
      } else if (type === 'shift_adjustment') {
        registerCount(r.id, 'shift_adjustments');
      } else if (type === 'roster_update' || type === 'roster_edit' || type === 'roster_edit_request') {
        registerCount(r.id, 'roster_edits');
      } else if (type === 'biometric_verification' || type === 'biometric_registration' || type === 'biometric_reset' || type === 'تأكيد بصمة الوجه' || type === 'تأكيد بصمة اليد') {
        registerCount(r.id, 'biometrics');
      } else if (type === 'expense' || type === 'financial_expense' || type === 'invoice') {
        registerCount(r.id, 'expenses');
      } else if (type === 'comp_off_grant' || type === 'leave_comp_off' || r.leaveType === 'comp_off') {
        registerCount(r.id, 'comp_offs');
      } else if (type === 'complaint' || type === 'eval_edit_request') {
        registerCount(r.id, 'complaints');
      }
    });

    return counts;
  }, [state?.requests, state?.leaveRequests, state?.shiftSwaps, state?.loans, state?.lateIncidents, state?.adjustments, state?.finances, state?.transactions]);

  // قائمة العناصر الفرعية المنبثقة لمركز إدارة واعتماد الطلبات
  const requestSubChildren = useMemo(() => [
    {
      id: 'requests:all',
      targetTab: 'requests',
      filterType: 'all',
      label: 'كافة أنواع الطلبات',
      icon: '📋',
      badge: pendingCountsByType.all,
      desc: 'عرض كافة طلبات النظام في شاشة موحدة'
    },
    {
      id: 'requests:leaves',
      targetTab: 'requests',
      filterType: 'leave',
      label: '🏖️ طلبات الإجازات (كافة الأنواع)',
      icon: '🏖️',
      badge: pendingCountsByType.leaves,
      desc: 'إجازات سنوية، اعتيادية، عارضة، مرضية، وطويلة'
    },
    {
      id: 'requests:schedule_deviation',
      targetTab: 'requests',
      filterType: 'schedule_deviation',
      label: '⚠️ عدم الالتزام بالجدول',
      icon: '⚠️',
      badge: pendingCountsByType.schedule_deviations,
      desc: 'طلبات الحضور والانصراف المتأخر غير المتطابقة مع مواعيد العمل المقررة'
    },
    {
      id: 'requests:manual_punch',
      targetTab: 'requests',
      filterType: 'manual_punch',
      label: '🖐️ طلب تسجيل بصمة يدوي',
      icon: '🖐️',
      badge: pendingCountsByType.manual_punches,
      desc: 'تسجيل وتعديل بصمات الحضور والانصراف اليدوية لمديري الفروع'
    },
    {
      id: 'requests:overtime',
      targetTab: 'requests',
      filterType: 'overtime',
      label: '⭐ ساعات إضافية',
      icon: '⭐',
      badge: pendingCountsByType.overtimes,
      desc: 'طلبات اعتماد واحتساب ساعات العمل الإضافية'
    },
    {
      id: 'requests:permissions',
      targetTab: 'requests',
      filterType: 'permission',
      label: 'أذونات وساعات الاستئذان',
      icon: '⏰',
      badge: pendingCountsByType.permissions,
      desc: 'أذونات التأخير والخروج المبكر وساعات العمل'
    },
    {
      id: 'requests:loans',
      targetTab: 'requests',
      filterType: 'loan',
      label: 'السلف المالية والنقدية',
      icon: '💳',
      badge: pendingCountsByType.loans,
      desc: 'طلبات السلف المالية والأقساط الشهرية'
    },
    {
      id: 'requests:meds',
      targetTab: 'requests',
      filterType: 'meds',
      label: 'مشتريات الأدوية الآجلة',
      icon: '💊',
      badge: pendingCountsByType.meds,
      desc: 'سحب أدوية الكادر الطبي وخصمها من الراتب'
    },
    {
      id: 'requests:penalty_objections',
      targetTab: 'requests',
      filterType: 'penalty_objection',
      label: 'تظلم على جزاء داخل النظام',
      icon: '⚖️',
      badge: pendingCountsByType.penalty_objections,
      desc: 'تظلمات واعتراضات الموظفين على الخصومات والجزاءات'
    },
    {
      id: 'requests:swaps',
      targetTab: 'requests',
      filterType: 'swap',
      label: 'تبديل ومناوبة الورديات',
      icon: '🔄',
      badge: pendingCountsByType.swaps,
      desc: 'تبديل الشفتات المتبادلة بين الموظفين'
    },
    {
      id: 'requests:shift_adjustments',
      targetTab: 'requests',
      filterType: 'shift_adjustment',
      label: 'تعديلات الشفتات والمواعيد',
      icon: '⏱️',
      badge: pendingCountsByType.shift_adjustments,
      desc: 'تغيير مواعيد الحضور وتعديل فترات العمل'
    },
    {
      id: 'requests:roster_edits',
      targetTab: 'requests',
      filterType: 'roster_edit',
      label: 'تعديلات الجداول الشهرية',
      icon: '📅',
      badge: pendingCountsByType.roster_edits,
      desc: 'تعديل الجدول التكليفي وجداول الورديات'
    },
    {
      id: 'requests:biometrics',
      targetTab: 'requests',
      filterType: 'biometric',
      label: 'اعتمادات البصمة والكشك (AI)',
      icon: '📸',
      badge: pendingCountsByType.biometrics,
      desc: 'تأكيد بصمات الوجه واليد والعمليات الحيوية'
    },
    {
      id: 'requests:expenses',
      targetTab: 'requests',
      filterType: 'expense',
      label: 'فواتير ومصروفات الفروع',
      icon: '📑',
      badge: pendingCountsByType.expenses,
      desc: 'فواتير ومصروفات مديري الصيدليات والفروع'
    },
    {
      id: 'requests:comp_offs',
      targetTab: 'requests',
      filterType: 'comp_off',
      label: 'إجازات بدل الراحة والتشغيل',
      icon: '🛋️',
      badge: pendingCountsByType.comp_offs,
      desc: 'تعويضات العمل في العطلات الرسمية والراحات'
    },
    {
      id: 'requests:complaints',
      targetTab: 'requests',
      filterType: 'complaint',
      label: 'الشكاوى والتظلمات الإدارية',
      icon: '📢',
      badge: pendingCountsByType.complaints,
      desc: 'شكاوى الكادر وملاحظات التقييم الإداري'
    }
  ], [pendingCountsByType]);

  // قائمة العناصر الفرعية الخاصة بمدير الفرع حصرياً (مستثنى منها طلبات الإدارة العليا: السلف، الأدوية، التظلمات، البصمة AI، المصروفات، الشكاوى)
  const branchRequestSubChildren = useMemo(() => [
    {
      id: 'branch-requests:all',
      targetTab: 'requests',
      filterType: 'all',
      label: 'كافة أنواع طلبات الفرع',
      icon: '📋',
      badge: pendingCountsByType.all,
      desc: 'عرض ومتابعة كافة طلبات موظفي الفرع في شاشة موحدة'
    },
    {
      id: 'branch-requests:leaves',
      targetTab: 'requests',
      filterType: 'leave',
      label: '🏖️ طلبات الإجازات (كافة الأنواع)',
      icon: '🏖️',
      badge: pendingCountsByType.leaves,
      desc: 'إجازات سنوية، اعتيادية، عارضة، مرضية، وطويلة لموظفي الفرع'
    },
    {
      id: 'branch-requests:schedule_deviation',
      targetTab: 'requests',
      filterType: 'schedule_deviation',
      label: '⚠️ عدم الالتزام بالجدول',
      icon: '⚠️',
      badge: pendingCountsByType.schedule_deviations,
      desc: 'حالات الحضور والانصراف المتأخر غير المتطابقة مع مواعيد العمل المقررة'
    },
    {
      id: 'branch-requests:manual_punch',
      targetTab: 'requests',
      filterType: 'manual_punch',
      label: '🖐️ طلب تسجيل بصمة يدوي',
      icon: '🖐️',
      badge: pendingCountsByType.manual_punches,
      desc: 'تسجيل وتعديل بصمات الحضور والانصراف اليدوية لموظفي الفرع'
    },
    {
      id: 'branch-requests:overtime',
      targetTab: 'requests',
      filterType: 'overtime',
      label: '⭐ ساعات إضافية',
      icon: '⭐',
      badge: pendingCountsByType.overtimes,
      desc: 'اعتماد ومراجعة ساعات العمل الإضافية لموظفي الفرع'
    },
    {
      id: 'branch-requests:permissions',
      targetTab: 'requests',
      filterType: 'permission',
      label: 'أذونات وساعات الاستئذان',
      icon: '⏰',
      badge: pendingCountsByType.permissions,
      desc: 'أذونات التأخير والخروج المبكر وساعات الاستئذان الرسمية'
    },
    {
      id: 'branch-requests:swaps',
      targetTab: 'requests',
      filterType: 'swap',
      label: 'تبديل ومناوبة الورديات',
      icon: '🔄',
      badge: pendingCountsByType.swaps,
      desc: 'تبديل الشفتات المتبادلة بين موظفي الفرع'
    },
    {
      id: 'branch-requests:shift_adjustments',
      targetTab: 'requests',
      filterType: 'shift_adjustment',
      label: 'تعديلات الشفتات والمواعيد',
      icon: '⏱️',
      badge: pendingCountsByType.shift_adjustments,
      desc: 'تغيير مواعيد الحضور وتعديل فترات العمل'
    },
    {
      id: 'branch-requests:roster_edits',
      targetTab: 'requests',
      filterType: 'roster_edit',
      label: 'تعديلات الجداول الشهرية',
      icon: '📅',
      badge: pendingCountsByType.roster_edits,
      desc: 'تعديل الجدول التكليفي وجداول ورديات الفرع'
    },
    {
      id: 'branch-requests:comp_offs',
      targetTab: 'requests',
      filterType: 'comp_off',
      label: 'إجازات بدل الراحة والتشغيل',
      icon: '🛋️',
      badge: pendingCountsByType.comp_offs,
      desc: 'تعويضات العمل في العطلات الرسمية والراحات الأسبوعية'
    }
  ], [pendingCountsByType]);

  const currentCycleRange = useMemo(() => {
    return getCycleDateRange(monthPicker, orgSettings);
  }, [monthPicker, orgSettings]);

  const [openDropdown, setOpenDropdown] = useState(null);
  const [hoveredFlyoutId, setHoveredFlyoutId] = useState(null);
  const [isNotifDropdownOpen, setIsNotifDropdownOpen] = useState(false);
  const [notifDropdownTab, setNotifDropdownTab] = useState('system'); // 'system' | 'requests'
  const [isAndroidSettingsOpen, setIsAndroidSettingsOpen] = useState(false);
  const menuContainerRef = useRef(null);
  const notifDropdownRef = useRef(null);
  const topMenuRefs = useRef([]);

  const [isMobileScreen, setIsMobileScreen] = useState(() => {
    if (typeof window !== 'undefined') {
      return window.innerWidth <= 768;
    }
    return false;
  });
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState(false);
  const [drawerExpandedGroup, setDrawerExpandedGroup] = useState(null);
  const [drawerExpandedSubGroup, setDrawerExpandedSubGroup] = useState(null);
  const [ownerAuthModalForOutstock, setOwnerAuthModalForOutstock] = useState(false);

  useEffect(() => {
    const handleResize = () => {
      setIsMobileScreen(window.innerWidth <= 768);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const isDesktop = typeof window !== 'undefined' && Boolean(window.desktopAPI?.isDesktop);
  const [isWindowMaximized, setIsWindowMaximized] = useState(false);

  useEffect(() => {
    if (isDesktop && window.desktopAPI?.isMaximized) {
      window.desktopAPI.isMaximized().then(setIsWindowMaximized).catch(() => { });
    }
  }, [isDesktop]);

  const handleToggleMaximize = () => {
    if (isDesktop && window.desktopAPI?.maximizeWindow) {
      window.desktopAPI.maximizeWindow();
      setTimeout(() => {
        if (window.desktopAPI?.isMaximized) {
          window.desktopAPI.isMaximized().then(setIsWindowMaximized).catch(() => { });
        }
      }, 120);
    }
  };

  // ⚡ فك الارتباط الكامل بين إشعارات النظام وإشعارات الطلبات
  const effectiveSystemNotifs = systemNotifications !== null
    ? systemNotifications
    : (notifications || []).filter(n => !isRequestNotification(n));

  const effectiveRequestNotifs = requestNotifications !== null
    ? requestNotifications
    : (notifications || []).filter(n => isRequestNotification(n));

  const effectiveUnreadSystemCount = unreadSystemCount !== null
    ? unreadSystemCount
    : effectiveSystemNotifs.filter(n => !n.read).length;

  const effectiveUnreadRequestCount = unreadRequestCount !== null
    ? unreadRequestCount
    : effectiveRequestNotifs.filter(n => !n.read).length;

  // شارة الجرس 🔔 تعكس حصرياً إشعارات وتنبيهات النظام والتوجيهات الإدارية
  const unreadNotificationsCount = effectiveUnreadSystemCount;

  // ── تنبيهات اشتراك المنظومة المخصصة للإدارة العليا والمالك فقط (دون إقلاق الموظفين) ──
  const [isSubBannerDismissed, setIsSubBannerDismissed] = useState(false);
  const subscriptionAlert = useMemo(() => {
    if (currentRole !== 'owner' && currentRole !== 'admin') return null;
    try {
      const raw = orgSettings?.subscription || (typeof window !== 'undefined' ? localStorage.getItem('app_company_subscription') : null);
      if (!raw) return null;
      const sub = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!sub?.subscription_end) return null;

      const endDate = new Date(sub.subscription_end);
      if (isNaN(endDate.getTime())) return null;

      const now = new Date();
      const diffMs = endDate.getTime() - now.getTime();
      const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
      if (diffDays > 30) return null; // لا داعي لإظهار التنبيه إذا كان متبقياً أكثر من شهر

      const graceDays = parseInt(sub.grace_period_days || 5, 10);
      const isExpired = diffDays < -graceDays;
      const isInGrace = diffDays <= 0 && diffDays >= -graceDays;
      const isExpiringSoon = diffDays > 0 && diffDays <= 7;

      if (!isInGrace && !isExpiringSoon && !isExpired) return null;

      return {
        diffDays,
        isInGrace,
        isExpiringSoon,
        isExpired,
        graceDaysLeft: Math.max(0, graceDays + diffDays),
        endDateStr: endDate.toLocaleDateString('ar-EG', { year: 'numeric', month: 'long', day: 'numeric' }),
        companyName: sub.company_name || orgSettings?.orgName || 'الشركة',
        discountRemaining: parseInt(sub.discount_months_remaining || 0, 10)
      };
    } catch {
      return null;
    }
  }, [currentRole, orgSettings]);

  // التحقق من استحقاق المستخدم لإظهار زر تبديل مسارات العمل
  const canSwitchWorkspaces = useMemo(() => {
    return isUserEligibleForSwitcher(userProfile, orgSettings, currentRole);
  }, [userProfile, orgSettings, currentRole]);
  const adminMenuItems = [
    {
      id: 'dashboard',
      label: 'لوحة التحكم',
      icon: '📊',
      isSingle: true,
      targetTab: 'dashboard'
    },
    {
      id: 'employees',
      label: 'شؤون الموظفين',
      icon: '👥',
      children: [
        {
          id: 'employees:cards',
          targetTab: 'employees',
          targetSubTab: 'cards',
          label: 'دليل وبطاقات الموظفين',
          icon: '👤',
          desc: 'إدارة ملفات الموظفين، العقود، والأرصدة'
        },
        {
          id: 'employees:attendance',
          targetTab: 'employees',
          targetSubTab: 'attendance',
          label: 'سجل الحضور والانصراف والبصمات',
          icon: '⏱️',
          desc: 'سجل الحضور اليومي، البصمات، والتسجيل اليدوي'
        },
        {
          id: 'employees:biometrics',
          targetTab: 'employees',
          targetSubTab: 'biometrics',
          label: 'البصمة الإلكترونية الحيوية (AI)',
          icon: '📸',
          desc: 'إدارة وتدريب بصمة الوجه واليد بالذكاء الاصطناعي'
        },
        {
          id: 'employees:roster',
          targetTab: 'employees',
          targetSubTab: 'roster',
          label: 'الجداول والورديات الشهرية',
          icon: '📅',
          desc: 'توزيع شفتات العمل ومناوبات الكادر الطبي'
        },
        {
          id: 'employees:jobs',
          targetTab: 'employees',
          targetSubTab: 'jobs',
          label: 'الوظائف والأقسام',
          icon: '💼',
          desc: 'دليل وهيكلة المسميات الوظيفية وتصنيف الكوادر والبدلات'
        },
        {
          id: 'employees:contracts',
          targetTab: 'employees',
          targetSubTab: 'contracts',
          label: 'عقد العمل وبنود اللائحة',
          icon: '📝',
          desc: 'صياغة وتعديل وطباعة عقود العمل الرسمية وفق قانون العمل'
        },
        {
          id: 'employees:recruitment',
          targetTab: 'employees',
          targetSubTab: 'recruitment',
          label: 'التعيينات والتوظيف',
          icon: '🎯',
          desc: 'إدارة طلبات التعيين، الشواغر، المقابلات، وقوائم الانتظار'
        },
        {
          id: 'employees:secondments',
          targetTab: 'employees',
          targetSubTab: 'secondments',
          label: 'الانتدابات والنقل بين الفروع',
          icon: '🔀',
          desc: 'إدارة انتدابات الموظفين، النقل المؤقت والنهائي، والتحكم بأجهزة الفروع'
        }
      ]
    },
    {
      id: 'branches-group',
      label: 'الفروع',
      icon: '🏢',
      children: [
        {
          id: 'branches:list',
          targetTab: 'branches',
          targetSubTab: 'list',
          label: 'إدارة وبيانات الفروع',
          icon: '🏢',
          desc: 'بيانات الفروع، المديرين المكلفين، وأرقام التواصل'
        },
        {
          id: 'branches:roster',
          targetTab: 'branches',
          targetSubTab: 'roster',
          label: 'الجدول الشهري للفرع',
          icon: '📅',
          desc: 'مواعيد وورديات الموظفين، الحضور، وتغطية الفروع'
        },
        {
          id: 'branches:sales',
          targetTab: 'branches',
          targetSubTab: 'sales',
          label: 'مبيعات الفروع والتارجت',
          icon: '📈',
          desc: 'تسجيل ومتابعة مبيعات الصيدليات اليومية، التارجت، والفرع المتصدر'
        },
        {
          id: 'branches:punches_timeline',
          targetTab: 'branches',
          targetSubTab: 'punches_timeline',
          label: 'متابعة بصمات الفرع',
          icon: '⏱️',
          desc: 'المخطط الزمني للبصمات اليومية، تداخل الورديات (Overlap)، وساعات العمل'
        }
      ]
    },
    {
      id: 'requests-group',
      label: 'الطلبات والموافقات',
      icon: '📋',
      badge: (pendingCountsByType.all !== undefined ? pendingCountsByType.all : pendingCount) + resignationCount,
      children: [
        {
          id: 'requests',
          targetTab: 'requests',
          label: 'مركز إدارة واعتماد الطلبات',
          icon: '📋',
          badge: pendingCountsByType.all !== undefined ? pendingCountsByType.all : pendingCount,
          desc: 'مراجعة واعتماد طلبات الإجازات والأذونات والسلف',
          subChildren: requestSubChildren
        },
        {
          id: 'leaves-tracking',
          targetTab: 'leaves-tracking',
          label: 'سجل الإجازات السنوية',
          icon: '🏖️',
          desc: 'تتبع رصيد الإجازات والأيام المستهلكة'
        },
        {
          id: 'permissions-management',
          targetTab: 'permissions-management',
          label: 'أذونات وساعات الاستئذان',
          icon: '⏰',
          desc: 'ساعات الاستئذان الرسمية المعتمدة'
        },
        {
          id: 'resignation',
          targetTab: 'resignation',
          label: 'طلبات استقالة الموظفين',
          icon: '🚪',
          badge: resignationCount,
          desc: 'طلبات الاستقالة وإخلاء الطرف والتسوية'
        }
      ]
    },
    {
      id: 'payroll-group',
      label: 'الرواتب والمالية',
      icon: '💰',
      badge: pendingFinancesCount > 0 ? pendingFinancesCount : 0,
      children: [
        {
          id: 'payroll',
          targetTab: 'payroll',
          label: 'مسير الرواتب المعتمد',
          icon: '💰',
          desc: 'حساب صافي الأجور وطباعة قسائم الرواتب'
        },
        {
          id: 'adjustments-module',
          targetTab: 'adjustments-module',
          label: 'المكافآت والخصومات',
          icon: '📝',
          desc: 'تسجيل الحوافز والجزاءات والخصومات المالية'
        },
        {
          id: 'loans-meds',
          targetTab: 'loans-meds',
          label: 'السلف ومشتريات الأدوية',
          icon: '💳',
          desc: 'متابعة السلف النقدية ومسحوبات الأدوية والتقسيط'
        },
        {
          id: 'income-expenses',
          targetTab: 'income-expenses',
          label: 'المصروفات والإيرادات',
          icon: '📈',
          badge: pendingFinancesCount > 0 ? pendingFinancesCount : 0,
          desc: 'سجل الإيرادات والمصروفات النقدية اليومية'
        },
        {
          id: 'financial-reports',
          targetTab: 'financial-reports',
          label: 'التقارير المالية والأرباح',
          icon: '📊',
          desc: 'التقرير المالي الشامل، المبيعات، الرواتب، المصروفات، وصافي الأرباح'
        },
        {
          id: 'accounts',
          targetTab: 'accounts',
          label: 'الحسابات وشجرة الحسابات (ERP)',
          icon: '🏛️',
          desc: 'فتح المنظومة المحاسبية المتكاملة في نافذة منفصلة مستقلة',
          navigateToAccounts: true,
          openInNewTab: true
        }
      ]
    },
    {
      id: 'system-group',
      label: 'الاتصالات واللائحة',
      icon: '💬',
      children: [
        {
          id: 'admin-directives',
          targetTab: 'admin-directives',
          label: 'تعليمات وتوجيهات الإدارة',
          icon: '📢',
          desc: 'بث القرارات الإدارية للموظفين وإلزام الموافقة بالكشك'
        },
        {
          id: 'whatsapp-center',
          targetTab: 'whatsapp-center',
          label: 'مركز مراسلات الواتساب',
          icon: '💬',
          desc: 'إرسال الرسائل التلقائية وكشوف الرواتب'
        },
        {
          id: 'bylaws',
          targetTab: 'bylaws',
          targetSubTab: 'disciplinary_penalties',
          label: 'لائحة العمل والجزاءات',
          icon: '📜',
          desc: 'تطبيق بنود لائحة العمل واحتساب الغرامات والخصومات',
          subChildren: [
            {
              id: 'bylaws:disciplinary_penalties',
              targetTab: 'bylaws',
              targetSubTab: 'disciplinary_penalties',
              label: 'لائحة الجزاءات التأديبية وعداد التكرار',
              icon: '⚖️',
              desc: 'نظام عداد تكرار المخالفات واحتساب الغرامات'
            },
            {
              id: 'bylaws:text',
              targetTab: 'bylaws',
              targetSubTab: 'text',
              label: 'نصوص اللائحة الرسمية',
              icon: '📖',
              desc: 'بنود وسياسات لائحة العمل المعتمدة'
            },
            {
              id: 'bylaws:records',
              targetTab: 'bylaws',
              targetSubTab: 'records',
              label: 'سجل الجزاءات والخصومات',
              icon: '📋',
              desc: 'سجل الخصومات والمخالفات المطبقة والمصروفة'
            },
            {
              id: 'bylaws:late_penalties',
              targetTab: 'bylaws',
              targetSubTab: 'late_penalties',
              label: 'جزاءات التأخير',
              icon: '⏱️',
              desc: 'شرائح التأخير واحتساب دقائق الخصم'
            }
          ]
        },
        {
          id: 'evaluations',
          targetTab: 'evaluations',
          targetSubTab: 'evaluations',
          label: 'تقييمات الأداء والشكاوى',
          icon: '⭐',
          desc: 'تقييم أداء الكوادر وملاحظات المديرين',
          subChildren: [
            {
              id: 'evaluations:evaluations',
              targetTab: 'evaluations',
              targetSubTab: 'evaluations',
              label: 'تقييم الأداء والدرجات',
              icon: '⭐',
              desc: 'إنشاء ومتابعة تقييمات الأداء الشهرية'
            },
            {
              id: 'evaluations:notes',
              targetTab: 'evaluations',
              targetSubTab: 'notes',
              label: 'ملاحظات الفروع والردود',
              icon: '💬',
              desc: 'ملاحظات مديري الفروع وردود الإدارة العليا'
            },
            {
              id: 'evaluations:complaints',
              targetTab: 'evaluations',
              targetSubTab: 'complaints',
              label: 'شكاوى الموظفين والردود',
              icon: '📋',
              desc: 'صندوق شكاوى وتظلمات الموظفين ومتابعتها'
            }
          ]
        },
        {
          id: 'pharmacy-archive',
          targetTab: 'pharmacy-archive',
          label: 'أرشيف الفواتير والمستندات',
          icon: '🗄️',
          desc: 'فتح المنظومة السحابية للأرشفة والمستندات',
          openInNewTab: true
        }
      ]
    },
    {
      id: 'pharma-system-group',
      label: 'PharmaSystem',
      icon: '🏛️',
      children: [
        {
          id: 'accounts',
          targetTab: 'accounts',
          label: 'الحسابات (ERP)',
          icon: '🏛️',
          desc: 'منظومة الحسابات العامة وشجرة الحسابات (ERP)',
          navigateToAccounts: true,
          openInNewTab: true
        },
        {
          id: 'outstock',
          targetTab: 'outstock',
          label: 'نواقص الأدوية والطلبات',
          icon: '💊',
          desc: 'نظام إدارة ومتابعة نواقص الأدوية وطلبات الشراء والعملاء'
        }
      ]
    },
    {
      id: 'settings-group',
      label: 'الإعدادات والتنبيهات',
      icon: '⚙️',
      badge: unreadNotificationsCount,
      children: [
        {
          id: 'notifications',
          targetTab: 'notifications',
          label: 'مركز الإشعارات والتنبيهات',
          icon: '🔔',
          badge: unreadNotificationsCount,
          desc: 'سجل التنبيهات والأحداث اللحظية'
        },
        {
          id: 'settings',
          targetTab: 'settings',
          targetSubTab: 'general',
          label: 'إعدادات المؤسسة والنظام',
          icon: '⚙️',
          desc: 'تخصيص القواعد، الصلاحيات، وربط النظام',
          subChildren: [
            {
              id: 'settings:mobile_app',
              targetTab: 'settings',
              targetSubTab: 'mobile_app',
              label: '📱 تطبيق الأندرويد والهاتف (APK)',
              icon: '📱',
              desc: 'تحميل ملف APK، رمز الـ QR، وتعليمات التثبيت'
            },
            {
              id: 'settings:general',
              targetTab: 'settings',
              targetSubTab: 'general',
              label: 'بيانات الصيدلية والمدير العام',
              icon: '🏢',
              desc: 'الاسم، الشعار، المدير العام، وحساب الأدمن'
            },
            {
              id: 'settings:subscription',
              targetTab: 'settings',
              targetSubTab: 'subscription',
              label: 'متابعة الاشتراك والمدفوعات',
              icon: '💳',
              desc: 'حالة الاشتراك، الفواتير، رصيد الخصم، والتجديد'
            },
            {
              id: 'settings:support',
              targetTab: 'settings',
              targetSubTab: 'support',
              label: 'تذاكر الدعم الفني',
              icon: '🎫',
              desc: 'مراسلة مطور المنظومة وطلب المساعدة المباشرة'
            },
            {
              id: 'settings:dates',
              targetTab: 'settings',
              targetSubTab: 'dates',
              label: 'التواريخ والفترات ودورات الرواتب',
              icon: '📅',
              desc: 'ضبط بداية ونهاية دورة الشهر وتقفيل الرواتب'
            },
            {
              id: 'settings:permissions',
              targetTab: 'settings',
              targetSubTab: 'permissions',
              label: 'إدارة الصلاحيات',
              icon: '🔒',
              desc: 'أدوار المستخدمين وصلاحيات الوصول والعمليات'
            },
            {
              id: 'settings:rules',
              targetTab: 'settings',
              targetSubTab: 'rules',
              label: 'قواعد الموافقة المزدوجة',
              icon: '🔐',
              desc: 'شروط ومسارات الاعتماد والمديرين للطلبات'
            },
            {
              id: 'settings:gmail',
              targetTab: 'settings',
              targetSubTab: 'gmail',
              label: 'بريد Gmail والتنبيهات',
              icon: '✉️',
              desc: 'إعدادات الربط بالبريد لإرسال الإشعارات'
            },
            {
              id: 'settings:drive',
              targetTab: 'settings',
              targetSubTab: 'drive',
              label: 'أرشفة Google Drive للموظفين',
              icon: '📁',
              desc: 'مزامنة ملفات الموظفين ومستنداتهم وصور البصمة سحابياً'
            },
            {
              id: 'settings:ip',
              targetTab: 'settings',
              targetSubTab: 'ip',
              label: 'راوترات الفروع وبصمة الأجهزة',
              icon: '🌐',
              desc: 'تحديد نطاقات شبكات الفروع المعتمدة'
            },
            {
              id: 'settings:backup',
              targetTab: 'settings',
              targetSubTab: 'backup',
              label: 'النسخ الاحتياطي وقاعدة البيانات',
              icon: '💾',
              desc: 'تصدير واسترجاع قواعد البيانات وتصفير النظام'
            },
            {
              id: 'settings:owner',
              targetTab: 'settings',
              targetSubTab: 'owner',
              label: 'صلاحيات وتحكم المالك',
              icon: '👑',
              desc: 'أقفال تعديلات الإدارة العليا وبيانات المالك'
            },
            {
              id: 'settings:accounting_guide',
              targetTab: 'settings',
              targetSubTab: 'accounting_guide',
              label: 'دليل وشرح منظومة الحسابات (ERP)',
              icon: '📖',
              desc: 'شرح تفصيلي مبسط لشجرة الحسابات والدورة المالية للصيدليات'
            },
            {
              id: 'settings:shortcuts',
              targetTab: 'settings',
              targetSubTab: 'shortcuts',
              label: 'اختصارات لوحة المفاتيح والتحكم',
              icon: '⌨️',
              desc: 'تخصيص وتعديل مفاتيح الوصول السريع للنظام'
            }
          ]
        },
        {
          id: 'settings:owner-shortcut',
          targetTab: 'settings',
          targetSubTab: 'owner',
          label: '👑 صلاحيات وتحكم المالك',
          icon: '👑',
          desc: 'إدارة أقفال تعديلات الإدارة العليا وبيانات المالك'
        },
        {
          id: 'download-android-app',
          downloadAction: 'android-app',
          label: '📱 تنزيل تطبيق الأندرويد (APK)',
          icon: '🤖',
          badge: 'v1.2.48',
          desc: 'تحميل تطبيق الهاتف المحمول للموظفين ومديري الفروع مع التحديث المباشر'
        },
        {
          id: 'download-windows-app',
          downloadAction: 'windows-app',
          label: '💻 تنزيل تطبيق الويندوز (أحدث نسخة)',
          icon: '📥',
          badge: 'v1.2.22',
          desc: 'تحميل برنامج سطح المكتب لويندوز مباشرة مع المزامنة التلقائية'
        }
      ]
    }
  ];

  // Define Desktop Menu Structure for Branch Manager
  const branchMenuItems = [
    {
      id: 'dashboard',
      label: 'لوحة التحكم',
      icon: '📊',
      isSingle: true,
      targetTab: 'dashboard'
    },
    {
      id: 'branch-ops',
      label: 'متابعة الفرع والحضور',
      icon: '👥',
      children: [
        {
          id: 'emp-punches',
          targetTab: 'emp-punches',
          label: 'متابعة حضور وبصمات الفرع',
          icon: '👥',
          desc: 'متابعة الحضور الحي والبصمات لموظفي الفرع'
        },
        {
          id: 'branch-monthly-operational-roster',
          targetTab: 'branch-monthly-operational-roster',
          label: 'الجدول التشغيلي الشهري للفرع',
          icon: '📅',
          desc: 'خريطة الورديات والراحات الأسبوعية للفرع وطباعة A4'
        },
        {
          id: 'branch-roster',
          targetTab: 'branch-roster',
          label: 'الجدول الشهري للموظفين',
          icon: '📋',
          desc: 'جدول ورديات وشفتات الفرع المعتمدة'
        },
        {
          id: 'branch-directives',
          targetTab: 'branch-directives',
          label: 'تعليمات مدير الفرع',
          icon: '📢',
          desc: 'إصدار تعليمات وتوجيهات لموظفي الفرع وإلزام قراءتها في البصمة'
        },
        {
          id: 'branch-whatsapp',
          targetTab: 'branch-whatsapp',
          label: '💬 رسائل وتوجيهات الواتساب',
          icon: '💬',
          desc: 'إرسال تعليمات وتوجيهات لموظفي الفرع وربط رقم المدير مع إرفاق ملفات'
        }
      ]
    },
    {
      id: 'branch-reqs',
      label: 'الطلبات والموافقات',
      icon: '📋',
      badge: (pendingCount || 0) + resignationCount,
      children: [
        {
          id: 'requests',
          targetTab: 'requests',
          label: 'مركز موافقات الطلبات',
          icon: '📋',
          badge: pendingCount || 0,
          desc: 'موافقة وتوقيع طلبات موظفي الفرع',
          subChildren: branchRequestSubChildren
        },
        {
          id: 'leaves',
          targetTab: 'leaves',
          label: 'طلبات إجازات الموظفين',
          icon: '🏖️',
          desc: 'متابعة وطلب إجازات موظفي الفرع والأرصدة'
        },
        {
          id: 'permissions-management',
          targetTab: 'permissions-management',
          label: 'أذونات الموظفين',
          icon: '⏰',
          desc: 'تسجيل ومتابعة أذونات وساعات الاستئذان'
        },
        {
          id: 'resignation',
          targetTab: 'resignation',
          label: 'طلبات استقالة الموظفين',
          icon: '📝',
          badge: resignationCount,
          desc: 'مراجعة طلبات استقالة موظفي الفرع'
        },
        {
          id: 'branch-sent-requests',
          targetTab: 'branch-sent-requests',
          label: 'سجل الطلبات المرسلة للإدارة',
          icon: '📤',
          desc: 'متابعة ومعاينة كافة الطلبات المرسلة للإدارة (بصمات، أذونات، إجازات، جزاءات، تقييمات)'
        }
      ]
    },
    {
      id: 'branch-fin',
      label: 'التقييمات والمالية',
      icon: '⭐',
      children: [
        {
          id: 'evaluations',
          targetTab: 'evaluations',
          targetSubTab: 'evaluations',
          label: 'التقييمات والشكاوى',
          icon: '⭐',
          desc: 'تقييم أداء موظفي الفرع وتقديم الملاحظات',
          subChildren: [
            {
              id: 'branch-evaluations:evaluations',
              targetTab: 'evaluations',
              targetSubTab: 'evaluations',
              label: 'تقييم الأداء والدرجات',
              icon: '⭐',
              desc: 'استعراض تقييمات أداء موظفي الفرع'
            },
            {
              id: 'branch-evaluations:notes',
              targetTab: 'evaluations',
              targetSubTab: 'notes',
              label: 'ملاحظات الفرع والردود',
              icon: '💬',
              desc: 'إرسال ملاحظات للإدارة ومتابعة الردود'
            },
            {
              id: 'branch-evaluations:complaints',
              targetTab: 'evaluations',
              targetSubTab: 'complaints',
              label: 'شكاوى الموظفين والردود',
              icon: '📋',
              desc: 'متابعة شكاوى موظفي الفرع'
            }
          ]
        },
        {
          id: 'income-expenses',
          targetTab: 'income-expenses',
          label: 'المصروفات والإيرادات',
          icon: '📈',
          desc: 'تسجيل المصروفات النثرية والإيرادات بالفرع'
        }
      ]
    },
    {
      id: 'bylaws',
      label: 'لائحة العمل والجزاءات',
      icon: '📜',
      isSingle: true,
      targetTab: 'bylaws'
    },
    {
      id: 'download-android-app-branch',
      label: '📱 تحميل تطبيق الأندرويد (APK)',
      icon: '🤖',
      badge: 'v1.2.48',
      isSingle: true,
      downloadAction: 'android-app'
    },
    {
      id: 'download-windows-app-branch',
      label: 'تحميل برنامج الويندوز',
      icon: '💻',
      isSingle: true,
      downloadAction: 'windows-app'
    }
  ];

  const currentMenuItems = useMemo(() => {
    if (currentRole === 'branch') return branchMenuItems;

    // 1. إذا كان المالك: إدراج تبويب الصلاحيات السيادي في البداية
    if (currentRole === 'owner') {
      return [
        {
          id: 'owner-permissions',
          label: '👑 صلاحيات الموظفين والهوية',
          icon: '👑',
          isSingle: true,
          targetTab: 'owner-permissions'
        },
        ...adminMenuItems
      ];
    }

    // 2. إذا كان مستخدماً بصلاحيات محددة في الإدارة العليا (Strict Module Isolation - منع تسريب أي شاشات)
    const allowedModules = userProfile?.allowedModules || userProfile?.unifiedAccess?.permissions?.topManagement?.allowedModules || null;
    if (Array.isArray(allowedModules) && allowedModules.length > 0) {
      return adminMenuItems.map(menu => {
        if (menu.isSingle) {
          if (isModuleAllowed(menu.targetTab, menu.targetSubTab, allowedModules)) return menu;
          return null;
        }
        if (menu.children) {
          const filteredChildren = menu.children.filter(child => {
            return isModuleAllowed(child.targetTab, child.targetSubTab, allowedModules);
          });
          if (filteredChildren.length > 0) {
            // إذا كانت المجموعة تحتوي على شاشة واحدة فقط مصرح بها، نحولها لزر مباشر لتسهيل العمل ومنع القوائم المعقدة
            if (filteredChildren.length === 1) {
              const onlyChild = filteredChildren[0];
              return {
                id: onlyChild.id || menu.id,
                label: onlyChild.label || menu.label,
                icon: onlyChild.icon || menu.icon,
                isSingle: true,
                targetTab: onlyChild.targetTab,
                targetSubTab: onlyChild.targetSubTab,
                badge: onlyChild.badge
              };
            }
            return { ...menu, children: filteredChildren };
          }
        }
        return null;
      }).filter(Boolean);
    }

    return adminMenuItems;
  }, [currentRole, branchMenuItems, adminMenuItems, userProfile]);

  // Helper to check if a main menu is active
  const isMenuGroupActive = (menu) => {
    if (menu.isSingle) {
      return activeTab === menu.targetTab;
    }
    if (menu.children) {
      return menu.children.some(child => {
        if (child.subChildren && child.subChildren.length > 0) {
          return child.subChildren.some(subChild => {
            if (subChild.targetTab === activeTab) {
              if (subChild.targetSubTab) return activeSubTab === subChild.targetSubTab;
              return true;
            }
            return false;
          });
        }
        if (child.targetTab === activeTab) {
          if (child.targetSubTab) {
            if (activeTab === 'branches' && child.targetSubTab === 'list' && (!activeSubTab || activeSubTab === 'branches' || activeSubTab === 'list')) {
              return true;
            }
            return activeSubTab === child.targetSubTab;
          }
          return true;
        }
        return false;
      });
    }
    return false;
  };

  const activeMenuIndex = useMemo(() => {
    const idx = currentMenuItems.findIndex(menu => isMenuGroupActive(menu));
    return idx >= 0 ? idx : 0;
  }, [currentMenuItems, activeTab, activeSubTab]);

  const [focusedTopMenuIndex, setFocusedTopMenuIndex] = useState(activeMenuIndex);

  // Sync focusedTopMenuIndex ONLY when active tab/page actually changes
  useEffect(() => {
    setFocusedTopMenuIndex(activeMenuIndex);
  }, [activeMenuIndex]);

  // Sync focusedTopMenuIndex when a dropdown is explicitly opened
  useEffect(() => {
    if (openDropdown) {
      const idx = currentMenuItems.findIndex(m => m.id === openDropdown);
      if (idx !== -1) setFocusedTopMenuIndex(idx);
    }
  }, [openDropdown, currentMenuItems]);

  // Close dropdown on click outside or Escape, and support Alt/F10 to focus menubar
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target)) {
        setOpenDropdown(null);
        setHoveredFlyoutId(null);
      }
      if (notifDropdownRef.current && !notifDropdownRef.current.contains(e.target)) {
        setIsNotifDropdownOpen(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setOpenDropdown(null);
        setHoveredFlyoutId(null);
        setIsNotifDropdownOpen(false);
        return;
      }

      const activeEl = document.activeElement;
      const isInput = activeEl && (
        activeEl.tagName === 'INPUT' ||
        activeEl.tagName === 'TEXTAREA' ||
        activeEl.isContentEditable ||
        activeEl.tagName === 'SELECT'
      );
      if (isInput) return;

      // When pressing Alt or F10, focus the top menubar directly
      if (e.key === 'Alt' || e.key === 'F10') {
        e.preventDefault();
        const targetIdx = (focusedTopMenuIndex >= 0 && focusedTopMenuIndex < currentMenuItems.length) ? focusedTopMenuIndex : 0;
        topMenuRefs.current[targetIdx]?.focus();
        setFocusedTopMenuIndex(targetIdx);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [focusedTopMenuIndex, currentMenuItems]);

  // Listen to system-wide navigation shortcuts (Alt+1 .. Alt+9, Alt+0) & dropdown close requests
  const openKioskInNewTab = () => {
    const kioskUrl = getPublicSystemUrl('/kiosk');
    let win = null;
    try {
      win = window.open(kioskUrl, '_blank');
    } catch { }

    if (!win || win.closed || typeof win.closed === 'undefined') {
      try {
        const link = document.createElement('a');
        link.href = kioskUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        document.body.appendChild(link);
        link.click();
        setTimeout(() => {
          if (link.parentNode) link.parentNode.removeChild(link);
        }, 100);
      } catch {
        window.location.href = kioskUrl;
      }
    }
  };

  // Listen to system-wide navigation shortcuts (Alt+1 .. Alt+9, Alt+0) & dropdown close requests
  useEffect(() => {
    const handleNavigateTab = (e) => {
      const targetTab = e.detail?.targetTab;
      const targetSubTab = e.detail?.targetSubTab;
      if (targetTab || e.detail?.id === 'kiosk') {
        if (targetTab === 'accounts') {
          window.open(getPublicSystemUrl('/accounts'), '_blank');
        } else if (targetTab === 'pharmacy-archive') {
          window.open(getPublicSystemUrl('/archive'), '_blank');
        } else if (targetTab === 'kiosk' || targetTab === 'kioskMode' || e.detail?.id === 'kiosk') {
          openKioskInNewTab();
          return;
        } else {
          setActiveTab(targetTab);
          if (targetSubTab && setActiveSubTab) {
            setActiveSubTab(targetSubTab);
          }
        }
        setOpenDropdown(null);
        setHoveredFlyoutId(null);
        setIsNotifDropdownOpen(false);
        return;
      }
      const tabIndex = e.detail?.tabIndex;
      if (tabIndex !== undefined && currentMenuItems[tabIndex]) {
        const targetMenu = currentMenuItems[tabIndex];
        handleMenuClick(targetMenu);
      }
    };
    const handleCloseDropdowns = () => {
      setOpenDropdown(null);
      setHoveredFlyoutId(null);
      setIsNotifDropdownOpen(false);
    };
    const handleToggleNotif = () => {
      setIsNotifDropdownOpen((prev) => !prev);
    };

    window.addEventListener('app:navigate-tab', handleNavigateTab);
    window.addEventListener('app:dropdown-close-request', handleCloseDropdowns);
    window.addEventListener('app:toggle-notifications', handleToggleNotif);

    return () => {
      window.removeEventListener('app:navigate-tab', handleNavigateTab);
      window.removeEventListener('app:dropdown-close-request', handleCloseDropdowns);
      window.removeEventListener('app:toggle-notifications', handleToggleNotif);
    };
  }, [currentMenuItems, setActiveTab, setActiveSubTab]);

  // دالة تحميل وتنزيل تطبيق سطح المكتب للويندوز مباشرة بأحدث إصدار
  const handleDownloadWindowsApp = useCallback(async () => {
    try {
      // 1. الأولوية القصوى: التنزيل المباشر لأحدث مثبت من السيرفر السحابي المركزي
      const cloudSetupUrl = '/downloads/pharmacy-setup.exe';
      const a = document.createElement('a');
      a.href = cloudSetupUrl;
      a.download = 'pharmacy-setup.exe';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      return;
    } catch (err) {
      console.warn('Direct cloud setup download error:', err);
    }

    try {
      // 2. احتياطي: جلب أحدث ملف .exe من GitHub API
      const res = await fetch('https://api.github.com/repos/Ahmedkhaled-2000/Pharmacy-HR-System/releases/latest', {
        headers: { 'Accept': 'application/vnd.github.v3+json' }
      });
      if (res.ok) {
        const release = await res.json();
        const exeAsset = (release.assets || []).find(a => a.name && a.name.toLowerCase().endsWith('.exe'));
        if (exeAsset?.browser_download_url) {
          const a = document.createElement('a');
          a.href = exeAsset.browser_download_url;
          a.download = exeAsset.name;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          return;
        }
      }
    } catch (e) {
      console.warn('Error fetching latest release from GitHub API:', e);
    }
    // Fallback: الانتقال لصفحة أحدث إصدار
    window.location.href = '/downloads/pharmacy-setup.exe';
  }, []);

  function handleMenuClick(menu) {
    if (menu.downloadAction === 'android-app' || menu.id === 'download-android-app-branch') {
      triggerAndroidApkDownload();
      setOpenDropdown(null);
      setHoveredFlyoutId(null);
      return;
    }
    if (menu.downloadAction === 'windows-app' || menu.id === 'download-windows-app-branch') {
      handleDownloadWindowsApp();
      setOpenDropdown(null);
      setHoveredFlyoutId(null);
      return;
    }
    if (menu.isSingle) {
      if (menu.targetTab === 'outstock' || menu.id === 'outstock') {
        const isOwnerSession = (currentRole === 'owner' || userProfile?.isOwner) || (() => {
          try {
            return localStorage.getItem('app_auth_role') === 'owner' ||
              localStorage.getItem('app_owner_authenticated') === 'true' ||
              sessionStorage.getItem('app_owner_authenticated') === 'true' ||
              sessionStorage.getItem('app_outstock_owner_unlocked') === 'true';
          } catch {
            return false;
          }
        })();

        if (currentRole === 'admin' && !isOwnerSession) {
          setOpenDropdown(null);
          setHoveredFlyoutId(null);
          setOwnerAuthModalForOutstock(true);
          return;
        }
      }
      if (menu.targetTab === 'accounts' || menu.navigateToAccounts || menu.id === 'accounts') {
        window.open(getPublicSystemUrl('/accounts'), '_blank');
      } else if (menu.openInNewTab || menu.targetTab === 'pharmacy-archive') {
        window.open(getPublicSystemUrl('/archive'), '_blank');
      } else if (menu.targetTab === 'kiosk' || menu.id === 'kiosk') {
        openKioskInNewTab();
      } else {
        if (menu.targetSubTab && setActiveSubTab) {
          setActiveSubTab(menu.targetSubTab);
        }
        setActiveTab(menu.targetTab);
      }
      setOpenDropdown(null);
      setHoveredFlyoutId(null);
    } else {
      setOpenDropdown(prev => (prev === menu.id ? null : menu.id));
      setHoveredFlyoutId(null);
    }
  };

  const handleSubItemClick = (subItem) => {
    if (subItem.downloadAction === 'android-app' || subItem.id === 'download-android-app') {
      triggerAndroidApkDownload();
      setOpenDropdown(null);
      setHoveredFlyoutId(null);
      return;
    }
    if (subItem.downloadAction === 'windows-app' || subItem.id === 'download-windows-app') {
      handleDownloadWindowsApp();
      setOpenDropdown(null);
      setHoveredFlyoutId(null);
      return;
    }
    if (subItem.targetTab === 'outstock' || subItem.id === 'outstock') {
      const isOwnerSession = (currentRole === 'owner' || userProfile?.isOwner) || (() => {
        try {
          return localStorage.getItem('app_auth_role') === 'owner' ||
            localStorage.getItem('app_owner_authenticated') === 'true' ||
            sessionStorage.getItem('app_owner_authenticated') === 'true' ||
            sessionStorage.getItem('app_outstock_owner_unlocked') === 'true';
        } catch {
          return false;
        }
      })();

      if (currentRole === 'admin' && !isOwnerSession) {
        setOpenDropdown(null);
        setHoveredFlyoutId(null);
        setOwnerAuthModalForOutstock(true);
        return;
      }
    }
    if (subItem.targetTab === 'accounts' || subItem.navigateToAccounts || subItem.id === 'accounts') {
      window.open(getPublicSystemUrl('/accounts'), '_blank');
      setOpenDropdown(null);
      setHoveredFlyoutId(null);
      return;
    }
    if (subItem.targetTab === 'kiosk' || subItem.id === 'kiosk') {
      openKioskInNewTab();
      setOpenDropdown(null);
      setHoveredFlyoutId(null);
      return;
    }
    if (subItem.openInNewTab || subItem.targetTab === 'pharmacy-archive') {
      window.open(getPublicSystemUrl('/archive'), '_blank');
      setOpenDropdown(null);
      setHoveredFlyoutId(null);
      return;
    }

    setActiveTab(subItem.targetTab);
    if (subItem.targetSubTab && setActiveSubTab) {
      setActiveSubTab(subItem.targetSubTab);
    }
    if (subItem.posAction) {
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('pos:trigger-action', {
          detail: { action: subItem.posAction }
        }));
      }, 60);
    }
    if (subItem.targetTab === 'requests' && subItem.filterType) {
      try {
        window.__lastRequestsFilterType = subItem.filterType;
      } catch { }
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('requests:set-filter-type', {
          detail: {
            filterType: subItem.filterType,
            inboxTab: 'pending'
          }
        }));
      }, 40);
    }
    setOpenDropdown(null);
    setHoveredFlyoutId(null);
  };

  const navigateNextMenu = (currentIndex, keepDropdownOpen = false) => {
    const cur = typeof currentIndex === 'number' ? currentIndex : focusedTopMenuIndex;
    const nextIdx = (cur + 1) % currentMenuItems.length;
    setFocusedTopMenuIndex(nextIdx);
    setTimeout(() => {
      topMenuRefs.current[nextIdx]?.focus();
    }, 0);
    const nextMenu = currentMenuItems[nextIdx];
    if (keepDropdownOpen && nextMenu && !nextMenu.isSingle) {
      setOpenDropdown(nextMenu.id);
    } else {
      setOpenDropdown(null);
    }
    setHoveredFlyoutId(null);
  };

  const navigatePrevMenu = (currentIndex, keepDropdownOpen = false) => {
    const cur = typeof currentIndex === 'number' ? currentIndex : focusedTopMenuIndex;
    const prevIdx = (cur - 1 + currentMenuItems.length) % currentMenuItems.length;
    setFocusedTopMenuIndex(prevIdx);
    setTimeout(() => {
      topMenuRefs.current[prevIdx]?.focus();
    }, 0);
    const prevMenu = currentMenuItems[prevIdx];
    if (keepDropdownOpen && prevMenu && !prevMenu.isSingle) {
      setOpenDropdown(prevMenu.id);
    } else {
      setOpenDropdown(null);
    }
    setHoveredFlyoutId(null);
  };

  const handleTopMenuKeyDown = (e, menu, menuIndex) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!menu.isSingle) {
        setOpenDropdown(menu.id);
        setHoveredFlyoutId(null);
        setTimeout(() => {
          const firstChildBtn = document.querySelector('.desktop-dropdown-animate .desktop-menu-item-btn');
          firstChildBtn?.focus();
        }, 50);
      } else {
        handleMenuClick(menu);
      }
    } else if (e.key === 'ArrowLeft') {
      // In RTL, ArrowLeft moves to next item (towards left)
      e.preventDefault();
      navigateNextMenu(menuIndex, Boolean(openDropdown));
    } else if (e.key === 'ArrowRight') {
      // In RTL, ArrowRight moves to previous item (towards right)
      e.preventDefault();
      navigatePrevMenu(menuIndex, Boolean(openDropdown));
    } else if (e.key === 'Enter' || e.code === 'Enter' || e.code === 'NumpadEnter' || e.key === ' ') {
      e.preventDefault();
      if (menu.isSingle) {
        handleMenuClick(menu);
      } else {
        // If it has children, navigate directly to primary child page immediately
        if (menu.children && menu.children.length > 0) {
          handleSubItemClick(menu.children[0]);
        } else {
          handleMenuClick(menu);
        }
      }
    }
  };

  const getActiveBreadcrumb = () => {
    if (activeTab === 'owner-permissions') {
      return { group: '👑 بوابة المالك السيادية', item: 'صلاحيات الموظفين وهوية النظام', icon: '👑' };
    }
    if (activeTab === 'outstock') {
      return { group: '💊 نظام OutStock', item: 'متابعة النواقص والمشتريات', icon: '💊' };
    }
    for (const menu of currentMenuItems) {
      if (menu.isSingle && menu.targetTab === activeTab) {
        return { group: menu.label, item: null, icon: menu.icon };
      }
      if (menu.children) {
        for (const c of menu.children) {
          if (c.subChildren && c.subChildren.length > 0) {
            const foundSub = c.subChildren.find(sub => {
              if (sub.targetTab === activeTab) {
                if (sub.targetSubTab) return activeSubTab === sub.targetSubTab;
                return true;
              }
              return false;
            });
            if (foundSub) {
              return { group: menu.label, item: `${c.label} › ${foundSub.label}`, icon: foundSub.icon || c.icon };
            }
          }
          if (c.targetTab === activeTab) {
            if (c.targetSubTab && activeSubTab !== c.targetSubTab) {
              if (c.targetTab === 'branches' && c.targetSubTab === 'list' && (!activeSubTab || activeSubTab === 'branches' || activeSubTab === 'list')) {
                return { group: menu.label, item: c.label, icon: c.icon };
              }
              continue;
            }
            return { group: menu.label, item: c.label, icon: c.icon };
          }
        }
      }
    }
    return { group: 'النظام', item: 'لوحة التحكم', icon: '📊' };
  };

  const breadcrumb = getActiveBreadcrumb();
  const profileName = userProfile?.name || ((currentRole === 'owner' || userProfile?.isOwner) ? '👑 المالك' : (currentRole === 'admin' ? 'الإدارة العليا' : (currentBranch?.name ? `مدير فرع - ${currentBranch.name}` : 'مدير الفرع')));
  const profileTitle = userProfile?.jobTitle || ((currentRole === 'owner' || userProfile?.isOwner) ? 'Super Root / Owner' : (currentRole === 'admin' ? 'المدير العام' : 'مدير الفرع'));
  const firstLetter = profileName.trim().charAt(0) || 'م';

  return (
    <div className="desktop-app-layout" style={{
      display: 'flex',
      flexDirection: 'column',
      minHeight: '100vh',
      background: 'var(--background)',
      color: 'var(--text)',
      fontFamily: "'Cairo', 'Tajawal', sans-serif"
    }}>

      {isMobileScreen ? (
        <header className="mobile-topbar" style={{
          height: '50px',
          background: 'var(--surface)',
          borderBottom: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 12px',
          position: 'sticky',
          top: 0,
          zIndex: 100,
          boxShadow: '0 1px 4px rgba(0,0,0,0.04)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              onClick={() => setIsMobileDrawerOpen(true)}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--text)',
                fontSize: '20px',
                cursor: 'pointer',
                padding: '4px 6px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}
              title="فتح القائمة الرئيسية"
            >
              ☰
            </button>

            {orgSettings?.logoUrl ? (
              <img
                src={orgSettings.logoUrl}
                alt="شعار المؤسسة"
                style={{ width: '28px', height: '28px', borderRadius: '7px', objectFit: 'contain', background: '#fff', padding: '2px', border: '1px solid var(--border)', flexShrink: 0 }}
              />
            ) : (
              <div style={{
                width: '28px',
                height: '28px',
                borderRadius: '7px',
                background: 'linear-gradient(135deg, #0d9488, #0f766e)',
                color: '#fff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '14px',
                fontWeight: 900,
                flexShrink: 0
              }}>
                🏥
              </div>
            )}

            <span style={{ fontWeight: 800, fontSize: '13.5px', color: 'var(--text)', whiteSpace: 'nowrap' }}>
              {currentRole === 'branch' ? `إدارة ${currentBranch?.name || 'الفرع'}` : ((orgSettings?.orgName && !orgSettings.orgName.includes('الموارد البشرية') && !orgSettings.orgName.includes('?')) ? orgSettings.orgName : 'نظام إدارة الصيدليات')}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
            {/* زر التبديل الموحد لمسارات العمل للموظف متعدد الصلاحيات على الهاتف */}
            {canSwitchWorkspaces && (
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('app:open-workspace-switcher', { detail: { user: userProfile } }))}
                style={{
                  border: '1px solid var(--primary, #0d9488)',
                  background: 'rgba(13, 148, 136, 0.12)',
                  color: 'var(--primary, #0d9488)',
                  padding: '4px 8px',
                  borderRadius: '7px',
                  cursor: 'pointer',
                  fontSize: '11px',
                  fontWeight: 800,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px'
                }}
                title="التبديل بين صفحاتك المعتمدة"
              >
                <span>🔄</span>
                <span style={{ fontSize: '10.5px' }}>تبديل</span>
              </button>
            )}

            <div style={{ position: 'relative' }} ref={notifDropdownRef}>
              <button
                type="button"
                onClick={() => setIsNotifDropdownOpen(prev => !prev)}
                style={{
                  position: 'relative',
                  border: isNotifDropdownOpen ? '1.5px solid var(--primary)' : '1px solid var(--border)',
                  background: isNotifDropdownOpen ? 'var(--primary-light)' : 'var(--surface)',
                  padding: '4px 7px',
                  borderRadius: '7px',
                  cursor: 'pointer',
                  fontSize: '13px',
                  color: 'var(--text)',
                  display: 'flex',
                  alignItems: 'center'
                }}
              >
                <span>🔔</span>
                {unreadNotificationsCount > 0 && (
                  <span style={{
                    background: 'var(--danger, #dc2626)',
                    color: '#fff',
                    padding: '1px 5px',
                    borderRadius: '99px',
                    fontSize: '9.5px',
                    fontWeight: 800,
                    marginRight: '2px'
                  }}>
                    {unreadNotificationsCount}
                  </span>
                )}
              </button>

              {isNotifDropdownOpen && (
                <div style={{
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  left: 0,
                  width: '320px',
                  maxWidth: '92vw',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  borderRadius: '12px',
                  boxShadow: '0 12px 35px rgba(0,0,0,0.18)',
                  zIndex: 1100,
                  overflow: 'hidden'
                }}>
                  <div style={{
                    padding: '8px 12px',
                    background: 'var(--surface-muted)',
                    borderBottom: '1px solid var(--border)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center'
                  }}>
                    <span style={{ fontWeight: 800, fontSize: '12.5px' }}>🔔 التنبيهات ({unreadNotificationsCount})</span>
                    {onMarkAllNotificationsRead && unreadNotificationsCount > 0 && (
                      <button
                        type="button"
                        onClick={onMarkAllNotificationsRead}
                        style={{ background: 'none', border: 'none', color: 'var(--primary)', fontSize: '11px', fontWeight: 'bold', cursor: 'pointer' }}
                      >
                        ✓ تحديد الكل
                      </button>
                    )}
                  </div>
                  <div style={{ maxHeight: '280px', overflowY: 'auto', padding: '4px' }}>
                    {(notifications || []).length === 0 ? (
                      <div style={{ padding: '20px', textAlign: 'center', color: 'var(--muted)', fontSize: '12px' }}>
                        🎉 لا توجد إشعارات حالياً
                      </div>
                    ) : (
                      (notifications || []).slice(0, 15).map(n => {
                        const isUnread = !n.read;
                        const handleItemClick = () => {
                          if (isUnread && onMarkNotificationRead) onMarkNotificationRead(n.id);
                          setIsNotifDropdownOpen(false);
                          const target = getNotificationTarget(n, currentRole);
                          if (setActiveTab) setActiveTab(target.tab);
                          if (setActiveSubTab && target.subTab) {
                            setActiveSubTab(target.subTab);
                          }
                          if (target.subTab === 'recruitment') {
                            setTimeout(() => {
                              window.dispatchEvent(new CustomEvent('recruitment:open-applicant', {
                                detail: {
                                  applicationId: n.applicationId,
                                  applicantCode: n.applicantCode,
                                  applicantName: n.employeeName
                                }
                              }));
                            }, 50);
                          }
                          if (target.tab === 'requests' || target.filterType) {
                            const targetReqId = target.requestId || n.requestId || n.transactionId || n.id;
                            setTimeout(() => {
                              window.dispatchEvent(new CustomEvent('requests:set-filter-type', {
                                detail: {
                                  filterType: target.filterType || 'all',
                                  inboxTab: 'pending',
                                  requestId: targetReqId,
                                  branchId: n.branchId,
                                  branchName: n.branchName
                                }
                              }));
                            }, 70);
                          }
                        };

                        return (
                          <div
                            key={n.id}
                            onClick={handleItemClick}
                            style={{
                              padding: '8px 10px',
                              borderBottom: '1px solid var(--border-light, rgba(0,0,0,0.05))',
                              display: 'flex',
                              gap: '8px',
                              alignItems: 'flex-start',
                              background: isUnread ? 'rgba(13,148,136,0.05)' : 'transparent',
                              cursor: 'pointer',
                              transition: 'background 0.15s ease'
                            }}
                          >
                            <span style={{ fontSize: '16px' }}>{n.icon || '🔔'}</span>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <h5 style={{ margin: 0, fontSize: '12px', fontWeight: isUnread ? 800 : 600 }}>{n.title || n.typeLabel || 'إشعار'}</h5>
                                <div style={{ display: 'flex', gap: '4px' }} onClick={(e) => e.stopPropagation()}>
                                  {isUnread && onMarkNotificationRead && (
                                    <button type="button" onClick={() => onMarkNotificationRead(n.id)} style={{ background: 'none', border: 'none', color: 'var(--primary)', fontSize: '10.5px', fontWeight: 'bold', cursor: 'pointer' }}>✓</button>
                                  )}
                                  {onDeleteNotification && (
                                    <button type="button" onClick={() => onDeleteNotification(n.id)} style={{ background: 'none', border: 'none', color: 'var(--muted)', fontSize: '11px', cursor: 'pointer' }}>🗑️</button>
                                  )}
                                </div>
                              </div>
                              <p style={{ margin: '2px 0', fontSize: '11px', color: 'var(--text-muted)', lineHeight: 1.3 }}>{n.message || n.body || ''}</p>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                  {onClearReadNotifications && (notifications || []).some(n => n.read) && (
                    <div style={{ padding: '6px 10px', background: 'var(--surface-muted)', borderTop: '1px solid var(--border)', textAlign: 'center' }}>
                      <button type="button" onClick={onClearReadNotifications} style={{ background: 'none', border: 'none', color: 'var(--danger)', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}>
                        🗑️ مسح الإشعارات المقروءة
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={toggleTheme}
              style={{
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                padding: '4px 7px',
                borderRadius: '7px',
                cursor: 'pointer',
                fontSize: '12px',
                color: 'var(--text)'
              }}
            >
              <span>{themeMode === 'dark' ? '☀️' : '🌙'}</span>
            </button>

            {/* زر ترس إعدادات وتخصيص تطبيق الأندرويد والهاتف */}
            <button
              type="button"
              onClick={() => setIsAndroidSettingsOpen(true)}
              style={{
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                padding: '4px 7px',
                borderRadius: '7px',
                cursor: 'pointer',
                fontSize: '13px',
                color: 'var(--text)',
                display: 'flex',
                alignItems: 'center',
                lineHeight: 1
              }}
              title="إعدادات وتخصيص التطبيق وتكبير الخطوط"
            >
              ⚙️
            </button>


            <button
              type="button"
              onClick={() => {
                window.dispatchEvent(new CustomEvent('app:lock-system'));
              }}
              title="قفل وإيقاف النظام مؤقتاً"
              style={{
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                padding: '4px 7px',
                borderRadius: '7px',
                cursor: 'pointer',
                fontSize: '12px',
                color: 'var(--text)'
              }}
            >
              <span>🔒</span>
            </button>

            <button
              type="button"
              onClick={onLogout}
              style={{
                border: '1px solid var(--danger-border, #fca5a5)',
                background: 'var(--danger-light, #fee2e2)',
                color: 'var(--danger, #dc2626)',
                padding: '4px 7px',
                borderRadius: '7px',
                cursor: 'pointer',
                fontSize: '12px',
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center'
              }}
            >
              <span>🚪</span>
            </button>
          </div>
        </header>
      ) : (
        <header className="desktop-titlebar fluent-acrylic-header app-draggable-region" style={{
          height: '50px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 18px',
          userSelect: 'none',
          zIndex: 100,
          boxShadow: '0 2px 8px rgba(0,0,0,0.03)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }} className="app-no-drag">
            {orgSettings?.logoUrl ? (
              <img
                src={orgSettings.logoUrl}
                alt="شعار المؤسسة"
                style={{ width: '32px', height: '32px', borderRadius: '8px', objectFit: 'contain', background: '#fff', padding: '2px', border: '1px solid var(--border)', flexShrink: 0 }}
              />
            ) : (
              <div style={{
                width: '32px',
                height: '32px',
                borderRadius: '8px',
                background: 'linear-gradient(135deg, #0d9488, #0f766e)',
                color: '#fff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '16px',
                fontWeight: 900,
                boxShadow: '0 2px 6px rgba(13,148,136,0.3)',
                flexShrink: 0
              }}>
                🏥
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontWeight: 800, fontSize: '14px', color: 'var(--text)' }}>
                {currentRole === 'branch' ? `إدارة ${currentBranch?.name || 'الفرع'}` : ((orgSettings?.orgName && !orgSettings.orgName.includes('الموارد البشرية') && !orgSettings.orgName.includes('?')) ? orgSettings.orgName : 'نظام إدارة الصيدليات')}
              </span>

              <span style={{ color: 'var(--border)', fontSize: '16px' }}>/</span>

              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: '7px',
                padding: '2px 8px 2px 4px',
                background: (currentRole === 'owner' || userProfile?.isOwner)
                  ? 'rgba(245, 158, 11, 0.1)'
                  : 'var(--surface-muted)',
                borderRadius: '20px',
                border: (currentRole === 'owner' || userProfile?.isOwner)
                  ? '1px solid rgba(245, 158, 11, 0.3)'
                  : '1px solid var(--border)'
              }}>
                <div style={{
                  width: '26px',
                  height: '26px',
                  borderRadius: '50%',
                  background: (currentRole === 'owner' || userProfile?.isOwner)
                    ? 'linear-gradient(135deg, #fbbf24 0%, #d97706 100%)'
                    : 'var(--primary-light)',
                  color: (currentRole === 'owner' || userProfile?.isOwner) ? '#ffffff' : 'var(--primary)',
                  border: (currentRole === 'owner' || userProfile?.isOwner)
                    ? '1.5px solid #fef3c7'
                    : '1.5px solid var(--primary)',
                  boxShadow: (currentRole === 'owner' || userProfile?.isOwner)
                    ? '0 0 8px rgba(245, 158, 11, 0.4)'
                    : 'none',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontWeight: 800,
                  fontSize: (currentRole === 'owner' || userProfile?.isOwner) ? '13px' : '11px',
                  overflow: 'hidden'
                }}>
                  {userProfile?.photoUrl ? (
                    <img src={userProfile.photoUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  ) : (
                    (currentRole === 'owner' || userProfile?.isOwner) ? '👑' : firstLetter
                  )}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.15 }}>
                  <span style={{
                    fontSize: '11.5px',
                    fontWeight: 800,
                    color: (currentRole === 'owner' || userProfile?.isOwner) ? '#b45309' : 'var(--text)'
                  }}>
                    {(currentRole === 'owner' || userProfile?.isOwner) ? '👑 المالك (Owner)' : (currentRole === 'admin' ? '🛡️ الإدارة العليا (Admin)' : profileName)}
                  </span>
                  <span style={{
                    fontSize: '9.5px',
                    color: (currentRole === 'owner' || userProfile?.isOwner) ? '#d97706' : 'var(--muted)',
                    fontWeight: (currentRole === 'owner' || userProfile?.isOwner) ? 700 : 500
                  }}>
                    {(currentRole === 'owner' || userProfile?.isOwner) ? 'كامل الصلاحيات (دون قيود)' : (currentRole === 'admin' ? 'خاضع لتصريح المالك للأقفال' : profileTitle)}
                  </span>
                </div>
              </div>

              {/* زر التبديل السريع للمالك بين الأنظمة الأربعة */}
              {(currentRole === 'owner' || userProfile?.isOwner) && (
                <button
                  type="button"
                  onClick={() => window.dispatchEvent(new CustomEvent('app:open-owner-launchpad'))}
                  style={{
                    background: 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)',
                    color: '#ffffff',
                    border: 'none',
                    padding: '4px 10px',
                    borderRadius: '8px',
                    fontSize: '11px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '5px',
                    boxShadow: '0 2px 6px rgba(245, 158, 11, 0.35)',
                    transition: 'transform 0.15s'
                  }}
                  title="فتح بوابة قيادة المالك للتبديل بين الأنظمة الأربعة"
                >
                  <span>🔀</span>
                  <span>تبديل المنظومة</span>
                </button>
              )}

              {/* زر تبديل مسار العمل للموظف متعدد الصلاحيات */}
              {canSwitchWorkspaces && (
                <button
                  type="button"
                  onClick={() => window.dispatchEvent(new CustomEvent('app:open-workspace-switcher', { detail: { user: userProfile } }))}
                  style={{
                    background: 'linear-gradient(135deg, rgba(13, 148, 136, 0.12) 0%, rgba(15, 118, 110, 0.2) 100%)',
                    color: '#0d9488',
                    border: '1.5px solid #0d9488',
                    padding: '4px 12px',
                    borderRadius: '8px',
                    fontSize: '11.5px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '5px',
                    boxShadow: '0 1px 3px rgba(13, 148, 136, 0.15)',
                    transition: 'all 0.2s ease'
                  }}
                  title="التبديل بين الأنظمة والصفحات المعتمدة للموظف الموحد"
                >
                  <span style={{ fontSize: '13px' }}>🔄</span>
                  <span>تبديل المنظومة</span>
                </button>
              )}

              <span style={{ color: 'var(--border)', fontSize: '16px' }}>/</span>

              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', color: 'var(--muted)' }}>
                <span>{breadcrumb.icon}</span>
                <span style={{ fontWeight: 700, color: 'var(--primary)' }}>{breadcrumb.group}</span>
                {breadcrumb.item && (
                  <>
                    <span style={{ fontSize: '11px' }}>›</span>
                    <span style={{ fontWeight: 600, color: 'var(--text)' }}>{breadcrumb.item}</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }} className="app-no-drag">
            {/* Live Sync Status & Manual Sync Button */}
            <div
              className={`desktop-sync-pill ${isOffline ? 'offline' : isSyncing ? 'syncing' : 'synced'}`}
              title={isOffline ? 'وضع عدم الاتصال: المنظومة تعمل محلياً وتتأهب لعودة الإنترنت' : `حالة المزامنة السحابية ${lastSyncTime ? `(آخر مزامنة: ${lastSyncTime})` : ''}`}
              style={{ padding: '3px 8px', gap: '6px' }}
            >
              <span className={`status-pulse-dot ${isOffline ? 'offline' : isSyncing ? 'syncing' : 'online'}`} />

              {isOffline ? (
                <span style={{ fontWeight: 800, fontSize: '11px' }}>
                  📴 {pendingSyncCount > 0 && `(${pendingSyncCount})`}
                </span>
              ) : isSyncing ? (
                <span style={{ fontWeight: 800, fontSize: '11px' }}>
                  ☁️
                </span>
              ) : null}

              {onTriggerSync && (
                <button
                  type="button"
                  onClick={onTriggerSync}
                  disabled={isSyncing}
                  title={`مزامنة لحظية فورية ${lastSyncTime ? `(آخر مزامنة: ${lastSyncTime})` : ''}`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '2px 4px',
                    borderRadius: '6px',
                    border: 'none',
                    background: 'transparent',
                    color: 'inherit',
                    fontSize: '12px',
                    cursor: isSyncing ? 'wait' : 'pointer',
                    transition: 'all 0.15s ease'
                  }}
                >
                  <span style={{ fontSize: '12px', display: 'inline-block', animation: isSyncing ? 'spin 1s linear infinite' : 'none' }}>🔄</span>
                </button>
              )}
            </div>

            <DesktopLiveClockBadge variant="full" />

            {setAdminFilterMode && (
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                background: 'var(--surface-muted)',
                padding: '3px 8px',
                borderRadius: '8px',
                border: '1px solid var(--border)'
              }}>
                <select
                  value={adminFilterMode}
                  onChange={(e) => setAdminFilterMode(e.target.value)}
                  style={{
                    padding: '3px 6px',
                    borderRadius: '6px',
                    border: '1px solid var(--border)',
                    fontSize: '11.5px',
                    fontWeight: 'bold',
                    background: 'var(--surface)',
                    color: 'var(--text)',
                    cursor: 'pointer'
                  }}
                >
                  <option value="month">📅 دورة الرواتب</option>
                  <option value="custom">📆 فترة مخصصة</option>
                </select>

                {adminFilterMode === 'month' ? (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                    {setMonthPicker && (
                      <input
                        type="month"
                        value={monthPicker}
                        onChange={(e) => setMonthPicker(e.target.value)}
                        style={{
                          padding: '2px 6px',
                          borderRadius: '6px',
                          border: '1px solid var(--border)',
                          fontSize: '11.5px',
                          fontWeight: 'bold',
                          background: 'var(--surface)',
                          color: 'var(--text)'
                        }}
                      />
                    )}
                  </div>
                ) : (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px' }}>
                    <input
                      type="date"
                      value={adminCustomFrom}
                      onChange={(e) => setAdminCustomFrom?.(e.target.value)}
                      style={{
                        padding: '2px 4px',
                        borderRadius: '6px',
                        border: '1px solid var(--border)',
                        fontSize: '10.5px',
                        background: 'var(--surface)',
                        color: 'var(--text)'
                      }}
                    />
                    <span>إلى</span>
                    <input
                      type="date"
                      value={adminCustomTo}
                      onChange={(e) => setAdminCustomTo?.(e.target.value)}
                      style={{
                        padding: '2px 4px',
                        borderRadius: '6px',
                        border: '1px solid var(--border)',
                        fontSize: '10.5px',
                        background: 'var(--surface)',
                        color: 'var(--text)'
                      }}
                    />
                  </div>
                )}
              </div>
            )}

            {onExportExcel && (
              <button
                type="button"
                onClick={onExportExcel}
                title="تصدير كشف الرواتب Excel"
                style={{
                  background: 'var(--success-light)',
                  color: 'var(--success-dark)',
                  border: '1px solid var(--success-border)',
                  padding: '5px 10px',
                  borderRadius: '8px',
                  fontSize: '12px',
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '5px',
                  cursor: 'pointer',
                  transition: 'all 0.15s'
                }}
              >
                <span>📥</span>
                <span>تصدير Excel</span>
              </button>
            )}

            <div style={{ position: 'relative' }} ref={notifDropdownRef}>
              <button
                type="button"
                onClick={() => setIsNotifDropdownOpen(prev => !prev)}
                title="الإشعارات والتنبيهات"
                style={{
                  position: 'relative',
                  border: isNotifDropdownOpen ? '1.5px solid var(--primary)' : '1px solid var(--border)',
                  background: isNotifDropdownOpen || activeTab === 'notifications' ? 'var(--primary-light)' : 'var(--surface)',
                  padding: '5px 9px',
                  borderRadius: '8px',
                  cursor: 'pointer',
                  fontSize: '13px',
                  color: 'var(--text)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  transition: 'all 0.15s ease'
                }}
              >
                <span>🔔</span>
                {unreadNotificationsCount > 0 && (
                  <span style={{
                    background: 'var(--danger)',
                    color: '#fff',
                    padding: '1px 5px',
                    borderRadius: '99px',
                    fontSize: '10px',
                    fontWeight: 800,
                    boxShadow: '0 1px 3px rgba(220,38,38,0.4)'
                  }}>
                    {unreadNotificationsCount}
                  </span>
                )}
              </button>

              {isNotifDropdownOpen && (
                <div
                  style={{
                    position: 'absolute',
                    top: 'calc(100% + 8px)',
                    left: 0,
                    width: '390px',
                    maxWidth: '94vw',
                    background: 'var(--surface, #ffffff)',
                    border: '1px solid var(--border, #e2e8f0)',
                    borderRadius: '12px',
                    boxShadow: '0 15px 35px rgba(0,0,0,0.18)',
                    zIndex: 1000,
                    overflow: 'hidden',
                    direction: 'rtl',
                    fontFamily: "'Cairo', 'Tajawal', sans-serif"
                  }}
                >
                  {/* ⚡ تبويبات فصل إشعارات النظام عن إشعارات الطلبات */}
                  <div
                    style={{
                      display: 'flex',
                      borderBottom: '1px solid var(--border, #e2e8f0)',
                      background: 'var(--surface-muted, #f8fafc)'
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setNotifDropdownTab('system')}
                      style={{
                        flex: 1,
                        padding: '10px 8px',
                        border: 'none',
                        borderBottom: notifDropdownTab === 'system' ? '3px solid var(--primary, #0f766e)' : '3px solid transparent',
                        background: notifDropdownTab === 'system' ? 'var(--surface, #ffffff)' : 'transparent',
                        color: notifDropdownTab === 'system' ? 'var(--primary, #0f766e)' : 'var(--muted, #64748b)',
                        fontWeight: notifDropdownTab === 'system' ? 800 : 600,
                        fontSize: '12.5px',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '6px',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      <span>📢 إشعارات النظام</span>
                      {effectiveUnreadSystemCount > 0 && (
                        <span style={{
                          background: '#fee2e2',
                          color: '#dc2626',
                          fontSize: '10px',
                          fontWeight: 800,
                          padding: '1px 6px',
                          borderRadius: '10px'
                        }}>
                          {effectiveUnreadSystemCount}
                        </span>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => setNotifDropdownTab('requests')}
                      style={{
                        flex: 1,
                        padding: '10px 8px',
                        border: 'none',
                        borderBottom: notifDropdownTab === 'requests' ? '3px solid #f59e0b' : '3px solid transparent',
                        background: notifDropdownTab === 'requests' ? 'var(--surface, #ffffff)' : 'transparent',
                        color: notifDropdownTab === 'requests' ? '#b45309' : 'var(--muted, #64748b)',
                        fontWeight: notifDropdownTab === 'requests' ? 800 : 600,
                        fontSize: '12.5px',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '6px',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      <span>📋 إشعارات ومتابعة الطلبات</span>
                      {effectiveUnreadRequestCount > 0 && (
                        <span style={{
                          background: '#fef3c7',
                          color: '#d97706',
                          fontSize: '10px',
                          fontWeight: 800,
                          padding: '1px 6px',
                          borderRadius: '10px'
                        }}>
                          {effectiveUnreadRequestCount}
                        </span>
                      )}
                    </button>
                  </div>

                  {/* شريط الإجراءات الفرعي الخاص بالتبويب المختار */}
                  {(() => {
                    const activeNotifs = notifDropdownTab === 'system' ? effectiveSystemNotifs : effectiveRequestNotifs;
                    const activeUnreadCount = notifDropdownTab === 'system' ? effectiveUnreadSystemCount : effectiveUnreadRequestCount;
                    const hasReadItems = activeNotifs.some(n => n.read);

                    return (
                      <div
                        style={{
                          padding: '8px 14px',
                          background: 'var(--surface-muted, #f8fafc)',
                          borderBottom: '1px solid var(--border, #e2e8f0)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center'
                        }}
                      >
                        <div style={{ fontSize: '11.5px', color: 'var(--text-muted, #64748b)', fontWeight: 600 }}>
                          {notifDropdownTab === 'system' ? (
                            <span>تنبيهات وتوجيهات النظام {activeUnreadCount > 0 ? `(${activeUnreadCount} غير مقروء)` : ''}</span>
                          ) : (
                            <span>إشعارات ومستجدات طلبات الموظفين {activeUnreadCount > 0 ? `(${activeUnreadCount} غير مقروء)` : ''}</span>
                          )}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          {activeUnreadCount > 0 && onMarkAllNotificationsRead && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onMarkAllNotificationsRead(notifDropdownTab);
                              }}
                              style={{
                                background: 'transparent',
                                border: 'none',
                                color: notifDropdownTab === 'system' ? 'var(--primary, #0f766e)' : '#b45309',
                                fontSize: '11px',
                                fontWeight: 'bold',
                                cursor: 'pointer',
                                padding: '2px 5px'
                              }}
                            >
                              ✓ تحديد كمقروء
                            </button>
                          )}
                          {onClearReadNotifications && hasReadItems && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onClearReadNotifications(notifDropdownTab);
                              }}
                              style={{
                                background: 'transparent',
                                border: 'none',
                                color: 'var(--danger, #dc2626)',
                                fontSize: '11px',
                                fontWeight: 'bold',
                                cursor: 'pointer',
                                padding: '2px 5px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '2px'
                              }}
                              title={`حذف الإشعارات المقروءة في ${notifDropdownTab === 'system' ? 'إشعارات النظام' : 'إشعارات الطلبات'}`}
                            >
                              <span>🗑️</span>
                              <span>مسح المقروء</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                  <div style={{ maxHeight: '340px', overflowY: 'auto' }}>
                    {(() => {
                      const activeNotifs = notifDropdownTab === 'system' ? effectiveSystemNotifs : effectiveRequestNotifs;

                      if (activeNotifs.length === 0) {
                        return (
                          <div style={{ padding: '28px 16px', textAlign: 'center', color: 'var(--muted)', fontSize: '12.5px' }}>
                            {notifDropdownTab === 'system'
                              ? '🎉 لا توجد تنبيهات أو إشعارات نظام حالياً'
                              : '🎉 لا توجد إشعارات لطلبات الموظفين حالياً'}
                          </div>
                        );
                      }

                      return activeNotifs.slice(0, 25).map((n) => {
                        const isUnread = !n.read;
                        const handleDesktopItemClick = () => {
                          if (isUnread && onMarkNotificationRead) onMarkNotificationRead(n.id);
                          setIsNotifDropdownOpen(false);
                          const target = getNotificationTarget(n, currentRole);
                          if (setActiveTab) setActiveTab(target.tab);
                          if (setActiveSubTab && target.subTab) {
                            setActiveSubTab(target.subTab);
                          }
                          if (target.subTab === 'recruitment') {
                            setTimeout(() => {
                              window.dispatchEvent(new CustomEvent('recruitment:open-applicant', {
                                detail: {
                                  applicationId: n.applicationId,
                                  applicantCode: n.applicantCode,
                                  applicantName: n.employeeName
                                }
                              }));
                            }, 50);
                          }
                          if (target.tab === 'requests' || target.filterType) {
                            const targetReqId = target.requestId || n.requestId || n.transactionId || n.id;
                            setTimeout(() => {
                              window.dispatchEvent(new CustomEvent('requests:set-filter-type', {
                                detail: {
                                  filterType: target.filterType || 'all',
                                  inboxTab: 'pending',
                                  requestId: targetReqId,
                                  branchId: n.branchId,
                                  branchName: n.branchName
                                }
                              }));
                            }, 70);
                          }
                        };

                        return (
                          <div
                            key={n.id}
                            onClick={handleDesktopItemClick}
                            style={{
                              padding: '10px 14px',
                              borderBottom: '1px solid var(--border, #f1f5f9)',
                              background: isUnread
                                ? (notifDropdownTab === 'system' ? 'rgba(13, 148, 136, 0.06)' : 'rgba(245, 158, 11, 0.07)')
                                : 'transparent',
                              display: 'flex',
                              gap: '10px',
                              alignItems: 'flex-start',
                              cursor: 'pointer',
                              transition: 'background 0.15s ease'
                            }}
                            className="notif-dropdown-item-hover"
                          >
                            <span style={{ fontSize: '16px', marginTop: '2px' }}>
                              {n.icon || (n.type === 'recruitment' ? '📥' : n.type === 'loan' ? '💳' : n.type === 'leave' ? '🏖️' : n.type === 'permission' ? '⏰' : n.type === 'swap' ? '🔄' : '🔔')}
                            </span>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '4px' }}>
                                <h5 style={{ margin: 0, fontSize: '12.5px', fontWeight: isUnread ? 800 : 600, color: 'var(--text)' }}>
                                  {n.title || n.typeLabel || (n.type === 'recruitment' ? 'طلب توظيف جديد' : 'إشعار إداري')}
                                </h5>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }} onClick={(e) => e.stopPropagation()}>
                                  {isUnread && onMarkNotificationRead && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onMarkNotificationRead(n.id);
                                      }}
                                      title="تحديد كمقروء"
                                      style={{
                                        background: 'none',
                                        border: 'none',
                                        color: notifDropdownTab === 'system' ? 'var(--primary, #0f766e)' : '#b45309',
                                        fontSize: '11px',
                                        cursor: 'pointer',
                                        padding: '0 4px',
                                        fontWeight: 'bold'
                                      }}
                                    >
                                      ✓ تم
                                    </button>
                                  )}
                                  {onDeleteNotification && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onDeleteNotification(n.id);
                                      }}
                                      title="حذف الإشعار"
                                      style={{
                                        background: 'none',
                                        border: 'none',
                                        color: 'var(--muted, #94a3b8)',
                                        fontSize: '12px',
                                        cursor: 'pointer',
                                        padding: '0 3px',
                                        transition: 'color 0.15s'
                                      }}
                                      onMouseEnter={(e) => { e.currentTarget.style.color = '#dc2626'; }}
                                      onMouseLeave={(e) => { e.currentTarget.style.color = 'var(--muted, #94a3b8)'; }}
                                    >
                                      🗑️
                                    </button>
                                  )}
                                </div>
                              </div>
                              <p style={{ margin: '3px 0', fontSize: '11.5px', color: 'var(--text-muted, #475569)', lineHeight: 1.35 }}>
                                {n.message || n.body || n.details || ''}
                              </p>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px', fontSize: '10px', color: 'var(--muted, #94a3b8)' }}>
                                <span>🕒 {n.date || (n.timestamp ? n.timestamp.slice(0, 10) : '')}</span>
                                {n.employeeName && <span>👤 {n.employeeName}</span>}
                              </div>
                            </div>
                          </div>
                        );
                      });
                    })()}
                  </div>

                  <div
                    style={{
                      padding: '8px 12px',
                      background: 'var(--surface-muted, #f8fafc)',
                      borderTop: '1px solid var(--border, #e2e8f0)',
                      textAlign: 'center'
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (notifDropdownTab === 'requests') {
                          setActiveTab('requests');
                        } else {
                          setActiveTab('notifications');
                        }
                        setIsNotifDropdownOpen(false);
                      }}
                      style={{
                        background: 'none',
                        border: 'none',
                        color: notifDropdownTab === 'system' ? 'var(--primary, #0f766e)' : '#b45309',
                        fontSize: '12px',
                        fontWeight: 800,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px'
                      }}
                    >
                      {notifDropdownTab === 'requests' ? (
                        <>
                          <span>📋 الانتقال لمركز الطلبات والاعتمادات</span>
                          <span>←</span>
                        </>
                      ) : (
                        <>
                          <span>📂 الانتقال لمركز الإشعارات والرقابة الحية الكامل</span>
                          <span>←</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={toggleTheme}
              title={themeMode === 'dark' ? 'التحويل للوضع الفاتح' : 'التحويل للوضع الداكن'}
              style={{
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                padding: '5px 9px',
                borderRadius: '8px',
                cursor: 'pointer',
                fontSize: '13px',
                color: 'var(--text)',
                display: 'flex',
                alignItems: 'center'
              }}
            >
              <span>{themeMode === 'dark' ? '☀️' : '🌙'}</span>
            </button>


            <button
              type="button"
              onClick={() => {
                window.dispatchEvent(new CustomEvent('app:lock-system'));
              }}
              title="قفل وإيقاف النظام مؤقتاً (Scroll Lock)"
              style={{
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                padding: '5px 9px',
                borderRadius: '8px',
                cursor: 'pointer',
                fontSize: '13px',
                color: 'var(--text)',
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                transition: 'all 0.15s'
              }}
            >
              <span>🔒</span>
              <span style={{ fontSize: '11.5px', fontWeight: 700 }}>قفل</span>
            </button>

            <button
              type="button"
              onClick={onLogout}
              title="تسجيل الخروج"
              style={{
                border: '1px solid var(--danger-border, #fca5a5)',
                background: 'var(--danger-light, #fee2e2)',
                color: 'var(--danger, #dc2626)',
                padding: '5px 10px',
                borderRadius: '8px',
                cursor: 'pointer',
                fontSize: '12px',
                fontWeight: 700,
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                transition: 'all 0.15s'
              }}
              onMouseEnter={(e) => { e.currentTarget.style.background = '#fecaca'; }}
              onMouseLeave={(e) => { e.currentTarget.style.background = 'var(--danger-light, #fee2e2)'; }}
            >
              <span>🚪</span>
              <span>خروج</span>
            </button>
          </div>
        </header>
      )}

      {isMobileScreen && activeTab !== 'owner-permissions' && activeTab !== 'outstock' && (
        <div className="mobile-subbar" style={{
          background: 'var(--surface-muted, #f8fafc)',
          borderBottom: '1px solid var(--border)',
          padding: '6px 12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          fontSize: '11.5px',
          gap: '8px'
        }}>
          <DesktopLiveClockBadge variant="compact" />

          {setMonthPicker && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <input
                type="month"
                value={monthPicker}
                onChange={(e) => setMonthPicker(e.target.value)}
                style={{
                  padding: '2px 6px',
                  borderRadius: '6px',
                  border: '1px solid var(--border)',
                  fontSize: '11px',
                  fontWeight: 'bold',
                  background: 'var(--surface)',
                  color: 'var(--text)'
                }}
              />
            </div>
          )}
        </div>
      )}

      {!isMobileScreen && activeTab !== 'owner-permissions' && activeTab !== 'outstock' && (
        <nav
          ref={menuContainerRef}
          className="desktop-menubar"
          style={{
            background: 'var(--surface)',
            borderBottom: '1px solid var(--border)',
            padding: '4px 18px',
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            position: 'sticky',
            top: 0,
            zIndex: 90,
            boxShadow: '0 2px 8px rgba(0,0,0,0.03)'
          }}
        >
          {currentMenuItems.map((menu, menuIndex) => {
            const isActive = isMenuGroupActive(menu);
            const isOpen = openDropdown === menu.id;
            const isTopFocused = focusedTopMenuIndex === menuIndex;

            return (
              <div key={menu.id} style={{ position: 'relative' }}>
                <button
                  ref={(el) => (topMenuRefs.current[menuIndex] = el)}
                  type="button"
                  tabIndex={0}
                  onClick={() => {
                    setFocusedTopMenuIndex(menuIndex);
                    handleMenuClick(menu);
                  }}
                  onFocus={() => setFocusedTopMenuIndex(menuIndex)}
                  onKeyDown={(e) => handleTopMenuKeyDown(e, menu, menuIndex)}
                  className={`desktop-menubar-btn ${isActive ? 'active' : ''} ${isTopFocused ? 'is-keyboard-focused' : ''}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '7px',
                    padding: '8px 15px',
                    borderRadius: '10px',
                    border: isTopFocused
                      ? isActive
                        ? '2px solid #10b981'
                        : '2px solid #059669'
                      : '2px solid transparent',
                    background: isActive
                      ? 'linear-gradient(135deg, #0f766e 0%, #0d9488 100%)'
                      : (isOpen || isTopFocused)
                        ? 'rgba(16, 185, 129, 0.08)'
                        : 'transparent',
                    color: isActive
                      ? '#ffffff'
                      : 'var(--text, #1e293b)',
                    fontSize: '13.5px',
                    fontWeight: isActive ? 800 : (isTopFocused ? 750 : 650),
                    cursor: 'pointer',
                    transition: 'background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease, transform 0.12s ease',
                    boxShadow: isTopFocused
                      ? isActive
                        ? '0 0 0 3px rgba(16, 185, 129, 0.45), 0 4px 14px rgba(13, 148, 136, 0.45)'
                        : '0 0 0 3px rgba(16, 185, 129, 0.25), 0 2px 8px rgba(0, 0, 0, 0.06)'
                      : isActive
                        ? '0 4px 12px rgba(13, 148, 136, 0.28)'
                        : 'none',
                    position: 'relative',
                    outline: 'none'
                  }}
                  onMouseEnter={() => {
                    scheduleTabPreload(menu.targetTab || menu.id);
                  }}
                  onTouchStart={() => {
                    preloadTabModule(menu.targetTab || menu.id);
                  }}
                  onMouseLeave={() => {
                    cancelTabPreload();
                  }}
                >
                  <span style={{ fontSize: '15px' }}>{menu.icon}</span>
                  <span>{menu.label}</span>

                  {!menu.isSingle && (
                    <span style={{
                      fontSize: '10px',
                      opacity: isActive ? 0.9 : 0.6,
                      transform: isOpen ? 'rotate(180deg)' : 'none',
                      transition: 'transform 0.2s ease'
                    }}>
                      ▼
                    </span>
                  )}

                  {menu.badge > 0 && (
                    <span style={{
                      background: isActive ? 'rgba(255,255,255,0.25)' : 'var(--danger)',
                      color: '#ffffff',
                      fontSize: '10.5px',
                      fontWeight: 800,
                      padding: '1px 6px',
                      borderRadius: '99px',
                      marginRight: '2px'
                    }}>
                      {menu.badge}
                    </span>
                  )}
                </button>

                {!menu.isSingle && (
                  <DesktopNavDropdown
                    menu={menu}
                    isOpen={isOpen}
                    hoveredFlyoutId={hoveredFlyoutId}
                    setHoveredFlyoutId={setHoveredFlyoutId}
                    handleSubItemClick={handleSubItemClick}
                    activeTab={activeTab}
                    activeSubTab={activeSubTab}
                    onClose={() => {
                      setOpenDropdown(null);
                      setHoveredFlyoutId(null);
                      setFocusedTopMenuIndex(menuIndex);
                      topMenuRefs.current[menuIndex]?.focus();
                    }}
                    onNavigateNextMenu={() => navigateNextMenu(menuIndex, true)}
                    onNavigatePrevMenu={() => navigatePrevMenu(menuIndex, true)}
                  />
                )}
              </div>
            );
          })}

          {/* ── زر تنزيل تطبيق الأندرويد في القائمة العليا بعد أزرار الصفحات مباشرة (مخفي في صفحة مدير الفرع بناءً على الطلب) ── */}
          {currentRole !== 'branch' && (
            <div style={{ display: 'flex', alignItems: 'center', marginInlineStart: 'auto', paddingInlineStart: '8px' }}>
              <button
                type="button"
                onClick={triggerAndroidApkDownload}
                title="تحميل وتحديث تطبيق الأندرويد لهواتف الموظفين ومديري الفروع (بصيغة APK)"
                className="desktop-menubar-btn topbar-apk-btn"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '7px',
                  padding: '7px 15px',
                  borderRadius: '10px',
                  border: '1px solid #10b981',
                  background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.12) 0%, rgba(5, 150, 105, 0.22) 100%)',
                  color: '#059669',
                  fontSize: '13px',
                  fontWeight: 800,
                  cursor: 'pointer',
                  transition: 'all 0.2s cubic-bezier(0.4, 0, 0.2, 1)',
                  boxShadow: '0 2px 6px rgba(16, 185, 129, 0.15)',
                  outline: 'none',
                  whiteSpace: 'nowrap'
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = 'linear-gradient(135deg, #059669 0%, #10b981 100%)';
                  e.currentTarget.style.color = '#ffffff';
                  e.currentTarget.style.boxShadow = '0 4px 14px rgba(16, 185, 129, 0.35)';
                  e.currentTarget.style.transform = 'translateY(-1px)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = 'linear-gradient(135deg, rgba(16, 185, 129, 0.12) 0%, rgba(5, 150, 105, 0.22) 100%)';
                  e.currentTarget.style.color = '#059669';
                  e.currentTarget.style.boxShadow = '0 2px 6px rgba(16, 185, 129, 0.15)';
                  e.currentTarget.style.transform = 'translateY(0)';
                }}
              >
                <span style={{ fontSize: '15px' }}>🤖</span>
                <span>تنزيل تطبيق الأندرويد</span>
                <span style={{
                  background: '#10b981',
                  color: '#ffffff',
                  fontSize: '10px',
                  fontWeight: 900,
                  padding: '1px 6px',
                  borderRadius: '5px'
                }}>
                  APK
                </span>
              </button>
            </div>
          )}
        </nav>
      )}

      {isMobileScreen && isMobileDrawerOpen && (
        <div
          className="mobile-drawer-overlay"
          onClick={() => setIsMobileDrawerOpen(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.65)',
            backdropFilter: 'blur(5px)',
            WebkitBackdropFilter: 'blur(5px)',
            zIndex: 99999,
            display: 'flex',
            justifyContent: 'flex-start',
            animation: 'epFadeIn 0.2s ease'
          }}
        >
          <div
            className="mobile-drawer"
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '310px',
              maxWidth: '85vw',
              height: '100%',
              background: 'var(--surface, #ffffff)',
              display: 'flex',
              flexDirection: 'column',
              boxShadow: '0 0 40px rgba(0, 0, 0, 0.4)',
              overflowY: 'auto',
              borderLeft: '1px solid var(--border)',
              boxSizing: 'border-box'
            }}
          >
            <div style={{
              padding: '22px 18px 18px',
              background: 'linear-gradient(135deg, #0d9488 0%, #0f766e 100%)',
              color: '#ffffff',
              position: 'relative',
              boxShadow: '0 2px 10px rgba(0,0,0,0.1)'
            }}>
              <button
                type="button"
                onClick={() => setIsMobileDrawerOpen(false)}
                style={{
                  position: 'absolute',
                  top: '14px',
                  left: '14px',
                  background: 'rgba(255, 255, 255, 0.25)',
                  border: 'none',
                  color: '#ffffff',
                  width: '32px',
                  height: '32px',
                  borderRadius: '50%',
                  cursor: 'pointer',
                  fontSize: '15px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontWeight: 'bold'
                }}
                title="إغلاق القائمة"
              >
                ✕
              </button>

              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{
                  width: '46px',
                  height: '46px',
                  borderRadius: '50%',
                  background: '#ffffff',
                  color: '#0d9488',
                  border: '2px solid rgba(255,255,255,0.8)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontWeight: 900,
                  fontSize: '18px',
                  overflow: 'hidden',
                  flexShrink: 0
                }}>
                  {userProfile?.photoUrl ? (
                    <img src={userProfile.photoUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  ) : (
                    firstLetter
                  )}
                </div>

                <div style={{ flex: 1, overflow: 'hidden' }}>
                  <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#ffffff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {profileName}
                  </h3>
                  <div style={{ margin: '3px 0 0', fontSize: '11.5px', color: 'rgba(255, 255, 255, 0.9)' }}>
                    <span>{currentRole === 'branch' ? `📍 فرع: ${currentBranch?.name || 'الفرع'}` : profileTitle}</span>
                  </div>
                </div>
              </div>
            </div>

            <div style={{ flex: 1, padding: '12px 10px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
              {currentMenuItems.map((menu) => {
                if (menu.isSingle) {
                  const isActive = activeTab === menu.targetTab;
                  return (
                    <button
                      key={menu.id}
                      type="button"
                      onClick={() => {
                        handleMenuClick(menu);
                        setIsMobileDrawerOpen(false);
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '10px',
                        padding: '11px 14px',
                        borderRadius: '10px',
                        border: 'none',
                        background: isActive ? 'var(--primary-light, #ccfbf1)' : 'transparent',
                        color: isActive ? 'var(--primary-dark, #0f766e)' : 'var(--text)',
                        fontSize: '14px',
                        fontWeight: isActive ? 800 : 600,
                        cursor: 'pointer',
                        textAlign: 'right',
                        width: '100%',
                        transition: 'all 0.15s ease',
                        fontFamily: 'inherit'
                      }}
                    >
                      <span style={{ fontSize: '18px' }}>{menu.icon}</span>
                      <span style={{ flex: 1 }}>{menu.label}</span>
                    </button>
                  );
                }

                const isExpanded = drawerExpandedGroup === menu.id;
                const isGroupActive = isMenuGroupActive(menu);

                return (
                  <div key={menu.id} style={{ borderBottom: '1px solid var(--border-light, rgba(0,0,0,0.05))', paddingBottom: '4px' }}>
                    <button
                      type="button"
                      onClick={() => {
                        setDrawerExpandedGroup(prev => prev === menu.id ? null : menu.id);
                        setDrawerExpandedSubGroup(null);
                      }}
                      style={{
                        width: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '11px 14px',
                        borderRadius: '10px',
                        border: 'none',
                        background: isGroupActive ? 'rgba(13, 148, 136, 0.08)' : (isExpanded ? 'var(--hover, rgba(0,0,0,0.03))' : 'transparent'),
                        color: isGroupActive ? 'var(--primary, #0d9488)' : 'var(--text)',
                        fontSize: '14px',
                        fontWeight: isGroupActive ? 800 : 700,
                        cursor: 'pointer',
                        transition: 'background 0.15s ease',
                        fontFamily: 'inherit'
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                        <span style={{ fontSize: '18px' }}>{menu.icon}</span>
                        <span>{menu.label}</span>
                      </div>
                      <span style={{ fontSize: '11px', color: 'var(--muted)', transform: isExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s ease' }}>
                        ▼
                      </span>
                    </button>

                    {isExpanded && menu.children && (
                      <div style={{ padding: '4px 10px 8px 14px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        {menu.children.map((child) => {
                          const isChildActive = child.targetTab === activeTab && (!child.targetSubTab || activeSubTab === child.targetSubTab || (child.targetTab === 'branches' && child.targetSubTab === 'list' && (!activeSubTab || activeSubTab === 'branches' || activeSubTab === 'list')));
                          const hasSubChildren = Array.isArray(child.subChildren) && child.subChildren.length > 0;
                          const isSubExpanded = drawerExpandedSubGroup === child.id;

                          if (hasSubChildren) {
                            return (
                              <div key={child.id} style={{ borderRadius: '8px', background: isSubExpanded ? 'rgba(0,0,0,0.02)' : 'transparent', border: isSubExpanded ? '1px solid var(--border-light, rgba(0,0,0,0.06))' : 'none' }}>
                                <div style={{ display: 'flex', alignItems: 'center', width: '100%' }}>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      handleSubItemClick(child);
                                      setIsMobileDrawerOpen(false);
                                    }}
                                    style={{
                                      flex: 1,
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: '10px',
                                      padding: '9px 12px',
                                      borderRadius: '8px 0 0 8px',
                                      border: 'none',
                                      background: isChildActive ? 'var(--primary-light, #ccfbf1)' : 'transparent',
                                      color: isChildActive ? 'var(--primary-dark, #0f766e)' : 'var(--text)',
                                      fontSize: '13px',
                                      fontWeight: isChildActive ? 800 : 600,
                                      cursor: 'pointer',
                                      textAlign: 'right',
                                      fontFamily: 'inherit'
                                    }}
                                  >
                                    <span style={{ fontSize: '16px' }}>{child.icon}</span>
                                    <span style={{ flex: 1 }}>{child.label}</span>
                                    {child.badge > 0 && (
                                      <span style={{ background: 'var(--danger)', color: '#fff', fontSize: '10px', fontWeight: 800, padding: '1px 5px', borderRadius: '99px' }}>
                                        {child.badge}
                                      </span>
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setDrawerExpandedSubGroup(prev => prev === child.id ? null : child.id);
                                    }}
                                    title="عرض القائمة الفرعية"
                                    style={{
                                      padding: '9px 12px',
                                      border: 'none',
                                      background: 'transparent',
                                      color: 'var(--muted)',
                                      cursor: 'pointer',
                                      fontSize: '11px',
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'center'
                                    }}
                                  >
                                    <span style={{ display: 'inline-block', transform: isSubExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s ease' }}>
                                      ▼
                                    </span>
                                  </button>
                                </div>

                                {/* Nested Sub-Children Accordion for Mobile */}
                                {isSubExpanded && (
                                  <div style={{ padding: '4px 10px 8px 18px', display: 'flex', flexDirection: 'column', gap: '3px', borderTop: '1px dashed var(--border-light, rgba(0,0,0,0.06))' }}>
                                    {child.subChildren.map((subChild) => {
                                      const isSubActive = isChildActive && (subChild.filterType === window.__lastRequestsFilterType || subChild.targetSubTab === activeSubTab);
                                      return (
                                        <button
                                          key={subChild.id}
                                          type="button"
                                          onClick={() => {
                                            handleSubItemClick(subChild);
                                            setIsMobileDrawerOpen(false);
                                          }}
                                          style={{
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '8px',
                                            padding: '7px 10px',
                                            borderRadius: '6px',
                                            border: 'none',
                                            background: isSubActive ? 'rgba(13, 148, 136, 0.15)' : 'transparent',
                                            color: isSubActive ? 'var(--primary-dark, #0f766e)' : 'var(--text)',
                                            fontSize: '12px',
                                            fontWeight: isSubActive ? 800 : 500,
                                            cursor: 'pointer',
                                            textAlign: 'right',
                                            width: '100%',
                                            fontFamily: 'inherit'
                                          }}
                                        >
                                          <span style={{ fontSize: '14px' }}>{subChild.icon}</span>
                                          <span style={{ flex: 1 }}>{subChild.label}</span>
                                          {subChild.badge > 0 && (
                                            <span style={{ background: '#f59e0b', color: '#fff', fontSize: '9px', fontWeight: 800, padding: '1px 5px', borderRadius: '99px' }}>
                                              {subChild.badge}
                                            </span>
                                          )}
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          }

                          return (
                            <button
                              key={child.id}
                              type="button"
                              onClick={() => {
                                handleSubItemClick(child);
                                setIsMobileDrawerOpen(false);
                              }}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '10px',
                                padding: '9px 12px',
                                borderRadius: '8px',
                                border: 'none',
                                background: isChildActive ? 'var(--primary-light, #ccfbf1)' : 'transparent',
                                color: isChildActive ? 'var(--primary-dark, #0f766e)' : 'var(--text)',
                                fontSize: '13px',
                                fontWeight: isChildActive ? 800 : 600,
                                cursor: 'pointer',
                                textAlign: 'right',
                                width: '100%',
                                transition: 'all 0.15s ease',
                                fontFamily: 'inherit'
                              }}
                            >
                              <span style={{ fontSize: '16px' }}>{child.icon}</span>
                              <span style={{ flex: 1 }}>{child.label}</span>
                              {child.badge > 0 && (
                                <span style={{ background: 'var(--danger)', color: '#fff', fontSize: '10px', fontWeight: 800, padding: '1px 5px', borderRadius: '99px' }}>
                                  {child.badge}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Drawer Footer (Logout) */}
            <div style={{ padding: '14px', borderTop: '1px solid var(--border)' }}>
              <button
                type="button"
                onClick={() => {
                  setIsMobileDrawerOpen(false);
                  if (typeof onLogout === 'function') onLogout();
                }}
                style={{
                  width: '100%',
                  padding: '9px 14px',
                  borderRadius: '8px',
                  background: '#fee2e2',
                  color: '#dc2626',
                  border: '1px solid #fca5a5',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px'
                }}
              >
                <span>🚪</span>
                <span>تسجيل الخروج</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════════════ */}
      {/* ── 5. MOBILE BOTTOM NAVIGATION BAR (Fixed at bottom on Mobile Screens) ── */}
      {/* ══════════════════════════════════════════════════════════════════════════════ */}
      {isMobileScreen && (
        <nav className="desktop-bottom-nav" style={{
          display: 'flex',
          position: 'fixed',
          bottom: 0,
          left: 0,
          right: 0,
          height: '60px',
          background: 'var(--surface)',
          borderTop: '1px solid var(--border)',
          boxShadow: '0 -4px 20px rgba(0, 0, 0, 0.08)',
          zIndex: 1000,
          alignItems: 'center',
          justifyContent: 'space-around',
          padding: '0 4px calc(env(safe-area-inset-bottom, 0px))',
          backdropFilter: 'blur(10px)',
          WebkitBackdropFilter: 'blur(10px)'
        }}>
          {/* Button 1: Dashboard */}
          <button
            type="button"
            className={`desktop-bottom-nav-btn ${activeTab === 'dashboard' ? 'active' : ''}`}
            onClick={() => setActiveTab('dashboard')}
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '2px',
              height: '100%',
              background: 'none',
              border: 'none',
              color: activeTab === 'dashboard' ? 'var(--primary, #0d9488)' : 'var(--muted)',
              fontSize: '11px',
              fontWeight: activeTab === 'dashboard' ? 800 : 600,
              cursor: 'pointer',
              padding: '4px 0',
              fontFamily: 'inherit'
            }}
          >
            <span style={{ fontSize: '18px' }}>📊</span>
            <span>الرئيسية</span>
          </button>

          {/* Button 2: Operations / Employees */}
          <button
            type="button"
            className={`desktop-bottom-nav-btn ${(activeTab === 'emp-punches' || activeTab === 'employees') ? 'active' : ''}`}
            onClick={() => setActiveTab(currentRole === 'branch' ? 'emp-punches' : 'employees')}
            onTouchStart={() => preloadTabModule(currentRole === 'branch' ? 'emp-punches' : 'employees')}
            onMouseEnter={() => scheduleTabPreload(currentRole === 'branch' ? 'emp-punches' : 'employees')}
            onMouseLeave={cancelTabPreload}
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '2px',
              height: '100%',
              background: 'none',
              border: 'none',
              color: (activeTab === 'emp-punches' || activeTab === 'employees') ? 'var(--primary, #0d9488)' : 'var(--muted)',
              fontSize: '11px',
              fontWeight: (activeTab === 'emp-punches' || activeTab === 'employees') ? 800 : 600,
              cursor: 'pointer',
              padding: '4px 0',
              fontFamily: 'inherit'
            }}
          >
            <span style={{ fontSize: '18px' }}>👥</span>
            <span>{currentRole === 'branch' ? 'الحضور' : 'الموظفون'}</span>
          </button>

          {/* Button 3: Requests */}
          <button
            type="button"
            className={`desktop-bottom-nav-btn ${activeTab === 'requests' ? 'active' : ''}`}
            onClick={() => setActiveTab('requests')}
            onTouchStart={() => preloadTabModule('requests')}
            onMouseEnter={() => scheduleTabPreload('requests')}
            onMouseLeave={cancelTabPreload}
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '2px',
              height: '100%',
              background: 'none',
              border: 'none',
              color: activeTab === 'requests' ? 'var(--primary, #0d9488)' : 'var(--muted)',
              fontSize: '11px',
              fontWeight: activeTab === 'requests' ? 800 : 600,
              cursor: 'pointer',
              padding: '4px 0',
              fontFamily: 'inherit',
              position: 'relative'
            }}
          >
            <span style={{ fontSize: '18px' }}>📋</span>
            <span>الطلبات</span>
            {(pendingCount + resignationCount) > 0 && (
              <span style={{
                position: 'absolute',
                top: '4px',
                right: 'calc(50% - 18px)',
                background: 'var(--danger)',
                color: '#fff',
                borderRadius: '50%',
                minWidth: '15px',
                height: '15px',
                fontSize: '9px',
                fontWeight: 900,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center'
              }}>
                {(pendingCount + resignationCount) > 99 ? '99+' : (pendingCount + resignationCount)}
              </span>
            )}
          </button>

          {/* Button 4: More / Drawer */}
          <button
            type="button"
            className="desktop-bottom-nav-btn"
            onClick={() => setIsMobileDrawerOpen(true)}
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '2px',
              height: '100%',
              background: 'none',
              border: 'none',
              color: 'var(--muted)',
              fontSize: '11px',
              fontWeight: 600,
              cursor: 'pointer',
              padding: '4px 0',
              fontFamily: 'inherit'
            }}
          >
            <span style={{ fontSize: '18px' }}>☰</span>
            <span>المزيد</span>
          </button>
        </nav>
      )}

      {/* ══════════════════════════════════════════════════════════════════════════════ */}
      {/* ── 6. MAIN WORKSPACE (Full-Width Responsive Canvas) ── */}
      {/* ══════════════════════════════════════════════════════════════════════════════ */}
      <main className="desktop-workspace" style={{
        flex: 1,
        padding: isMobileScreen ? '12px 10px 85px 10px' : '20px 24px',
        overflowY: 'auto',
        background: 'var(--background)'
      }}>
        {/* ── لافتة تحذير وتنبيه اشتراك المنظومة (خاصة بالإدارة العليا والمالك فقط) ── */}
        {subscriptionAlert && !isSubBannerDismissed && (
          <div style={{
            marginBottom: '18px',
            borderRadius: '14px',
            padding: '14px 20px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '16px',
            flexWrap: isMobileScreen ? 'wrap' : 'nowrap',
            background: subscriptionAlert.isInGrace
              ? 'linear-gradient(135deg, rgba(220, 38, 38, 0.18), rgba(153, 27, 27, 0.28))'
              : 'linear-gradient(135deg, rgba(245, 158, 11, 0.16), rgba(217, 119, 6, 0.24))',
            border: subscriptionAlert.isInGrace
              ? '1px solid rgba(239, 68, 68, 0.45)'
              : '1px solid rgba(245, 158, 11, 0.4)',
            backdropFilter: 'blur(12px)',
            boxShadow: subscriptionAlert.isInGrace
              ? '0 8px 24px rgba(220, 38, 38, 0.18)'
              : '0 8px 24px rgba(245, 158, 11, 0.14)',
            direction: 'rtl'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flex: 1 }}>
              <div style={{
                width: '42px',
                height: '42px',
                borderRadius: '10px',
                background: subscriptionAlert.isInGrace ? 'rgba(239, 68, 68, 0.25)' : 'rgba(245, 158, 11, 0.25)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '22px',
                flexShrink: 0
              }}>
                {subscriptionAlert.isInGrace ? '🚨' : '⏳'}
              </div>
              <div>
                <div style={{
                  fontSize: '14px',
                  fontWeight: 800,
                  color: subscriptionAlert.isInGrace ? '#fca5a5' : '#fde68a',
                  marginBottom: '3px'
                }}>
                  {subscriptionAlert.isInGrace
                    ? 'تنبيه عاجل للإدارة: الاشتراك في فترة السماح النهائية'
                    : 'تنبيه للإدارة العليا: اقتراب موعد تجديد اشتراك المنظومة'}
                </div>
                <div style={{ fontSize: '12px', color: 'var(--text-muted, #cbd5e1)', lineHeight: 1.5 }}>
                  {subscriptionAlert.isInGrace ? (
                    <>انتهى الاشتراك الرسمي لشركتكم، والمنظومة تعمل حالياً ضمن مهلة السماح (متبقي <b>{subscriptionAlert.graceDaysLeft} يوم</b>). لتفادي إيقاف الخدمة عن الفروع والكادر الطبي يرجى سداد فاتورة التجديد.</>
                  ) : (
                    <>ينتهي اشتراك المنظومة خلال <b>{subscriptionAlert.diffDays} أيام</b> (بتاريخ {subscriptionAlert.endDateStr}). يرجى التنسيق مع إدارة النظام لتجديد الاشتراك.</>
                  )}
                  {subscriptionAlert.discountRemaining > 0 && (
                    <span style={{ display: 'inline-block', marginRight: '8px', padding: '2px 8px', borderRadius: '6px', background: 'rgba(16, 185, 129, 0.2)', color: '#34d399', fontWeight: 700, fontSize: '11px' }}>
                      🎉 تتمتع شركتكم بخصم سارٍ لـ {subscriptionAlert.discountRemaining} أشهر قادمة!
                    </span>
                  )}
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
              <button
                type="button"
                onClick={() => {
                  setActiveTab('settings');
                  if (setActiveSubTab) setActiveSubTab('subscription');
                }}
                style={{
                  padding: '8px 14px',
                  borderRadius: '8px',
                  background: 'rgba(255, 255, 255, 0.18)',
                  border: '1px solid rgba(255, 255, 255, 0.35)',
                  color: '#fff',
                  fontSize: '12px',
                  fontWeight: 800,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                <span>💳</span>
                <span>تفاصيل الاشتراك والمدفوعات</span>
              </button>
              <a
                href={`https://wa.me/201000000000?text=${encodeURIComponent(`السلام عليكم، أرغب في تجديد اشتراك منظومة: ${subscriptionAlert.companyName}`)}`}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  padding: '8px 14px',
                  borderRadius: '8px',
                  background: subscriptionAlert.isInGrace ? '#ef4444' : '#f59e0b',
                  color: '#fff',
                  textDecoration: 'none',
                  fontSize: '12px',
                  fontWeight: 800,
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  boxShadow: '0 4px 12px rgba(0,0,0,0.15)'
                }}
              >
                <span>💬</span>
                <span>تجديد سريع</span>
              </a>
              <button
                type="button"
                onClick={() => setIsSubBannerDismissed(true)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text-muted, #94a3b8)',
                  fontSize: '18px',
                  cursor: 'pointer',
                  padding: '4px',
                  lineHeight: 1
                }}
                title="إغلاق التنبيه مؤقتاً"
              >
                ✕
              </button>
            </div>
          </div>
        )}

        {children}
      </main>

      {/* نافذة إعدادات وتخصيص تطبيق الأندرويد والهاتف */}
      <AndroidSettingsModal
        isOpen={isAndroidSettingsOpen}
        onClose={() => setIsAndroidSettingsOpen(false)}
      />

      {/* نافذة التحقق من هوية المالك لفتح نظام النواقص والطلبات */}
      {ownerAuthModalForOutstock && (
        <OwnerOverrideModal
          isOpen={ownerAuthModalForOutstock}
          onClose={() => setOwnerAuthModalForOutstock(false)}
          actionTitle="🔒 تصريح المالك لفتح نظام النواقص والطلبات"
          actionDetails="الدخول إلى منظومة نواقص الأدوية والطلبات محمي ويتطلب حصرًا اعتماد هوية المالك (اسم مستخدم وكلمة مرور المالك)."
          onSuccess={() => {
            try {
              sessionStorage.setItem('app_outstock_owner_unlocked', 'true');
            } catch { }
            setActiveTab('outstock');
            setOwnerAuthModalForOutstock(false);
          }}
          state={{ orgSettings }}
        />
      )}
    </div>
  );
}
