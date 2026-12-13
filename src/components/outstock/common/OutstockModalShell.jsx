import React, { useEffect } from 'react';
import { X } from 'lucide-react';

/**
 * OutstockModalShell
 * حاوية نوافذ منبثقة موحدة ومتجاوبة بالكامل عبر نظام OutStock
 * - تدعم أحجام: sm (480px), md (580px), lg (760px), xl (860px), 2xl (1080px), full (1240px)
 * - تدعم الإغلاق بمفتاح Esc والتمرير الداخلي بدون اقتصاص الجداول أو تداخل العناصر
 */
export default function OutstockModalShell({
  isOpen = true,
  onClose,
  title = '',
  subtitle = '',
  icon = null,
  size = 'lg',
  headerStyle = {},
  footer = null,
  children,
  closeOnBackdrop = true,
  panelClassName = '',
  maxWidth = null
}) {
  useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && typeof onClose === 'function') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const sizeClass = size && ['sm', 'md', 'lg', 'xl', '2xl', 'full'].includes(size)
    ? `modal-${size}`
    : 'modal-lg';

  return (
    <div
      className="outstock-modal-backdrop"
      role="dialog"
      aria-modal="true"
      dir="rtl"
      onClick={() => {
        if (closeOnBackdrop && typeof onClose === 'function') onClose();
      }}
    >
      <div
        className={`outstock-modal-panel ${sizeClass} ${panelClassName}`.trim()}
        style={maxWidth ? { maxWidth } : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        {(title || onClose) && (
          <div className="outstock-modal-header" style={headerStyle}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flex: 1 }}>
              {icon && (
                <div style={{
                  width: '38px',
                  height: '38px',
                  borderRadius: '11px',
                  background: 'rgba(13, 148, 136, 0.12)',
                  color: '#0d9488',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0
                }}>
                  {icon}
                </div>
              )}
              <div style={{ minWidth: 0 }}>
                {title && (
                  <h3 style={{
                    margin: 0,
                    fontSize: '1rem',
                    fontWeight: 900,
                    color: headerStyle?.color || 'var(--text, #0f172a)',
                    lineHeight: 1.35
                  }}>
                    {title}
                  </h3>
                )}
                {subtitle && (
                  <p style={{
                    margin: '2px 0 0',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    color: headerStyle?.subtitleColor || 'var(--muted, #64748b)'
                  }}>
                    {subtitle}
                  </p>
                )}
              </div>
            </div>
            {typeof onClose === 'function' && (
              <button
                type="button"
                className="outstock-modal-close"
                aria-label="إغلاق النافذة"
                onClick={onClose}
              >
                <X size={18} />
              </button>
            )}
          </div>
        )}

        <div className="outstock-modal-body" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
          {children}
        </div>

        {footer && (
          <div className="outstock-modal-footer">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
