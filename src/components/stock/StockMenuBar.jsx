import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  Boxes,
  FilePlus,
  RefreshCw,
  LogOut,
  BarChart3,
  Layers,
  Clock,
  ArrowRightLeft,
  ClipboardCheck,
  FileText,
  AlertTriangle,
  Warehouse,
  HelpCircle,
  ChevronDown,
  Truck,
  Sun,
  Moon,
  Crown,
  Building2,
  PackageCheck,
  Sparkles,
  Menu,
  X,
  CreditCard,
  Server,
  Tag,
  Check,
  Sliders,
  DollarSign,
  Printer
} from 'lucide-react';

export default function StockMenuBar({
  activeTab,
  setActiveTab,
  onOpenOwnerHub,
  onNewReceipt,
  onNewTransfer,
  onNewCount,
  onRefresh,
  onExit,
  onOpenLocations,
  onReconcileAll,
  onSelectReport,
  themeMode = 'light',
  toggleTheme,
  canSwitchWorkspaces = false,
  onOpenWorkspaceSwitcher = null
}) {
  const [openMenu, setOpenMenu] = useState(null);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const menubarRef = useRef(null);
  const dropdownPortalRef = useRef(null);

  // مراجع أزرار القوائم لحساب مواضع الـ Portal بدقة
  const fileBtnRef = useRef(null);
  const recordsBtnRef = useRef(null);
  const suppliersBtnRef = useRef(null);
  const operationsBtnRef = useRef(null);
  const countsBtnRef = useRef(null);
  const reportsBtnRef = useRef(null);
  const toolsBtnRef = useRef(null);
  const helpBtnRef = useRef(null);

  // إغلاق القوائم عند النقر خارجها
  useEffect(() => {
    function handleClickOutside(e) {
      if (
        menubarRef.current && !menubarRef.current.contains(e.target) &&
        dropdownPortalRef.current && !dropdownPortalRef.current.contains(e.target)
      ) {
        setOpenMenu(null);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('touchstart', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
    };
  }, []);

  // إغلاق القوائم عند تغيير حجم النافذة
  useEffect(() => {
    const handleResize = () => {
      if (openMenu) setOpenMenu(null);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [openMenu]);

  // اختصارات لوحة المفاتيح
  useEffect(() => {
    function handleKeyDown(e) {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        onNewReceipt?.();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 't') {
        e.preventDefault();
        onNewTransfer?.();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        onNewCount?.();
      } else if (e.altKey && (e.key === 'o' || e.key === 'O' || e.key === 'خ' || e.key === 'ه')) {
        e.preventDefault();
        onOpenOwnerHub?.();
      } else if (e.key === 'F5') {
        e.preventDefault();
        onRefresh?.();
      } else if (e.key === 'Escape') {
        setOpenMenu(null);
        setIsMobileMenuOpen(false);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onNewReceipt, onNewTransfer, onNewCount, onRefresh, onOpenOwnerHub]);

  // دالة حساب موضع القائمة العائمة (Portal) بدقة متناهية متوافقة 100% مع الجوال والكمبيوتر
  const calculateMenuCoords = (btnRef, menuWidth = 360) => {
    if (!btnRef?.current) return null;
    const rect = btnRef.current.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const margin = 8;
    const width = Math.min(menuWidth, viewportWidth - (margin * 2));
    const top = Math.round(rect.bottom + 6);
    let left = Math.round(rect.right - width);

    if (left < margin) {
      if (rect.left + width <= viewportWidth - margin) {
        left = Math.round(rect.left);
      } else {
        left = Math.round(Math.max(margin, Math.min(rect.left, viewportWidth - width - margin)));
      }
    } else if (left + width > viewportWidth - margin) {
      left = Math.round(viewportWidth - width - margin);
    }

    const buttonCenter = rect.left + (rect.width / 2);
    const arrowOffset = Math.round(Math.max(22, Math.min(width - 22, buttonCenter - left)));
    const maxHeight = Math.max(220, viewportHeight - top - 16);

    return { top, left, width, maxHeight, arrowOffset };
  };

  const toggleMenu = (name) => {
    setOpenMenu(openMenu === name ? null : name);
  };

  const executeAction = (actionFn) => {
    setOpenMenu(null);
    setIsMobileMenuOpen(false);
    actionFn?.();
  };

  // بيانات أقسام السجلات (10 أقسام)
  const RECORDS_SECTIONS = [
    { id: 'dashboard', title: 'لوحة المؤشرات والرقابة', desc: 'مؤشرات الأداء اللحظية، قيمة المخزون، وتنبيهات النواقص', icon: BarChart3, color: '#0284c7', bg: 'rgba(56, 189, 248, 0.12)' },
    { id: 'balances', title: 'كشاف الأرصدة والمخزون', desc: 'أرصدة الأصناف والعلب والشرائط عبر المستودعات والفروع', icon: Layers, color: '#10b981', bg: 'rgba(16, 185, 129, 0.12)' },
    { id: 'batches', title: 'مفتش التشغيلات والصلاحية (FEFO)', desc: 'الصلاحيات القريبة، الرواكد، وتوزيع التشغيلات', icon: Clock, color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.12)' },
    { id: 'transfers', title: 'التحويلات وبضاعة الطريق (In-Transit)', desc: 'أوامر النقل الصادرة والواردة وتأكيد التسليم', icon: Truck, color: '#06b6d4', bg: 'rgba(6, 182, 212, 0.12)' },
    { id: 'reorder', title: 'تخطيط الاحتياجات وإعادة الطلب (AI)', desc: 'التنبؤ التلقائي بالنواقص ونقاط إعادة الطلب', icon: BarChart3, color: '#0284c7', bg: 'rgba(2, 132, 199, 0.12)' },
    { id: 'recalls', title: 'الاستدعاء الدوائي وحظر التشغيلات (EDA)', desc: 'منشورات هيئة الدواء وحظر التشغيلات في الفروع', icon: AlertTriangle, color: '#ef4444', bg: 'rgba(239, 68, 68, 0.12)' },
    { id: 'scrap', title: 'مركز التوالف والهوالك والمرتجعات', desc: 'إعدام التوالف ومتابعة مرتجعات الموردين', icon: FileText, color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.12)' },
    { id: 'counts', title: 'جلسات الجرد والتسوية', desc: 'محاضر الجرد الدوري والمفاجئ وتسوية الفروقات', icon: ClipboardCheck, color: '#8b5cf6', bg: 'rgba(139, 92, 246, 0.12)' },
    { id: 'ledger', title: 'دفتر الأستاذ المخزني الدائم', desc: 'التدقيق الزمني غير القابل للتلاعب للحركات', icon: FileText, color: '#475569', bg: 'rgba(148, 163, 184, 0.18)' },
    { id: 'reports', title: 'التقارير الإدارية والتحليلية', desc: 'مركز التقارير المتقدمة (20 تقريراً تخصصياً)', icon: BarChart3, color: '#ec4899', bg: 'rgba(236, 72, 153, 0.12)' }
  ];

  // بيانات أقسام الموردين وفواتير الشراء المعتمدة
  const SUPPLIERS_SECTIONS = [
    { id: 'suppliers', tab: 'suppliers', title: 'حسابات الموردين وحدود الائتمان', desc: 'إدارة المديونيات وأرصدة الموردين وفترات السداد والتحصيلات', icon: CreditCard, color: '#0284c7', bg: 'rgba(2, 132, 199, 0.12)' },
    { id: 'receipts', tab: 'receipts', title: 'فواتير استلام الموردين (المشتريات مع AI)', desc: 'إدخال فواتير المشتريات وفحصها بالذكاء الاصطناعي (Gemini 3.5)', icon: FilePlus, color: '#10b981', bg: 'rgba(16, 185, 129, 0.12)', shortcut: 'Ctrl+N' },
    { id: 'order_receiving', tab: 'order_receiving', title: 'استلام ومطابقة الطلبيات', desc: 'تسجيل ومطابقة الأصناف والكميات المستلمة لكل فاتورة توريد', icon: PackageCheck, color: '#059669', bg: 'rgba(5, 150, 105, 0.12)' }
  ];

  // بيانات أقسام عمليات المخزن
  const OPERATIONS_SECTIONS = [
    { id: 'receipts', tab: 'receipts', title: 'استلام مشتريات وتوريد جديد', desc: 'إدخال فواتير التوريد الجديدة وترحيلها للأرصدة والتشغيلات بالذكاء الاصطناعي', icon: FilePlus, color: '#10b981', bg: 'rgba(16, 185, 129, 0.12)', shortcut: 'Ctrl+N' },
    { id: 'order_receiving', tab: 'order_receiving', title: 'استلام ومطابقة الطلبيات (OutStock)', desc: 'تسجيل ومطابقة الأصناف والكميات المستلمة لكل أمر شراء وتوريد', icon: PackageCheck, color: '#059669', bg: 'rgba(5, 150, 105, 0.12)' },
    { id: 'transfers_new', action: onNewTransfer, title: 'أمر تحويل جديد بين الفروع والمستودعات', desc: 'إصدار أذون صرف ونقل الأدوية بين المستودع الرئيسي وفروع الصيدلية', icon: Truck, color: '#06b6d4', bg: 'rgba(6, 182, 212, 0.12)', shortcut: 'Ctrl+T' },
    { id: 'counts_new', action: onNewCount, title: 'جلسة جرد فعلي وتسوية الفروقات', desc: 'فتح محاضر جرد لمستودع أو فرع محدد وحصر العجز والزيادة', icon: ClipboardCheck, color: '#8b5cf6', bg: 'rgba(139, 92, 246, 0.12)', shortcut: 'Ctrl+J' },
    { id: 'label_printer', tab: 'label_printer', title: 'طباعة باركود الأصناف والرفوف', desc: 'توليد وطباعة ملصقات الباركود والتشغيلات وطابعات الفواتير والحرارية', icon: Tag, color: '#6366f1', bg: 'rgba(99, 102, 241, 0.12)' },
    { id: 'scrap', tab: 'scrap', title: 'مركز التوالف والهوالك والمرتجعات', desc: 'إعدام البضاعة التالفة أو المنتهية ومتابعة مطالبات مرتجعات الموردين', icon: AlertTriangle, color: '#ef4444', bg: 'rgba(239, 68, 68, 0.12)' }
  ];

  return (
    <div className="stock-desktop-menubar" ref={menubarRef}>
      {/* شعار نافذة المخازن وزر الجوال الذكي */}
      <div className="stock-window-brand">
        <button
          type="button"
          className="stock-mobile-menu-trigger"
          onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
          title="القائمة الشاملة للنظام"
        >
          {isMobileMenuOpen ? <X size={18} /> : <Menu size={18} />}
        </button>
        <Boxes size={18} color="#0284c7" />
        <span className="stock-brand-title">
          <span className="stock-brand-full">PharmaOS Stock • إدارة المخازن المركزية</span>
          <span className="stock-brand-mobile">المخازن المركزية</span>
        </span>
      </div>

      {/* ── 1. قائمة ملف (File) ── */}
      <div className="stock-menu-root-item">
        <button
          ref={fileBtnRef}
          type="button"
          className={`stock-menu-trigger-btn ${openMenu === 'file' ? 'active' : ''}`}
          onClick={() => toggleMenu('file')}
        >
          <span>ملف</span>
          <ChevronDown size={12} />
        </button>
      </div>

      {/* ── 2. قائمة السجلات (Records) - بدلاً من 'عرض' ── */}
      <div className="stock-menu-root-item">
        <button
          ref={recordsBtnRef}
          type="button"
          className={`stock-menu-trigger-btn ${openMenu === 'records' ? 'active' : ''}`}
          onClick={() => toggleMenu('records')}
        >
          <span>السجلات</span>
          <ChevronDown size={12} />
        </button>
      </div>

      {/* ── 3. قائمة الموردين (Suppliers) ── */}
      <div className="stock-menu-root-item">
        <button
          ref={suppliersBtnRef}
          type="button"
          className={`stock-menu-trigger-btn ${openMenu === 'suppliers' ? 'active' : ''}`}
          onClick={() => toggleMenu('suppliers')}
        >
          <span>الموردين</span>
          <ChevronDown size={12} />
        </button>
      </div>

      {/* ── 4. قائمة عمليات المخزن (Operations) ── */}
      <div className="stock-menu-root-item">
        <button
          ref={operationsBtnRef}
          type="button"
          className={`stock-menu-trigger-btn ${openMenu === 'operations' ? 'active' : ''}`}
          onClick={() => toggleMenu('operations')}
        >
          <span>عمليات المخزن</span>
          <ChevronDown size={12} />
        </button>
      </div>

      {/* ── 5. قائمة الجرد والتسويات (Stocktaking) ── */}
      <div className="stock-menu-root-item">
        <button
          ref={countsBtnRef}
          type="button"
          className={`stock-menu-trigger-btn ${openMenu === 'counts' ? 'active' : ''}`}
          onClick={() => toggleMenu('counts')}
        >
          <span>الجرد والتسويات</span>
          <ChevronDown size={12} />
        </button>
      </div>

      {/* ── 6. قائمة التقارير (Reports) ── */}
      <div className="stock-menu-root-item">
        <button
          ref={reportsBtnRef}
          type="button"
          className={`stock-menu-trigger-btn ${openMenu === 'reports' ? 'active' : ''}`}
          onClick={() => toggleMenu('reports')}
        >
          <span>التقارير</span>
          <ChevronDown size={12} />
        </button>
      </div>

      {/* ── 7. قائمة أدوات (Tools) ── */}
      <div className="stock-menu-root-item">
        <button
          ref={toolsBtnRef}
          type="button"
          className={`stock-menu-trigger-btn ${openMenu === 'tools' ? 'active' : ''}`}
          onClick={() => toggleMenu('tools')}
        >
          <span>أدوات</span>
          <ChevronDown size={12} />
        </button>
      </div>

      {/* ── 8. قائمة مساعدة (Help) ── */}
      <div className="stock-menu-root-item">
        <button
          ref={helpBtnRef}
          type="button"
          className={`stock-menu-trigger-btn ${openMenu === 'help' ? 'active' : ''}`}
          onClick={() => toggleMenu('help')}
        >
          <span>مساعدة</span>
          <ChevronDown size={12} />
        </button>
      </div>

      {/* أدوات المظهر والخروج في أقصى اليسار */}
      <div style={{ marginRight: 'auto', display: 'flex', alignItems: 'center', gap: '8px' }}>
        {onOpenOwnerHub && (
          <button
            type="button"
            onClick={onOpenOwnerHub}
            title="بوابة المالك والقيادة التنفيذية الموحدة لنظامي نقاط البيع والمخازن [Alt+O | PIN: 1511]"
            style={{
              background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)',
              border: '1.5px solid #475569',
              color: '#fbbf24',
              cursor: 'pointer',
              padding: '4px 10px',
              borderRadius: '6px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '12px',
              fontWeight: 800,
              boxShadow: '0 2px 6px rgba(0,0,0,0.25)',
              transition: 'all 0.15s ease'
            }}
          >
            <Crown size={13} color="#f59e0b" />
            <span style={{ color: '#f8fafc' }}>بوابة المالك</span>
            <span style={{ fontSize: '10px', background: 'rgba(245, 158, 11, 0.25)', border: '1px solid rgba(245, 158, 11, 0.4)', color: '#fbbf24', padding: '1px 5px', borderRadius: '4px', fontWeight: 900 }}>1511</span>
          </button>
        )}

        {toggleTheme && (
          <button
            type="button"
            onClick={toggleTheme}
            title={themeMode === 'dark' ? 'التحويل إلى المظهر الفاتح' : 'التحويل إلى المظهر الداكن'}
            style={{
              background: 'var(--stock-surface-2)',
              border: '1px solid var(--stock-border)',
              color: 'var(--stock-text)',
              cursor: 'pointer',
              padding: '4px 10px',
              borderRadius: '6px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '12px',
              fontWeight: 700,
              transition: 'all 0.15s ease'
            }}
          >
            {themeMode === 'dark' ? (
              <>
                <Sun size={13} color="#f59e0b" />
                <span>المظهر الفاتح</span>
              </>
            ) : (
              <>
                <Moon size={13} color="#6366f1" />
                <span>المظهر الداكن</span>
              </>
            )}
          </button>
        )}

        {canSwitchWorkspaces && (
          <button
            type="button"
            onClick={onOpenWorkspaceSwitcher}
            title="التبديل بين الأنظمة والصفحات المعتمدة للموظف"
            style={{
              background: 'rgba(13, 148, 136, 0.12)',
              border: '1px solid #0d9488',
              color: '#0d9488',
              cursor: 'pointer',
              padding: '4px 10px',
              borderRadius: '6px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '12px',
              fontWeight: 800,
              transition: 'all 0.15s ease'
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = '#0d9488';
              e.currentTarget.style.color = '#ffffff';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = 'rgba(13, 148, 136, 0.12)';
              e.currentTarget.style.color = '#0d9488';
            }}
          >
            <ArrowRightLeft size={13} style={{ strokeWidth: 2.5 }} />
            <span>تبديل المنظومة</span>
          </button>
        )}

        <button
          type="button"
          onClick={onExit}
          title="العودة لشاشة النظام السابقة (Esc)"
          style={{
            background: 'transparent',
            border: 'none',
            color: 'var(--stock-text-dim)',
            cursor: 'pointer',
            padding: '4px 8px',
            borderRadius: '4px',
            display: 'flex',
            alignItems: 'center',
            gap: '4px',
            fontSize: '12px'
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.color = '#ef4444';
            e.currentTarget.style.background = 'rgba(239, 68, 68, 0.12)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.color = 'var(--stock-text-dim)';
            e.currentTarget.style.background = 'transparent';
          }}
        >
          <LogOut size={14} />
          <span>إغلاق</span>
        </button>
      </div>

      {/* ══════════════════════════════════════════════════════════════════════════
         القوائم العائمة الغنية (Rich Portals) - بنمط OutStock الاحترافي 100%
         ══════════════════════════════════════════════════════════════════════════ */}

      {/* ── 1. Portal ملف ── */}
      {openMenu === 'file' && (() => {
        const coords = calculateMenuCoords(fileBtnRef, 280);
        if (!coords) return null;
        return createPortal(
          <div
            ref={dropdownPortalRef}
            className="outstock-dropdown-portal"
            style={{
              position: 'fixed',
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              maxHeight: `${coords.maxHeight}px`,
              zIndex: 99999
            }}
          >
            <div className="outstock-dropdown-arrow" style={{ left: `${coords.arrowOffset}px` }} />
            <div className="outstock-dropdown-header">
              <div className="outstock-dropdown-header-title">
                <Boxes size={15} className="outstock-dropdown-header-icon" />
                <span>إجراءات ملف النظام</span>
              </div>
            </div>
            <div className="outstock-dropdown-list">
              <button type="button" className="outstock-dropdown-item" onClick={() => executeAction(onNewReceipt)}>
                <div className="outstock-dropdown-item-icon"><FilePlus size={18} color="#10b981" /></div>
                <div className="outstock-dropdown-item-text">
                  <span className="outstock-dropdown-item-title">استلام مشتريات جديد...</span>
                  <span className="outstock-dropdown-item-desc">إدخال فاتورة توريد وفحصها بالذكاء الاصطناعي</span>
                </div>
                <span className="stock-menu-shortcut">Ctrl+N</span>
              </button>

              <button type="button" className="outstock-dropdown-item" onClick={() => executeAction(onNewTransfer)}>
                <div className="outstock-dropdown-item-icon"><Truck size={18} color="#06b6d4" /></div>
                <div className="outstock-dropdown-item-text">
                  <span className="outstock-dropdown-item-title">أمر تحويل بين المستودعات...</span>
                  <span className="outstock-dropdown-item-desc">نقل أصناف بين المستودع المركزي والفروع</span>
                </div>
                <span className="stock-menu-shortcut">Ctrl+T</span>
              </button>

              <button type="button" className="outstock-dropdown-item" onClick={() => executeAction(onNewCount)}>
                <div className="outstock-dropdown-item-icon"><ClipboardCheck size={18} color="#8b5cf6" /></div>
                <div className="outstock-dropdown-item-text">
                  <span className="outstock-dropdown-item-title">بدء جلسة جرد فعلي...</span>
                  <span className="outstock-dropdown-item-desc">مطابقة الرصيد الفعلي وحصر العجز والزيادة</span>
                </div>
                <span className="stock-menu-shortcut">Ctrl+J</span>
              </button>

              <button type="button" className="outstock-dropdown-item" onClick={() => executeAction(onRefresh)}>
                <div className="outstock-dropdown-item-icon"><RefreshCw size={18} color="#0284c7" /></div>
                <div className="outstock-dropdown-item-text">
                  <span className="outstock-dropdown-item-title">تحديث البيانات الحية</span>
                  <span className="outstock-dropdown-item-desc">إعادة مزامنة كافة الأرصدة والتحويلات</span>
                </div>
                <span className="stock-menu-shortcut">F5</span>
              </button>

              <button type="button" className="outstock-dropdown-item danger" onClick={() => executeAction(onExit)}>
                <div className="outstock-dropdown-item-icon"><LogOut size={18} color="#ef4444" /></div>
                <div className="outstock-dropdown-item-text">
                  <span className="outstock-dropdown-item-title" style={{ color: '#ef4444' }}>إغلاق والعودة</span>
                  <span className="outstock-dropdown-item-desc">الخروج من نافذة المخازن المركزية</span>
                </div>
                <span className="stock-menu-shortcut">Esc</span>
              </button>
            </div>
          </div>,
          document.body
        );
      })()}

      {/* ── 2. Portal السجلات (Records) - بدلاً من 'عرض' ── */}
      {openMenu === 'records' && (() => {
        const coords = calculateMenuCoords(recordsBtnRef, 380);
        if (!coords) return null;
        return createPortal(
          <div
            ref={dropdownPortalRef}
            className="outstock-dropdown-portal"
            style={{
              position: 'fixed',
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              maxHeight: `${coords.maxHeight}px`,
              zIndex: 99999
            }}
          >
            <div className="outstock-dropdown-arrow" style={{ left: `${coords.arrowOffset}px` }} />
            <div className="outstock-dropdown-header">
              <div className="outstock-dropdown-header-title">
                <BarChart3 size={15} className="outstock-dropdown-header-icon" />
                <span>دورة المخزون والسجلات المركزية</span>
              </div>
              <span className="outstock-dropdown-header-badge">10 أقسام</span>
            </div>
            <div className="outstock-dropdown-list">
              {RECORDS_SECTIONS.map((sec) => {
                const IconComp = sec.icon;
                const isCur = activeTab === sec.id;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    className={`outstock-dropdown-item ${isCur ? 'is-active' : ''}`}
                    onClick={() => executeAction(() => setActiveTab(sec.id))}
                  >
                    <div className={`outstock-dropdown-item-icon ${isCur ? 'is-active' : ''}`} style={{ background: sec.bg }}>
                      <IconComp size={18} color={sec.color} />
                    </div>
                    <div className="outstock-dropdown-item-text">
                      <span className="outstock-dropdown-item-title">{sec.title}</span>
                      <span className="outstock-dropdown-item-desc">{sec.desc}</span>
                    </div>
                    {isCur && (
                      <div className="outstock-dropdown-item-check" title="القسم النشط حالياً">
                        <Check size={14} />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body
        );
      })()}

      {/* ── 3. Portal الموردين (Suppliers) - مطابقة تامة للصورة 2 ── */}
      {openMenu === 'suppliers' && (() => {
        const coords = calculateMenuCoords(suppliersBtnRef, 380);
        if (!coords) return null;
        return createPortal(
          <div
            ref={dropdownPortalRef}
            className="outstock-dropdown-portal"
            style={{
              position: 'fixed',
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              maxHeight: `${coords.maxHeight}px`,
              zIndex: 99999
            }}
          >
            <div className="outstock-dropdown-arrow" style={{ left: `${coords.arrowOffset}px` }} />
            <div className="outstock-dropdown-header">
              <div className="outstock-dropdown-header-title">
                <Building2 size={16} className="outstock-dropdown-header-icon" />
                <span>إدارة الموردين وفواتير الشراء</span>
              </div>
              <span className="outstock-dropdown-header-badge">3 أقسام معتمدة</span>
            </div>
            <div className="outstock-dropdown-list">
              {SUPPLIERS_SECTIONS.map((sec) => {
                const IconComp = sec.icon;
                const isCur = activeTab === sec.tab;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    className={`outstock-dropdown-item ${isCur ? 'is-active' : ''}`}
                    onClick={() => executeAction(() => setActiveTab(sec.tab))}
                  >
                    <div className={`outstock-dropdown-item-icon ${isCur ? 'is-active' : ''}`} style={{ background: sec.bg }}>
                      <IconComp size={18} color={sec.color} />
                    </div>
                    <div className="outstock-dropdown-item-text">
                      <span className="outstock-dropdown-item-title">{sec.title}</span>
                      <span className="outstock-dropdown-item-desc">{sec.desc}</span>
                    </div>
                    {sec.shortcut && (
                      <span className="stock-menu-shortcut">{sec.shortcut}</span>
                    )}
                    {isCur && (
                      <div className="outstock-dropdown-item-check" title="القسم النشط حالياً">
                        <Check size={14} />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body
        );
      })()}

      {/* ── 4. Portal عمليات المخزن (Operations) ── */}
      {openMenu === 'operations' && (() => {
        const coords = calculateMenuCoords(operationsBtnRef, 380);
        if (!coords) return null;
        return createPortal(
          <div
            ref={dropdownPortalRef}
            className="outstock-dropdown-portal"
            style={{
              position: 'fixed',
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              maxHeight: `${coords.maxHeight}px`,
              zIndex: 99999
            }}
          >
            <div className="outstock-dropdown-arrow" style={{ left: `${coords.arrowOffset}px` }} />
            <div className="outstock-dropdown-header">
              <div className="outstock-dropdown-header-title">
                <PackageCheck size={16} className="outstock-dropdown-header-icon" />
                <span>عمليات المستودعات وسلاسل الإمداد</span>
              </div>
              <span className="outstock-dropdown-header-badge">7 أقسام</span>
            </div>
            <div className="outstock-dropdown-list">
              {OPERATIONS_SECTIONS.map((sec) => {
                const IconComp = sec.icon;
                const isCur = sec.tab ? activeTab === sec.tab : false;
                return (
                  <button
                    key={sec.id}
                    type="button"
                    className={`outstock-dropdown-item ${isCur ? 'is-active' : ''}`}
                    onClick={() => {
                      if (sec.action) executeAction(sec.action);
                      else if (sec.tab) executeAction(() => setActiveTab(sec.tab));
                    }}
                  >
                    <div className={`outstock-dropdown-item-icon ${isCur ? 'is-active' : ''}`} style={{ background: sec.bg }}>
                      <IconComp size={18} color={sec.color} />
                    </div>
                    <div className="outstock-dropdown-item-text">
                      <span className="outstock-dropdown-item-title">{sec.title}</span>
                      <span className="outstock-dropdown-item-desc">{sec.desc}</span>
                    </div>
                    {sec.shortcut && (
                      <span className="stock-menu-shortcut">{sec.shortcut}</span>
                    )}
                    {isCur && (
                      <div className="outstock-dropdown-item-check" title="القسم النشط حالياً">
                        <Check size={14} />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body
        );
      })()}

      {/* ── 5. Portal الجرد والتسويات (Counts) ── */}
      {openMenu === 'counts' && (() => {
        const coords = calculateMenuCoords(countsBtnRef, 340);
        if (!coords) return null;
        return createPortal(
          <div
            ref={dropdownPortalRef}
            className="outstock-dropdown-portal"
            style={{
              position: 'fixed',
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              maxHeight: `${coords.maxHeight}px`,
              zIndex: 99999
            }}
          >
            <div className="outstock-dropdown-arrow" style={{ left: `${coords.arrowOffset}px` }} />
            <div className="outstock-dropdown-header">
              <div className="outstock-dropdown-header-title">
                <ClipboardCheck size={16} className="outstock-dropdown-header-icon" />
                <span>الجرد والتسويات الحسابية</span>
              </div>
            </div>
            <div className="outstock-dropdown-list">
              <button type="button" className="outstock-dropdown-item" onClick={() => executeAction(() => setActiveTab('counts'))}>
                <div className="outstock-dropdown-item-icon"><ClipboardCheck size={18} color="#8b5cf6" /></div>
                <div className="outstock-dropdown-item-text">
                  <span className="outstock-dropdown-item-title">سجل جلسات الجرد الدوري والمفاجئ</span>
                  <span className="outstock-dropdown-item-desc">متابعة الجلسات المفتوحة واعتماد محاضر الجرد</span>
                </div>
              </button>

              <button type="button" className="outstock-dropdown-item" onClick={() => executeAction(onNewCount)}>
                <div className="outstock-dropdown-item-icon"><FilePlus size={18} color="#10b981" /></div>
                <div className="outstock-dropdown-item-text">
                  <span className="outstock-dropdown-item-title">بدء جلسة جرد جديدة...</span>
                  <span className="outstock-dropdown-item-desc">فتح محضر جديد لمستودع أو فرع محدد</span>
                </div>
                <span className="stock-menu-shortcut">Ctrl+J</span>
              </button>

              <button type="button" className="outstock-dropdown-item" onClick={() => executeAction(() => { onSelectReport?.('count_variance'); setActiveTab('reports'); })}>
                <div className="outstock-dropdown-item-icon"><BarChart3 size={18} color="#f59e0b" /></div>
                <div className="outstock-dropdown-item-text">
                  <span className="outstock-dropdown-item-title">تقرير الفروقات والعجز والزيادة</span>
                  <span className="outstock-dropdown-item-desc">تحليل مالي لفروقات الجرد الفعلي عن الدفتري</span>
                </div>
              </button>
            </div>
          </div>,
          document.body
        );
      })()}

      {/* ── 6. Portal التقارير (Reports) ── */}
      {openMenu === 'reports' && (() => {
        const coords = calculateMenuCoords(reportsBtnRef, 360);
        if (!coords) return null;
        return createPortal(
          <div
            ref={dropdownPortalRef}
            className="outstock-dropdown-portal"
            style={{
              position: 'fixed',
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              maxHeight: `${coords.maxHeight}px`,
              zIndex: 99999
            }}
          >
            <div className="outstock-dropdown-arrow" style={{ left: `${coords.arrowOffset}px` }} />
            <div className="outstock-dropdown-header">
              <div className="outstock-dropdown-header-title">
                <BarChart3 size={16} className="outstock-dropdown-header-icon" />
                <span>مركز التقارير المتقدمة (20 تقريراً)</span>
              </div>
            </div>
            <div className="outstock-dropdown-list">
              <button type="button" className="outstock-dropdown-item" onClick={() => executeAction(() => { onSelectReport?.('balances_by_store'); setActiveTab('reports'); })}>
                <div className="outstock-dropdown-item-icon"><Layers size={18} color="#10b981" /></div>
                <div className="outstock-dropdown-item-text">
                  <span className="outstock-dropdown-item-title">1. تقرير الأرصدة الإجمالية حسب المستودع والفرع</span>
                </div>
              </button>

              <button type="button" className="outstock-dropdown-item" onClick={() => executeAction(() => { onSelectReport?.('near_expiry'); setActiveTab('reports'); })}>
                <div className="outstock-dropdown-item-icon"><Clock size={18} color="#f59e0b" /></div>
                <div className="outstock-dropdown-item-text">
                  <span className="outstock-dropdown-item-title">2. تقرير الأدوية وشيكة الانتهاء (قريب الصلاحية)</span>
                </div>
              </button>

              <button type="button" className="outstock-dropdown-item" onClick={() => executeAction(() => { onSelectReport?.('transfers_audit'); setActiveTab('reports'); })}>
                <div className="outstock-dropdown-item-icon"><Truck size={18} color="#06b6d4" /></div>
                <div className="outstock-dropdown-item-text">
                  <span className="outstock-dropdown-item-title">3. تقرير حركة التحويلات وبضاعة الطريق بين الفروع</span>
                </div>
              </button>

              <button type="button" className="outstock-dropdown-item" onClick={() => executeAction(() => { onSelectReport?.('valuation'); setActiveTab('reports'); })}>
                <div className="outstock-dropdown-item-icon"><DollarSign size={18} color="#059669" /></div>
                <div className="outstock-dropdown-item-text">
                  <span className="outstock-dropdown-item-title">4. تقييم المخزون المالي الإجمالي بسعر الشراء والجمهور</span>
                </div>
              </button>

              <button type="button" className="outstock-dropdown-item" onClick={() => executeAction(() => setActiveTab('reports'))} style={{ background: '#f8fafc', borderTop: '1px solid #e2e8f0', marginTop: '4px' }}>
                <div className="outstock-dropdown-item-icon"><BarChart3 size={18} color="#0284c7" /></div>
                <div className="outstock-dropdown-item-text">
                  <span className="outstock-dropdown-item-title" style={{ color: '#0284c7', fontWeight: 800 }}>استعراض كافة التقارير الـ 20...</span>
                </div>
              </button>
            </div>
          </div>,
          document.body
        );
      })()}

      {/* ── 7. Portal أدوات (Tools) ── */}
      {openMenu === 'tools' && (() => {
        const coords = calculateMenuCoords(toolsBtnRef, 340);
        if (!coords) return null;
        return createPortal(
          <div
            ref={dropdownPortalRef}
            className="outstock-dropdown-portal"
            style={{
              position: 'fixed',
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              maxHeight: `${coords.maxHeight}px`,
              zIndex: 99999
            }}
          >
            <div className="outstock-dropdown-arrow" style={{ left: `${coords.arrowOffset}px` }} />
            <div className="outstock-dropdown-header">
              <div className="outstock-dropdown-header-title">
                <Sliders size={16} className="outstock-dropdown-header-icon" />
                <span>أدوات النظام والمستودعات</span>
              </div>
            </div>
            <div className="outstock-dropdown-list">
              <button type="button" className="outstock-dropdown-item" onClick={() => executeAction(onOpenLocations)}>
                <div className="outstock-dropdown-item-icon"><Warehouse size={18} color="#0284c7" /></div>
                <div className="outstock-dropdown-item-text">
                  <span className="outstock-dropdown-item-title">إدارة المستودعات والمخازن الفرعية</span>
                  <span className="outstock-dropdown-item-desc">إضافة وتسمية مستودعات الفروع (ثلاجة، تجميل، عزل)</span>
                </div>
              </button>

              <button type="button" className="outstock-dropdown-item" onClick={() => executeAction(() => setActiveTab('label_printer'))}>
                <div className="outstock-dropdown-item-icon"><Tag size={18} color="#6366f1" /></div>
                <div className="outstock-dropdown-item-text">
                  <span className="outstock-dropdown-item-title">طابعة الباركود والملصقات الحرارية</span>
                  <span className="outstock-dropdown-item-desc">طباعة ملصقات الرفوف والتشغيلات والصلاحيات</span>
                </div>
              </button>

              <button type="button" className="outstock-dropdown-item" onClick={() => executeAction(onReconcileAll)}>
                <div className="outstock-dropdown-item-icon"><RefreshCw size={18} color="#10b981" /></div>
                <div className="outstock-dropdown-item-text">
                  <span className="outstock-dropdown-item-title">المطابقة الذاتية لكافة الأرصدة</span>
                  <span className="outstock-dropdown-item-desc">تصحيح ومطابقة الأرصدة اللحظية مع دفتر الأستاذ الدائم</span>
                </div>
              </button>
            </div>
          </div>,
          document.body
        );
      })()}

      {/* ── 8. Portal مساعدة (Help) ── */}
      {openMenu === 'help' && (() => {
        const coords = calculateMenuCoords(helpBtnRef, 320);
        if (!coords) return null;
        return createPortal(
          <div
            ref={dropdownPortalRef}
            className="outstock-dropdown-portal"
            style={{
              position: 'fixed',
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              width: `${coords.width}px`,
              maxHeight: `${coords.maxHeight}px`,
              zIndex: 99999
            }}
          >
            <div className="outstock-dropdown-arrow" style={{ left: `${coords.arrowOffset}px` }} />
            <div className="outstock-dropdown-header">
              <div className="outstock-dropdown-header-title">
                <HelpCircle size={16} className="outstock-dropdown-header-icon" />
                <span>دليل الاستخدام والمساعدة</span>
              </div>
            </div>
            <div className="outstock-dropdown-list">
              <div style={{ padding: '8px 12px', fontSize: '12px', color: '#64748b', lineHeight: 1.6 }}>
                <div><strong>• Ctrl+N:</strong> استلام مشتريات جديد بالذكاء الاصطناعي</div>
                <div><strong>• Ctrl+T:</strong> إنشاء أمر تحويل بين المستودعات</div>
                <div><strong>• Ctrl+J:</strong> فتح جلسة جرد فعلي</div>
                <div><strong>• Alt+O:</strong> فتح بوابة المالك والقيادة التنفيذية (PIN: 1511)</div>
                <div><strong>• F5:</strong> تحديث فوري لكافة البيانات والأرصدة</div>
                <div style={{ marginTop: '8px', paddingTop: '8px', borderTop: '1px solid #e2e8f0', color: '#0284c7', fontWeight: 700 }}>
                  ⚡ العقل المركزي مدعوم بـ Google Gemini 3.5 Flash
                </div>
              </div>
            </div>
          </div>,
          document.body
        );
      })()}

      {/* ── درج الملاحة الذكي للهواتف المحمولة (Responsive Mobile Drawer) ── */}
      {isMobileMenuOpen && (
        <div className="stock-mobile-drawer-overlay" onClick={() => setIsMobileMenuOpen(false)}>
          <div className="stock-mobile-drawer-content" onClick={(e) => e.stopPropagation()}>
            <div className="stock-mobile-drawer-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Boxes size={20} color="#0284c7" />
                <strong style={{ fontSize: '15px' }}>قوائم المخازن المركزية</strong>
              </div>
              <button
                type="button"
                className="stock-mobile-drawer-close"
                onClick={() => setIsMobileMenuOpen(false)}
              >
                <X size={18} />
              </button>
            </div>

            <div className="stock-mobile-drawer-body">
              {/* قسم العمليات السريعة */}
              <div className="stock-mobile-drawer-section">
                <span className="stock-mobile-section-title">⚡ إجراءات سريعة</span>
                <div className="stock-mobile-quick-actions">
                  <button type="button" onClick={() => executeAction(onNewReceipt)}>
                    📥 استلام مشتريات
                  </button>
                  <button type="button" onClick={() => executeAction(onNewTransfer)}>
                    🔄 أمر تحويل
                  </button>
                  <button type="button" onClick={() => executeAction(onNewCount)}>
                    📋 جلسة جرد
                  </button>
                  <button type="button" onClick={() => executeAction(onRefresh)}>
                    ⚡ تحديث
                  </button>
                </div>
              </div>

              {/* قسم السجلات */}
              <div className="stock-mobile-drawer-section">
                <span className="stock-mobile-section-title">📊 السجلات والمؤشرات (10 أقسام)</span>
                {RECORDS_SECTIONS.map((sec) => {
                  const IconComp = sec.icon;
                  return (
                    <button
                      key={sec.id}
                      type="button"
                      className={`stock-mobile-menu-link ${activeTab === sec.id ? 'active' : ''}`}
                      onClick={() => executeAction(() => setActiveTab(sec.id))}
                    >
                      <IconComp size={16} color={sec.color} />
                      <span>{sec.title}</span>
                    </button>
                  );
                })}
              </div>

              {/* قسم الموردين */}
              <div className="stock-mobile-drawer-section">
                <span className="stock-mobile-section-title">🏢 إدارة الموردين وفواتير الشراء</span>
                {SUPPLIERS_SECTIONS.map((sec) => {
                  const IconComp = sec.icon;
                  return (
                    <button
                      key={sec.id}
                      type="button"
                      className={`stock-mobile-menu-link ${activeTab === sec.tab ? 'active' : ''}`}
                      onClick={() => executeAction(() => setActiveTab(sec.tab))}
                    >
                      <IconComp size={16} color={sec.color} />
                      <span>{sec.title}</span>
                    </button>
                  );
                })}
              </div>

              {/* قسم العمليات والتوريد */}
              <div className="stock-mobile-drawer-section">
                <span className="stock-mobile-section-title">⚙️ عمليات المستودعات وسلاسل الإمداد</span>
                {OPERATIONS_SECTIONS.map((sec) => {
                  const IconComp = sec.icon;
                  return (
                    <button
                      key={sec.id}
                      type="button"
                      className={`stock-mobile-menu-link ${sec.tab && activeTab === sec.tab ? 'active' : ''}`}
                      onClick={() => {
                        if (sec.action) executeAction(sec.action);
                        else if (sec.tab) executeAction(() => setActiveTab(sec.tab));
                      }}
                    >
                      <IconComp size={16} color={sec.color} />
                      <span>{sec.title}</span>
                    </button>
                  );
                })}
              </div>

              {/* بوابة المالك والخيارات */}
              <div className="stock-mobile-drawer-section">
                <span className="stock-mobile-section-title">👑 الإدارة التنفيذية والمستودعات</span>
                {onOpenOwnerHub && (
                  <button
                    type="button"
                    className="stock-mobile-menu-link highlight"
                    onClick={() => executeAction(onOpenOwnerHub)}
                  >
                    <Crown size={16} color="#fbbf24" />
                    <span>بوابة المالك والرقابة التنفيذية [1511]</span>
                  </button>
                )}
                {onOpenLocations && (
                  <button
                    type="button"
                    className="stock-mobile-menu-link"
                    onClick={() => executeAction(onOpenLocations)}
                  >
                    <Warehouse size={16} color="#06b6d4" />
                    <span>إدارة المستودعات والمخازن الفرعية</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
