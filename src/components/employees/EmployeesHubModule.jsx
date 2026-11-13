import React, { useState, useEffect, lazy, Suspense } from 'react';
import EmployeeCardsGrid from './EmployeeCardsGrid';
import AttendanceModule from '../attendance/AttendanceModule';
const ElectronicAttendanceAdmin = lazy(() => import('../attendance/ElectronicAttendanceAdmin'));
import RosterModule from '../roster/RosterModule';
import JobsDepartmentsModule from './JobsDepartmentsModule';
import EmploymentContractModule from './EmploymentContractModule';
import RecruitmentHubModule from '../recruitment/RecruitmentHubModule';
import SecondmentsModule from './SecondmentsModule';

function EmployeesHubModule({
  subTab = 'cards',
  onSubTabChange,
  state,
  setState,
  saveState,
  showToast,
  monthPicker,
  setMonthPicker,
  filterMode,
  setFilterMode,
  customFrom,
  setCustomFrom,
  customTo,
  setCustomTo,
  filterFn,
  computeEmpSummary,
  openEmpCard,
  openEditEmpModal,
  handleDeleteEmp,
  getActiveElapsedStr,
  getActiveBreakStr,
  startShift,
  pauseShift,
  resumeShift,
  stopShift,
  setInspectedEmp,
  sendWhatsAppMsg,
  generatePayslipMsg,
  importEmployeesFromExcel,
  exportEmployeesToExcel,
  openAddEmpModal,
  openEmpPhonesModal,
  setIsEmpPhonesModalOpen,
  setEditingEmpFile,
  setIsEmpFileModalOpen,
  executeWithOwnerGuard
}) {
  const [currentSubTab, setCurrentSubTab] = useState(subTab || 'cards');

  // Synchronize when parent passes subTab from Top Menu
  useEffect(() => {
    if (subTab && subTab !== currentSubTab) {
      setCurrentSubTab(subTab);
    }
  }, [subTab]);

  const handleTabClick = (tabId) => {
    setCurrentSubTab(tabId);
    if (onSubTabChange) {
      onSubTabChange(tabId);
    }
  };

  const tabs = [
    { id: 'cards', label: '👥 دليل وبطاقات الموظفين', count: (state.employees || []).length },
    { id: 'attendance', label: '⏱️ سجل الحضور والانصراف والبصمات' },
    { id: 'biometrics', label: '📸 البصمة الإلكترونية الحيوية (الوجه واليد)' },
    { id: 'roster', label: '📅 الجداول والورديات الشهرية' }
  ];

  return (
    <div className="employees-hub-container fade-in" style={{ width: '100%' }}>
      {/* ── Sub-tab 1: Employees Cards Grid ── */}
      {currentSubTab === 'cards' && (
        <EmployeeCardsGrid
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          monthPicker={monthPicker}
          filterFn={filterFn}
          computeEmpSummary={computeEmpSummary}
          openEmpCard={openEmpCard}
          openEditEmpModal={openEditEmpModal}
          handleDeleteEmp={handleDeleteEmp}
          getActiveElapsedStr={getActiveElapsedStr}
          getActiveBreakStr={getActiveBreakStr}
          startShift={startShift}
          pauseShift={pauseShift}
          resumeShift={resumeShift}
          stopShift={stopShift}
          setInspectedEmp={setInspectedEmp}
          sendWhatsAppMsg={sendWhatsAppMsg}
          generatePayslipMsg={generatePayslipMsg}
          importEmployeesFromExcel={importEmployeesFromExcel}
          exportEmployeesToExcel={exportEmployeesToExcel}
          openAddEmpModal={openAddEmpModal}
          openEmpPhonesModal={openEmpPhonesModal}
          executeWithOwnerGuard={executeWithOwnerGuard}
        />
      )}

      {/* ── Sub-tab 2: Attendance & Punches Module ── */}
      {currentSubTab === 'attendance' && (
        <AttendanceModule
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          filterFn={filterFn}
          monthPicker={monthPicker}
          setMonthPicker={setMonthPicker}
          filterMode={filterMode}
          setFilterMode={setFilterMode}
          customFrom={customFrom}
          setCustomFrom={setCustomFrom}
          customTo={customTo}
          setCustomTo={setCustomTo}
          executeWithOwnerGuard={executeWithOwnerGuard}
          stopShift={stopShift}
        />
      )}

      {/* ── Sub-tab 3: Electronic Biometrics Module ── */}
      {currentSubTab === 'biometrics' && (
        <Suspense fallback={
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '300px', gap: '10px', color: 'var(--primary)' }}>
            <div style={{ width: '28px', height: '28px', border: '3px solid var(--border)', borderTopColor: 'var(--primary)', borderRadius: '50%', animation: 'spin 0.75s linear infinite' }} />
            <span style={{ fontSize: '13px', fontWeight: 'bold' }}>جاري تحميل منظومة البصمات الإلكترونية...</span>
          </div>
        }>
          <ElectronicAttendanceAdmin
            state={state}
            setState={setState}
            saveState={saveState}
            showToast={showToast}
            executeWithOwnerGuard={executeWithOwnerGuard}
          />
        </Suspense>
      )}

      {/* ── Sub-tab 4: Monthly Rosters Module ── */}
      {currentSubTab === 'roster' && (
        <RosterModule
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          monthPicker={monthPicker}
          setMonthPicker={setMonthPicker}
        />
      )}

      {/* ── Sub-tab 5: Jobs & Departments Module ── */}
      {currentSubTab === 'jobs' && (
        <JobsDepartmentsModule
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          executeWithOwnerGuard={executeWithOwnerGuard}
        />
      )}

      {/* ── Sub-tab 6: Employment Contract Module ── */}
      {currentSubTab === 'contracts' && (
        <EmploymentContractModule
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          executeWithOwnerGuard={executeWithOwnerGuard}
        />
      )}

      {/* ── Sub-tab 7: Recruitment & Hiring Module (التعيينات والتوظيف) ── */}
      {currentSubTab === 'recruitment' && (
        <RecruitmentHubModule
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          openAddEmpModalWithDraft={(draftEmp) => {
            if (setEditingEmpFile && setIsEmpFileModalOpen) {
              setEditingEmpFile(draftEmp);
              setIsEmpFileModalOpen(true);
            }
          }}
        />
      )}

      {/* ── Sub-tab 8: Secondments & Branch Transfers (الانتدابات والنقل بين الفروع) ── */}
      {currentSubTab === 'secondments' && (
        <SecondmentsModule
          state={state}
          setState={setState}
          saveState={saveState}
          showToast={showToast}
          executeWithOwnerGuard={executeWithOwnerGuard}
        />
      )}
    </div>
  );
}

export default React.memo(EmployeesHubModule);
