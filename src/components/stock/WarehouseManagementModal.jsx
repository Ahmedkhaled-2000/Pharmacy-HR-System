import React, { useState } from 'react';
import {
  Warehouse,
  Plus,
  Search,
  Building2,
  CheckCircle2,
  AlertTriangle,
  X,
  Edit2,
  Save,
  Check,
  RefreshCw,
  Layers,
  DollarSign,
  Tag,
  ShieldAlert
} from 'lucide-react';
import {
  stockCreateSubWarehouse,
  stockSaveLocation,
  stockUpdateLocation
} from '../../utils/stockApiClient';

export default function WarehouseManagementModal({
  isOpen,
  onClose,
  locations = [],
  branches = [],
  onReloadLocations,
  showToast = () => {}
}) {
  const [activeTab, setActiveTab] = useState('list'); // 'list' | 'new_sub' | 'new_main'
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedBranchFilter, setSelectedBranchFilter] = useState('all');
  const [isSubmitting, setIsSubmitting] = useState(false);

  // حالة نموذج المخزن الفرعي
  const [subForm, setSubForm] = useState({
    branch_id: '',
    name_ar: '',
    code: '',
    sub_warehouse_type: 'general',
    manager_name: '',
    allow_negative_stock: false
  });

  // حالة نموذج المستودع الرئيسي
  const [mainForm, setMainForm] = useState({
    code: '',
    name_ar: '',
    location_type: 'central_warehouse',
    manager_name: '',
    allow_negative_stock: false
  });

  // حالة تعديل مخزن فرعي
  const [editingLocId, setEditingLocId] = useState(null);
  const [editingName, setEditingName] = useState('');
  const [editingManager, setEditingManager] = useState('');

  if (!isOpen) return null;

  // استخراج الفروع المتاحة
  const branchList = branches.length > 0
    ? branches
    : locations.filter(l => l.branch_id && !l.is_sub_warehouse).map(l => ({ id: l.branch_id, name: l.branch_name || l.name_ar }));

  // فلترة المواقع والمستودعات
  const filteredLocations = locations.filter(loc => {
    if (selectedBranchFilter !== 'all') {
      if (loc.branch_id !== selectedBranchFilter && loc.id !== selectedBranchFilter) return false;
    }
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    const name = (loc.name_ar || loc.name || '').toLowerCase();
    const code = (loc.code || '').toLowerCase();
    const branch = (loc.branch_name || '').toLowerCase();
    return name.includes(q) || code.includes(q) || branch.includes(q);
  });

  // معالجة حفظ المخزن الفرعي
  const handleSaveSubWarehouse = async (e) => {
    e.preventDefault();
    if (!subForm.name_ar.trim() || !subForm.branch_id) {
      showToast?.('يرجى اختيار الفرع وإدخال اسم المخزن الفرعي', 'warning');
      return;
    }

    try {
      setIsSubmitting(true);
      const res = await stockCreateSubWarehouse({
        ...subForm,
        code: subForm.code.trim() || `SUB-${Date.now().toString().slice(-6)}`
      });

      if (res?.success) {
        showToast?.(`تم إنشاء المخزن الفرعي "${subForm.name_ar}" وربطه بالفرع والـ POS بنجاح`, 'success');
        setSubForm({
          branch_id: '',
          name_ar: '',
          code: '',
          sub_warehouse_type: 'general',
          manager_name: '',
          allow_negative_stock: false
        });
        setActiveTab('list');
        onReloadLocations?.();
      } else {
        showToast?.(res?.error || 'فشل إنشاء المخزن الفرعي', 'error');
      }
    } catch (err) {
      showToast?.(err.message || 'حدث خطأ أثناء حفظ المخزن الفرعي', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  // معالجة حفظ المستودع الرئيسي
  const handleSaveMainWarehouse = async (e) => {
    e.preventDefault();
    if (!mainForm.name_ar.trim() || !mainForm.code.trim()) {
      showToast?.('الكود واسم المستودع حقول إلزامية', 'warning');
      return;
    }

    try {
      setIsSubmitting(true);
      const res = await stockSaveLocation(mainForm);
      if (res?.success) {
        showToast?.('تم إنشاء المستودع بنجاح', 'success');
        setMainForm({
          code: '',
          name_ar: '',
          location_type: 'central_warehouse',
          manager_name: '',
          allow_negative_stock: false
        });
        setActiveTab('list');
        onReloadLocations?.();
      } else {
        showToast?.(res?.error || 'فشل حفظ المستودع', 'error');
      }
    } catch (err) {
      showToast?.(err.message || 'حدث خطأ أثناء حفظ المستودع', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  // معالجة تعديل اسم المخزن
  const handleStartEdit = (loc) => {
    setEditingLocId(loc.id);
    setEditingName(loc.name_ar || loc.name || '');
    setEditingManager(loc.manager_name || '');
  };

  const handleSaveEdit = async (locId) => {
    try {
      const res = await stockUpdateLocation(locId, {
        name_ar: editingName,
        manager_name: editingManager
      });
      if (res?.success) {
        showToast?.('تم تحديث بيانات المخزن بنجاح', 'success');
        setEditingLocId(null);
        onReloadLocations?.();
      } else {
        showToast?.(res?.error || 'فشل تحديث البيانات', 'error');
      }
    } catch (err) {
      showToast?.(err.message || 'تعذر حفظ التعديلات', 'error');
    }
  };

  return (
    <div className="stock-modal-overlay">
      <div className="stock-modal-card" style={{ maxWidth: '920px', maxHeight: '90vh' }}>
        {/* رأس المودال */}
        <div className="stock-modal-header" style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{ background: '#e0f2fe', padding: '6px', borderRadius: '8px' }}>
              <Warehouse size={20} color="#0284c7" />
            </div>
            <div>
              <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 800 }}>
                دليل المستودعات وإدارة المخازن الفرعية للفروع
              </h3>
              <p style={{ margin: 0, fontSize: '12px', color: '#64748b' }}>
                تسمية ومتابعة المخازن الفرعية لكل فرع (ثلاجة، تجميل، طوارئ) لتظهر في كشاف المخزون والـ POS
              </p>
            </div>
          </div>
          <button
            type="button"
            className="stock-modal-close-btn"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>

        {/* أزرار التبويب العلوية */}
        <div style={{ display: 'flex', borderBottom: '1px solid #e2e8f0', background: '#f1f5f9', padding: '6px 16px', gap: '8px' }}>
          <button
            type="button"
            className={`stock-ribbon-tab-btn ${activeTab === 'list' ? 'active' : ''}`}
            onClick={() => setActiveTab('list')}
            style={{ borderRadius: '6px', padding: '6px 14px' }}
          >
            <Warehouse size={15} />
            <span>كافة المستودعات والمخازن ({locations.length})</span>
          </button>

          <button
            type="button"
            className={`stock-ribbon-tab-btn ${activeTab === 'new_sub' ? 'active' : ''}`}
            onClick={() => setActiveTab('new_sub')}
            style={{ borderRadius: '6px', padding: '6px 14px' }}
          >
            <Plus size={15} color="#10b981" />
            <span>+ إضافة مخزن فرعي لفرع</span>
          </button>

          <button
            type="button"
            className={`stock-ribbon-tab-btn ${activeTab === 'new_main' ? 'active' : ''}`}
            onClick={() => setActiveTab('new_main')}
            style={{ borderRadius: '6px', padding: '6px 14px' }}
          >
            <Plus size={15} color="#0284c7" />
            <span>+ إضافة مستودع مركزي جديد</span>
          </button>
        </div>

        {/* محتوى المودال */}
        <div className="stock-modal-body" style={{ padding: '16px', overflowY: 'auto' }}>
          {/* 1. تبويب القائمة والمتابعة */}
          {activeTab === 'list' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {/* شريط الفلترة والبحث */}
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
                <div style={{ position: 'relative', flex: 1, minWidth: '220px' }}>
                  <Search size={15} style={{ position: 'absolute', right: '10px', top: '10px', color: '#94a3b8' }} />
                  <input
                    type="text"
                    className="stock-form-input"
                    placeholder="بحث باسم المستودع، الكود، أو الفرع..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    style={{ paddingRight: '32px', width: '100%' }}
                  />
                </div>

                <select
                  className="stock-form-select"
                  value={selectedBranchFilter}
                  onChange={(e) => setSelectedBranchFilter(e.target.value)}
                  style={{ width: '180px' }}
                >
                  <option value="all">كافة الفروع والمستودعات</option>
                  {branchList.map(b => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>

                <button
                  type="button"
                  className="stock-quick-action-btn outline"
                  onClick={onReloadLocations}
                  title="تحديث البيانات الحية"
                >
                  <RefreshCw size={13} />
                  <span>تحديث</span>
                </button>
              </div>

              {/* جدول المستودعات والمخازن الفرعية */}
              <div className="stock-table-container" style={{ border: '1px solid #e2e8f0', borderRadius: '8px' }}>
                <table className="stock-data-table" style={{ width: '100%', fontSize: '13px' }}>
                  <thead>
                    <tr>
                      <th style={{ width: '110px' }}>كود المخزن</th>
                      <th>اسم المستودع / المخزن الفرعي</th>
                      <th style={{ width: '130px' }}>الفرع التابع له</th>
                      <th style={{ width: '110px' }}>نوع المخزن</th>
                      <th style={{ width: '80px', textAlign: 'center' }}>الأصناف</th>
                      <th style={{ width: '90px', textAlign: 'center' }}>إجمالي القطع</th>
                      <th style={{ width: '110px' }}>المسؤول</th>
                      <th style={{ width: '70px', textAlign: 'center' }}>إجراء</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredLocations.map(loc => {
                      const isSub = Boolean(loc.is_sub_warehouse);
                      const isEditing = editingLocId === loc.id;
                      return (
                        <tr key={loc.id} style={isSub ? { background: '#f8fafc' } : {}}>
                          <td>
                            <code style={{ fontSize: '11px', background: '#e2e8f0', padding: '2px 6px', borderRadius: '4px', fontWeight: 700 }}>
                              {loc.code}
                            </code>
                          </td>
                          <td>
                            {isEditing ? (
                              <input
                                type="text"
                                className="stock-form-input"
                                value={editingName}
                                onChange={(e) => setEditingName(e.target.value)}
                                style={{ width: '100%', padding: '4px 8px', fontSize: '12px' }}
                              />
                            ) : (
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                {isSub && <span style={{ color: '#0284c7' }}>↳</span>}
                                <strong style={{ color: isSub ? '#0369a1' : '#0f172a' }}>
                                  {loc.name_ar || loc.name}
                                </strong>
                                {loc.is_central && (
                                  <span style={{ fontSize: '10px', background: '#e0f2fe', color: '#0284c7', padding: '1px 6px', borderRadius: '4px', fontWeight: 800 }}>
                                    مركزي رئيسي
                                  </span>
                                )}
                                {isSub && (
                                  <span style={{ fontSize: '10px', background: '#fef3c7', color: '#b45309', padding: '1px 6px', borderRadius: '4px', fontWeight: 800 }}>
                                    مخزن فرعي للفرع
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td style={{ color: '#64748b' }}>
                            {loc.branch_name || (loc.is_central ? 'المقر العام' : '—')}
                          </td>
                          <td>
                            {isSub ? (
                              <span style={{ fontSize: '11px', color: '#059669', fontWeight: 600 }}>
                                {loc.sub_warehouse_type === 'fridge' ? '❄️ ثلاجة ومحاليل' :
                                 loc.sub_warehouse_type === 'cosmetics' ? '💄 مستحضرات تجميل' :
                                 loc.sub_warehouse_type === 'quarantine' ? '🛡️ حجر مؤقت' : '📦 مخزن إضافي'}
                              </span>
                            ) : (
                              <span style={{ fontSize: '11px', color: '#64748b' }}>
                                {loc.location_type === 'central_warehouse' ? 'مستودع رئيسي' : 'مخزن صيدلية'}
                              </span>
                            )}
                          </td>
                          <td style={{ textAlign: 'center', fontWeight: 700 }}>
                            {loc.distinct_skus || 0}
                          </td>
                          <td style={{ textAlign: 'center', fontWeight: 700, color: '#0284c7' }}>
                            {loc.total_units || 0}
                          </td>
                          <td>
                            {isEditing ? (
                              <input
                                type="text"
                                className="stock-form-input"
                                value={editingManager}
                                onChange={(e) => setEditingManager(e.target.value)}
                                placeholder="اسم المسؤول"
                                style={{ width: '100%', padding: '4px 6px', fontSize: '11px' }}
                              />
                            ) : (
                              <span style={{ fontSize: '12px', color: '#64748b' }}>
                                {loc.manager_name || '—'}
                              </span>
                            )}
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            {isEditing ? (
                              <button
                                type="button"
                                className="stock-quick-action-btn primary"
                                onClick={() => handleSaveEdit(loc.id)}
                                style={{ padding: '3px 8px', fontSize: '11px' }}
                              >
                                <Check size={13} />
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleStartEdit(loc)}
                                style={{ background: 'transparent', border: 'none', color: '#64748b', cursor: 'pointer' }}
                                title="تعديل اسم أو بيانات المخزن"
                              >
                                <Edit2 size={14} />
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* 2. تبويب إضافة مخزن فرعي لفرع */}
          {activeTab === 'new_sub' && (
            <form onSubmit={handleSaveSubWarehouse} style={{ display: 'flex', flexDirection: 'column', gap: '16px', maxWidth: '640px', margin: '0 auto' }}>
              <div style={{ background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: '8px', padding: '12px 16px' }}>
                <h4 style={{ margin: '0 0 4px', fontSize: '14px', color: '#0369a1' }}>
                  🏢 إضافة وتسمية مخزن فرعي لفرع صيدلية
                </h4>
                <p style={{ margin: 0, fontSize: '12px', color: '#0284c7' }}>
                  يتم حفظ وتسمية هذا المخزن الفرعي بواسطة مدير المخازن المركزية، وسيظهر تلقائياً لصيادلة الفرع في شاشة الـ POS ورادار الأرصدة.
                </p>
              </div>

              <div>
                <label className="stock-form-label">الفرع التابع له المخزن الفرعي *</label>
                <select
                  className="stock-form-select"
                  value={subForm.branch_id}
                  onChange={(e) => setSubForm({ ...subForm, branch_id: e.target.value })}
                  required
                  style={{ width: '100%' }}
                >
                  <option value="">-- اختر الفرع المستهدف --</option>
                  {branchList.map(b => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="stock-form-label">اسم المخزن الفرعي (محدد من قبل مدير المخازن) *</label>
                <input
                  type="text"
                  className="stock-form-input"
                  placeholder="مثال: مخزن الثلاجة والمحاليل - فرع النصر، مخزن مستحضرات التجميل، المخزن العلوي..."
                  value={subForm.name_ar}
                  onChange={(e) => setSubForm({ ...subForm, name_ar: e.target.value })}
                  required
                  style={{ width: '100%' }}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label className="stock-form-label">كود المخزن الفرعي (اختياري)</label>
                  <input
                    type="text"
                    className="stock-form-input"
                    placeholder="مثال: SUB-NASR-FRIDGE"
                    value={subForm.code}
                    onChange={(e) => setSubForm({ ...subForm, code: e.target.value })}
                    style={{ width: '100%', direction: 'ltr' }}
                  />
                </div>

                <div>
                  <label className="stock-form-label">تصنيف / نوع المخزن الفرعي</label>
                  <select
                    className="stock-form-select"
                    value={subForm.sub_warehouse_type}
                    onChange={(e) => setSubForm({ ...subForm, sub_warehouse_type: e.target.value })}
                    style={{ width: '100%' }}
                  >
                    <option value="general">📦 مخزن بضاعة عام إضافي</option>
                    <option value="fridge">❄️ مخزن ثلاجة ومحاليل طبية</option>
                    <option value="cosmetics">💄 مخزن مستحضرات تجميل</option>
                    <option value="quarantine">🛡️ مخزن حجر تشغيلات وتوالف</option>
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label className="stock-form-label">اسم الصيدلي / مسؤول المخزن الفرعي</label>
                  <input
                    type="text"
                    className="stock-form-input"
                    placeholder="اسم المسؤول بالفرع"
                    value={subForm.manager_name}
                    onChange={(e) => setSubForm({ ...subForm, manager_name: e.target.value })}
                    style={{ width: '100%' }}
                  />
                </div>

                <div style={{ display: 'flex', alignItems: 'center', marginTop: '24px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '13px' }}>
                    <input
                      type="checkbox"
                      checked={subForm.allow_negative_stock}
                      onChange={(e) => setSubForm({ ...subForm, allow_negative_stock: e.target.checked })}
                    />
                    <span>السماح بالأرصدة السالبة المؤقتة عند انقطاع النت</span>
                  </label>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '12px' }}>
                <button
                  type="button"
                  className="stock-quick-action-btn outline"
                  onClick={() => setActiveTab('list')}
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="stock-quick-action-btn primary"
                  disabled={isSubmitting}
                  style={{ padding: '8px 24px', fontWeight: 800 }}
                >
                  {isSubmitting ? 'جاري الحفظ...' : 'حفظ واعتماد المخزن الفرعي للفرع'}
                </button>
              </div>
            </form>
          )}

          {/* 3. تبويب إضافة مستودع رئيسي */}
          {activeTab === 'new_main' && (
            <form onSubmit={handleSaveMainWarehouse} style={{ display: 'flex', flexDirection: 'column', gap: '16px', maxWidth: '640px', margin: '0 auto' }}>
              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '12px 16px' }}>
                <h4 style={{ margin: '0 0 4px', fontSize: '14px', color: '#0f172a' }}>
                  🏛️ إضافة مستودع رئيسي مركزي جديد
                </h4>
                <p style={{ margin: 0, fontSize: '12px', color: '#64748b' }}>
                  إضافة مستودع مركزي إضافي لاستقبال شحنات الموردين الكبرى وتوزيعها على الفروع.
                </p>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: '12px' }}>
                <div>
                  <label className="stock-form-label">كود المستودع *</label>
                  <input
                    type="text"
                    className="stock-form-input"
                    placeholder="مثال: WH-CENTRAL-2"
                    value={mainForm.code}
                    onChange={(e) => setMainForm({ ...mainForm, code: e.target.value })}
                    required
                    style={{ width: '100%', direction: 'ltr' }}
                  />
                </div>

                <div>
                  <label className="stock-form-label">اسم المستودع المركزي *</label>
                  <input
                    type="text"
                    className="stock-form-input"
                    placeholder="مثال: المستودع المركزي الإقليمي - الجيزة"
                    value={mainForm.name_ar}
                    onChange={(e) => setMainForm({ ...mainForm, name_ar: e.target.value })}
                    required
                    style={{ width: '100%' }}
                  />
                </div>
              </div>

              <div>
                <label className="stock-form-label">اسم مدير المستودع</label>
                <input
                  type="text"
                  className="stock-form-input"
                  placeholder="اسم المسؤول"
                  value={mainForm.manager_name}
                  onChange={(e) => setMainForm({ ...mainForm, manager_name: e.target.value })}
                  style={{ width: '100%' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '12px' }}>
                <button
                  type="button"
                  className="stock-quick-action-btn outline"
                  onClick={() => setActiveTab('list')}
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  className="stock-quick-action-btn primary"
                  disabled={isSubmitting}
                  style={{ padding: '8px 24px', fontWeight: 800 }}
                >
                  {isSubmitting ? 'جاري الحفظ...' : 'حفظ المستودع المركزي'}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* تذييل المودال */}
        <div className="stock-modal-footer">
          <button
            type="button"
            className="stock-quick-action-btn outline"
            onClick={onClose}
          >
            إغلاق
          </button>
        </div>
      </div>
    </div>
  );
}

