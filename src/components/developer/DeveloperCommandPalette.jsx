import React, { useState, useEffect, useMemo } from 'react';
import { Search, Building2, ArrowLeft, Command, X } from 'lucide-react';

/**
 * DeveloperCommandPalette
 * لوحة الأوامر السريعة للمطور (Ctrl+K) للقفز الفوري بين التبويبات والمؤسسات والإجراءات السيادية
 */
export default function DeveloperCommandPalette({
  isOpen,
  onClose,
  navItems = [],
  companies = [],
  onSelectTab,
  onSelectCompany,
  onRunAction
}) {
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (isOpen) setQuery('');
  }, [isOpen]);

  const filteredTabs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return navItems.filter((item) => !q || item.label.toLowerCase().includes(q) || item.id.toLowerCase().includes(q));
  }, [navItems, query]);

  const filteredCompanies = useMemo(() => {
    const q = query.trim().toLowerCase();
    return companies
      .filter((c) => {
        if (!q) return true;
        const name = String(c.company_name || c.name || '').toLowerCase();
        const code = String(c.company_code || '').toLowerCase();
        return name.includes(q) || code.includes(q);
      })
      .slice(0, 6);
  }, [companies, query]);

  if (!isOpen) return null;

  return (
    <div
      className="dev-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="لوحة الأوامر والبحث السريع"
      onClick={(e) => { if (e.target === e.currentTarget) onClose?.(); }}
    >
      <div className="dev-modal-surface" style={{ maxWidth: '600px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', padding: '14px 18px', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
          <Search size={18} color="#475569" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="ابحث عن صفحة، مؤسسة، كود، أو إجراء سريع..."
            style={{
              flex: 1,
              border: 'none',
              background: 'transparent',
              outline: 'none',
              fontSize: '14px',
              fontWeight: 700,
              color: '#0f172a',
              fontFamily: 'inherit'
            }}
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق البحث"
            style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '4px 8px', cursor: 'pointer', color: '#334155', display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', fontWeight: 800 }}
          >
            <X size={14} />
            <span>ESC</span>
          </button>
        </div>

        <div style={{ padding: '14px', maxHeight: '420px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div>
            <div style={{ fontSize: '11px', fontWeight: 900, color: '#475569', marginBottom: '8px', paddingInline: '6px' }}>
              إجراءات سريعة
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              <button
                type="button"
                className="dev-btn-secondary"
                style={{ padding: '7px 12px', fontSize: '12px' }}
                onClick={() => { onRunAction?.('open_create_company'); onClose?.(); }}
              >
                + إنشاء مؤسسة جديدة
              </button>
              <button
                type="button"
                className="dev-btn-secondary"
                style={{ padding: '7px 12px', fontSize: '12px' }}
                onClick={() => { onRunAction?.('open_announcements'); onClose?.(); }}
              >
                بث تعميم سحابي
              </button>
              <button
                type="button"
                className="dev-btn-secondary"
                style={{ padding: '7px 12px', fontSize: '12px' }}
                onClick={() => { onSelectTab?.('renewals'); onClose?.(); }}
              >
                طابور التجديدات و AI OCR
              </button>
            </div>
          </div>

          {filteredTabs.length > 0 && (
            <div>
              <div style={{ fontSize: '11px', fontWeight: 900, color: '#475569', marginBottom: '6px', paddingInline: '6px' }}>
                التنقل بين الشاشات ({filteredTabs.length})
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                {filteredTabs.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => { onSelectTab?.(item.id); onClose?.(); }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '9px 12px',
                      borderRadius: '10px',
                      border: '1px solid transparent',
                      background: '#f8fafc',
                      color: '#0f172a',
                      fontSize: '13px',
                      fontWeight: 700,
                      cursor: 'pointer',
                      textAlign: 'right'
                    }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <Command size={14} color="#1d4ed8" />
                      <span>{item.label}</span>
                    </span>
                    <ArrowLeft size={14} color="#475569" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {filteredCompanies.length > 0 && (
            <div>
              <div style={{ fontSize: '11px', fontWeight: 900, color: '#475569', marginBottom: '6px', paddingInline: '6px' }}>
                المؤسسات المشتركة ({filteredCompanies.length})
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                {filteredCompanies.map((comp) => (
                  <button
                    key={comp.id}
                    type="button"
                    onClick={() => { onSelectCompany?.(comp); onClose?.(); }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '9px 12px',
                      borderRadius: '10px',
                      border: '1px solid #e2e8f0',
                      background: '#ffffff',
                      color: '#0f172a',
                      fontSize: '13px',
                      fontWeight: 700,
                      cursor: 'pointer',
                      textAlign: 'right'
                    }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <Building2 size={15} color="#047857" />
                      <span>{comp.company_name || comp.name}</span>
                      <span style={{ fontSize: '11.5px', color: '#475569', fontWeight: 800 }}>({comp.company_code})</span>
                    </span>
                    <span style={{ fontSize: '11px', fontWeight: 800, color: comp.status === 'active' ? '#047857' : '#991b1b' }}>
                      {comp.status === 'active' ? 'نشط' : comp.status}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
