/**
 * أدوات التاريخ والشهور بتوقيت القاهرة الموحد (Africa/Cairo) لتقارير لوحة المالك في OutStock
 */

const CAIRO_MONTH_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Cairo',
  year: 'numeric',
  month: '2-digit'
});

const CAIRO_AR_MONTH_LABEL = new Intl.DateTimeFormat('ar-EG', {
  timeZone: 'Africa/Cairo',
  year: 'numeric',
  month: 'long'
});

const CAIRO_SHORT_DT = new Intl.DateTimeFormat('ar-EG', {
  timeZone: 'Africa/Cairo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit'
});

export function getCairoCurrentMonthStr() {
  try {
    return CAIRO_MONTH_FORMATTER.format(new Date()).slice(0, 7);
  } catch {
    return new Date().toISOString().slice(0, 7);
  }
}

export function shiftYearMonth(ymStr, deltaMonths = 0) {
  const m = String(ymStr || '').match(/^(\d{4})-(\d{2})$/);
  const base = m
    ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1))
    : new Date();
  base.setUTCMonth(base.getUTCMonth() + deltaMonths);
  const y = base.getUTCFullYear();
  const mo = String(base.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${mo}`;
}

export function formatYearMonthAr(ymStr) {
  const m = String(ymStr || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return ymStr || '';
  try {
    return CAIRO_AR_MONTH_LABEL.format(new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 15)));
  } catch {
    return ymStr;
  }
}

export function buildRecentMonthsList(count = 15, baseMonth = getCairoCurrentMonthStr()) {
  const list = [];
  for (let i = 0; i < count; i += 1) {
    const val = shiftYearMonth(baseMonth, -i);
    list.push({ value: val, label: formatYearMonthAr(val) });
  }
  return list;
}

export function monthToRangeDates(ymStr) {
  const m = String(ymStr || '').match(/^(\d{4})-(\d{2})$/);
  if (!m) return { fromDate: '', toDate: '' };
  const year = Number(m[1]);
  const month = Number(m[2]);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    fromDate: `${m[1]}-${m[2]}-01`,
    toDate: `${m[1]}-${m[2]}-${String(lastDay).padStart(2, '0')}`
  };
}

export function formatCairoShortDateTime(val) {
  if (!val) return '—';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '—';
  try {
    return CAIRO_SHORT_DT.format(d);
  } catch {
    return d.toLocaleString('ar-EG');
  }
}
