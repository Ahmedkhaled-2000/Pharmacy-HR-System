# دليل بيئة وأدوات البناء (Toolchain Guide)

**وثيقة رقم:** `PS-TOOLCHAIN-2026-001`  
**تاريخ الإعداد:** 15 نوفمبر 2026  
**النطاق:** إعداد وتشغيل بيئة التجميع والبناء لـ PharmaSystem Windows Desktop  
**الحالة:** معتمد رسمياً (Approved)  

---

## 1. مكونات بيئة العمل المثبتة (Detected Toolchain Environment)

* **نظام التشغيل:** Windows 10/11 x64.
* **محرك التجميع المكتبي:** Visual Studio Build Tools 2026 (v18.10.1) مثبت في:
  `C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools\MSBuild\Current\Bin\MSBuild.exe`
* **محدد بيئات VS:** `vswhere.exe` متوفر في:
  `C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe`
* **منصة الإطلاق:** Windows App SDK 1.6+ و Windows 10 SDK (build 19041+ / 22000 / 26100).
* **إدارة الحزم:** NuGet v6.x المدمج في بيئة MSBuild.

---

## 2. أوامر البناء والتجميع القياسية (Build & Compilation Commands)

### 2.1 استعادة حزم التبعيات (Restore Dependencies)
```powershell
& "C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools\MSBuild\Current\Bin\MSBuild.exe" src-windows/PharmaSystem.sln /t:Restore /p:Configuration=Release /p:Platform=x64
```

### 2.2 تجميع المشروع (Compile Release)
```powershell
& "C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools\MSBuild\Current\Bin\MSBuild.exe" src-windows/PharmaSystem.sln /p:Configuration=Release /p:Platform=x64 /m
```

### 2.3 تشغيل الاختبارات الآلية (Run Automated Tests)
```powershell
dotnet test src-windows/PharmaSystem.sln --configuration Release --verbosity normal
```

### 2.4 إنشاء حزمة التثبيت الرسمية (Build MSIX Package)
```powershell
powershell -ExecutionPolicy Bypass -File scripts/build_windows_msix.ps1
```
