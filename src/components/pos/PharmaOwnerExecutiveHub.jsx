import React, { useState, useEffect, useMemo } from 'react';
import { usePOS } from '../../context/POSContext';
import { useAuth } from '../../context/AuthContext';
import { useUI } from '../../context/UIContext';
import {
  stockGetOverview,
  stockGetBalances,
  stockGetTransfers,
  stockGetBatches,
  stockToggleBatchQuarantine,
  stockGetInsurancePolicies,
  stockSaveInsurancePolicy,
  stockGetInsuranceClaimsSummary
} from '../../utils/stockApiClient.js';
import {
  isInsuranceModuleEnabled,
  setInsuranceModuleEnabled,
  getLocalInsurancePolicies
} from '../../services/posInsuranceService.js';
import {
  Crown,
  Building2,
  DollarSign,
  TrendingUp,
  Receipt,
  Users,
  Clock,
  RefreshCw,
  X,
  ExternalLink,
  ChevronRight,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  CheckCircle2,
  Lock,
  Key,
  Layers,
  Truck,
  Plus,
  Trash2,
  SlidersHorizontal,
  Package,
  Calendar,
  Eye,
  FileSpreadsheet
} from 'lucide-react';

/**
 * PharmaOwnerExecutiveHub.jsx
 * بوابة القيادة والرقابة التنفيذية الموحدة للمالك (Executive Command Hub)
 * تضم تقارير ونقاط رقابة نظام نقاط البيع (POS) ونظام المخازن المركزية (Stock) في واجهة واحدة
 */
