import React from 'react';

/**
 * 🦴 مكتبة هياكل التحميل الاحترافية (PharmaOS Skeleton Loaders)
 * توفر مظهراً بصرياً مطابقاً لتخطيط الصفحات (Zero CLS) مع تسريع GPU للـ Shimmer
 */

export function SkeletonBlock({
  width = '100%',
  height = '16px',
  radius = '8px',
  className = '',
  style = {}
}) {
  return (
    <div
      aria-hidden="true"
      className={`pharma-skeleton ${className}`.trim()}
      style={{
        width,
        height,
        borderRadius: radius,
        ...style
      }}
    />
  );
}

export function PayrollTableSkeleton({ rows = 8 }) {
  return (
    <div className="table-responsive" aria-busy="true" aria-label="جاري تجهيز كشف الرواتب...">
      <table className="bylaws-table">
        <thead>
          <tr>
            <th>كود الموظف</th>
            <th>اسم الموظف</th>
            <th>ساعات العمل بالفترة</th>
            <th>المكافآت</th>
            <th>الخصومات والغيابات</th>
            <th>صافي المرتب المستحق للفترة</th>
            <th>العمليات والطباعة</th>
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }).map((_, idx) => (
            <tr key={idx}>
              <td>
                <SkeletonBlock width="52px" height="18px" radius="6px" />
              </td>
              <td>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <SkeletonBlock width={idx % 2 === 0 ? '150px' : '125px'} height="16px" radius="6px" />
                  <SkeletonBlock width="110px" height="20px" radius="6px" />
                </div>
              </td>
              <td>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <SkeletonBlock width="95px" height="16px" radius="6px" />
                  <SkeletonBlock width="118px" height="12px" radius="5px" />
                </div>
              </td>
              <td>
                <SkeletonBlock width="72px" height="18px" radius="6px" />
              </td>
              <td>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <SkeletonBlock width="78px" height="18px" radius="6px" />
                  {idx % 3 === 0 && <SkeletonBlock width="96px" height="16px" radius="5px" />}
                </div>
              </td>
              <td>
                <SkeletonBlock width="105px" height="22px" radius="8px" />
              </td>
              <td>
                <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                  <SkeletonBlock width="96px" height="30px" radius="8px" />
                  <SkeletonBlock width="68px" height="30px" radius="8px" />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PayrollModuleSkeleton() {
  return (
    <div className="bylaws-card fade-in-page" style={{ direction: 'rtl' }} aria-busy="true">
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', flex: '1 1 280px' }}>
          <SkeletonBlock width="290px" height="26px" radius="8px" />
          <SkeletonBlock width="380px" height="14px" radius="6px" />
        </div>
        <SkeletonBlock width="190px" height="40px" radius="10px" />
      </div>

      {/* Period Cutoff Banner Skeleton */}
      <div
        style={{
          background: 'var(--surface-muted, #f1f5f9)',
          border: '1px solid var(--border, #e2e8f0)',
          padding: '18px 22px',
          borderRadius: '14px',
          marginBottom: '24px',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px'
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <SkeletonBlock width="260px" height="18px" radius="6px" />
            <SkeletonBlock width="320px" height="13px" radius="6px" />
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <SkeletonBlock width="130px" height="34px" radius="8px" />
            <SkeletonBlock width="150px" height="34px" radius="8px" />
          </div>
        </div>
        <SkeletonBlock width="100%" height="54px" radius="10px" />
      </div>

      {/* Filter & Search Toolbar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <SkeletonBlock width="220px" height="38px" radius="8px" />
          <SkeletonBlock width="160px" height="38px" radius="8px" />
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <SkeletonBlock width="75px" height="34px" radius="8px" />
          <SkeletonBlock width="145px" height="34px" radius="8px" />
          <SkeletonBlock width="75px" height="34px" radius="8px" />
        </div>
      </div>

      <PayrollTableSkeleton rows={8} />
    </div>
  );
}

export function DashboardSkeleton() {
  return (
    <div className="fade-in-page" style={{ direction: 'rtl', display: 'flex', flexDirection: 'column', gap: '20px' }} aria-busy="true">
      {/* Top KPI Grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px' }}>
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            style={{
              background: 'var(--surface, #fff)',
              border: '1px solid var(--border, #e2e8f0)',
              borderRadius: '16px',
              padding: '18px',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <SkeletonBlock width="110px" height="14px" radius="6px" />
              <SkeletonBlock width="34px" height="34px" radius="10px" />
            </div>
            <SkeletonBlock width="140px" height="28px" radius="8px" />
            <SkeletonBlock width="90px" height="12px" radius="6px" />
          </div>
        ))}
      </div>

      {/* Live Branches Header */}
      <div
        style={{
          background: 'var(--surface, #fff)',
          border: '1px solid var(--border, #e2e8f0)',
          borderRadius: '14px',
          padding: '14px 18px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '10px'
        }}
      >
        <SkeletonBlock width="280px" height="20px" radius="6px" />
        <div style={{ display: 'flex', gap: '10px' }}>
          <SkeletonBlock width="150px" height="32px" radius="8px" />
          <SkeletonBlock width="80px" height="32px" radius="99px" />
        </div>
      </div>

      {/* Live Branch Cards Grid */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '18px' }}>
        {Array.from({ length: 6 }).map((_, i) => (
          <div
            key={i}
            style={{
              background: 'var(--surface, #fff)',
              border: '1px solid var(--border, #e2e8f0)',
              borderRadius: '16px',
              padding: '18px',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px'
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <SkeletonBlock width="140px" height="18px" radius="6px" />
              <SkeletonBlock width="105px" height="26px" radius="99px" />
            </div>
            <SkeletonBlock width="100%" height="36px" radius="10px" />
            <SkeletonBlock width="100%" height="36px" radius="10px" />
            <SkeletonBlock width="85%" height="36px" radius="10px" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function RequestsModuleSkeleton() {
  return (
    <div className="bylaws-card fade-in-page" style={{ direction: 'rtl' }} aria-busy="true">
      {/* Title & Actions */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px', flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <SkeletonBlock width="270px" height="26px" radius="8px" />
          <SkeletonBlock width="360px" height="14px" radius="6px" />
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <SkeletonBlock width="120px" height="36px" radius="10px" />
          <SkeletonBlock width="130px" height="36px" radius="10px" />
        </div>
      </div>

      {/* 4 Inbox Tabs */}
      <div style={{ display: 'flex', gap: '10px', marginBottom: '18px', overflowX: 'auto' }}>
        {Array.from({ length: 4 }).map((_, i) => (
          <SkeletonBlock key={i} width="145px" height="42px" radius="10px" />
        ))}
      </div>

      {/* Filter Bar */}
      <div
        style={{
          display: 'flex',
          gap: '12px',
          marginBottom: '18px',
          flexWrap: 'wrap',
          background: 'var(--surface, #fff)',
          padding: '14px',
          borderRadius: '14px',
          border: '1px solid var(--border, #e2e8f0)'
        }}
      >
        <SkeletonBlock width="240px" height="38px" radius="8px" />
        <SkeletonBlock width="150px" height="38px" radius="8px" />
        <SkeletonBlock width="150px" height="38px" radius="8px" />
        <SkeletonBlock width="180px" height="38px" radius="8px" />
        <SkeletonBlock width="150px" height="38px" radius="8px" />
      </div>

      {/* Table Rows */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <SkeletonBlock width="100%" height="44px" radius="10px" />
        {Array.from({ length: 7 }).map((_, i) => (
          <SkeletonBlock key={i} width="100%" height="58px" radius="10px" />
        ))}
      </div>
    </div>
  );
}

export function CardsGridSkeleton({ cards = 6 }) {
  return (
    <div className="bylaws-card fade-in-page" style={{ direction: 'rtl' }} aria-busy="true">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px', flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <SkeletonBlock width="240px" height="26px" radius="8px" />
          <SkeletonBlock width="320px" height="14px" radius="6px" />
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <SkeletonBlock width="120px" height="38px" radius="10px" />
          <SkeletonBlock width="120px" height="38px" radius="10px" />
        </div>
      </div>

      <div style={{ display: 'flex', gap: '10px', marginBottom: '20px', flexWrap: 'wrap' }}>
        <SkeletonBlock width="240px" height="38px" radius="8px" />
        <SkeletonBlock width="160px" height="38px" radius="8px" />
        <SkeletonBlock width="140px" height="38px" radius="8px" />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))', gap: '16px' }}>
        {Array.from({ length: cards }).map((_, i) => (
          <div
            key={i}
            style={{
              background: 'var(--surface, #fff)',
              border: '1px solid var(--border, #e2e8f0)',
              borderRadius: '16px',
              padding: '18px',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <SkeletonBlock width="46px" height="46px" radius="50%" />
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <SkeletonBlock width="70%" height="16px" radius="6px" />
                <SkeletonBlock width="45%" height="12px" radius="5px" />
              </div>
            </div>
            <SkeletonBlock width="100%" height="12px" radius="5px" />
            <SkeletonBlock width="80%" height="12px" radius="5px" />
            <div style={{ display: 'flex', gap: '8px', marginTop: '4px' }}>
              <SkeletonBlock width="50%" height="32px" radius="8px" />
              <SkeletonBlock width="50%" height="32px" radius="8px" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function TableWorkspaceSkeleton({ rows = 8 }) {
  return (
    <div className="bylaws-card fade-in-page" style={{ direction: 'rtl' }} aria-busy="true">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px', flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <SkeletonBlock width="250px" height="24px" radius="8px" />
          <SkeletonBlock width="340px" height="14px" radius="6px" />
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <SkeletonBlock width="135px" height="38px" radius="10px" />
        </div>
      </div>

      {/* KPI Strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: '18px' }}>
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} style={{ background: 'var(--surface, #fff)', border: '1px solid var(--border, #e2e8f0)', borderRadius: '12px', padding: '14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <SkeletonBlock width="60%" height="12px" radius="5px" />
            <SkeletonBlock width="45%" height="22px" radius="6px" />
          </div>
        ))}
      </div>

      {/* Filter Bar */}
      <div style={{ display: 'flex', gap: '10px', marginBottom: '16px', flexWrap: 'wrap' }}>
        <SkeletonBlock width="220px" height="38px" radius="8px" />
        <SkeletonBlock width="160px" height="38px" radius="8px" />
        <SkeletonBlock width="150px" height="38px" radius="8px" />
      </div>

      {/* Table */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <SkeletonBlock width="100%" height="42px" radius="10px" />
        {Array.from({ length: rows }).map((_, i) => (
          <SkeletonBlock key={i} width="100%" height="52px" radius="10px" />
        ))}
      </div>
    </div>
  );
}

export function PortalFormSkeleton() {
  return (
    <div className="fade-in-page" style={{ direction: 'rtl', padding: '20px', maxWidth: '1200px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '18px' }} aria-busy="true">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <SkeletonBlock width="44px" height="44px" radius="12px" />
          <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <SkeletonBlock width="200px" height="20px" radius="6px" />
            <SkeletonBlock width="140px" height="13px" radius="5px" />
          </div>
        </div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <SkeletonBlock width="100px" height="36px" radius="8px" />
          <SkeletonBlock width="100px" height="36px" radius="8px" />
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '16px' }}>
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} style={{ background: 'var(--surface, #fff)', border: '1px solid var(--border, #e2e8f0)', borderRadius: '14px', padding: '18px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <SkeletonBlock width="55%" height="18px" radius="6px" />
            <SkeletonBlock width="100%" height="38px" radius="8px" />
            <SkeletonBlock width="100%" height="38px" radius="8px" />
            <SkeletonBlock width="40%" height="34px" radius="8px" />
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * 🎯 موجه ذكي لاختيار Skeleton مطابق لكل شاشة وتبويب في المنظومة
 */
export function RouteSkeletonSelector({ tabKey = '', system = '' }) {
  const key = String(system || tabKey || '').toLowerCase();

  if (key === 'payroll') {
    return <PayrollModuleSkeleton />;
  }
  if (key === 'dashboard') {
    return <DashboardSkeleton />;
  }
  if (key === 'requests') {
    return <RequestsModuleSkeleton />;
  }
  if (key === 'employees' || key === 'branches' || key === 'evaluations' || key === 'resignation') {
    return <CardsGridSkeleton />;
  }
  if (
    key === 'attendance' ||
    key === 'electronic-attendance' ||
    key === 'roster' ||
    key === 'leaves-tracking' ||
    key === 'permissions-management' ||
    key === 'adjustments-module' ||
    key === 'bylaws' ||
    key === 'loans-meds' ||
    key === 'income-expenses' ||
    key === 'financial-reports' ||
    key === 'archive' ||
    key === 'accounts' ||
    key === 'stock' ||
    key === 'outstock'
  ) {
    return <TableWorkspaceSkeleton />;
  }
  if (
    key === 'settings' ||
    key === 'admin-directives' ||
    key === 'branch-directives' ||
    key === 'whatsapp-center' ||
    key === 'notifications' ||
    key === 'employee-portal' ||
    key === 'branch-manager' ||
    key === 'pos' ||
    key === 'kiosk' ||
    key === 'developer' ||
    key === 'permissions'
  ) {
    return <PortalFormSkeleton />;
  }

  return <TableWorkspaceSkeleton rows={6} />;
}