export default function PharmaOwnerExecutiveHub({ isOpen, onClose }) {
  const { authRole } = useAuth?.() || {};
  const { showToast } = useUI?.() || {};

  // ── 1. المصادقة وتأمين الدخول للمالك (PIN: 1511 أو دور Owner) ──
  const [isAuthenticated, setIsAuthenticated] = useState(() => {
    try {
      return sessionStorage.getItem('pharma_owner_exec_auth') === 'true' || authRole === 'owner';
    } catch {
      return false;
    }
  });
  const [enteredPin, setEnteredPin] = useState('');
  const [authError, setAuthError] = useState('');

  // ── 2. التبويبات الرئيسية ──
  // 'kpi_overview' | 'pos_shifts' | 'stock_radar' | 'batch_quarantine' | 'insurance_hub'
  const [activeTab, setActiveTab] = useState('kpi_overview');

  // ── 3. البيانات اللحظية ──
  const [isLoading, setIsLoading] = useState(false);
  const [posSalesData, setPosSalesData] = useState([]);
  const [closedShifts, setClosedShifts] = useState([]);
  const [stockOverview, setStockOverview] = useState(null);
  const [stockBalances, setStockBalances] = useState([]);
  const [stockTransfers, setStockTransfers] = useState([]);
  const [allBatches, setAllBatches] = useState([]);
  const [insurancePolicies, setInsurancePolicies] = useState(() => getLocalInsurancePolicies());
  const [isInsuranceEnabled, setIsInsuranceEnabledState] = useState(() => isInsuranceModuleEnabled());
  const [insuranceClaimsSummary, setInsuranceClaimsSummary] = useState(null);

  // نافذة إضافة سياسة تأمين جديدة
  const [isAddingPolicy, setIsAddingPolicy] = useState(false);
  const [newPolicyForm, setNewPolicyForm] = useState({
    name: '',
    code: '',
    copay_percent: 15,
    max_claim_limit: '',
    notes: ''
  });

  const handleVerifyPin = (e) => {
    if (e) e.preventDefault();
    if (enteredPin.trim() === '1511' || authRole === 'owner') {
      setIsAuthenticated(true);
      sessionStorage.setItem('pharma_owner_exec_auth', 'true');
      setAuthError('');
    } else {
      setAuthError('رمز الدخول السري غير صحيح (الافتراضي: 1511)');
    }
  };

  // جلب كافة البيانات اللحظية عند الفتح
  const loadMasterData = async () => {
    setIsLoading(true);
    try {
      // 1. مبيعات وورديات الـ POS
      try {
        const salesRes = await fetch('/api/pos/sales?limit=60');
        const salesJson = await salesRes.json();
        if (salesJson.success && Array.isArray(salesJson.sales)) {
          setPosSalesData(salesJson.sales);
        }
      } catch {}

      try {
        const rawShifts = localStorage.getItem('pharma_pos_closed_shifts');
        if (rawShifts) setClosedShifts(JSON.parse(rawShifts));
      } catch {}

      // 2. مؤشرات المخازن المركزية
      try {
        const ovRes = await stockGetOverview();
        if (ovRes?.success && ovRes.overview) setStockOverview(ovRes.overview);
      } catch {}

      // 3. أرصدة المخازن
      try {
        const balRes = await stockGetBalances({ limit: 40 });
        if (balRes?.success && Array.isArray(balRes.balances)) setStockBalances(balRes.balances);
      } catch {}

      // 4. تحويلات البضاعة بين الفروع
      try {
        const trfRes = await stockGetTransfers({ limit: 30 });
        if (trfRes?.success && Array.isArray(trfRes.transfers)) setStockTransfers(trfRes.transfers);
      } catch {}

      // 5. التشغيلات والصلاحيات
      try {
        const bRes = await stockGetBatches();
        if (bRes?.success && Array.isArray(bRes.batches)) setAllBatches(bRes.batches);
      } catch {}

      // 6. سياسات ومطالبات التأمين
      try {
        const pRes = await stockGetInsurancePolicies();
        if (pRes?.success && Array.isArray(pRes.policies)) setInsurancePolicies(pRes.policies);
      } catch {}

      try {
        const cRes = await stockGetInsuranceClaimsSummary();
        if (cRes?.success && cRes.summary) setInsuranceClaimsSummary(cRes.summary);
      } catch {}

    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && isAuthenticated) {
      loadMasterData();
    }
  }, [isOpen, isAuthenticated]);

  // إحصائيات مجمعة
  const totalSalesToday = useMemo(() => {
    const todayStr = new Date().toISOString().slice(0, 10);
    return posSalesData
      .filter((s) => (s.created_at || '').startsWith(todayStr))
      .reduce((sum, s) => sum + (parseFloat(s.total_amount) || 0), 0);
  }, [posSalesData]);

  const totalInvoicesToday = useMemo(() => {
    const todayStr = new Date().toISOString().slice(0, 10);
    return posSalesData.filter((s) => (s.created_at || '').startsWith(todayStr)).length;
  }, [posSalesData]);

  // تبديل تفعيل موديول التأمين
  const handleToggleInsurance = (val) => {
    setInsuranceModuleEnabled(val);
    setIsInsuranceEnabledState(val);
    showToast?.(val ? '✅ تم تفعيل موديول التأمين الصحي بنجاح' : '⚠️ تم إيقاف موديول التأمين الصحي');
  };

  // حظر / فك حظر تشغيلة معيبة
  const handleToggleQuarantine = async (batchId, currentQuarantine) => {
    try {
      await stockToggleBatchQuarantine(batchId, !currentQuarantine);
      showToast?.(!currentQuarantine ? '⛔ تم حظر التشغيلة رقابياً ومنع بيعها بنجاح' : '✅ تم فك الحظر عن التشغيلة');
      loadMasterData();
    } catch (e) {
      showToast?.(`فشل تغيير حالة الحظر: ${e.message}`, 'error');
    }
  };

  // حفظ سياسة تأمين جديدة
  const handleSavePolicy = async (e) => {
    e.preventDefault();
    if (!newPolicyForm.name || !newPolicyForm.code) {
      showToast?.('يرجى ملء اسم وكود جهة التأمين');
      return;
    }
    try {
      await stockSaveInsurancePolicy(newPolicyForm);
      showToast?.('✅ تم حفظ سياسة التأمين بنجاح');
      setIsAddingPolicy(false);
      setNewPolicyForm({ name: '', code: '', copay_percent: 15, max_claim_limit: '', notes: '' });
      loadMasterData();
    } catch (err) {
      showToast?.(`فشل الحفظ: ${err.message}`, 'error');
    }
  };

  if (!isOpen) return null;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 999999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(15, 23, 42, 0.55)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
        direction: 'rtl',
        padding: '16px',
        animation: 'posFadeIn 0.15s ease-out'
      }}
    >
      <div
        style={{
          width: '1360px',
          maxWidth: '98vw',
          height: '92vh',
          background: '#ffffff',
          borderRadius: '20px',
          border: '1.5px solid #cbd5e1',
          boxShadow: '0 25px 60px rgba(0, 0, 0, 0.35)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden'
        }}
      >
        {/* شريط الرأس المميز للمالك */}
        <div
          style={{
            padding: '14px 22px',
            background: 'linear-gradient(90deg, #042f2e 0%, #0f766e 100%)',
            color: '#ffffff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderBottom: '1px solid rgba(255, 255, 255, 0.15)'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div
              style={{
                width: '42px',
                height: '42px',
                borderRadius: '12px',
                background: 'rgba(255, 255, 255, 0.15)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#facc15'
              }}
            >
              <Crown size={24} />
            </div>
            <div>
              <div style={{ fontSize: '17px', fontWeight: 900, display: 'flex', alignItems: 'center', gap: '8px' }}>
                بوابة المالك التنفيذية الموحدة (PharmaOS Executive Command)
                <span style={{ fontSize: '11px', background: '#facc15', color: '#0f172a', padding: '2px 8px', borderRadius: '6px', fontWeight: 900 }}>
                  POS & Stock Unified
                </span>
              </div>
              <div style={{ fontSize: '12px', color: '#ccfbf1', marginTop: '2px' }}>
                الرقابة اللحظية الكاملة على مبيعات الفروع، حركات المخازن المركزية، الورديات، والتأمين الصحي
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <button
              type="button"
              onClick={loadMasterData}
              disabled={isLoading}
              style={{
                background: 'rgba(255, 255, 255, 0.15)',
                border: '1px solid rgba(255, 255, 255, 0.3)',
                color: '#ffffff',
                padding: '7px 14px',
                borderRadius: '8px',
                fontSize: '12px',
                fontWeight: 800,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px'
              }}
            >
              <RefreshCw size={14} className={isLoading ? 'pos-spin' : ''} />
              تحديث حي
            </button>
            <button
              type="button"
              onClick={onClose}
              style={{
                background: 'rgba(255, 255, 255, 0.15)',
                border: 'none',
                color: '#ffffff',
                padding: '6px',
                borderRadius: '8px',
                cursor: 'pointer'
              }}
            >
              <X size={20} />
            </button>
          </div>
        </div>

        {/* جسم النافذة: التحقق بالـ PIN أو المحتوى الكامل */}
        {!isAuthenticated ? (
          <div
            style={{
              flex: 1,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: '#f8fafc'
            }}
          >
            <form
              onSubmit={handleVerifyPin}
              style={{
                width: '380px',
                background: '#ffffff',
                padding: '28px',
                borderRadius: '16px',
                border: '1.5px solid #cbd5e1',
                boxShadow: '0 10px 25px rgba(0,0,0,0.08)',
                textAlign: 'center',
                display: 'flex',
                flexDirection: 'column',
                gap: '14px'
              }}
            >
              <div
                style={{
                  width: '54px',
                  height: '54px',
                  borderRadius: '16px',
                  background: '#f0fdfa',
                  border: '1.5px solid #a7f3d0',
                  color: '#0d9488',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  margin: '0 auto'
                }}
              >
                <Lock size={26} />
              </div>
              <div>
                <h3 style={{ margin: 0, fontSize: '17px', fontWeight: 900, color: '#0f172a' }}>توثيق هوية المالك</h3>
                <p style={{ margin: '4px 0 0', fontSize: '12.5px', color: '#64748b' }}>أدخل رمز الدخول السري (PIN) لمتابعة تقارير المنظومة</p>
              </div>

              <input
                type="password"
                placeholder="رمز الدخول السري (1511)"
                value={enteredPin}
                onChange={(e) => setEnteredPin(e.target.value)}
                autoFocus
                style={{
                  width: '100%',
                  padding: '12px',
                  fontSize: '18px',
                  fontWeight: 900,
                  textAlign: 'center',
                  borderRadius: '10px',
                  border: '2px solid #0d9488',
                  letterSpacing: '4px'
                }}
              />

              {authError && <div style={{ color: '#dc2626', fontSize: '12px', fontWeight: 800 }}>{authError}</div>}

              <button
                type="submit"
                style={{
                  width: '100%',
                  padding: '12px',
                  borderRadius: '10px',
                  background: '#0d9488',
                  color: '#ffffff',
                  border: 'none',
                  fontSize: '14px',
                  fontWeight: 900,
                  cursor: 'pointer'
                }}
              >
                دخول لوحة القيادة
              </button>
            </form>
          </div>
        ) : (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            {/* أشرطة التبويبات التنفيذية الخمسة */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                padding: '10px 18px',
                background: '#f8fafc',
                borderBottom: '1.5px solid #cbd5e1'
              }}
            >
              {[
                { id: 'kpi_overview', label: '📊 المؤشرات التنفيذية الشاملة', icon: TrendingUp },
                { id: 'pos_shifts', label: '💼 رقابة الورديات والدرج الأعمى', icon: Users },
                { id: 'stock_radar', label: '🏢 كشاف المخازن والتحويلات', icon: Building2 },
                { id: 'batch_quarantine', label: '⛔ رادار الحظر والتشغيلات المعيبة', icon: ShieldAlert },
                { id: 'insurance_hub', label: '🏥 مركز التأمين الصحي والتحمل', icon: ShieldCheck }
              ].map((tab) => {
                const isActive = activeTab === tab.id;
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    style={{
                      padding: '8px 14px',
                      borderRadius: '10px',
                      border: isActive ? '1.5px solid #0d9488' : '1px solid transparent',
                      background: isActive ? '#ffffff' : 'transparent',
                      color: isActive ? '#0f766e' : '#475569',
                      fontSize: '12.5px',
                      fontWeight: 800,
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '6px',
                      boxShadow: isActive ? '0 2px 6px rgba(0,0,0,0.04)' : 'none',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    <Icon size={16} />
                    {tab.label}
                  </button>
                );
              })}

              <div style={{ marginRight: 'auto', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => window.dispatchEvent(new CustomEvent('pos:open-discounts-hub'))}
                  style={{
                    padding: '7px 12px',
                    borderRadius: '9px',
                    border: '1.5px solid #cbd5e1',
                    background: '#ffffff',
                    color: '#0f172a',
                    fontSize: '12px',
                    fontWeight: 800,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    boxShadow: '0 2px 4px rgba(0,0,0,0.02)'
                  }}
                  title="فتح وحدة الخصومات، النسب المئوية، والبروموكود للمالك"
                >
                  <SlidersHorizontal size={14} color="#0d9488" />
                  <span>الخصومات والبروموكود</span>
                </button>
              </div>
            </div>

            {/* محتوى التبويب النشط */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '20px', background: '#f8fafc' }}>
              {/* 1. المؤشرات التنفيذية الشاملة */}
              {activeTab === 'kpi_overview' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
                  {/* بطاقات المؤشرات العلوية */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '14px' }}>
                    <div style={{ background: '#ffffff', padding: '16px', borderRadius: '14px', border: '1px solid #cbd5e1', boxShadow: '0 2px 4px rgba(0,0,0,0.02)' }}>
                      <div style={{ fontSize: '12px', color: '#64748b', fontWeight: 800 }}>مبيعات اليوم الإجمالية</div>
                      <div style={{ fontSize: '24px', fontWeight: 900, color: '#0d9488', marginTop: '4px' }}>
                        {totalSalesToday.toFixed(2)} <span style={{ fontSize: '13px' }}>ج</span>
                      </div>
                      <div style={{ fontSize: '11px', color: '#059669', marginTop: '4px' }}>
                        من إجمالي {totalInvoicesToday} فاتورة مسجلة
                      </div>
                    </div>

                    <div style={{ background: '#ffffff', padding: '16px', borderRadius: '14px', border: '1px solid #cbd5e1' }}>
                      <div style={{ fontSize: '12px', color: '#64748b', fontWeight: 800 }}>قيمة المخزون الحالي (تجزئة)</div>
                      <div style={{ fontSize: '24px', fontWeight: 900, color: '#2563eb', marginTop: '4px' }}>
                        {parseFloat(stockOverview?.total_public_value || 0).toLocaleString()} <span style={{ fontSize: '13px' }}>ج</span>
                      </div>
                      <div style={{ fontSize: '11px', color: '#475569', marginTop: '4px' }}>
                        كلفة الشراء: {parseFloat(stockOverview?.total_cost_value || 0).toLocaleString()} ج
                      </div>
                    </div>

                    <div style={{ background: '#ffffff', padding: '16px', borderRadius: '14px', border: '1px solid #cbd5e1' }}>
                      <div style={{ fontSize: '12px', color: '#64748b', fontWeight: 800 }}>الأصناف المسجلة (SKUs)</div>
                      <div style={{ fontSize: '24px', fontWeight: 900, color: '#0f172a', marginTop: '4px' }}>
                        {stockOverview?.total_skus || stockBalances.length}
                      </div>
                      <div style={{ fontSize: '11px', color: '#b45309', marginTop: '4px' }}>
                        {stockOverview?.low_stock_count || 0} صنف شارف على النفاد
                      </div>
                    </div>

                    <div style={{ background: '#ffffff', padding: '16px', borderRadius: '14px', border: '1px solid #cbd5e1' }}>
                      <div style={{ fontSize: '12px', color: '#64748b', fontWeight: 800 }}>مطالبات التأمين المستحقة</div>
                      <div style={{ fontSize: '24px', fontWeight: 900, color: '#7c3aed', marginTop: '4px' }}>
                        {parseFloat(insuranceClaimsSummary?.total_claims_receivable || 0).toFixed(2)} <span style={{ fontSize: '13px' }}>ج</span>
                      </div>
                      <div style={{ fontSize: '11px', color: '#6d28d9', marginTop: '4px' }}>
                        {insuranceClaimsSummary?.claims_count || 0} روشتة تأمينية معتمدة
                      </div>
                    </div>

                    <div style={{ background: '#ffffff', padding: '16px', borderRadius: '14px', border: '1px solid #cbd5e1' }}>
                      <div style={{ fontSize: '12px', color: '#64748b', fontWeight: 800 }}>شحنات بضاعة في الطريق</div>
                      <div style={{ fontSize: '24px', fontWeight: 900, color: '#d97706', marginTop: '4px' }}>
                        {stockTransfers.filter((t) => t.status === 'in_transit').length}
                      </div>
                      <div style={{ fontSize: '11px', color: '#b45309', marginTop: '4px' }}>
                        تحويلات بانتظار استلام الفروع
                      </div>
                    </div>
                  </div>

                  {/* جدول آخر حركات المبيعات اللحظية */}
                  <div style={{ background: '#ffffff', borderRadius: '14px', border: '1px solid #cbd5e1', padding: '16px' }}>
                    <div style={{ fontSize: '14px', fontWeight: 900, marginBottom: '12px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Receipt size={17} color="#0d9488" />
                      سجل آخر فواتير البيع الصادرة من نقاط البيع
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                        <thead>
                          <tr style={{ background: '#f8fafc', borderBottom: '2px solid #cbd5e1', textAlign: 'right' }}>
                            <th style={{ padding: '8px' }}>رقم الفاتورة</th>
                            <th style={{ padding: '8px' }}>الفرع</th>
                            <th style={{ padding: '8px' }}>الكاشير</th>
                            <th style={{ padding: '8px' }}>النوع</th>
                            <th style={{ padding: '8px' }}>الوسيلة</th>
                            <th style={{ padding: '8px' }}>الإجمالي</th>
                            <th style={{ padding: '8px' }}>الخصم</th>
                            <th style={{ padding: '8px' }}>الصافي</th>
                            <th style={{ padding: '8px' }}>التوقيت</th>
                          </tr>
                        </thead>
                        <tbody>
                          {posSalesData.slice(0, 15).map((sale) => (
                            <tr key={sale.id || sale.invoice_number} style={{ borderBottom: '1px solid #e2e8f0' }}>
                              <td style={{ padding: '8px', fontWeight: 800 }}>{sale.invoice_number}</td>
                              <td style={{ padding: '8px' }}>{sale.branch_name || sale.branch_id}</td>
                              <td style={{ padding: '8px' }}>{sale.cashier_name || sale.employee_name || 'الكاشير'}</td>
                              <td style={{ padding: '8px' }}>
                                <span style={{ padding: '2px 6px', borderRadius: '4px', background: '#f1f5f9', fontWeight: 800 }}>
                                  {sale.invoice_type || 'otc'}
                                </span>
                              </td>
                              <td style={{ padding: '8px' }}>{sale.payment_method}</td>
                              <td style={{ padding: '8px' }}>{(parseFloat(sale.total_amount) + parseFloat(sale.discount_amount || 0)).toFixed(2)} ج</td>
                              <td style={{ padding: '8px', color: '#dc2626' }}>{parseFloat(sale.discount_amount || 0).toFixed(2)} ج</td>
                              <td style={{ padding: '8px', fontWeight: 900, color: '#059669' }}>{parseFloat(sale.total_amount || 0).toFixed(2)} ج</td>
                              <td style={{ padding: '8px', color: '#64748b' }}>{(sale.created_at || '').slice(11, 16)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {/* 2. رقابة الورديات والدرج الأعمى */}
              {activeTab === 'pos_shifts' && (
                <div style={{ background: '#ffffff', borderRadius: '14px', border: '1px solid #cbd5e1', padding: '16px' }}>
                  <div style={{ fontSize: '14px', fontWeight: 900, marginBottom: '12px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Users size={17} color="#0d9488" />
                    سجل تقفيل الورديات والجرد الأعمى للدرج (Shift Drawer Variances)
                  </div>
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                      <thead>
                        <tr style={{ background: '#f8fafc', borderBottom: '2px solid #cbd5e1', textAlign: 'right' }}>
                          <th style={{ padding: '8px' }}>الفرع</th>
                          <th style={{ padding: '8px' }}>الكاشير</th>
                          <th style={{ padding: '8px' }}>وقت الإغلاق</th>
                          <th style={{ padding: '8px' }}>العهدة الافتتاحية</th>
                          <th style={{ padding: '8px' }}>مبيعات كاش</th>
                          <th style={{ padding: '8px' }}>مبيعات فيزا</th>
                          <th style={{ padding: '8px' }}>مطالبات التأمين</th>
                          <th style={{ padding: '8px' }}>المتوقع بالدرج</th>
                          <th style={{ padding: '8px' }}>الفعلي بعد الجرد</th>
                          <th style={{ padding: '8px' }}>الفارق (عجز / زيادة)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {closedShifts.map((shift, idx) => {
                          const v = parseFloat(shift.variance || 0);
                          return (
                            <tr key={shift.id || idx} style={{ borderBottom: '1px solid #e2e8f0' }}>
                              <td style={{ padding: '8px', fontWeight: 800 }}>{shift.branchName || shift.branchId}</td>
                              <td style={{ padding: '8px' }}>{shift.cashierName || 'الصيدلي'}</td>
                              <td style={{ padding: '8px', color: '#64748b' }}>{(shift.endTime || '').slice(0, 16).replace('T', ' ')}</td>
                              <td style={{ padding: '8px' }}>{parseFloat(shift.openingCash || 0).toFixed(2)} ج</td>
                              <td style={{ padding: '8px', color: '#0d9488', fontWeight: 800 }}>{parseFloat(shift.cashSales || 0).toFixed(2)} ج</td>
                              <td style={{ padding: '8px' }}>{parseFloat(shift.visaSales || 0).toFixed(2)} ج</td>
                              <td style={{ padding: '8px', color: '#2563eb' }}>{parseFloat(shift.insuranceClaimsTotal || 0).toFixed(2)} ج</td>
                              <td style={{ padding: '8px', fontWeight: 800 }}>{parseFloat(shift.expectedCash || 0).toFixed(2)} ج</td>
                              <td style={{ padding: '8px', fontWeight: 900 }}>{parseFloat(shift.physicalCash || 0).toFixed(2)} ج</td>
                              <td style={{ padding: '8px' }}>
                                <span
                                  style={{
                                    padding: '2px 8px',
                                    borderRadius: '6px',
                                    fontSize: '11px',
                                    fontWeight: 900,
                                    background: Math.abs(v) < 0.01 ? '#f0fdf4' : v < 0 ? '#fef2f2' : '#fefce8',
                                    color: Math.abs(v) < 0.01 ? '#15803d' : v < 0 ? '#b91c1c' : '#a16207',
                                    border: `1px solid ${Math.abs(v) < 0.01 ? '#bbf7d0' : v < 0 ? '#fecaca' : '#fef08a'}`
                                  }}
                                >
                                  {Math.abs(v) < 0.01 ? 'مطابق تماماً 🎯' : `${v > 0 ? '+' : ''}${v.toFixed(2)} ج`}
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* 3. كشاف المخازن والتحويلات */}
              {activeTab === 'stock_radar' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                  {/* شحنات الطريق */}
                  <div style={{ background: '#ffffff', borderRadius: '14px', border: '1px solid #cbd5e1', padding: '16px' }}>
                    <div style={{ fontSize: '14px', fontWeight: 900, marginBottom: '10px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Truck size={17} color="#d97706" />
                      شحنات البضاعة الجارية بين المخزن المركزي والفروع (In-Transit)
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                        <thead>
                          <tr style={{ background: '#f8fafc', borderBottom: '2px solid #cbd5e1', textAlign: 'right' }}>
                            <th style={{ padding: '8px' }}>رقم التحويل</th>
                            <th style={{ padding: '8px' }}>المخزن المصدر</th>
                            <th style={{ padding: '8px' }}>الفرع المستلم</th>
                            <th style={{ padding: '8px' }}>كود التأكيد</th>
                            <th style={{ padding: '8px' }}>الحالة</th>
                            <th style={{ padding: '8px' }}>تاريخ الصرف</th>
                          </tr>
                        </thead>
                        <tbody>
                          {stockTransfers.map((t) => (
                            <tr key={t.id} style={{ borderBottom: '1px solid #e2e8f0' }}>
                              <td style={{ padding: '8px', fontWeight: 800 }}>{t.transfer_number}</td>
                              <td style={{ padding: '8px' }}>{t.source_location_name || t.source_location_id}</td>
                              <td style={{ padding: '8px' }}>{t.destination_location_name || t.destination_location_id}</td>
                              <td style={{ padding: '8px', fontFamily: 'monospace', fontWeight: 900, color: '#0d9488' }}>
                                {t.verification_code || '---'}
                              </td>
                              <td style={{ padding: '8px' }}>
                                <span
                                  style={{
                                    padding: '2px 8px',
                                    borderRadius: '6px',
                                    fontSize: '11px',
                                    fontWeight: 800,
                                    background: t.status === 'in_transit' ? '#fffbeb' : '#f0fdf4',
                                    color: t.status === 'in_transit' ? '#b45309' : '#15803d',
                                    border: `1px solid ${t.status === 'in_transit' ? '#fde68a' : '#bbf7d0'}`
                                  }}
                                >
                                  {t.status === 'in_transit' ? '🚚 في الطريق' : '✅ تم الاستلام'}
                                </span>
                              </td>
                              <td style={{ padding: '8px', color: '#64748b' }}>{(t.created_at || '').slice(0, 10)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {/* 4. رادار الحظر والتشغيلات المعيبة */}
              {activeTab === 'batch_quarantine' && (
                <div style={{ background: '#ffffff', borderRadius: '14px', border: '1px solid #cbd5e1', padding: '16px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                    <div>
                      <div style={{ fontSize: '15px', fontWeight: 900, color: '#991b1b', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <ShieldAlert size={18} />
                        رادار الحظر والمنشورات الرقابية للتشغيلات (Batch Recalls & Quarantine)
                      </div>
                      <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>
                        تجميد بيع أي تشغيلة معيبة في جميع شاشات نقاط البيع فورياً وبشكل صارم لحماية الصيدلية
                      </div>
                    </div>
                  </div>

                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                      <thead>
                        <tr style={{ background: '#f8fafc', borderBottom: '2px solid #cbd5e1', textAlign: 'right' }}>
                          <th style={{ padding: '8px' }}>الصنف الدوائي</th>
                          <th style={{ padding: '8px' }}>رقم التشغيلة</th>
                          <th style={{ padding: '8px' }}>تاريخ الصلاحية</th>
                          <th style={{ padding: '8px' }}>الرصيد الكلي</th>
                          <th style={{ padding: '8px' }}>سعر الجمهور</th>
                          <th style={{ padding: '8px' }}>الحالة الرقابية</th>
                          <th style={{ padding: '8px' }}>الإجراء الفوري</th>
                        </tr>
                      </thead>
                      <tbody>
                        {allBatches.slice(0, 30).map((b) => {
                          const isQuarantined = Boolean(b.is_quarantined);
                          return (
                            <tr key={b.id} style={{ borderBottom: '1px solid #e2e8f0', background: isQuarantined ? '#fef2f2' : undefined }}>
                              <td style={{ padding: '8px', fontWeight: 800 }}>{b.trade_name_ar || b.trade_name_en}</td>
                              <td style={{ padding: '8px', fontFamily: 'monospace', fontWeight: 900 }}>{b.batch_number}</td>
                              <td style={{ padding: '8px', color: '#475569' }}>{b.expiry_date}</td>
                              <td style={{ padding: '8px', fontWeight: 800 }}>{b.total_stock_on_hand || 0}</td>
                              <td style={{ padding: '8px' }}>{parseFloat(b.public_price || 0).toFixed(2)} ج</td>
                              <td style={{ padding: '8px' }}>
                                <span
                                  style={{
                                    padding: '2px 8px',
                                    borderRadius: '6px',
                                    fontSize: '11px',
                                    fontWeight: 900,
                                    background: isQuarantined ? '#fee2e2' : '#dcfce7',
                                    color: isQuarantined ? '#991b1b' : '#15803d',
                                    border: `1px solid ${isQuarantined ? '#fca5a5' : '#86efac'}`
                                  }}
                                >
                                  {isQuarantined ? '⛔ محظورة رقابياً' : '🟢 سارية للبيع'}
                                </span>
                              </td>
                              <td style={{ padding: '8px' }}>
                                <button
                                  type="button"
                                  onClick={() => handleToggleQuarantine(b.id, isQuarantined)}
                                  style={{
                                    padding: '4px 10px',
                                    borderRadius: '6px',
                                    border: 'none',
                                    background: isQuarantined ? '#059669' : '#dc2626',
                                    color: '#ffffff',
                                    fontSize: '11px',
                                    fontWeight: 800,
                                    cursor: 'pointer'
                                  }}
                                >
                                  {isQuarantined ? 'فك الحظر' : 'حظر التشغيلة ⛔'}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* 5. مركز التأمين الصحي والتحمل */}
              {activeTab === 'insurance_hub' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                  {/* شريط التبديل الرئيسي */}
                  <div
                    style={{
                      background: '#ffffff',
                      borderRadius: '14px',
                      border: '1px solid #cbd5e1',
                      padding: '16px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between'
                    }}
                  >
                    <div>
                      <div style={{ fontSize: '15px', fontWeight: 900, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <ShieldCheck size={18} color="#0d9488" />
                        المفتاح الرئيسي لموديول التأمين الصحي (Master Toggle)
                      </div>
                      <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>
                        التحكم في إتاحة أو حجب خيارات التأمين الصحي والروشتات التعاقدية على شاشات نقاط البيع
                      </div>
                    </div>

                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontWeight: 900, fontSize: '13px' }}>
                      <input
                        type="checkbox"
                        checked={isInsuranceEnabled}
                        onChange={(e) => handleToggleInsurance(e.target.checked)}
                        style={{ width: '20px', height: '20px', accentColor: '#0d9488' }}
                      />
                      {isInsuranceEnabled ? 'الموديول مفعل شغال 🟢' : 'الموديول متوقف 🔴'}
                    </label>
                  </div>

                  {/* سياسات التأمين الحالية */}
                  <div style={{ background: '#ffffff', borderRadius: '14px', border: '1px solid #cbd5e1', padding: '16px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                      <div style={{ fontSize: '14px', fontWeight: 900, color: '#0f172a' }}>
                        جهات وسياسات التأمين المعتمدة ({insurancePolicies.length})
                      </div>
                      <button
                        type="button"
                        onClick={() => setIsAddingPolicy(true)}
                        style={{
                          padding: '6px 14px',
                          borderRadius: '8px',
                          background: '#0d9488',
                          color: '#ffffff',
                          border: 'none',
                          fontSize: '12px',
                          fontWeight: 800,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '4px'
                        }}
                      >
                        <Plus size={14} />
                        إضافة جهة تأمين جديدة
                      </button>
                    </div>

                    {isAddingPolicy && (
                      <form
                        onSubmit={handleSavePolicy}
                        style={{
                          background: '#f8fafc',
                          padding: '14px',
                          borderRadius: '10px',
                          border: '1.5px dashed #cbd5e1',
                          marginBottom: '14px',
                          display: 'grid',
                          gridTemplateColumns: 'repeat(4, 1fr) auto',
                          gap: '10px',
                          alignItems: 'end'
                        }}
                      >
                        <div>
                          <label style={{ fontSize: '11px', fontWeight: 800, color: '#475569', display: 'block', marginBottom: '3px' }}>اسم الجهة / النقابة:</label>
                          <input
                            type="text"
                            placeholder="مثال: نقابة المعلمين"
                            value={newPolicyForm.name}
                            onChange={(e) => setNewPolicyForm({ ...newPolicyForm, name: e.target.value })}
                            style={{ width: '100%', padding: '6px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px' }}
                            required
                          />
                        </div>
                        <div>
                          <label style={{ fontSize: '11px', fontWeight: 800, color: '#475569', display: 'block', marginBottom: '3px' }}>كود السياسة:</label>
                          <input
                            type="text"
                            placeholder="مثال: TEACH-SYND"
                            value={newPolicyForm.code}
                            onChange={(e) => setNewPolicyForm({ ...newPolicyForm, code: e.target.value })}
                            style={{ width: '100%', padding: '6px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px' }}
                            required
                          />
                        </div>
                        <div>
                          <label style={{ fontSize: '11px', fontWeight: 800, color: '#475569', display: 'block', marginBottom: '3px' }}>نسبة تحمل المريض (%):</label>
                          <input
                            type="number"
                            min="0"
                            max="100"
                            value={newPolicyForm.copay_percent}
                            onChange={(e) => setNewPolicyForm({ ...newPolicyForm, copay_percent: e.target.value })}
                            style={{ width: '100%', padding: '6px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px' }}
                            required
                          />
                        </div>
                        <div>
                          <label style={{ fontSize: '11px', fontWeight: 800, color: '#475569', display: 'block', marginBottom: '3px' }}>السقف الأقصى (اختياري):</label>
                          <input
                            type="number"
                            placeholder="بدون حد أقصى"
                            value={newPolicyForm.max_claim_limit}
                            onChange={(e) => setNewPolicyForm({ ...newPolicyForm, max_claim_limit: e.target.value })}
                            style={{ width: '100%', padding: '6px 10px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '12px' }}
                          />
                        </div>
                        <div style={{ display: 'flex', gap: '6px' }}>
                          <button
                            type="submit"
                            style={{ padding: '7px 14px', borderRadius: '6px', background: '#059669', color: '#ffffff', border: 'none', fontWeight: 900, fontSize: '12px', cursor: 'pointer' }}
                          >
                            حفظ
                          </button>
                          <button
                            type="button"
                            onClick={() => setIsAddingPolicy(false)}
                            style={{ padding: '7px 10px', borderRadius: '6px', background: '#e2e8f0', color: '#475569', border: 'none', fontWeight: 800, fontSize: '12px', cursor: 'pointer' }}
                          >
                            إلغاء
                          </button>
                        </div>
                      </form>
                    )}

                    <div style={{ overflowX: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                        <thead>
                          <tr style={{ background: '#f8fafc', borderBottom: '2px solid #cbd5e1', textAlign: 'right' }}>
                            <th style={{ padding: '8px' }}>جهة التأمين</th>
                            <th style={{ padding: '8px' }}>الكود</th>
                            <th style={{ padding: '8px' }}>نسبة تحمل المريض</th>
                            <th style={{ padding: '8px' }}>نسبة تغطية التأمين</th>
                            <th style={{ padding: '8px' }}>السقف الأقصى</th>
                            <th style={{ padding: '8px' }}>الحالة</th>
                          </tr>
                        </thead>
                        <tbody>
                          {insurancePolicies.map((pol) => (
                            <tr key={pol.id} style={{ borderBottom: '1px solid #e2e8f0' }}>
                              <td style={{ padding: '8px', fontWeight: 800 }}>{pol.name}</td>
                              <td style={{ padding: '8px', fontFamily: 'monospace', color: '#0f766e', fontWeight: 800 }}>{pol.code}</td>
                              <td style={{ padding: '8px', fontWeight: 900, color: '#b45309' }}>{pol.copay_percent}%</td>
                              <td style={{ padding: '8px', fontWeight: 900, color: '#059669' }}>{(100 - pol.copay_percent)}%</td>
                              <td style={{ padding: '8px' }}>{pol.max_claim_limit ? `${pol.max_claim_limit} ج` : 'مفتوح'}</td>
                              <td style={{ padding: '8px' }}>
                                <span style={{ padding: '2px 8px', borderRadius: '6px', background: '#dcfce7', color: '#15803d', fontWeight: 800, fontSize: '11px' }}>
                                  نشط
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
